#!/usr/bin/env node
/**
 * Content Mate MCP server — lets Claude use Content Mate as a tool.
 *
 * Content Mate keeps its data in the browser (IndexedDB), so this server does
 * not touch any data itself. It runs a tiny bridge on 127.0.0.1:8766; an open
 * Content Mate tab with the Claude link switched on long-polls that bridge,
 * runs each tool call against its own workspace and posts the result back.
 *
 *   Claude ──stdio/MCP──▶ this server ──localhost bridge──▶ open Content Mate tab
 *
 * Several Claude sessions may start this server at once. The first one owns
 * the port; the others relay their calls through it (POST /agent/call).
 * No dependencies: plain Node 18+.
 */
import http from 'node:http';
import { randomUUID } from 'node:crypto';

const PORT = Number(process.env.CONTENTMATE_BRIDGE_PORT || 8766);
const HOST = '127.0.0.1';
const CALL_TIMEOUT_MS = 60_000;
const POLL_HOLD_MS = 25_000;
const TAB_STALE_MS = 40_000;

// Only Content Mate itself may act as the tab side of the bridge.
const ALLOWED_ORIGINS = new Set([
  'https://contentmate.medcortico.com',
  'http://127.0.0.1:8765',
  'http://localhost:8765'
]);
for (const extra of (process.env.CONTENTMATE_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean)) {
  ALLOWED_ORIGINS.add(extra);
}

const log = (...args) => process.stderr.write(`[contentmate-mcp] ${args.join(' ')}\n`);

// ---------------------------------------------------------------- tools

const scriptItemSchema = {
  type: 'object',
  properties: {
    format: { type: 'string', description: 'Video format chosen for this angle, e.g. Patient Story, Myth vs Reality, Talking Head.' },
    angle: { type: 'string', description: 'The distinct framing this script uses.' },
    title: { type: 'string' },
    hook: { type: 'string', description: 'The first spoken line.' },
    script: { type: 'string', description: 'Full spoken script. Optional [Visual Cue] / [On-Screen Text] directions.' },
    cta: { type: 'string', description: 'Closing call to action. Use the idea\'s CTA.' },
    estimated_duration: { type: 'string', description: 'e.g. 45s. Use the idea\'s reel length.' },
    confidence: { type: 'number', description: '0-10 self-rating.' }
  },
  required: ['title', 'hook', 'script']
};

