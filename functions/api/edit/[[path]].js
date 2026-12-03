/**
 * ContentMate Edit Service API (Cloudflare Pages Function)
 *
 * Bindings (set in the Cloudflare dashboard → Pages project → Settings):
 *   EDIT_DB            D1 database   (schema: edit-worker/schema.sql)
 *   EDIT_MEDIA         R2 bucket     (raw footage + edited reels)
 *   EDIT_WORKER_TOKEN  secret        (shared with the editing worker and admin CLI)
 *
 * Doctor calls send   X-Edit-Key: <account key>
 * Worker/admin calls send  Authorization: Bearer <EDIT_WORKER_TOKEN>
 */

// Fixed credit menu (1 credit = ₹100). Keep in step with js/editService.js.
export const CREDIT_MENU = { length: { short: 5, standard: 7, long: 10 }, extras: { broll: 1 }, revision: 1 };
const FREE_REVISIONS = 1;
const MAX_FILES = 10;
const MAX_FILE_BYTES = 4 * 1024 * 1024 * 1024; // 4 GB per clip
const STALE_CLAIM_MS = 3 * 60 * 60 * 1000;     // re-queue a job a crashed worker held for 3 h
const MAX_NOTES = 1500;
const MAX_SCRIPT = 8000;

export function creditsFor(brief = {}) {
  const base = CREDIT_MENU.length[brief.length] ?? CREDIT_MENU.length.standard;
  const extras = (brief.extras || []).reduce((sum, x) => sum + (CREDIT_MENU.extras[x] || 0), 0);
  return base + extras;
}

