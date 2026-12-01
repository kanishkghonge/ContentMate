import { db } from './db.js';

const KEY = 'contentmate.webdav.settings';
const DEFAULT_FILE = 'contentmate-backup.json';

export function getWebDavSettings() {
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(KEY) || '{}') || {}; } catch (_) { saved = {}; }
  // Older saves used `filename`; `remoteFile` is the single source of truth now.
  return { ...saved, remoteFile: saved.remoteFile || saved.filename || DEFAULT_FILE };
}

export function saveWebDavSettings(value) {
  const next = { ...getWebDavSettings(), ...value };
  next.remoteFile = String(value.remoteFile || value.filename || next.remoteFile || DEFAULT_FILE).trim() || DEFAULT_FILE;
  delete next.filename;
  localStorage.setItem(KEY, JSON.stringify(next));
  window.dispatchEvent(new CustomEvent('contentmate-webdav-status-change'));
  return next;
}

function directoryUrl(s) {
  const base = String(s.url || '').trim().replace(/\/+$/, '');
  if (!base) throw new Error('Enter the WebDAV URL.');
  return base;
}

function fileUrl(s) {
  const file = String(s.remoteFile || s.filename || DEFAULT_FILE).trim().replace(/^\/+/, '');
  return `${directoryUrl(s)}/${file.split('/').map(encodeURIComponent).join('/')}`;
}

/** Basic auth header, UTF-8 safe (plain btoa throws on non-ASCII passwords). */
function authHeader(s) {
  const bytes = new TextEncoder().encode(`${s.username}:${s.password}`);
  let bin = '';
  bytes.forEach((b) => { bin += String.fromCharCode(b); });
  return `Basic ${btoa(bin)}`;
}

function describeFailure(method, status, detail = '') {
  const hint = status === 401 ? 'Check the username and app password.'
    : status === 403 ? 'The server refused access. Check write permissions for this folder.'
    : status === 404 ? (method === 'GET' ? 'No backup file found yet. Push first.' : 'Folder not found. Check the WebDAV URL; the folder must already exist.')
    : status === 409 ? 'The folder in the WebDAV URL does not exist yet. Create it first.'
    : detail;
  return `WebDAV ${method} failed (${status}).${hint ? ` ${hint}` : ''}`;
}

/**
 * Same approach as LeadMate: call the WebDAV server directly from the browser.
 * That works for any server that allows browser (CORS) access. Only if the
 * browser blocks the direct call do we fall back to the same-origin
 * /api/webdav relay (server.py locally), when one exists on this host.
 */
async function request(s, method, body, target = fileUrl(s)) {
  if (!s.username || !s.password) throw new Error('Enter the WebDAV username and app password.');

  const headers = { Authorization: authHeader(s) };
  if (method === 'PROPFIND') headers.Depth = '0';
  if (body) headers['Content-Type'] = 'application/json; charset=utf-8';

  try {
    const response = await fetch(target, { method, headers, body: body || undefined, cache: 'no-store' });
    if (!response.ok) throw new Error(describeFailure(method, response.status));
    return response;
  } catch (error) {
    if (!(error instanceof TypeError)) throw error; // a real HTTP error from the server
  }

  // Direct call was blocked (CORS / network). Try the relay if this page is served over HTTP(S).
  const canRelay = typeof location !== 'undefined' && /^https?:$/.test(location.protocol);
  if (canRelay) {
    let relay;
    try {
      relay = await fetch('/api/webdav', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: target, username: s.username, password: s.password, method, body }),
        cache: 'no-store'
      });
    } catch (_) { relay = null; }
    if (relay && relay.ok) return relay;
    if (relay && ![404, 405, 501].includes(relay.status)) {
      const detail = (await relay.text().catch(() => '')).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160);
      throw new Error(describeFailure(method, relay.status, detail));
    }
  }
  throw new Error('Could not reach the WebDAV server from this browser: it blocks direct browser access (CORS). Use the same WebDAV URL that works in LeadMate, or run ContentMate locally with server.py.');
}

export async function pushDatabase(s, backup) { await request(s, 'PUT', JSON.stringify(backup, null, 2)); }

export async function pullDatabase(s) {
  const data = await (await request(s, 'GET')).json().catch(() => null);
  if (!data || !data.version) throw new Error('The remote file is not a valid Content Mate backup.');
  return data;
}

export async function testWebDav(s) { await request(s, 'PROPFIND', null, directoryUrl(s)); }

function isEmptyWorkspace(backup) {
  return !['notes', 'insights', 'scripts', 'scheduledReels', 'ideaMateIdeas'].some((k) => Array.isArray(backup?.[k]) && backup[k].length > 0);
}

function markSynced(action) {
  const s = getWebDavSettings();
  localStorage.setItem(KEY, JSON.stringify({ ...s, lastSync: new Date().toISOString(), lastSyncAction: action }));
  window.dispatchEvent(new CustomEvent('contentmate-webdav-synced'));
}

// Public facade used by the app shell and Settings. WebDAV is optional: all
// callers only touch this facade when sync is explicitly configured.
export const WebDAVClient = {
  getConfig() { return getWebDavSettings(); },
  isConfigured() { const s = getWebDavSettings(); return Boolean(s.url && s.username && s.password); },
  saveConfig(value) { return saveWebDavSettings(value); },
  clearConfig() { localStorage.removeItem(KEY); window.dispatchEvent(new CustomEvent('contentmate-webdav-status-change')); },
  async testConnection(config = getWebDavSettings()) { await testWebDav(config); return { message: 'Successfully connected to WebDAV server.' }; },
  async pushToCloud() { await pushDatabase(getWebDavSettings(), await db.exportFullDatabase()); markSynced('push'); return { message: 'Workspace uploaded successfully.' }; },
  async pullFromCloud() {
    const backup = await pullDatabase(getWebDavSettings());
    await db.resetAllData();
    await db.importFullDatabase(backup);
    markSynced('pull');
    return { found: true, message: 'Workspace downloaded successfully.' };
  },
  async syncNow() {
    const local = await db.exportFullDatabase();
    // An empty workspace (new device, fresh browser) must never overwrite a real cloud backup.
    if (isEmptyWorkspace(local)) return { action: 'skipped', message: 'Nothing to upload yet. Use Pull from Cloud to restore your workspace on this device.' };
    await pushDatabase(getWebDavSettings(), local);
    markSynced('push');
    return { action: 'pushed', message: 'Workspace synced successfully.' };
  },
  scheduleAutoPush() {
    const config = getWebDavSettings();
    if (config.autoSync && this.isConfigured()) this.syncNow().catch((error) => console.warn('[WebDAV auto-sync]', error.message));
  }
};
