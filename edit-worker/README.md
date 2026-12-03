# ContentMate edit service

Doctor uploads raw footage in the app → it lands in Cloudflare (R2) → the worker on the editing PC runs headless Claude Code with the edit-reel skills → the finished reel goes back to the app as a post task with **Share to Instagram**. Nobody edits by hand.

```
app (phone) ──upload──▶ /api/edit (Cloudflare Pages Function) ──▶ R2 (videos) + D1 (jobs, credits)
                                     ▲
edit-worker/worker.mjs (this PC) ────┘  claims job → claude -p in a job folder → uploads output/final.mp4
```

| File | What it is |
|---|---|
| `functions/api/edit/[[path]].js` | The API: jobs, uploads, credits, worker + admin endpoints |
| `edit-worker/schema.sql` | D1 tables: `accounts`, `jobs`, `ledger` |
| `edit-worker/worker.mjs` | The editing worker (prompt, budget cap, self-check, upload) |
| `edit-worker/admin.mjs` | Create doctor accounts (their key) and add credits |
| `edit-worker/dev-server.mjs` | Runs the app + API locally with a fake R2/D1, for testing |

Credits: 1 credit = ₹100. Short reel 5, standard 7, long 10, +1 for B-roll; first change request free, then 1 credit. Credits are held on submit and refunded automatically if the edit fails. The menu lives in two places that must match: the top of `functions/api/edit/[[path]].js` and `js/editService.js`.

## 1. One-time Cloudflare setup (dashboard, ~10 minutes)

1. **R2 → Create bucket** named `contentmate-edit`. Then in the bucket's **Settings → Object lifecycle rules**, add two rules:
   - prefix `raw/` → delete objects **30 days** after upload (raw footage; the app tells doctors this)
   - prefix `output/` → delete objects **60 days** after upload (edited reels; the doctor's phone keeps its own copy)
2. **D1 → Create database** named `contentmate-edit`, open its **Console**, paste all of `edit-worker/schema.sql`, run it.
3. **Workers & Pages → your ContentMate Pages project → Settings → Bindings**:
   - D1 database: variable `EDIT_DB` → `contentmate-edit`
   - R2 bucket: variable `EDIT_MEDIA` → `contentmate-edit`
4. **Settings → Variables and secrets → Add → Secret** `EDIT_WORKER_TOKEN` = a long random string (e.g. run `node -e "console.log(crypto.randomUUID()+crypto.randomUUID())"`). Keep it private: it can create accounts and add credits.
5. Redeploy the site (push to `main`, or **Deployments → Retry deployment**) so the bindings apply.

Expected cost at ~25 reels/month: **$0** on Cloudflare's free plan (storage stays under 10 GB thanks to the lifecycle rules, downloads are free, requests are far below the daily limit). Upload parts stream straight into R2 to stay inside the free plan's CPU limit; if large uploads still fail, the Workers Paid plan ($5/month) removes that limit.

## 2. Worker on this PC

```powershell
Copy-Item edit-worker\config.example.json edit-worker\config.json
```
Edit `edit-worker/config.json`: set `EDIT_WORKER_TOKEN` to the same secret as step 4, and `EDIT_JOBS_DIR` to where job folders should go.

**Claude API key (required).** Paid edits must be billed to a Claude API account, not your personal Claude login, so the worker refuses to start real edits without one. Create a key at console.anthropic.com → API keys, add some credit, then in the terminal you run the worker from:
```powershell
$env:ANTHROPIC_API_KEY = "sk-ant-..."
```
(To keep it across restarts: `[Environment]::SetEnvironmentVariable("ANTHROPIC_API_KEY", "sk-ant-...", "User")`, then open a new terminal.)

**First real test, run it yourself and watch it:**
```powershell
node edit-worker/admin.mjs create "Kanishk test" 30
```
Put the printed `cmk_…` key in the app (Settings → Developer options → unlock → **Edit service** → Editor: Live → key → Save), send a real filmed clip, then:
```powershell
node edit-worker/worker.mjs --once
```
The run's full log is in `<jobs dir>/<job>/rev0/claude.log`, the brief Claude got is `BRIEF.md`, and the real cost is shown when it finishes and stored on the job (`node edit-worker/admin.mjs jobs`).

**Then leave it running:**
```powershell
node edit-worker/worker.mjs
```
It checks for new jobs every 20 seconds. Ctrl+C stops it after the current job. Your PC has to be on and awake for edits to happen; jobs simply wait in the queue while it's off.

Pipeline test with no Claude cost: `node edit-worker/worker.mjs --fake --once` returns the first clip unedited.

### Settings (`config.json`)
| Key | Default | Meaning |
|---|---|---|
| `EDIT_MAX_BUDGET_USD` | 8 | Hard spending cap per run (`claude --max-budget-usd`). Your measured standard reel was ~$4. |
| `EDIT_TIMEOUT_MINUTES` | 75 | Kills a stuck run; the job fails and the doctor is refunded. |
| `EDIT_CLAUDE_MODEL` | your default | e.g. `sonnet` to test the cheaper model. |
| `EDIT_POLL_SECONDS` | 20 | How often to check for new jobs. |
| `EDIT_KEEP_JOB_DAYS` | 14 | Local job folders (raw footage) on this PC are deleted after this many days. |
| `EDIT_ALLOW_PERSONAL_LOGIN` | false | Lets the worker run without an API key on your own Claude login. Only for runs you sit and watch yourself, never for unattended customer edits. |

## 3. Selling it

```powershell
node edit-worker/admin.mjs create "Dr Sanchita" 20
node edit-worker/admin.mjs credits cmk_xxx 50
node edit-worker/admin.mjs accounts
node edit-worker/admin.mjs jobs
```
Send each doctor their key; they paste it once in Settings. Top-ups are manual (`credits`) until a payment page is added.

## Before paying customers: read this

- **API key, enforced.** The worker won't run real edits without `ANTHROPIC_API_KEY` (see section 2).
- **Consent is recorded.** The upload form can't be sent until the doctor confirms everyone on camera agreed to appear and that footage is AI-edited, stored on Cloudflare and deleted after 30 days. The server rejects uploads without it and stores `consent_at` on each job.
- **Footage is deleted automatically:** R2 lifecycle rules (30 days raw, 60 days edited) and `EDIT_KEEP_JOB_DAYS` on this PC. A change request after 30 days may fail because the raw clips are gone; the doctor keeps the previous edit.
- **The doctor must approve before posting.** There is no auto-posting; the doctor previews and shares it themselves. Keep it that way: it is the human review that medical content needs.
- **Music:** only use tracks licensed for commercial use on Instagram.
- **The worker runs Claude with all permission checks off** (`--permission-mode bypassPermissions`), because nobody is there to approve commands. Doctor notes are passed as fenced data and web tools are disabled, but footage and notes still come from outside. Before opening it beyond doctors you know, run the worker under a separate Windows user account that can only see the jobs folder, or move it to a dedicated machine.
- **Keys:** `EDIT_WORKER_TOKEN` and `config.json` never go in git (`edit-worker/.gitignore` covers it). A doctor's `cmk_` key only lets them see their own jobs and spend their own credits.
- **This folder is not public:** `functions/edit-worker/[[path]].js` makes `/edit-worker/*` return 404 on the live site, since the site is deployed straight from the repo.

## Local testing (no Cloudflare)

```powershell
node edit-worker/dev-server.mjs
```
Open http://localhost:8788. The API uses a local database and folder in `edit-worker/.dev-data/`. Create an account with `node edit-worker/admin.mjs create "Test" 20`; the worker and admin script default to this local server and the token `dev-worker-token`.
