/**
 * Content Mate — Edit Service
 *
 * Raw footage → edited reel → post task → Share to Instagram.
 *
 * Two modes (Settings → Edit service, developer-gated for now):
 *  - mock: no server. The "editor" waits a configurable delay and returns the
 *          first uploaded clip unchanged, for testing the doctor-facing flow.
 *  - live: clips upload to the edit API (functions/api/edit), the editing worker
 *          (edit-worker/worker.mjs) edits them with Claude, and the app polls
 *          until the reel is ready, then downloads it for sharing.
 *
 * Storage: video files live in their own IndexedDB database so they never
 * enter JSON backups or WebDAV sync. Reels only carry `edit_job` metadata.
 */

import { db } from './db.js';
import { uuidv4, formatDateForInput } from './utils.js';

const MEDIA_DB_NAME = 'ContentMate_EditMedia';
const MEDIA_STORE = 'files';
const MOCK_DELAY_KEY = 'contentmate_edit_mock_delay_seconds';
const DEFAULT_MOCK_DELAY_SECONDS = 15;
const SERVICE_CONFIG_KEY = 'contentmate_edit_service';
const POLL_INTERVAL_MS = 30000;
const UPLOAD_PART_BYTES = 20 * 1024 * 1024;

// Fixed credit menu (1 credit = ₹100). Must match functions/api/edit/[[path]].js.
export const CREDIT_MENU = { length: { short: 5, standard: 7, long: 10 }, extras: { broll: 1 }, revision: 1 };
export const FREE_REVISIONS = 1;
export function creditsFor(brief = {}) {
  const base = CREDIT_MENU.length[brief.length] ?? CREDIT_MENU.length.standard;
  return base + (brief.extras || []).reduce((sum, x) => sum + (CREDIT_MENU.extras[x] || 0), 0);
}

export const EDIT_STYLE_OPTIONS = {
  length: [
    ['short', 'Up to 30 seconds'],
    ['standard', 'Up to 60 seconds'],
    ['long', 'Up to 90 seconds']
  ],
  pace: [
    ['punchy', 'Punchy — tight cuts, zooms on key lines'],
    ['calm', 'Calm — fewer cuts, lets you breathe'],
    ['story', 'Storytelling — slower open, builds to the point']
  ],
  captions: [
    ['karaoke', 'Word-by-word highlighted captions'],
    ['lines', 'Simple line captions'],
    ['none', 'No captions']
  ],
  music: [
    ['subtle', 'Subtle background music'],
    ['upbeat', 'Upbeat music'],
    ['none', 'No music']
  ],
  extras: [
    ['broll', 'B-roll / images on medical terms'],
    ['sfx', 'Sound effects on cuts'],
    ['hook_title', 'Big hook title in first 2 seconds'],
    ['clinic_logo', 'Clinic logo / name at the end']
  ]
};

export const DEFAULT_EDIT_BRIEF = {
  length: 'standard',
  pace: 'punchy',
  captions: 'karaoke',
  music: 'subtle',
  extras: ['hook_title'],
  notes: ''
};

/* ---------- Feature gating ---------- */

export function isEditServiceEnabled(profile) {
  // The service hooks into "Mark Filmed", so it needs the filming workflow.
  return profile?.enableEditService === true && profile?.enableFilmingWorkflow === true;
}

export function getMockDelaySeconds() {
  const value = Number(localStorage.getItem(MOCK_DELAY_KEY));
  return Number.isFinite(value) && value >= 0 && localStorage.getItem(MOCK_DELAY_KEY) !== null ? value : DEFAULT_MOCK_DELAY_SECONDS;
}

export function setMockDelaySeconds(seconds) {
  localStorage.setItem(MOCK_DELAY_KEY, String(seconds));
}

/* ---------- Live service config ---------- */

export function getServiceConfig() {
  try {
    const saved = JSON.parse(localStorage.getItem(SERVICE_CONFIG_KEY) || '{}');
    return { mode: saved.mode === 'live' ? 'live' : 'mock', key: saved.key || '', apiBase: saved.apiBase || '/api/edit' };
  } catch {
    return { mode: 'mock', key: '', apiBase: '/api/edit' };
  }
}

export function setServiceConfig(changes) {
  localStorage.setItem(SERVICE_CONFIG_KEY, JSON.stringify({ ...getServiceConfig(), ...changes }));
}

export function isLiveMode() {
  const config = getServiceConfig();
  return config.mode === 'live' && Boolean(config.key);
}

