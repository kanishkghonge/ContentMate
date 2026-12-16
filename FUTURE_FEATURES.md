# Content Mate: future features (notes only, nothing built yet)

Written 2026-12-17 for future reference. Nothing here is built. The aim: give every Content Mate user what
ContentMate Studio (the private Claude-powered version) already does, plus three new tools, as a **paid tier**.

## Tiers (rough idea)

| Tier | What it is |
|---|---|
| Lite (free) | Today's Lite: ideas, copy-paste prompts, posting days. |
| Pro (free / unlocked) | Today's Pro: dashboard, IdeaMate, review deck, schedule, notes, library, backups. |
| **Studio (paid)** | Everything below: AI that writes and edits inside the app, learns the user's taste and voices, edits videos, makes b-roll reels. |

Paid because every feature below runs on an AI model (and video ones on render time). Price it on usage:
a monthly plan with a script and minutes allowance, top-ups after that. Decide before building.

---

## 1. Studio features to bring into Content Mate (paid)

Everything ContentMate Studio has that the public app does not:

- **AI writes the scripts inside the app.** "Write the scripts" button on a new idea and in the import window,
  instead of copying a prompt into another AI and pasting JSON back. As many scripts as the idea supports.
- **Chat side panel on every script.** Ask for changes ("make the opening flatter", "cut 15 seconds",
  "add the ₹ maths step by step"), get a new version, accept it or turn it down. Quick-reply chips.
- **Taste memory.** The app learns from every rejection (with an optional "why not?"), every edit before accepting
  and every chat. It keeps a short list of rules the user can read, add to and delete, and every new script follows them.
- **Voices.** Each script is written in a named voice (e.g. "Paradox from my seat", "Let's say ₹ maths",
  "The patient's own line"), with what it is, what it fits, an example, and its track record with this user
  (kept as written / kept after edits / rejected / redone).
- **Voices to try.** In the new-idea form: tick the voices to try, tap **?** to read what each one is with an example.
  The AI writes one in each ticked voice and may try others. Voices the app thinks the user could drop are marked.
- **Redo in another voice.** One tap on a review card rewrites the script in a different voice as a new card, with an optional note.
- **Versions view.** The AI's first draft next to the accepted script (deleted words struck through, the user's words
  highlighted), plus every rewrite suggested in chat and what happened to it.
- **Knowledge the AI can look things up in.** The user's own notes, approved scripts, rules, CTAs and products,
  performance report and transcripts, so scripts sound like them and point to their offers.
- **Idea imports.** Bring in ideas from the user's notes app (e.g. Obsidian tags) once each, so deleted ones never come back.
- **Account sync and live sync.** Saved to the user's account instead of one browser: open on phone and laptop, and
  every open device redraws when another one saves. Replaces WebDAV for paid users.
- **Dark mode** (auto, light, dark), and an installed desktop app with its own icon.
- **Daily shoot list.** Each morning, send today's scripts to the user on Telegram / WhatsApp / email.
- **EditMate** (see section 4).

## 2. Voice capture from other creators (new)

Let the user teach Content Mate a voice they like by showing it another creator's reel.

- **Add a voice from a reel:** paste a reel link or upload the video (or paste its transcript).
  The app transcribes it and works out the *voice*: how it opens, the structure, sentence rhythm, how it turns,
  how it ends, where the humour or Hinglish sits.
- It saves that as a new voice card in the user's own list: name, what it is, what it fits, a short example
  **written fresh in the user's topic**, and "learned from: @creator, link".
- From then on the voice shows in "Voices to try" and "Redo in another voice", and gets a track record like any other.
- **Guardrails:** learn structure and delivery, never copy the creator's words, lines or jokes into scripts.
  Keep the source link on the card. Medical claims still follow the user's evidence rules.
- Later: a gallery of voices other users chose to share.

## 3. B-roll reel maker (new)

Make reels that need no face on camera: text, motion graphics and b-roll, from a script or an idea.

- Pick a script (or type a line) → choose a look → the app makes a 9:16 reel: kinetic text timed to the words,
  b-roll from the user's own library or stock, simple motion graphics for ₹ maths, lists and steps, sound effects.
- **B-roll library:** the user uploads their clinic clips once; the app cuts and tags them so it can pick fitting shots.
- Captions, brand colours and fonts from the user's profile. No music (added in Instagram), or optional.
- Output straight into the post task with "Share to Instagram", like the edit service.
- Several looks to choose from, and new looks learned from reference reels (same idea as section 4).

## 4. EditMate: edit styles learned from reference videos (new for the app)

Content Mate already has an edit service (raw footage → edited reel). EditMate adds styles the user picks and teaches.

- **Send a video to edit:** raw footage + which script was filmed (or a description) + edit styles ticked + notes.
  Status and the finished reel come back into the app.
- **House styles as cards:** pace (clean, punchy, calm), how graphics sit (card in front, half screen, behind the
  speaker), gags and structure. Tick a few per video.
- **Learn a style from a reference video, just like voices:** "Add a reel you like" → upload or paste the link →
  the app studies the cuts, pacing, zooms, captions, graphics and sound, and saves it as a **new style card with
  written instructions** (what to do, when, how often), named by the user and linked to the source.
- Saved styles appear next to the house styles and get a record of which edits the user kept.
- The user's fixed rules (face always visible, caption style, no music...) sit on top of every style.
- Request changes on a finished edit with a note, and the style instructions update when a change is a preference.

---

## Open questions

- Pricing and allowances; free trial size.
- Which AI provider and how the app talks to it securely (server side, not keys in the browser).
- Storage and privacy for uploaded video (patients may appear): consent reminder before upload, auto-delete raw files.
- Instagram link downloading may break platform terms: start with uploads and pasted transcripts.