const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
const fail = (status, error) => json({ error }, status);
const now = () => new Date().toISOString();
const newId = (prefix) => `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;
const safeName = (name) => String(name || 'clip').replace(/[^\w.\-]+/g, '_').slice(-80);

function isWorker(request, env) {
  const token = env.EDIT_WORKER_TOKEN;
  return Boolean(token) && request.headers.get('Authorization') === `Bearer ${token}`;
}

async function getAccount(request, env) {
  const key = request.headers.get('X-Edit-Key');
  if (!key) return null;
  return env.EDIT_DB.prepare('SELECT key, name, credits FROM accounts WHERE key = ?').bind(key).first();
}

async function getJob(env, id) {
  const row = await env.EDIT_DB.prepare('SELECT * FROM jobs WHERE id = ?').bind(id).first();
  if (!row) return null;
  return { ...row, brief: JSON.parse(row.brief || '{}'), files: JSON.parse(row.files || '[]') };
}

function publicJob(job) {
  return {
    id: job.id, reel_id: job.reel_id, status: job.status, revision: job.revision,
    credits_held: job.credits_held, error: job.error, has_output: Boolean(job.output_key),
    created_at: job.created_at, updated_at: job.updated_at
  };
}

/** Atomically take credits; returns false when the balance is too low. */
async function debit(env, accountKey, jobId, amount, reason) {
  if (amount <= 0) return true;
  const result = await env.EDIT_DB.prepare('UPDATE accounts SET credits = credits - ? WHERE key = ? AND credits >= ?').bind(amount, accountKey, amount).run();
  if (!result.meta?.changes) return false;
  await env.EDIT_DB.prepare('INSERT INTO ledger (account_key, job_id, delta, reason, created_at) VALUES (?, ?, ?, ?, ?)').bind(accountKey, jobId, -amount, reason, now()).run();
  return true;
}

async function credit(env, accountKey, jobId, amount, reason) {
  if (amount <= 0) return;
  await env.EDIT_DB.batch([
    env.EDIT_DB.prepare('UPDATE accounts SET credits = credits + ? WHERE key = ?').bind(amount, accountKey),
    env.EDIT_DB.prepare('INSERT INTO ledger (account_key, job_id, delta, reason, created_at) VALUES (?, ?, ?, ?, ?)').bind(accountKey, jobId, amount, reason, now())
  ]);
}

function objectKey(job, kind, index) {
  if (kind === 'raw') {
    const file = job.files[index];
    return file ? `raw/${job.id}/${index}-${safeName(file.name)}` : null;
  }
  return `output/${job.id}/rev${job.revision}.mp4`;
}

async function streamObject(env, key, filename) {
  const object = key && await env.EDIT_MEDIA.get(key);
  if (!object) return fail(404, 'File not found.');
  return new Response(object.body, {
    headers: {
      'Content-Type': object.httpMetadata?.contentType || 'video/mp4',
      'Content-Length': String(object.size),
      'Content-Disposition': `attachment; filename="${safeName(filename)}"`,
      'Cache-Control': 'no-store'
    }
  });
}

/* ---------- Multipart upload (parts ≤ ~20 MB keep each request small) ---------- */

async function handleUpload(request, env, job, kind, index, action) {
  const key = objectKey(job, kind, index);
  if (!key) return fail(404, 'Unknown file.');
  const url = new URL(request.url);

  if (action === 'start' && request.method === 'POST') {
    const contentType = kind === 'raw' ? (job.files[index].type || 'video/mp4') : 'video/mp4';
    const upload = await env.EDIT_MEDIA.createMultipartUpload(key, { httpMetadata: { contentType } });
    return json({ uploadId: upload.uploadId });
  }
  if (action === 'part' && request.method === 'PUT') {
    const uploadId = url.searchParams.get('uploadId');
    const partNumber = Number(url.searchParams.get('part'));
    if (!uploadId || !(partNumber >= 1 && partNumber <= 10000)) return fail(400, 'Bad part.');
    // Stream the part straight into R2 (a known Content-Length lets R2 accept the stream),
    // so the function never holds 20 MB in memory or spends CPU copying it.
    const length = Number(request.headers.get('Content-Length'));
    if (!(length > 0) || length > 50 * 1024 * 1024) return fail(400, 'Each part needs a Content-Length of at most 50 MB.');
    const part = await env.EDIT_MEDIA.resumeMultipartUpload(key, uploadId).uploadPart(partNumber, request.body);
    return json({ partNumber: part.partNumber, etag: part.etag });
  }
  if (action === 'complete' && request.method === 'POST') {
    const { uploadId, parts } = await request.json();
    if (!uploadId || !Array.isArray(parts) || !parts.length) return fail(400, 'Bad completion.');
    await env.EDIT_MEDIA.resumeMultipartUpload(key, uploadId).complete(parts.sort((a, b) => a.partNumber - b.partNumber));
    return json({ ok: true, key });
  }
  return fail(405, 'Unsupported upload action.');
}

/* ---------- Router ---------- */

export async function onRequest({ request, env, params }) {
  if (!env.EDIT_DB || !env.EDIT_MEDIA) return fail(503, 'Edit service is not configured on this server.');
  const parts = Array.isArray(params.path) ? params.path : String(params.path || '').split('/').filter(Boolean);
  const method = request.method;
  try {
    /* ----- Worker & admin ----- */
    if (parts[0] === 'worker' || parts[0] === 'admin') {
      if (!isWorker(request, env)) return fail(401, 'Unauthorized.');
      return await routeWorker(parts, request, env);
    }

    /* ----- Doctor (account key) ----- */
    const account = await getAccount(request, env);
    if (!account) return fail(401, 'Invalid or missing edit service key.');

    if (parts[0] === 'account' && method === 'GET') {
      return json({ name: account.name, credits: account.credits, menu: CREDIT_MENU, free_revisions: FREE_REVISIONS });
    }

    if (parts[0] === 'jobs' && parts.length === 1 && method === 'POST') {
      const body = await request.json();
      const files = (body.files || []).slice(0, MAX_FILES).map((f) => ({ name: safeName(f.name), type: String(f.type || 'video/mp4').slice(0, 60), size: Number(f.size) || 0 }));
      if (!files.length) return fail(400, 'Add at least one clip.');
      if (body.consent !== true) return fail(400, 'Confirm that everyone on camera agreed to appear.');
      if (files.some((f) => f.size > MAX_FILE_BYTES)) return fail(400, 'A clip is larger than 4 GB.');
      const brief = {
        length: ['short', 'standard', 'long'].includes(body.brief?.length) ? body.brief.length : 'standard',
        pace: String(body.brief?.pace || '').slice(0, 20),
        captions: String(body.brief?.captions || '').slice(0, 20),
        music: String(body.brief?.music || '').slice(0, 20),
        extras: (body.brief?.extras || []).map(String).slice(0, 8),
        language: String(body.brief?.language || '').slice(0, 30),
        notes: String(body.brief?.notes || '').slice(0, MAX_NOTES)
      };
      const cost = creditsFor(brief);
      const id = newId('job');
      if (!(await debit(env, account.key, id, cost, 'edit'))) return fail(402, `Not enough credits: this edit needs ${cost}, you have ${account.credits}.`);
      await env.EDIT_DB.prepare(`INSERT INTO jobs (id, account_key, reel_id, title, script, brief, files, status, credits_held, revision, consent_at, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, 'uploading', ?, 0, ?, ?, ?)`)
        .bind(id, account.key, String(body.reelId || '').slice(0, 80), String(body.title || '').slice(0, 200), String(body.script || '').slice(0, MAX_SCRIPT), JSON.stringify(brief), JSON.stringify(files), cost, now(), now(), now()).run();
      return json({ id, credits_used: cost, credits_left: account.credits - cost });
    }

    if (parts[0] === 'jobs' && parts[1]) {
      const job = await getJob(env, parts[1]);
      if (!job || job.account_key !== account.key) return fail(404, 'Job not found.');
      const sub = parts[2];

      if (!sub && method === 'GET') return json(publicJob(job));
      if (sub === 'upload' && job.status === 'uploading') return await handleUpload(request, env, job, 'raw', Number(parts[3]), parts[4]);
      if (sub === 'submit' && method === 'POST' && job.status === 'uploading') {
        await env.EDIT_DB.prepare("UPDATE jobs SET status = 'queued', updated_at = ? WHERE id = ?").bind(now(), job.id).run();
        return json({ ok: true, status: 'queued' });
      }
      if (sub === 'output' && method === 'GET') return await streamObject(env, job.output_key, `${job.title || 'reel'}.mp4`);
      if (sub === 'revise' && method === 'POST' && job.status === 'ready') {
        const { notes } = await request.json();
        if (!String(notes || '').trim()) return fail(400, 'Say what should change.');
        const price = job.revision >= FREE_REVISIONS ? CREDIT_MENU.revision : 0;
        if (!(await debit(env, account.key, job.id, price, 'revision'))) return fail(402, `A revision needs ${price} credit.`);
        await env.EDIT_DB.prepare("UPDATE jobs SET status = 'queued', revision = revision + 1, revision_notes = ?, credits_held = credits_held + ?, error = NULL, updated_at = ? WHERE id = ?")
          .bind(String(notes).slice(0, MAX_NOTES), price, now(), job.id).run();
        return json({ ok: true, status: 'queued', credits_used: price });
      }
      if (sub === 'cancel' && method === 'POST' && ['uploading', 'queued'].includes(job.status)) {
        await env.EDIT_DB.prepare("UPDATE jobs SET status = 'cancelled', updated_at = ? WHERE id = ?").bind(now(), job.id).run();
        await credit(env, account.key, job.id, job.credits_held, 'refund-cancel');
        return json({ ok: true, refunded: job.credits_held });
      }
      return fail(409, `Not allowed while the job is ${job.status}.`);
    }
    return fail(404, 'Unknown endpoint.');
  } catch (error) {
    return fail(500, error.message || 'Edit service error.');
  }
}

async function routeWorker(parts, request, env) {
  const method = request.method;

  // Admin: create an account / add credits / list accounts.
  if (parts[0] === 'admin') {
    if (parts[1] === 'accounts' && !parts[2] && method === 'POST') {
      const { name, credits = 0 } = await request.json();
      const key = `cmk_${crypto.randomUUID().replace(/-/g, '')}`;
      await env.EDIT_DB.prepare('INSERT INTO accounts (key, name, credits, created_at) VALUES (?, ?, 0, ?)').bind(key, String(name || 'Doctor').slice(0, 100), now()).run();
      await credit(env, key, null, Number(credits) || 0, 'initial');
      return json({ key, name, credits: Number(credits) || 0 });
    }
    if (parts[1] === 'accounts' && parts[2] && parts[3] === 'credits' && method === 'POST') {
      const { add, reason = 'top-up' } = await request.json();
      const amount = Math.trunc(Number(add));
      if (!amount) return fail(400, 'add must be a non-zero number.');
      await credit(env, parts[2], null, amount, String(reason).slice(0, 40));
      return json(await env.EDIT_DB.prepare('SELECT name, credits FROM accounts WHERE key = ?').bind(parts[2]).first());
    }
    if (parts[1] === 'accounts' && method === 'GET') {
      const { results } = await env.EDIT_DB.prepare('SELECT key, name, credits, created_at FROM accounts ORDER BY created_at').all();
      return json(results);
    }
    if (parts[1] === 'jobs' && method === 'GET') {
      const { results } = await env.EDIT_DB.prepare('SELECT id, account_key, title, status, revision, credits_held, cost_usd, error, updated_at FROM jobs ORDER BY updated_at DESC LIMIT 100').all();
      return json(results);
    }
    return fail(404, 'Unknown admin endpoint.');
  }

  // Worker: claim the next queued job (or one a crashed worker abandoned).
  if (parts[1] === 'next' && method === 'POST') {
    const staleBefore = new Date(Date.now() - STALE_CLAIM_MS).toISOString();
    const claimed = await env.EDIT_DB.prepare(`UPDATE jobs SET status = 'editing', claimed_at = ?, updated_at = ?
      WHERE id = (SELECT id FROM jobs WHERE status = 'queued' OR (status = 'editing' AND claimed_at < ?) ORDER BY updated_at LIMIT 1)
      RETURNING id`).bind(now(), now(), staleBefore).first();
    if (!claimed) return json({ job: null });
    const job = await getJob(env, claimed.id);
    return json({ job: { id: job.id, title: job.title, script: job.script, brief: job.brief, files: job.files, revision: job.revision, revision_notes: job.revision_notes, previous_output: job.revision > 0 && Boolean(job.output_key) } });
  }

  if (parts[1] === 'jobs' && parts[2]) {
    const job = await getJob(env, parts[2]);
    if (!job) return fail(404, 'Job not found.');
    const sub = parts[3];
    if (sub === 'raw' && method === 'GET') return await streamObject(env, objectKey(job, 'raw', Number(parts[4])), job.files[Number(parts[4])]?.name);
    if (sub === 'previous-output' && method === 'GET') return await streamObject(env, job.output_key, 'previous.mp4');
    if (sub === 'output-upload' && job.status === 'editing') return await handleUpload(request, env, job, 'output', 0, parts[5]);
    if (sub === 'complete' && method === 'POST' && job.status === 'editing') {
      const { cost_usd = null } = await request.json();
      const key = objectKey(job, 'output');
      if (!(await env.EDIT_MEDIA.head(key))) return fail(409, 'Upload the edited reel first.');
      await env.EDIT_DB.prepare("UPDATE jobs SET status = 'ready', output_key = ?, cost_usd = COALESCE(cost_usd, 0) + ?, error = NULL, updated_at = ? WHERE id = ?")
        .bind(key, Number(cost_usd) || 0, now(), job.id).run();
      return json({ ok: true });
    }
    if (sub === 'fail' && method === 'POST' && job.status === 'editing') {
      const { error = 'Editing failed.', cost_usd = null } = await request.json();
      // A failed revision returns to the last good edit; a failed first edit is refunded.
      if (job.revision > 0 && job.output_key) {
        await env.EDIT_DB.prepare("UPDATE jobs SET status = 'ready', error = ?, cost_usd = COALESCE(cost_usd, 0) + ?, updated_at = ? WHERE id = ?").bind(String(error).slice(0, 500), Number(cost_usd) || 0, now(), job.id).run();
        if (job.revision > FREE_REVISIONS) await credit(env, job.account_key, job.id, CREDIT_MENU.revision, 'refund-failed-revision');
      } else {
        await env.EDIT_DB.prepare("UPDATE jobs SET status = 'failed', error = ?, cost_usd = COALESCE(cost_usd, 0) + ?, updated_at = ? WHERE id = ?").bind(String(error).slice(0, 500), Number(cost_usd) || 0, now(), job.id).run();
        await credit(env, job.account_key, job.id, job.credits_held, 'refund-failed');
      }
      return json({ ok: true });
    }
    return fail(409, `Not allowed while the job is ${job.status}.`);
  }
  return fail(404, 'Unknown worker endpoint.');
}