async function apiFetch(pathname, { method = 'GET', body, raw } = {}) {
  const { key, apiBase } = getServiceConfig();
  const response = await fetch(`${apiBase.replace(/\/$/, '')}${pathname}`, {
    method,
    headers: { 'X-Edit-Key': key, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
    body: raw ?? (body !== undefined ? JSON.stringify(body) : undefined)
  });
  if (!response.ok) {
    let message = `Edit service error (${response.status}).`;
    try { message = (await response.json()).error || message; } catch { /* not JSON */ }
    const error = new Error(message);
    error.status = response.status;
    throw error;
  }
  return response;
}

/** { name, credits } for the configured key. Throws if the key is wrong or the server is down. */
export async function getAccountInfo() {
  return (await apiFetch('/account')).json();
}

/* ---------- Media storage (separate IndexedDB) ---------- */

let mediaDbPromise = null;

function openMediaDb() {
  if (!mediaDbPromise) {
    mediaDbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(MEDIA_DB_NAME, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(MEDIA_STORE)) req.result.createObjectStore(MEDIA_STORE);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => { mediaDbPromise = null; reject(req.error); };
    });
  }
  return mediaDbPromise;
}

async function mediaTx(mode, fn) {
  const database = await openMediaDb();
  return new Promise((resolve, reject) => {
    const tx = database.transaction(MEDIA_STORE, mode);
    let result;
    const req = fn(tx.objectStore(MEDIA_STORE));
    if (req) req.onsuccess = () => { result = req.result; };
    tx.oncomplete = () => resolve(result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('Video storage was interrupted (the device may be out of space).'));
  });
}

async function putMedia(key, file) {
  // Store as a Blob plus its name/type so it can be rebuilt as a File for sharing.
  return mediaTx('readwrite', (store) => store.put({ blob: file, name: file.name || `${key}.mp4`, type: file.type || 'video/mp4' }, key));
}

export async function getMediaFile(key) {
  if (!key) return null;
  const record = await mediaTx('readonly', (store) => store.get(key));
  if (!record) return null;
  return new File([record.blob], record.name, { type: record.type });
}

async function deleteMedia(key) {
  return mediaTx('readwrite', (store) => store.delete(key));
}

export async function clearAllEditMedia() {
  return mediaTx('readwrite', (store) => store.clear());
}

/* ---------- Jobs ---------- */

function notifyEditUpdate(reel) {
  window.dispatchEvent(new CustomEvent('contentmate-edit-updated', { detail: { reelId: reel.id, status: reel.edit_job?.status } }));
}

/**
 * Save the raw clips and brief on the reel and start the (mock) edit.
 * Returns the updated reel.
 */
export async function submitEditJob(reelId, files, brief, onProgress = () => {}) {
  const reel = await db.getScheduledReel(reelId);
  if (!reel) throw new Error('This reel no longer exists.');
  if (!files.length) throw new Error('Add at least one raw clip.');
  if (isLiveMode()) return submitLiveJob(reel, files, brief, onProgress);

  // Replace any earlier job for this reel.
  if (reel.edit_job) await discardEditJob(reel, { save: false });

  const jobId = `edit-${uuidv4()}`;
  const rawKeys = [];
  for (let index = 0; index < files.length; index++) {
    const key = `${jobId}-raw-${index}`;
    await putMedia(key, files[index]);
    rawKeys.push(key);
  }

  const delay = getMockDelaySeconds();
  const now = Date.now();
  reel.edit_job = {
    id: jobId,
    mode: 'mock',
    status: 'editing', // editing → ready
    brief,
    raw_media_keys: rawKeys,
    raw_file_names: files.map((f) => f.name),
    raw_total_bytes: files.reduce((sum, f) => sum + (f.size || 0), 0),
    output_media_key: null,
    submitted_at: new Date(now).toISOString(),
    ready_at: new Date(now + delay * 1000).toISOString(),
    completed_at: null,
    shared_at: null
  };
  reel.updated_at = new Date().toISOString();
  await db.saveScheduledReel(reel);
  scheduleMockCompletion(reel);
  notifyEditUpdate(reel);
  return reel;
}

/* ---------- Live jobs ---------- */

