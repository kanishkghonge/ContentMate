/**
 * Content Mate — Claude link (tab side of the MCP bridge).
 *
 * When switched on, this tab long-polls the local Content Mate MCP server
 * (mcp/contentmate-mcp.mjs, 127.0.0.1:8766), runs each tool call against this
 * browser's workspace and posts the result back. Claude never sees the screen;
 * it reads and writes the same data the doctor sees.
 *
 * On by default on localhost; elsewhere it is switched on by typing CLAUDE in
 * Settings → Developer options. Off on phones (no local MCP server there).
 */

import { db } from './db.js';
import { buildDoctorPrompt, getTopPerformingScriptsContext } from './prompt.js';
import { parseAndValidateAIResponse } from './importer.js';
import { uuidv4 } from './utils.js';
import { syncInsightToIdeaMate } from './ideamate.js';

const CLAUDE_BRIDGE_URL = 'http://127.0.0.1:8766';
const CLAUDE_BRIDGE_KEY = 'cm_claude_link';
const CLAUDE_TAB_ID = Math.random().toString(36).slice(2, 10);
let claudeBridgeRunning = false;

export function isClaudeLinkEnabled() {
  const stored = localStorage.getItem(CLAUDE_BRIDGE_KEY);
  if (stored === 'on') return true;
  if (stored === 'off') return false;
  return ['localhost', '127.0.0.1'].includes(location.hostname);
}

export function setClaudeLinkEnabled(enabled) {
  localStorage.setItem(CLAUDE_BRIDGE_KEY, enabled ? 'on' : 'off');
  if (enabled) startClaudeBridge();
}

function claudeScriptSummary(s) {
  return { id: s.id, idea_id: s.insight_id, status: s.status, format: s.format, angle: s.angle, title: s.title, hook: s.hook, script: s.script, cta: s.cta, estimated_duration: s.estimated_duration, updated_at: s.updated_at };
}

function claudeIdeaSummary(i, scripts) {
  const mine = scripts.filter((s) => s.insight_id === i.id);
  const byStatus = {};
  mine.forEach((s) => { byStatus[s.status] = (byStatus[s.status] || 0) + 1; });
  return { id: i.id, title: i.title, details: i.supporting_points || i.description || '', language: i.language, reel_length: i.reel_length, cta: i.custom_cta, category: i.category, status: i.status, created_at: i.created_at, script_count: mine.length, scripts_by_status: byStatus };
}

async function claudeRequireIdea(id) {
  const idea = id ? await db.getInsight(id) : null;
  if (!idea) throw new Error(`No idea with id "${id}". Use contentmate_list_ideas to find ids.`);
  return idea;
}