const TOOLS = [
  {
    name: 'contentmate_status',
    description: 'Check whether a Content Mate tab is connected, and get a summary of the workspace (doctor, idea and script counts). Call this first.',
    inputSchema: { type: 'object', properties: {} }
  },
  {
    name: 'contentmate_get_profile',
    description: 'Get the doctor profile: name, specialty, audience, language, tone, reel length, CTA preference and custom writing instructions. This is the voice every script must be written in.',
    inputSchema: { type: 'object', properties: {} }
  },
  {
    name: 'contentmate_update_profile',
    description: 'Update the doctor profile. Only the fields you pass change. writing_instructions replaces the editable writing-direction part of the script brief (the JSON contract stays fixed).',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string' }, specialty: { type: 'string' },
        audience: { type: 'string', description: 'Patients, Doctors or Both.' },
        language: { type: 'string', description: 'English, Hinglish, Hindi, Marathi, Telugu, Kannada or Punjabi.' },
        tone: { type: 'string', description: 'Conversational & empathetic, Authoritative & evidence-based or Friendly & approachable.' },
        reel_length: { type: 'string', description: 'e.g. 45-60s.' },
        cta_preference: { type: 'string' }, clinic: { type: 'string' }, instagram: { type: 'string' },
        top_scripts_context: { type: 'string', description: 'none, 3, 5 or 10.' },
        writing_instructions: { type: 'string' }
      }
    }
  },
  {
    name: 'contentmate_list_ideas',
    description: 'List clinical ideas (insights) in Content Mate with how many scripts each has and their review status.',
    inputSchema: {
      type: 'object',
      properties: {
        needs_scripts: { type: 'boolean', description: 'Only ideas that have no scripts yet.' },
        limit: { type: 'number', description: 'Max ideas to return (default 50).' }
      }
    }
  },
  {
    name: 'contentmate_get_idea',
    description: 'Get one idea in full, with every script already written for it.',
    inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] }
  },
  {
    name: 'contentmate_get_script_brief',
    description: 'Get the exact scripting brief Content Mate would send to an AI for this idea: doctor settings, the clinical insight, the doctor\'s writing instructions, the CTA, the duration and (if the doctor turned it on) their best-performing scripts as style references. Follow it, then save with contentmate_save_scripts instead of returning JSON.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Idea id.' },
        top_examples: { type: 'number', description: 'Override how many best-performing scripts to include (0 for none). Defaults to the doctor\'s setting.' }
      },
      required: ['id']
    }
  },
  {
    name: 'contentmate_add_idea',
    description: 'Add a new clinical idea to Content Mate (also appears in IdeaMate). Returns its id.',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        details: { type: 'string', description: 'The clinical insight in the doctor\'s words: mechanism, observation, what patients get wrong.' },
        language: { type: 'string', description: 'Defaults to the profile language.' },
        reel_length: { type: 'string', description: 'e.g. 45s. Defaults to the profile reel length.' },
        cta: { type: 'string', description: 'Defaults to "Check caption for more".' },
        references: { type: 'string', description: 'Optional extra context.' },
        category: { type: 'string' }
      },
      required: ['title', 'details']
    }
  },
  {
    name: 'contentmate_save_scripts',
    description: 'Save scripts for an idea. They land in the doctor\'s flashcard review queue (status pending_review), exactly as if they had pasted an AI reply. Write 2-4 genuinely different angles.',
    inputSchema: {
      type: 'object',
      properties: {
        idea_id: { type: 'string' },
        scripts: { type: 'array', items: scriptItemSchema, minItems: 1 }
      },
      required: ['idea_id', 'scripts']
    }
  },
  {
    name: 'contentmate_list_scripts',
    description: 'List scripts, optionally filtered by review status or idea. Accepted and rejected scripts show what this doctor likes.',
    inputSchema: {
      type: 'object',
      properties: {
        status: { type: 'string', enum: ['pending_review', 'accepted', 'edited', 'rejected', 'review_later'] },
        idea_id: { type: 'string' },
        limit: { type: 'number', description: 'Max scripts (default 30).' }
      }
    }
  },
  {
    name: 'contentmate_update_script',
    description: 'Revise the text of an existing script that is still waiting for review. Only the fields given change.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        format: { type: 'string' },
        angle: { type: 'string' },
        title: { type: 'string' },
        hook: { type: 'string' },
        script: { type: 'string' },
        cta: { type: 'string' }
      },
      required: ['id']
    }
  }
];

const COMMAND_FOR_TOOL = {
  contentmate_status: 'status',
  contentmate_get_profile: 'get_profile',
  contentmate_update_profile: 'update_profile',
  contentmate_list_ideas: 'list_ideas',
  contentmate_get_idea: 'get_idea',
  contentmate_get_script_brief: 'get_script_brief',
  contentmate_add_idea: 'add_idea',
  contentmate_save_scripts: 'save_scripts',
  contentmate_list_scripts: 'list_scripts',
  contentmate_update_script: 'update_script'
};

const NOT_CONNECTED =
  'No Content Mate tab is connected. Ask the user to open Content Mate on this PC ' +
  '(https://contentmate.medcortico.com or http://127.0.0.1:8765) and switch the Claude link on: ' +
  'Settings → Developer options → type CLAUDE in the access key field. ' +
  'On localhost it is on automatically. Chrome may ask to allow local network access — allow it.';

// ---------------------------------------------------------------- bridge (port owner)