async function uploadFileInParts(jobId, index, file, onBytes) {
  const base = `/jobs/${jobId}/upload/${index}`;
  const { uploadId } = await (await apiFetch(`${base}/start`, { method: 'POST' })).json();
  const parts = [];
  for (let offset = 0, n = 1; offset < file.size; offset += UPLOAD_PART_BYTES, n++) {
    const chunk = file.slice(offset, Math.min(offset + UPLOAD_PART_BYTES, file.size));
    let attempt = 0;
    for (;;) {
      try {
        parts.push(await (await apiFetch(`${base}/part?uploadId=${encodeURIComponent(uploadId)}&part=${n}`, { method: 'PUT', raw: chunk })).json());
        break;
      } catch (error) {
        if (++attempt >= 3 || (error.status && error.status < 500)) throw error;
        await new Promise((r) => setTimeout(r, 2000 * attempt));
      }
    }
    onBytes(chunk.size);
  }
  await apiFetch(`${base}/complete`, { method: 'POST', body: { uploadId, parts } });
}

async function submitLiveJob(reel, files, brief, onProgress) {
  const profile = await db.getProfile();
  const script = [reel.hook, reel.script, reel.cta].filter(Boolean).join('\n\n');
  const created = await (await apiFetch('/jobs', {
    method: 'POST',
    body: {
      reelId: reel.id,
      title: reel.title || 'Untitled reel',
      script,
      brief: { ...brief, language: profile.language || '' },
      consent: true, // the upload form will not submit without the consent tick
      files: files.map((f) => ({ name: f.name, type: f.type, size: f.size }))
    }
  })).json();

  const totalBytes = files.reduce((sum, f) => sum + f.size, 0) || 1;
  let sentBytes = 0;
  onProgress(0);
  for (let index = 0; index < files.length; index++) {
    await uploadFileInParts(created.id, index, files[index], (bytes) => { sentBytes += bytes; onProgress(sentBytes / totalBytes); });
  }
  await apiFetch(`/jobs/${created.id}/submit`, { method: 'POST' });

  if (reel.edit_job) await discardEditJob(reel, { save: false });
  reel.edit_job = {
    id: `edit-${uuidv4()}`,
    mode: 'live',
    remote_id: created.id,
    status: 'editing',
    brief,
    credits_used: created.credits_used,
    revision: 0,
    raw_media_keys: [],
    raw_file_names: files.map((f) => f.name),
    raw_total_bytes: totalBytes,
    output_media_key: null,
    submitted_at: new Date().toISOString(),
    ready_at: null,
    completed_at: null,
    shared_at: null,
    error: null
  };
  reel.updated_at = new Date().toISOString();
  await db.saveScheduledReel(reel);
  scheduleLivePoll(reel.id, 5000);
  notifyEditUpdate(reel);
  return reel;
}

/** Check one live job; download the edited reel when it is ready. */
async function pollLiveJob(reelId) {
  const reel = await db.getScheduledReel(reelId);
  const job = reel?.edit_job;
  if (!job || job.mode !== 'live' || job.status !== 'editing') return;
  let remote;
  try {
    remote = await (await apiFetch(`/jobs/${job.remote_id}`)).json();
  } catch (error) {
    console.warn('Edit status check failed', error);
    scheduleLivePoll(reelId);
    return;
  }

  if (remote.status === 'ready' && remote.revision === job.revision && remote.error) {
    // A revision failed; the server kept the previous edit.
    job.status = 'ready';
    job.error = `Your change request could not be applied: ${remote.error}`;
  } else if (remote.status === 'ready' && remote.revision === job.revision) {
    const blob = await (await apiFetch(`/jobs/${job.remote_id}/output`)).blob();
    const key = `${job.id}-out-rev${remote.revision}`;
    await putMedia(key, new File([blob], `${(reel.title || 'reel').replace(/[^\w\-]+/g, '_').slice(0, 60)}.mp4`, { type: 'video/mp4' }));
    if (job.output_media_key && job.output_media_key !== key) await deleteMedia(job.output_media_key).catch(() => {});
    job.output_media_key = key;
    job.status = 'ready';
    job.error = null;
    job.completed_at = new Date().toISOString();
  } else if (remote.status === 'failed' || remote.status === 'cancelled') {
    job.status = 'failed';
    job.error = remote.error || 'The edit could not be completed. Your credits were refunded.';
  } else {
    scheduleLivePoll(reelId);
    return;
  }
  reel.updated_at = new Date().toISOString();
  await db.saveScheduledReel(reel);
  notifyEditUpdate(reel);
}

const pollTimers = new Map();
function scheduleLivePoll(reelId, delay = POLL_INTERVAL_MS) {
  clearTimeout(pollTimers.get(reelId));
  pollTimers.set(reelId, setTimeout(() => {
    pollTimers.delete(reelId);
    pollLiveJob(reelId).catch((error) => { console.warn('Edit poll failed', error); scheduleLivePoll(reelId); });
  }, delay));
}