const CLAUDE_COMMANDS = {
  async status() {
    const [profile, insights, scripts] = await Promise.all([db.getProfile(), db.getInsights(), db.getScripts()]);
    const withScripts = new Set(scripts.map((s) => s.insight_id));
    return {
      connected: true,
      app_url: location.origin,
      mode: profile.appMode || 'pro',
      doctor: profile.name || '(not set)',
      specialty: profile.specialty || '(not set)',
      ideas: insights.length,
      ideas_needing_scripts: insights.filter((i) => !withScripts.has(i.id)).length,
      scripts: scripts.length,
      scripts_pending_review: scripts.filter((s) => s.status === 'pending_review').length
    };
  },

  async get_profile() {
    const p = await db.getProfile();
    return {
      name: p.name, specialty: p.specialty, audience: p.audience, language: p.language, tone: p.tone,
      reel_length: p.reelLength, cta_preference: p.cta, clinic: p.clinicName, instagram: p.instagram,
      top_scripts_context: p.topScriptsContext || 'none',
      writing_instructions: p.writingInstructions || '(default Content Mate instructions — see contentmate_get_script_brief)'
    };
  },

  async update_profile(fields = {}) {
    const p = await db.getProfile();
    const map = { name: 'name', specialty: 'specialty', audience: 'audience', language: 'language', tone: 'tone', reel_length: 'reelLength', cta_preference: 'cta', clinic: 'clinicName', instagram: 'instagram', top_scripts_context: 'topScriptsContext', writing_instructions: 'writingInstructions' };
    const changed = [];
    Object.entries(map).forEach(([k, key]) => {
      if (typeof fields[k] === 'string' && fields[k].trim()) { p[key] = fields[k].trim(); changed.push(k); }
    });
    if (!changed.length) throw new Error('Give at least one field to change.');
    p.onboarded = true;
    await db.saveProfile(p);
    return { changed };
  },

  async list_ideas({ needs_scripts = false, limit = 50 } = {}) {
    const [insights, scripts] = await Promise.all([db.getInsights(), db.getScripts()]);
    let list = insights.map((i) => claudeIdeaSummary(i, scripts));
    if (needs_scripts) list = list.filter((i) => i.script_count === 0);
    return { total: list.length, ideas: list.slice(0, Math.max(1, Number(limit) || 50)) };
  },

  async get_idea({ id }) {
    const idea = await claudeRequireIdea(id);
    const scripts = await db.getScriptsByInsight(id);
    return { ...claudeIdeaSummary(idea, scripts), references: idea.references || '', scripts: scripts.map(claudeScriptSummary) };
  },

  async get_script_brief({ id, top_examples } = {}) {
    const idea = await claudeRequireIdea(id);
    const profile = await db.getProfile();
    const count = top_examples !== undefined ? String(top_examples) : (profile.topScriptsContext || 'none');
    const topContext = count && count !== '0' ? await getTopPerformingScriptsContext(count) : '';
    const brief = await buildDoctorPrompt(profile, idea, topContext);
    return {
      idea_id: idea.id,
      note: 'Follow this brief, but save the scripts with contentmate_save_scripts instead of replying with JSON.',
      brief
    };
  },

  async add_idea({ title, details, language, reel_length, cta, references, category } = {}) {
    if (!title || !details) throw new Error('title and details are required.');
    const profile = await db.getProfile();
    const idea = {
      id: uuidv4(),
      title: String(title).trim(),
      description: String(details).trim().substring(0, 140) + '...',
      supporting_points: String(details).trim(),
      language: language || profile.language || 'English',
      reel_length: reel_length || profile.reelLength || '45s',
      custom_cta: cta || 'Check caption for more',
      references: references || '',
      category: category || 'Clinical insights',
      subcategory: 'Claude',
      status: 'active',
      created_at: new Date().toISOString()
    };
    await db.saveInsight(idea);
    syncInsightToIdeaMate(idea, 'claude');
    return { id: idea.id, title: idea.title };
  },

  async save_scripts({ idea_id, scripts } = {}) {
    await claudeRequireIdea(idea_id);
    if (!Array.isArray(scripts) || !scripts.length) throw new Error('scripts must be a non-empty array.');
    const parsed = parseAndValidateAIResponse(JSON.stringify({ version: 1, scripts }), idea_id);
    await db.saveScripts(parsed.scripts);
    return { saved: parsed.scripts.length, script_ids: parsed.scripts.map((s) => s.id), where: 'Flashcard review queue (pending_review)' };
  },

  async list_scripts({ status, idea_id, limit = 30 } = {}) {
    let scripts = await db.getScripts();
    if (status) scripts = scripts.filter((s) => s.status === status);
    if (idea_id) scripts = scripts.filter((s) => s.insight_id === idea_id);
    scripts.sort((a, b) => new Date(b.updated_at || b.created_at || 0) - new Date(a.updated_at || a.created_at || 0));
    return { total: scripts.length, scripts: scripts.slice(0, Math.max(1, Number(limit) || 30)).map(claudeScriptSummary) };
  },

  async update_script({ id, ...fields } = {}) {
    const all = await db.getScripts();
    const script = all.find((s) => s.id === id);
    if (!script) throw new Error(`No script with id "${id}".`);
    if (script.status !== 'pending_review' && script.status !== 'review_later') {
      throw new Error(`Script is already ${script.status}; only scripts still waiting for review can be revised.`);
    }
    ['format', 'angle', 'title', 'hook', 'script', 'cta'].forEach((k) => {
      if (typeof fields[k] === 'string' && fields[k].trim()) script[k] = fields[k].trim();
    });
    script.updated_at = new Date().toISOString();
    await db.updateScript(script);
    return claudeScriptSummary(script);
  }
};

async function claudeHandle(cmd) {
  const fn = CLAUDE_COMMANDS[cmd.command];
  let body;
  try {
    if (!fn) throw new Error(`Unknown command ${cmd.command}`);
    body = { id: cmd.id, ok: true, result: await fn(cmd.args || {}) };
  } catch (err) {
    body = { id: cmd.id, ok: false, error: err?.message || String(err) };
  }
  await fetch(`${CLAUDE_BRIDGE_URL}/bridge/result`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
}

export function startClaudeBridge() {
  if (claudeBridgeRunning || !isClaudeLinkEnabled()) return;
  if (window.matchMedia?.('(pointer: coarse)').matches && !/^(localhost|127\.0\.0\.1)$/.test(location.hostname)) return;
  claudeBridgeRunning = true;
  let delay = 2000;
  const loop = async () => {
    if (!isClaudeLinkEnabled()) { claudeBridgeRunning = false; return; }
    try {
      const res = await fetch(`${CLAUDE_BRIDGE_URL}/bridge/next?tab=${CLAUDE_TAB_ID}`, { cache: 'no-store' });
      delay = 2000;
      if (res.status === 200) {
        const cmd = await res.json();
        claudeHandle(cmd).catch(() => {});
      }
      setTimeout(loop, 0);
    } catch {
      // MCP server not running yet; check back slowly.
      setTimeout(loop, delay);
      delay = Math.min(delay * 2, 30000);
    }
  };
  loop();
}