const queue = [];            // commands waiting for the tab
const pending = new Map();   // id -> { resolve, timer }
const waiters = [];          // held long-poll responses
let lastTabSeen = 0;
let tabInfo = null;
let ownsPort = false;

function tabConnected() {
  return Date.now() - lastTabSeen < TAB_STALE_MS || waiters.length > 0;
}

function corsHeaders(origin) {
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Allow-Private-Network': 'true',
    'Vary': 'Origin'
  };
}

function send(res, status, body, headers = {}) {
  const data = body === undefined ? '' : JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers });
  res.end(data);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > 5_000_000) { reject(new Error('too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch (e) { reject(e); } });
    req.on('error', reject);
  });
}

function flushQueue() {
  while (queue.length && waiters.length) {
    const cmd = queue.shift();
    const w = waiters.shift();
    clearTimeout(w.timer);
    send(w.res, 200, cmd, w.headers);
  }
}

/** Run a bridge command against the connected tab (port owner only). */
function dispatchLocal(command, args) {
  if (!tabConnected()) return Promise.resolve({ ok: false, error: NOT_CONNECTED });
  return new Promise((resolve) => {
    const id = randomUUID();
    const timer = setTimeout(() => {
      pending.delete(id);
      const i = queue.findIndex((c) => c.id === id);
      if (i >= 0) queue.splice(i, 1);
      resolve({ ok: false, error: 'Content Mate did not answer within 60 s. Is the tab still open (and not asleep in the background)?' });
    }, CALL_TIMEOUT_MS);
    pending.set(id, { resolve, timer });
    queue.push({ id, command, args: args || {} });
    flushQueue();
  });
}

async function handle(req, res) {
  const url = new URL(req.url, `http://${HOST}`);
  const origin = req.headers.origin;

  // Relay endpoint for other MCP server processes. Browsers always send an
  // Origin header on these requests, so refusing any Origin keeps web pages out.
  if (url.pathname === '/agent/call') {
    if (origin || req.method !== 'POST') return send(res, 403, { error: 'forbidden' });
    try {
      const { command, args } = await readBody(req);
      return send(res, 200, await dispatchLocal(command, args));
    } catch (e) { return send(res, 400, { ok: false, error: String(e.message || e) }); }
  }

  if (!url.pathname.startsWith('/bridge/')) return send(res, 404, { error: 'not found' });
  if (!origin || !ALLOWED_ORIGINS.has(origin)) return send(res, 403, { error: 'origin not allowed' });
  const headers = corsHeaders(origin);
  if (req.method === 'OPTIONS') { res.writeHead(204, headers); return res.end(); }

  if (url.pathname === '/bridge/next' && req.method === 'GET') {
    lastTabSeen = Date.now();
    if (url.searchParams.get('tab')) tabInfo = { id: url.searchParams.get('tab'), origin };
    if (queue.length) return send(res, 200, queue.shift(), headers);
    const w = { res, headers, timer: null };
    w.timer = setTimeout(() => {
      const i = waiters.indexOf(w); if (i >= 0) waiters.splice(i, 1);
      lastTabSeen = Date.now();
      res.writeHead(204, headers); res.end();
    }, POLL_HOLD_MS);
    req.on('close', () => { const i = waiters.indexOf(w); if (i >= 0) { waiters.splice(i, 1); clearTimeout(w.timer); } });
    // Only one tab should serve at a time: newest poller wins.
    while (waiters.length) { const old = waiters.shift(); clearTimeout(old.timer); old.res.writeHead(204, old.headers); old.res.end(); }
    waiters.push(w);
    return;
  }

  if (url.pathname === '/bridge/result' && req.method === 'POST') {
    lastTabSeen = Date.now();
    try {
      const { id, ok, result, error } = await readBody(req);
      const p = pending.get(id);
      if (p) { clearTimeout(p.timer); pending.delete(id); p.resolve(ok ? { ok: true, result } : { ok: false, error: error || 'Unknown error in Content Mate.' }); }
      return send(res, 200, { received: true }, headers);
    } catch (e) { return send(res, 400, { error: String(e.message || e) }, headers); }
  }

  return send(res, 404, { error: 'not found' }, headers);
}