/** Ask for changes to a finished live edit. The first revision is free. */
export async function requestRevision(reelId, notes) {
  const reel = await db.getScheduledReel(reelId);
  const job = reel?.edit_job;
  if (!job || job.mode !== 'live' || job.status !== 'ready') throw new Error('This reel has no finished edit to change.');
  const result = await (await apiFetch(`/jobs/${job.remote_id}/revise`, { method: 'POST', body: { notes } })).json();
  job.revision = (job.revision || 0) + 1;
  job.status = 'editing';
  job.error = null;
  job.revision_notes = notes;
  job.credits_used = (job.credits_used || 0) + (result.credits_used || 0);
  reel.updated_at = new Date().toISOString();
  await db.saveScheduledReel(reel);
  scheduleLivePoll(reel.id, 5000);
  notifyEditUpdate(reel);
  return result;
}

/** MOCK editor: the "edited" video is the first raw clip, untouched. */
async function completeMockJob(reelId, jobId) {
  const reel = await db.getScheduledReel(reelId);
  if (!reel?.edit_job || reel.edit_job.id !== jobId || reel.edit_job.status !== 'editing') return null;
  reel.edit_job.output_media_key = reel.edit_job.raw_media_keys[0];
  reel.edit_job.status = 'ready';
  reel.edit_job.completed_at = new Date().toISOString();
  reel.updated_at = new Date().toISOString();
  await db.saveScheduledReel(reel);
  notifyEditUpdate(reel);
  return reel;
}

const pendingTimers = new Map();

function scheduleMockCompletion(reel) {
  const job = reel.edit_job;
  if (!job || job.status !== 'editing') return;
  clearTimeout(pendingTimers.get(job.id));
  const wait = Math.max(0, new Date(job.ready_at).getTime() - Date.now());
  pendingTimers.set(job.id, setTimeout(() => {
    pendingTimers.delete(job.id);
    completeMockJob(reel.id, job.id).catch((error) => console.error('Mock edit failed', error));
  }, wait));
}

/** Call on app start: finish overdue mock jobs and re-arm timers for the rest. */
export async function resumeEditJobs() {
  const reels = await db.getScheduledReels();
  for (const reel of reels) {
    if (reel.edit_job?.status !== 'editing') continue;
    if (reel.edit_job.mode === 'live') scheduleLivePoll(reel.id, 1000);
    else scheduleMockCompletion(reel);
  }
}

/** Dev tool: finish every in-progress edit right now. */
export async function finishAllEditsNow() {
  const reels = (await db.getScheduledReels()).filter((r) => r.edit_job?.status === 'editing' && r.edit_job.mode !== 'live');
  for (const reel of reels) {
    clearTimeout(pendingTimers.get(reel.edit_job.id));
    pendingTimers.delete(reel.edit_job.id);
    await completeMockJob(reel.id, reel.edit_job.id);
  }
  return reels.length;
}

export async function discardEditJob(reel, { save = true } = {}) {
  const job = reel.edit_job;
  if (!job) return;
  clearTimeout(pendingTimers.get(job.id));
  pendingTimers.delete(job.id);
  clearTimeout(pollTimers.get(reel.id));
  pollTimers.delete(reel.id);
  if (job.mode === 'live' && job.status === 'editing') {
    // Only refunded while still queued; once editing has started the server refuses.
    await apiFetch(`/jobs/${job.remote_id}/cancel`, { method: 'POST' }).catch(() => {});
  }
  const keys = new Set([...(job.raw_media_keys || []), job.output_media_key].filter(Boolean));
  for (const key of keys) await deleteMedia(key).catch(() => {});
  delete reel.edit_job;
  if (save) {
    reel.updated_at = new Date().toISOString();
    await db.saveScheduledReel(reel);
    notifyEditUpdate(reel);
  }
}

/** Dev tool: remove every edit job and stored video. */
export async function clearAllEditJobs() {
  const reels = (await db.getScheduledReels()).filter((r) => r.edit_job);
  for (const reel of reels) await discardEditJob(reel);
  await clearAllEditMedia().catch(() => {});
  return reels.length;
}

export async function getEditJobsSummary() {
  const reels = (await db.getScheduledReels()).filter((r) => r.edit_job && r.status !== 'archived');
  return {
    editing: reels.filter((r) => r.edit_job.status === 'editing'),
    ready: reels.filter((r) => r.edit_job.status === 'ready' && r.status !== 'posted'),
    failed: reels.filter((r) => r.edit_job.status === 'failed' && r.status !== 'posted'),
    posted: reels.filter((r) => r.edit_job.status === 'ready' && r.status === 'posted')
  };
}

/* ---------- Posting ---------- */

export function buildCaption(reel) {
  return [reel.hook, reel.cta].filter(Boolean).join('\n\n').trim();
}

function canShareFile(file) {
  try {
    return Boolean(navigator.canShare && navigator.share && navigator.canShare({ files: [file] }));
  } catch {
    return false;
  }
}

/**
 * Hand the edited video to Instagram.
 * - Phones (Web Share API with files): opens the share sheet → pick Instagram → Reels.
 * - Desktop / unsupported: downloads the video, copies the caption, opens instagram.com.
 * The caption is copied first in both cases because Instagram ignores shared text.
 * Returns 'shared' | 'cancelled' | 'fallback'.
 */
export async function shareToInstagram(reel, preloadedFile = null, captionOverride = null) {
  // Pass a preloaded file from the click handler: Safari drops the user
  // gesture (and blocks the share sheet) if we await IndexedDB first.
  const file = preloadedFile || await getMediaFile(reel.edit_job?.output_media_key);
  if (!file) throw new Error('The edited video is not stored on this device. Open it on the device it was uploaded from.');

  const caption = captionOverride ?? buildCaption(reel);
  if (caption) {
    // Not awaited, so the share sheet opens inside the same tap.
    navigator.clipboard?.writeText(caption).catch(() => {});
  }

  if (canShareFile(file)) {
    try {
      await navigator.share({ files: [file], title: reel.title || 'Reel', text: caption });
      return 'shared';
    } catch (error) {
      if (error?.name === 'AbortError') return 'cancelled';
      throw error;
    }
  }

  downloadFile(file);
  window.open('https://www.instagram.com/', '_blank', 'noopener');
  return 'fallback';
}

export function downloadFile(file) {
  const url = URL.createObjectURL(file);
  const link = document.createElement('a');
  link.href = url;
  link.download = file.name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

export async function markEditedReelShared(reelId) {
  const reel = await db.getScheduledReel(reelId);
  if (!reel?.edit_job) return null;
  reel.edit_job.shared_at = new Date().toISOString();
  reel.status = 'posted';
  reel.posted_date = formatDateForInput(new Date());
  reel.updated_at = new Date().toISOString();
  await db.saveScheduledReel(reel);
  notifyEditUpdate(reel);
  return reel;
}

/* ---------- Dev test helpers ---------- */

/**
 * Record a short 9:16 test clip in the browser (canvas + MediaRecorder) so the
 * flow can be tested without real footage. Returns a File.
 */
export async function generateTestClip(label = 'Raw footage test', seconds = 4) {
  if (typeof MediaRecorder === 'undefined') throw new Error('This browser cannot record a test clip. Upload any short video instead.');
  const canvas = document.createElement('canvas');
  canvas.width = 540;
  canvas.height = 960;
  const ctx = canvas.getContext('2d');
  const stream = canvas.captureStream(30);
  const mimeType = ['video/mp4;codecs=avc1', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm'].find((t) => MediaRecorder.isTypeSupported(t)) || '';
  const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
  const chunks = [];
  recorder.ondataavailable = (event) => { if (event.data.size) chunks.push(event.data); };

  const start = performance.now();
  let frame;
  const draw = () => {
    const t = (performance.now() - start) / 1000;
    ctx.fillStyle = `hsl(${(t * 60) % 360}, 55%, 42%)`;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = '#fff';
    ctx.textAlign = 'center';
    ctx.font = 'bold 44px system-ui, sans-serif';
    ctx.fillText('Content Mate', 270, 380);
    ctx.font = '30px system-ui, sans-serif';
    ctx.fillText(label.slice(0, 30), 270, 440);
    ctx.font = 'bold 120px system-ui, sans-serif';
    ctx.fillText(`${Math.max(0, seconds - t).toFixed(1)}`, 270, 620);
    frame = requestAnimationFrame(draw);
  };
  draw();

  const done = new Promise((resolve) => { recorder.onstop = resolve; });
  recorder.start(250);
  await new Promise((resolve) => setTimeout(resolve, seconds * 1000));
  recorder.stop();
  await done;
  cancelAnimationFrame(frame);
  stream.getTracks().forEach((track) => track.stop());

  const type = recorder.mimeType || mimeType || 'video/webm';
  const ext = type.includes('mp4') ? 'mp4' : 'webm';
  return new File(chunks, `test-raw-footage-${Date.now()}.${ext}`, { type: type.split(';')[0] });
}