function tryOwnPort() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => { handle(req, res).catch((e) => { try { send(res, 500, { error: String(e) }); } catch { /* closed */ } }); });
    server.once('error', (e) => { if (e.code !== 'EADDRINUSE') log('bridge error:', e.message); resolve(false); });
    server.listen(PORT, HOST, () => { ownsPort = true; log(`bridge listening on http://${HOST}:${PORT}`); resolve(true); });
  });
}

function relay(command, args) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify({ command, args });
    const req = http.request({ host: HOST, port: PORT, path: '/agent/call', method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }, timeout: CALL_TIMEOUT_MS + 5000 }, (res) => {
      const chunks = []; res.on('data', (c) => chunks.push(c));
      res.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch (e) { reject(e); } });
    });
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('relay timeout')));
    req.end(body);
  });
}

async function runCommand(command, args) {
  if (ownsPort) return dispatchLocal(command, args);
  try { return await relay(command, args); }
  catch {
    // The owning process went away; take over the port.
    if (await tryOwnPort()) {
      return { ok: false, error: 'Bridge restarted. ' + NOT_CONNECTED.replace('No Content Mate tab is connected.', 'Content Mate will reconnect within a few seconds; try again.') };
    }
    return { ok: false, error: 'Could not reach the Content Mate bridge on port ' + PORT + '.' };
  }
}

// ---------------------------------------------------------------- MCP (stdio JSON-RPC)

const PROTOCOL_VERSION = '2025-06-18';

function reply(id, result) { process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n'); }
function replyError(id, code, message) { process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } }) + '\n'); }

async function onMessage(msg) {
  const { id, method, params } = msg;
  if (method === 'initialize') {
    return reply(id, {
      protocolVersion: params?.protocolVersion || PROTOCOL_VERSION,
      capabilities: { tools: {} },
      serverInfo: { name: 'contentmate', version: '1.0.0' },
      instructions:
        'Content Mate is a doctor\'s short-video content workspace. Use these tools to do scripting work in it: ' +
        'check contentmate_status, read the doctor profile, find ideas that need scripts, get the script brief for an idea, ' +
        'write 2-4 genuinely different high-retention scripts in the doctor\'s voice following that brief, then save them with ' +
        'contentmate_save_scripts so the doctor can review them. Never invent clinical facts, statistics or outcomes beyond the idea.'
    });
  }
  if (method === 'ping') return reply(id, {});
  if (method === 'tools/list') return reply(id, { tools: TOOLS });
  if (method === 'tools/call') {
    const command = COMMAND_FOR_TOOL[params?.name];
    if (!command) return replyError(id, -32602, `Unknown tool: ${params?.name}`);
    const out = await runCommand(command, params.arguments || {});
    const text = out.ok ? JSON.stringify(out.result, null, 2) : out.error;
    return reply(id, { content: [{ type: 'text', text }], isError: !out.ok });
  }
  if (id !== undefined && id !== null) return replyError(id, -32601, `Method not found: ${method}`);
  // notifications (initialized, cancelled, …) need no answer
}

let buffer = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  let nl;
  while ((nl = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, nl).trim();
    buffer = buffer.slice(nl + 1);
    if (!line) continue;
    let msg;
    try { msg = JSON.parse(line); } catch { replyError(null, -32700, 'Parse error'); continue; }
    onMessage(msg).catch((e) => { if (msg.id != null) replyError(msg.id, -32603, String(e.message || e)); });
  }
});
process.stdin.on('end', () => process.exit(0));

await tryOwnPort();
if (!ownsPort) log(`port ${PORT} already served by another Content Mate MCP process; relaying through it`);
