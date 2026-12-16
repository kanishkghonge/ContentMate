/**
 * Content Mate Lite — "your social media intern".
 *
 * A calm, three-tab version of Content Mate (Home, Ideas, Calendar) built on the
 * same local data as Pro. No paid AI: the app does the busywork locally and,
 * when real writing is needed, hands one batched prompt to ChatGPT and asks the
 * doctor to paste the reply back. Scripts are then scheduled automatically.
 *
 * Names in this file are prefixed (LITE_ / lite) because the standalone bundle
 * concatenates every module into one scope.
 */

import { db } from './db.js';
import { getIdeaMateIdeas } from './ideamate.js';
import { getDefaultWritingInstructions } from './prompt.js';
import { extractJSONObject } from './importer.js';
import { getNextPostingDates } from './scheduler.js';
import { isEditServiceEnabled, buildCaption } from './editService.js';
import { showInstallPrompt } from './installPrompt.js';
import { LiteTutorial } from './tutorial.js';
import { uuidv4, escapeHtml, showToast, formatDateForInput, getSystemDate } from './utils.js';

const LITE_TRIP_KEY = 'cm_lite_trip';
const LITE_IDEAS_KEY = 'ideaBank_ideas';
const LITE_MAX_PER_TRIP = 7;

// Specialties that have a bundled bank of patient questions.
const LITE_SPECIALTIES = ['General Physician', 'Internal Medicine', 'Family Medicine', 'Cardiology', 'Diabetology', 'Endocrinology', 'Dermatology', 'Neurology', 'Psychiatry', 'Pulmonology', 'Gastroenterology', 'Nephrology', 'Oncology', 'Paediatrics', 'Obstetrics & Gynaecology', 'Orthopaedics', 'Rheumatology', 'Urology', 'Ophthalmology', 'ENT', 'Emergency Medicine', 'Radiology', 'Dentistry', 'Conservative Dentistry', 'Endodontics', 'Maxillofacial Surgery', 'Oral Surgery', 'Orthodontics', 'Paediatric Dentistry', 'Periodontics', 'Prosthodontics', 'Implant Dentistry', 'Oral Medicine', 'Ayurveda', 'Homeopathy', 'Dental Public Health', 'Public Health Dentistry'].sort((a, b) => a.localeCompare(b));

const LITE_SPECIALTY_ALIASES = [
  [/derm|skin/, 'Dermatology'], [/cardio|heart/, 'Cardiology'], [/gyn|obst|ob\/?gyn/, 'Obstetrics & Gynaecology'],
  [/ortho(?!dont)|bone|joint/, 'Orthopaedics'], [/paed|pediat|child/, 'Paediatrics'], [/orthodont|braces/, 'Orthodontics'],
  [/dent/, 'Dentistry'], [/diabet/, 'Diabetology'], [/endocr|thyroid|hormon/, 'Endocrinology'], [/neuro/, 'Neurology'],
  [/psych|mental/, 'Psychiatry'], [/pulmo|chest|lung/, 'Pulmonology'], [/gastro|liver|stomach/, 'Gastroenterology'],
  [/nephro|kidney/, 'Nephrology'], [/onco|cancer/, 'Oncology'], [/rheum/, 'Rheumatology'], [/uro/, 'Urology'],
  [/ophth|eye/, 'Ophthalmology'], [/ent|otolaryn/, 'ENT'], [/emergen/, 'Emergency Medicine'], [/radio/, 'Radiology'],
  [/ayur/, 'Ayurveda'], [/homeo/, 'Homeopathy'], [/family/, 'Family Medicine'], [/internal|physician|md/, 'Internal Medicine']
];

const LITE_LANGUAGES = ['English', 'Hinglish', 'Hindi', 'Marathi', 'Telugu', 'Kannada', 'Punjabi'];
const LITE_LENGTHS = ['20s', '30s', '40s', '50s'];
const LITE_FREQUENCIES = [
  { perWeek: 2, label: '2× a week', days: ['Tue', 'Fri'] },
  { perWeek: 3, label: '3× a week', days: ['Mon', 'Wed', 'Fri'] },
  { perWeek: 5, label: 'Weekdays', days: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'] },
  { perWeek: 7, label: 'Every day', days: ['Daily'] }
];

/* ---------- small helpers ---------- */

function liteToday() {
  return formatDateForInput(getSystemDate());
}

function liteParseDate(dateStr) {
  const [y, m, d] = String(dateStr || '').split('-').map(Number);
  return y ? new Date(y, m - 1, d) : new Date(dateStr);
}

function liteDayDiff(dateStr) {
  const today = liteParseDate(liteToday());
  return Math.round((liteParseDate(dateStr) - today) / 86400000);
}

function liteDayLabel(dateStr) {
  const diff = liteDayDiff(dateStr);
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Tomorrow';
  if (diff === -1) return 'Yesterday';
  const opts = diff > 1 && diff < 7 ? { weekday: 'long' } : { weekday: 'short', month: 'short', day: 'numeric' };
  return liteParseDate(dateStr).toLocaleDateString('en-US', opts);
}

function liteFrequency(profile) {
  const per = Number(profile.litePostsPerWeek) || 3;
  return LITE_FREQUENCIES.find((f) => f.perWeek === per) || LITE_FREQUENCIES[1];
}

export function liteMatchSpecialty(text) {
  const value = String(text || '').trim();
  if (!value) return 'General Physician';
  const exact = LITE_SPECIALTIES.find((s) => s.toLowerCase() === value.toLowerCase());
  if (exact) return exact;
  const lower = value.toLowerCase();
  const contains = LITE_SPECIALTIES.find((s) => lower.includes(s.toLowerCase()) || s.toLowerCase().includes(lower));
  if (contains) return contains;
  const alias = LITE_SPECIALTY_ALIASES.find(([pattern]) => pattern.test(lower));
  return alias ? alias[1] : 'General Physician';
}

async function liteCopy(text, message = 'Copied.') {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
    } else {
      const area = document.createElement('textarea');
      area.value = text;
      area.style.cssText = 'position:fixed;opacity:0';
      document.body.appendChild(area);
      area.select();
      document.execCommand('copy');
      area.remove();
    }
    showToast(message, 'success');
    return true;
  } catch (error) {
    showToast('Could not copy automatically. Select the text and copy it.', 'error');
    return false;
  }
}

function liteInitials(name) {
  const clean = String(name || '').replace(/^dr\.?\s*/i, '').trim();
  return (clean.split(/\s+/).map((part) => part[0]).join('').slice(0, 2) || 'Dr').toUpperCase();
}

function liteGreeting(name) {
  const hour = new Date().getHours();
  const part = hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';
  const first = String(name || '').trim();
  return first ? `${part}, ${escapeHtml(first)}` : part;
}

/** Render [Visual Cue] style directions as soft chips inside a script. */
function liteFormatScript(text) {
  return escapeHtml(text || '')
    .replace(/\[([^\]]{1,80})\]/g, '<span class="lite-cue">$1</span>')
    .replace(/\n/g, '<br>');
}

/** The lead form the Pro onboarding already sends; shared so both flows behave the same. */
export async function submitOnboardingLead(draft) {
  if (!draft?.name || !draft?.specialty || !draft?.phone) return;
  try {
    const formData = new FormData();
    formData.append('access_key', '5fc5fab47e2d48d7aa239e04af579c3b');
    formData.append('name', draft.name);
    formData.append('specialty', draft.specialty);
    formData.append('phone', draft.phone);
    formData.append('audience', draft.audience || 'Patients');
    if (draft.mode) formData.append('mode', draft.mode);
    formData.append('timestamp', new Date().toISOString());
    const response = await fetch('https://splitforms.com/api/submit', { method: 'POST', body: formData });
    const result = await response.json();
    console.log('Split Forms submission:', result.success ? 'success' : 'failed');
  } catch (error) {
    console.error('Split Forms error:', error);
  }
}

/* ---------- ideas (shared with IdeaMate's idea bank) ---------- */

function liteReadStoredIdeas() {
  return JSON.parse(localStorage.getItem(LITE_IDEAS_KEY) || '[]');
}

function liteUpdateIdeas(ids, changes) {
  const items = liteReadStoredIdeas();
  let changed = false;
  items.forEach((item) => {
    if (ids.includes(item.id)) {
      Object.assign(item, typeof changes === 'function' ? changes(item) : changes);
      changed = true;
    }
  });
  if (changed) localStorage.setItem(LITE_IDEAS_KEY, JSON.stringify(items));
}

function liteGetIdeas(specialty) {
  const all = getIdeaMateIdeas();
  const mine = all.filter((idea) => idea.isUserCreated && idea.status !== 'trashed' && idea.status !== 'deleted');
  const bank = all.filter((idea) => !idea.isUserCreated && idea.specialty === specialty && idea.status !== 'trashed' && idea.status !== 'deleted');
  const order = { saved: 0, fresh: 1, used: 2 };
  const byStatus = (a, b) => (order[a.status] ?? 1) - (order[b.status] ?? 1);
  return { mine: mine.sort((a, b) => byStatus(a, b) || String(b.createdAt || '').localeCompare(String(a.createdAt || ''))), bank: bank.sort(byStatus) };
}

function liteAddOwnIdea(title, specialty) {
  const items = liteReadStoredIdeas();
  const idea = {
    id: `lite-${Date.now()}`, title, description: '', category: 'My ideas', subcategory: 'Content Mate Lite', specialty,
    status: 'fresh', createdAt: new Date().toISOString(), usedAt: null, trashedAt: null, savedAt: null,
    useNote: '', useCount: 0, isDefault: false, isUserCreated: true, source: 'lite'
  };
  items.push(idea);
  localStorage.setItem(LITE_IDEAS_KEY, JSON.stringify(items));
  return idea;
}

/**
 * Picks a starter set: the doctor's own ideas first, then bank questions dealt
 * round-robin by video format so the week isn't five talking heads in a row.
 */
function litePickIdeas(specialty, count, exclude = []) {
  const { mine, bank } = liteGetIdeas(specialty);
  const fresh = (list) => list.filter((idea) => idea.status !== 'used' && !exclude.includes(idea.id));
  const byFormat = new Map();
  fresh(bank).sort(() => Math.random() - 0.5).forEach((idea) => {
    const key = idea.format || 'Talking Head';
    if (!byFormat.has(key)) byFormat.set(key, []);
    byFormat.get(key).push(idea);
  });
  const piles = [...byFormat.values()].sort(() => Math.random() - 0.5);
  const mixed = [];
  while (piles.some((pile) => pile.length)) piles.forEach((pile) => { if (pile.length) mixed.push(pile.shift()); });
  return [...fresh(mine), ...mixed].slice(0, count).map((idea) => idea.id);
}

/** A short, honest "why I picked this" line for an idea the app chose. */
function litePickReason(idea, picked) {
  if (idea.isUserCreated) return 'from your own list';
  const format = idea.format || 'Talking Head';
  const sameFormatBefore = picked.slice(0, picked.indexOf(idea)).some((other) => (other.format || 'Talking Head') === format);
  if (!sameFormatBefore && format !== 'Talking Head') return `adds a ${format.toLowerCase()} to the mix`;
  if (/\?$/.test(idea.title) && idea.title.length < 60) return 'a quick one patients ask often';
  return 'a common patient question';
}

/* ---------- the assistant at work ---------- */

const LITE_REDUCED_MOTION = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
const liteWait = (ms) => new Promise((resolve) => setTimeout(resolve, LITE_REDUCED_MOTION ? Math.min(ms, 120) : ms));

/**
 * Shows the assistant working through a short list of steps, ticking each one
 * off, inside `container`. Resolves when the last step is done.
 */
async function liteThink(container, { title, steps, stepMs = 520 }) {
  container.innerHTML = `
    <div class="lite-page">
      <section class="lite-think" role="status" aria-live="polite">
        <div class="lite-orb" aria-hidden="true"><span></span></div>
        <h2>${escapeHtml(title)}</h2>
        <ul class="lite-think-steps">${steps.map((step) => `<li><span class="lite-think-dot" aria-hidden="true"></span><span>${escapeHtml(step)}</span></li>`).join('')}</ul>
      </section>
    </div>`;
  window.scrollTo(0, 0);
  const items = [...container.querySelectorAll('.lite-think-steps li')];
  for (const item of items) {
    item.classList.add('on');
    await liteWait(stepMs + Math.round(Math.random() * 180));
    item.classList.remove('on');
    item.classList.add('done');
  }
  await liteWait(260);
}

/** A small note from the assistant, used wherever the app did something on the doctor's behalf. */
function liteNote(html, extraClass = '') {
  return `<div class="lite-note ${extraClass}"><span class="lite-note-avatar" aria-hidden="true">✦</span><div class="lite-note-text">${html}</div></div>`;
}

/**
 * Orders new scripts so neighbouring posts differ in format where possible,
 * and says why each one landed where it did.
 */
function liteArrange(parsed) {
  const remaining = [...parsed];
  const ordered = [];
  while (remaining.length) {
    const last = ordered[ordered.length - 1];
    let idx = last ? remaining.findIndex((item) => item.format !== last.format) : 0;
    if (idx === -1) idx = 0;
    ordered.push(remaining.splice(idx, 1)[0]);
  }
  return ordered;
}

/* ---------- the ChatGPT trip ---------- */

function liteGetTrip() {
  try { return JSON.parse(localStorage.getItem(LITE_TRIP_KEY) || 'null'); } catch { return null; }
}

function liteSaveTrip(trip) {
  if (trip) localStorage.setItem(LITE_TRIP_KEY, JSON.stringify(trip));
  else localStorage.removeItem(LITE_TRIP_KEY);
}

function liteWritingInstructions(profile) {
  const base = profile.writingInstructions || getDefaultWritingInstructions();
  // Lite asks for one finished script per idea, so drop the "3–4 variations" rule.
  return base.replace(/^2\.\s*Create 3–4[^\n]*\n*/m, '').trim();
}

export function liteBuildPrompt(profile, ideas) {
  const language = profile.language || 'English';
  const length = LITE_LENGTHS.includes(profile.reelLength) ? profile.reelLength : '40s';
  const ideaLines = ideas.map((idea, index) => {
    const detail = [idea.description, idea.evidence].filter((text) => text && !/^Research priority/i.test(text)).join(' ');
    const answer = String(idea.answer || '').trim().replace(/\s*\n\s*/g, ' / ');
    return `${index + 1}. ${idea.title}${detail ? ` — ${detail}` : ''}${answer ? `\n   Doctor's own answer: ${answer}` : ''}`;
  }).join('\n');
  const answersNote = ideas.some((idea) => String(idea.answer || '').trim())
    ? `\nTHE DOCTOR'S ANSWERS
Where an idea has "Doctor's own answer", build that script around it. Keep the doctor's facts, advice, opinion and memorable phrases; your job is to shape it into a strong hook, a natural spoken script and a call to action. Do not contradict it or add medical claims it does not support. For ideas without an answer, use only general, well-established medical knowledge.
`
    : '';

  return `You are the social media intern for ${profile.name || 'a doctor'} (${profile.specialty || 'Medicine'}), who posts short videos (Instagram Reels) for ${String(profile.audience || 'Patients').toLowerCase()}.

Write ONE ready-to-film script for EACH idea below (${ideas.length} scripts in total, in the same order).

DOCTOR SETTINGS
- Spoken language: ${language}
- Tone: ${profile.tone || 'Conversational & Empathetic'}
- Each video should take about ${length} to say out loud.

IDEAS
${ideaLines}
${answersNote}
HOW TO WRITE EACH SCRIPT
${liteWritingInstructions(profile)}

Pick the single strongest angle for each idea. Do not write alternative versions.
Also write an Instagram caption for each video in ${language}: 2–4 short lines that add one useful detail, a soft call to action, then 3–5 relevant hashtags.

OUTPUT FORMAT: JSON CODE ONLY
Your entire reply must be a single ${'```json'} code block and nothing else: no greeting, preface, explanation, summary, notes or follow-up questions before or after it. The doctor copies the code block straight back into the Content Mate app. Use exactly this shape:
{
  "version": 1,
  "app": "contentmate-lite",
  "scripts": [
    {
      "idea": 1,
      "title": "Short curiosity-driven title",
      "format": "The video format you chose (e.g. Talking Head, Myth vs Fact, Patient Story)",
      "hook": "The first spoken line",
      "script": "The rest of the spoken script, with optional [Visual Cue] or [On-Screen Text] directions",
      "cta": "The closing call to action line",
      "caption": "The Instagram caption with hashtags"
    }
  ]
}
JSON rules: double quotes for every key and string, \\n for line breaks inside strings, escape any double quote inside text as \\", no trailing commas, and include all ${ideas.length} scripts.`;
}

function liteParseReply(text, trip) {
  const raw = String(text || '').trim();
  if (!raw) throw new Error('That looks empty. Copy ChatGPT’s reply first, then paste it here.');
  if (!raw.includes('{')) throw new Error('This doesn’t look like ChatGPT’s script reply. On ChatGPT, tap “Copy” on the code box and try again.');
  const cleaned = raw.replace(/^```(?:json)?/i, '').replace(/```\s*$/, '').trim();
  let data;
  try {
    data = extractJSONObject(cleaned);
  } catch (error) {
    throw new Error('The reply seems cut off or broken. Ask ChatGPT to send the complete JSON again in one code block.');
  }
  const scripts = Array.isArray(data?.scripts) ? data.scripts : Array.isArray(data) ? data : null;
  if (!scripts || scripts.length === 0) throw new Error('No scripts found in that reply. Ask ChatGPT to send the complete JSON again in one code block.');

  return scripts.filter((item) => item && (item.script || item.hook)).map((item, index) => {
    const ideaIndex = Number(item.idea) >= 1 && Number(item.idea) <= trip.ideas.length ? Number(item.idea) - 1 : index;
    const idea = trip.ideas[ideaIndex] || trip.ideas[index] || null;
    return {
      idea,
      title: String(item.title || idea?.title || `Script ${index + 1}`).trim(),
      format: String(item.format || 'Talking Head').trim(),
      hook: String(item.hook || '').trim(),
      script: String(item.script || '').trim(),
      cta: String(item.cta || '').trim(),
      caption: String(item.caption || '').trim()
    };
  });
}

/** Free posting dates (one post per day in Lite) that are not already taken. */
function liteFreeSlots(profile, reels, count, fromDate) {
  const taken = new Set(reels.filter((reel) => reel.status !== 'archived' && reel.scheduled_date).map((reel) => reel.scheduled_date));
  const days = liteFrequency(profile).days;
  return getNextPostingDates(liteParseDate(fromDate), count + taken.size + 10, days)
    .filter((date) => !taken.has(date))
    .slice(0, count);
}

async function liteSaveScripts(unordered, trip) {
  const parsed = liteArrange(unordered);
  const profile = await db.getProfile();
  const reels = await db.getScheduledReels();
  const tomorrow = formatDateForInput(new Date(liteParseDate(liteToday()).getTime() + 86400000));
  const slots = liteFreeSlots(profile, reels, parsed.length, tomorrow);
  const now = new Date().toISOString();
  const length = LITE_LENGTHS.includes(profile.reelLength) ? profile.reelLength : '40s';
  const created = [];

  for (let i = 0; i < parsed.length; i++) {
    const item = parsed[i];
    const insightId = uuidv4();
    const scriptId = uuidv4();
    await db.saveInsight({
      id: insightId, title: item.idea?.title || item.title, description: item.idea?.description || item.title,
      supporting_points: item.idea?.description || item.title, language: profile.language || 'English', reel_length: length,
      custom_cta: item.cta, references: '', category: item.idea?.category || 'Clinical insights', subcategory: item.idea?.subcategory || '',
      status: 'active', source: 'lite', idea_id: item.idea?.id || null, created_at: now
    });
    await db.saveScript({
      id: scriptId, insight_id: insightId, format: item.format, angle: '', title: item.title, hook: item.hook, script: item.script,
      cta: item.cta, estimated_duration: length, confidence: 9, status: 'accepted', review_order: i, created_at: now, updated_at: now
    });
    const reel = {
      id: uuidv4(), script_id: scriptId, insight_id: insightId, title: item.title, format: item.format, hook: item.hook,
      script: item.script, cta: item.cta, caption: item.caption, estimated_duration: length,
      scheduled_date: slots[i] || tomorrow, status: 'scheduled', is_locked: false, is_main_reel: true, is_trial_reel: false,
      created_via: 'lite', created_at: now, updated_at: now
    };
    await db.saveScheduledReel(reel);
    const previous = parsed[i - 1];
    const why = i === 0
      ? 'your next free posting day'
      : previous && previous.format !== item.format
        ? `a ${String(item.format).toLowerCase()} after a ${String(previous.format).toLowerCase()}, so your feed stays varied`
        : 'keeps your posting rhythm steady';
    created.push({ ...reel, lite_why: why });
  }

  const ideaIds = [...new Set(parsed.map((item) => item.idea?.id).filter(Boolean))];
  liteUpdateIdeas(ideaIds, (idea) => ({ status: 'used', usedAt: now, useCount: (idea.useCount || 0) + 1, useNote: 'Scripted in Content Mate Lite' }));
  return created.sort((a, b) => a.scheduled_date.localeCompare(b.scheduled_date));
}

/** Lite never nags about missed posts: unfilmed past posts quietly move to the next free day. */
async function liteRollForwardMissed() {
  const [profile, reels] = await Promise.all([db.getProfile(), db.getScheduledReels()]);
  const today = liteToday();
  const missed = reels
    .filter((reel) => reel.created_via === 'lite' && reel.status === 'scheduled' && !reel.is_filmed && reel.scheduled_date < today)
    .sort((a, b) => a.scheduled_date.localeCompare(b.scheduled_date));
  if (!missed.length) return [];
  const others = reels.filter((reel) => !missed.includes(reel));
  const slots = liteFreeSlots(profile, others, missed.length, today);
  const moved = missed.map((reel, index) => ({ ...reel, scheduled_date: slots[index] || today, updated_at: new Date().toISOString() }));
  await db.saveScheduledReels(moved);
  return moved;
}

/* ---------- the app ---------- */

export const LiteApp = {
  app: null,
  root: null,
  tab: 'home',
  selected: [],
  pinned: [],
  pickedBanner: false,
  ideaView: 'fresh',

  async init(app) {
    this.app = app;
    this.root = document.getElementById('lite-root');
    document.body.classList.add('lite-mode');
    this.root.classList.remove('hidden');

    window.addEventListener('hashchange', () => {
      const hash = window.location.hash.replace(/^#/, '');
      if (['home', 'ideas', 'calendar', 'write'].includes(hash) && hash !== this.tab) this.go(hash);
    });
    window.addEventListener('contentmate-edit-updated', (event) => {
      const status = event.detail?.status;
      if ((status === 'ready' || status === 'failed') && !this.app.modalActive && ['home', 'calendar'].includes(this.tab)) this.go(this.tab);
    });

    const profile = await db.getProfile();
    if (!profile.onboarded) {
      await this.renderOnboarding(profile);
      return;
    }
    const hash = window.location.hash.replace(/^#/, '');
    await this.go(['home', 'ideas', 'calendar', 'write'].includes(hash) ? hash : 'home');
    if (!profile.liteTutorialSeen && !liteGetTrip()) this.startTour();
  },

  startTour() {
    this.tour = this.tour || new LiteTutorial(this.app, this);
    this.tour.start();
  },

  shell(profile) {
    if (this.root.querySelector('.lite-shell')) {
      this.root.querySelector('#lite-avatar').textContent = liteInitials(profile.name);
      return;
    }
    const tabs = [
      ['home', 'Home', '<path d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1z"/>'],
      ['ideas', 'Ideas', '<path d="M9 18h6M10 21h4M12 3a6 6 0 0 0-3.6 10.8c.6.5 1 1.2 1 2V16h5.2v-.2c0-.8.4-1.5 1-2A6 6 0 0 0 12 3z"/>'],
      ['calendar', 'Calendar', '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/>']
    ];
    const tabLinks = (cls) => tabs.map(([id, label, icon]) => `<a href="#${id}" class="${cls}" data-tab="${id}"><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${icon}</svg><span>${label}</span></a>`).join('');
    this.root.innerHTML = `
      <div class="lite-shell">
        <header class="lite-top">
          <div class="lite-brand"><img src="favicon.svg" alt="" class="lite-logo"><span>Content Mate</span><span class="lite-pill">Lite</span></div>
          <nav class="lite-tabs-desktop" aria-label="Main">${tabLinks('lite-tab-d')}</nav>
          <button class="lite-avatar" id="lite-avatar" aria-label="Your settings">${escapeHtml(liteInitials(profile.name))}</button>
        </header>
        <main class="lite-main" id="lite-main"></main>
        <nav class="lite-tabs" aria-label="Main">${tabLinks('lite-tab')}</nav>
      </div>`;
    this.root.querySelector('#lite-avatar').addEventListener('click', () => this.openSettings());
  },

  async go(tab) {
    this.tab = tab;
    if (window.location.hash.replace(/^#/, '') !== tab) history.replaceState(null, '', `#${tab}`);
    const profile = await db.getProfile();
    this.shell(profile);
    this.root.querySelectorAll('[data-tab]').forEach((link) => link.classList.toggle('active', link.dataset.tab === (tab === 'write' ? 'ideas' : tab)));
    const main = this.root.querySelector('#lite-main');
    main.scrollTop = 0;
    window.scrollTo(0, 0);
    if (tab === 'home') await this.renderHome(main, profile);
    else if (tab === 'ideas') this.renderIdeas(main, profile);
    else if (tab === 'calendar') await this.renderCalendar(main, profile);
    else if (tab === 'write') this.renderWrite(main, profile);
  },

  /* ----- Home: what to do today ----- */

  async renderHome(main, profile) {
    const moved = await liteRollForwardMissed();

    const reels = (await db.getScheduledReels()).filter((reel) => reel.status !== 'archived');
    const today = liteToday();
    const todays = reels.filter((reel) => reel.scheduled_date === today);
    const upcoming = reels.filter((reel) => reel.scheduled_date > today && reel.status !== 'posted').sort((a, b) => a.scheduled_date.localeCompare(b.scheduled_date));
    const monthKey = today.slice(0, 7);
    const postedThisMonth = reels.filter((reel) => reel.status === 'posted' && String(reel.posted_date || reel.scheduled_date).slice(0, 7) === monthKey).length;
    const freq = liteFrequency(profile);
    const trip = liteGetTrip();
    const editOn = isEditServiceEnabled(profile);

    const summaryBits = [];
    const pendingToday = todays.filter((reel) => reel.status !== 'posted');
    if (pendingToday.some((reel) => reel.status !== 'filmed' && !reel.is_filmed)) summaryBits.push('one thing to film today');
    else if (pendingToday.length) summaryBits.push('one post to share today');
    if (upcoming.length) summaryBits.push(`${upcoming.length} more ${upcoming.length === 1 ? 'post' : 'posts'} lined up`);
    const summary = summaryBits.length ? `You have ${summaryBits.join(' and ')}.` : 'Your calendar is clear. Let’s line up some posts.';

    let html = `<section class="lite-hello"><h1>${liteGreeting(profile.name)}</h1><p>${summary}</p></section>`;
    if (moved.length) {
      const first = moved[0];
      html += liteNote(moved.length === 1
        ? `<strong>${escapeHtml(first.title)}</strong> wasn’t filmed in time, so I moved it to <strong>${escapeHtml(liteDayLabel(first.scheduled_date))}</strong>. Nothing else changed.`
        : `${moved.length} posts weren’t filmed in time, so I moved them to your next free days, starting <strong>${escapeHtml(liteDayLabel(first.scheduled_date))}</strong>.`);
    }

    if (trip) {
      const n = trip.ideas.length;
      const stage = trip.stage || 'send';
      const card = stage === 'answer'
        ? ['In progress', `Answer ${n} patient ${n === 1 ? 'question' : 'questions'}`, 'Add your take in a few words so the scripts sound like you.', 'Continue →']
        : stage === 'review'
          ? ['Ready to check', `${(trip.parsed || []).length} scripts are waiting for you`, 'Read them over, edit anything, then I’ll schedule them.', 'Check scripts →']
          : ['Waiting on ChatGPT', `${n} ${n === 1 ? 'script is' : 'scripts are'} being written`, 'Once ChatGPT finishes, copy its reply and bring it back here.', 'Paste ChatGPT’s reply'];
      html += `
        <section class="lite-card lite-card-waiting">
          <div class="lite-card-kicker">${card[0]}</div>
          <h2>${escapeHtml(card[1])}</h2>
          <p>${card[2]}</p>
          <div class="lite-actions"><button class="lite-btn lite-btn-primary" data-act="resume-trip">${card[3]}</button></div>
        </section>`;
    }

    if (todays.length) {
      html += todays.map((reel) => this.todayCard(reel, editOn)).join('');
    } else if (upcoming.length) {
      const next = upcoming[0];
      html += `
        <section class="lite-card lite-card-quiet">
          <div class="lite-card-kicker">Today</div>
          <h2>Nothing to film today</h2>
          <p>Next up: <strong>${escapeHtml(next.title)}</strong> on ${escapeHtml(liteDayLabel(next.scheduled_date))}.</p>
          <div class="lite-actions"><button class="lite-btn lite-btn-secondary" data-act="open" data-id="${next.id}">Get ahead: see the script</button></div>
        </section>`;
    }

    // Keep the pipeline full: nudge when less than a week of posts is ready.
    if (!trip && upcoming.length < freq.perWeek) {
      const last = upcoming[upcoming.length - 1];
      html += `
        <section class="lite-card lite-card-cta">
          <div class="lite-card-kicker">${upcoming.length ? 'Running low' : 'Let’s get started'}</div>
          <h2>${upcoming.length ? `Your plan runs out after ${escapeHtml(liteDayLabel(last.scheduled_date))}` : 'Fill your week in about 5 minutes'}</h2>
          <p>I’ll pick ${freq.perWeek} ideas your patients are asking about and mix the formats. You send them to ChatGPT once, and I arrange the scripts on your calendar.</p>
          <div class="lite-actions"><button class="lite-btn lite-btn-primary" data-act="pick-week">Line up ${freq.perWeek} posts →</button></div>
        </section>`;
    }

    if (upcoming.length) {
      html += `
        <section class="lite-section">
          <div class="lite-section-head"><h3>Coming up</h3><a href="#calendar" class="lite-link">See all</a></div>
          <div class="lite-list">${upcoming.slice(0, 4).map((reel) => this.rowHtml(reel)).join('')}</div>
        </section>`;
    }

    html += `<p class="lite-footnote">${postedThisMonth ? `🎉 ${postedThisMonth} ${postedThisMonth === 1 ? 'post' : 'posts'} published this month.` : 'Posting regularly matters more than posting perfectly.'}</p>`;
    main.innerHTML = `<div class="lite-page">${html}</div>`;
    this.bindCommon(main);
  },

  todayCard(reel, editOn) {
    const job = reel.edit_job;
    let kicker = 'Film today';
    let actions = `<button class="lite-btn lite-btn-secondary" data-act="open" data-id="${reel.id}">Show full script</button><button class="lite-btn lite-btn-primary" data-act="filmed" data-id="${reel.id}">I filmed it ✓</button>`;
    let note = '';
    if (reel.status === 'posted') {
      kicker = 'Done for today';
      actions = `<button class="lite-btn lite-btn-secondary" data-act="open" data-id="${reel.id}">View script</button>`;
      note = '<p class="lite-done">Posted. Nice work! 🎉</p>';
    } else if (job?.status === 'ready') {
      kicker = 'Your edited reel is ready';
      actions = `<button class="lite-btn lite-btn-primary" data-act="edited" data-id="${reel.id}">📲 Share to Instagram</button><button class="lite-btn lite-btn-ghost" data-act="posted" data-id="${reel.id}">I posted it</button>`;
    } else if (job?.status === 'editing') {
      kicker = 'Being edited';
      actions = `<button class="lite-btn lite-btn-secondary" data-act="edited" data-id="${reel.id}">✂️ Check progress</button>`;
    } else if (reel.status === 'filmed' || reel.is_filmed) {
      kicker = 'Ready to post';
      actions = `${editOn && !job ? `<button class="lite-btn lite-btn-secondary" data-act="footage" data-id="${reel.id}">Send footage to editor</button>` : ''}<button class="lite-btn lite-btn-secondary" data-act="caption" data-id="${reel.id}">Copy caption</button><button class="lite-btn lite-btn-primary" data-act="posted" data-id="${reel.id}">I posted it ✓</button>`;
    }
    return `
      <section class="lite-card lite-card-today">
        <div class="lite-card-kicker">${kicker}<span class="lite-chip">${escapeHtml(reel.format || 'Reel')}</span></div>
        <h2>${escapeHtml(reel.title)}</h2>
        ${reel.hook ? `<blockquote class="lite-hook">“${escapeHtml(reel.hook)}”</blockquote>` : ''}
        ${note}
        <div class="lite-actions">${actions}</div>
      </section>`;
  },

  rowHtml(reel) {
    const date = liteParseDate(reel.scheduled_date);
    const status = reel.status === 'posted' ? ['Posted', 'posted'] : (reel.status === 'filmed' || reel.is_filmed) ? ['Filmed', 'filmed'] : ['To film', 'todo'];
    return `
      <button class="lite-row" data-act="open" data-id="${reel.id}">
        <span class="lite-date"><small>${date.toLocaleDateString('en-US', { weekday: 'short' })}</small><strong>${date.getDate()}</strong></span>
        <span class="lite-row-body"><span class="lite-row-title">${escapeHtml(reel.title)}</span><span class="lite-row-meta">${escapeHtml(liteDayLabel(reel.scheduled_date))} · ${escapeHtml(reel.format || 'Reel')}</span></span>
        <span class="lite-status lite-status-${status[1]}">${status[0]}</span>
      </button>`;
  },

  bindCommon(main) {
    main.querySelectorAll('[data-act]').forEach((el) => {
      el.addEventListener('click', async (event) => {
        const { act, id } = event.currentTarget.dataset;
        const reel = id ? await db.getScheduledReel(id) : null;
        if (act === 'open' && reel) this.openScript(reel);
        else if (act === 'filmed' && reel) {
          await db.saveScheduledReel({ ...reel, status: 'filmed', is_filmed: true, updated_at: new Date().toISOString() });
          showToast('Great take! Post it whenever you’re ready.', 'success');
          if (isEditServiceEnabled(await db.getProfile()) && !reel.edit_job) this.app.openModal('editRequest', { reel: { ...reel, status: 'filmed', is_filmed: true } });
          this.go(this.tab);
        } else if (act === 'posted' && reel) {
          await db.saveScheduledReel({ ...reel, status: 'posted', posted_date: liteToday(), updated_at: new Date().toISOString() });
          showToast('Posted! See you next time. 🎉', 'success');
          this.go(this.tab);
        } else if (act === 'caption' && reel) liteCopy(reel.caption || buildCaption(reel), 'Caption copied. Paste it into Instagram.');
        else if (act === 'footage' && reel) this.app.openModal('editRequest', { reel });
        else if (act === 'edited' && reel) this.app.openModal('editedReel', { reel });
        else if (act === 'resume-trip') this.go('write');
        else if (act === 'pick-week') {
          const profile = await db.getProfile();
          this.selected = litePickIdeas(liteMatchSpecialty(profile.specialty), liteFrequency(profile).perWeek);
          this.pinned = [...this.selected];
          this.pickedBanner = true;
          this.ideaView = 'fresh';
          this.thinkBeforeIdeas = true;
          this.go('ideas');
        }
      });
    });
  },

  /* ----- Ideas: the idea bank, simplified ----- */

  renderIdeas(main, profile) {
    const specialty = liteMatchSpecialty(profile.specialty);
    const { mine, bank } = liteGetIdeas(specialty);
    if (this.thinkBeforeIdeas) {
      this.thinkBeforeIdeas = false;
      const fresh = [...mine, ...bank].filter((idea) => idea.status !== 'used').length;
      liteThink(main, {
        title: `Picking ${this.selected.length} ideas for you…`,
        steps: [`Looking through ${fresh} ${specialty} patient questions`, 'Skipping ones you’ve already scripted', mine.some((idea) => idea.status !== 'used') ? 'Putting your own ideas first' : 'Mixing video formats so the week feels varied', 'Lining them up for your posting days']
      }).then(() => { if (this.tab === 'ideas') this.renderIdeas(main, profile); });
      return;
    }
    const visible = (list) => list.filter((idea) => (this.ideaView === 'done' ? idea.status === 'used' : idea.status !== 'used'));
    const pinnedIdeas = this.ideaView === 'fresh' ? this.pinned.map((id) => [...mine, ...bank].find((idea) => idea.id === id)).filter((idea) => idea && idea.status !== 'used' && idea.status !== 'trashed') : [];
    const notPinned = (idea) => !pinnedIdeas.includes(idea);
    const myVisible = visible(mine).filter(notPinned);
    const bankVisible = visible(bank).filter(notPinned);
    const usedCount = [...mine, ...bank].filter((idea) => idea.status === 'used').length;
    this.selected = this.selected.filter((id) => [...mine, ...bank].some((idea) => idea.id === id && idea.status !== 'used'));

    const card = (idea) => {
      const on = this.selected.includes(idea.id);
      const done = idea.status === 'used';
      const reason = this.pickedBanner && pinnedIdeas.includes(idea) ? litePickReason(idea, pinnedIdeas) : '';
      return `
        <div class="lite-idea ${on ? 'selected' : ''} ${done ? 'done' : ''}" data-idea="${escapeHtml(idea.id)}">
          <button class="lite-idea-main" data-toggle="${escapeHtml(idea.id)}" ${done ? 'disabled' : ''} aria-pressed="${on}">
            <span class="lite-check" aria-hidden="true">${done ? '✓' : on ? '✓' : ''}</span>
            <span class="lite-idea-text"><span class="lite-idea-title">${escapeHtml(idea.title)}</span>${idea.format ? `<span class="lite-idea-meta">${escapeHtml(idea.format)}${reason ? ` · <span class="lite-why">✦ ${escapeHtml(reason)}</span>` : ''}</span>` : done ? '<span class="lite-idea-meta">Already scripted</span>' : reason ? `<span class="lite-idea-meta"><span class="lite-why">✦ ${escapeHtml(reason)}</span></span>` : ''}</span>
          </button>
          ${done ? '' : `<button class="lite-idea-x" data-trash="${escapeHtml(idea.id)}" aria-label="Not for me" title="Not for me">×</button>`}
        </div>`;
    };

    const banner = this.pickedBanner && this.selected.length
      ? liteNote(`I picked ${this.selected.length} ideas and mixed the formats so your week doesn’t repeat itself. Tap × on any you don’t like and I’ll swap in another, then tap <strong>Write scripts</strong>.`) : '';

    main.innerHTML = `
      <div class="lite-page lite-page-ideas">
        <section class="lite-hello">
          <h1>Ideas for ${escapeHtml(specialty)}</h1>
          <p>Real questions patients ask. Pick a few and I’ll get them scripted and scheduled.</p>
        </section>
        ${banner}
        <form class="lite-add" id="lite-add-idea">
          <input id="lite-add-input" class="lite-input" placeholder="Something from clinic today? Type your own idea…" maxlength="200" autocomplete="off">
          <button class="lite-btn lite-btn-secondary" type="submit">Add</button>
        </form>
        <div class="lite-segment" role="tablist">
          <button class="${this.ideaView === 'fresh' ? 'active' : ''}" data-view="fresh">To do</button>
          <button class="${this.ideaView === 'done' ? 'active' : ''}" data-view="done">Scripted${usedCount ? ` · ${usedCount}` : ''}</button>
          ${this.ideaView === 'fresh' ? '<button class="lite-segment-action" id="lite-pick-for-me">🎲 Pick for me</button>' : ''}
        </div>
        ${pinnedIdeas.length ? `<h3 class="lite-subhead">Picked for this week</h3><div class="lite-ideas">${pinnedIdeas.map(card).join('')}</div>` : ''}
        ${myVisible.length ? `<h3 class="lite-subhead">Your ideas</h3><div class="lite-ideas">${myVisible.map(card).join('')}</div>` : ''}
        ${bankVisible.length ? `<h3 class="lite-subhead">Patients are asking</h3><div class="lite-ideas">${bankVisible.map(card).join('')}</div>` : ''}
        ${!pinnedIdeas.length && !myVisible.length && !bankVisible.length ? `<div class="lite-empty">${this.ideaView === 'done' ? 'Ideas you script will show up here.' : 'You’ve used every idea here. Add your own above!'}</div>` : ''}
      </div>
      <div class="lite-dock ${this.selected.length ? 'show' : ''}" id="lite-dock">
        <span>${this.selected.length} selected${this.selected.length >= LITE_MAX_PER_TRIP ? ' (max)' : ''}</span>
        <button class="lite-btn lite-btn-primary" id="lite-write">Write ${this.selected.length} ${this.selected.length === 1 ? 'script' : 'scripts'} →</button>
      </div>`;

    main.querySelector('.lite-ideas')?.setAttribute('id', 'lite-ideas-first');
    const rerender = () => this.renderIdeas(main, profile);
    main.querySelector('#lite-add-idea').addEventListener('submit', (event) => {
      event.preventDefault();
      const input = main.querySelector('#lite-add-input');
      const title = input.value.trim();
      if (!title) return;
      const idea = liteAddOwnIdea(title, specialty);
      this.ideaView = 'fresh';
      if (this.selected.length < LITE_MAX_PER_TRIP) this.selected.push(idea.id);
      showToast('Idea saved and selected.', 'success');
      rerender();
    });
    main.querySelectorAll('[data-view]').forEach((btn) => btn.addEventListener('click', () => { this.ideaView = btn.dataset.view; this.pickedBanner = false; rerender(); }));
    main.querySelector('#lite-pick-for-me')?.addEventListener('click', () => {
      this.selected = litePickIdeas(specialty, liteFrequency(profile).perWeek);
      this.pinned = [...this.selected];
      this.pickedBanner = true;
      this.thinkBeforeIdeas = true;
      rerender();
    });
    main.querySelectorAll('[data-toggle]').forEach((btn) => btn.addEventListener('click', () => {
      const id = btn.dataset.toggle;
      if (this.selected.includes(id)) this.selected = this.selected.filter((x) => x !== id);
      else if (this.selected.length >= LITE_MAX_PER_TRIP) { showToast(`Up to ${LITE_MAX_PER_TRIP} at a time keeps ChatGPT’s reply complete.`, 'info'); return; }
      else this.selected.push(id);
      this.pickedBanner = false;
      rerender();
    }));
    main.querySelectorAll('[data-trash]').forEach((btn) => btn.addEventListener('click', () => {
      const id = btn.dataset.trash;
      liteUpdateIdeas([id], { status: 'trashed', trashedAt: new Date().toISOString() });
      this.selected = this.selected.filter((x) => x !== id);
      // Keep the pick count steady when the doctor swaps one out.
      this.pinned = this.pinned.filter((x) => x !== id);
      if (this.pickedBanner) {
        const swap = litePickIdeas(specialty, 1, this.selected);
        this.selected.push(...swap);
        this.pinned.push(...swap);
        if (swap.length) showToast('Swapped in a different idea.', 'info');
      }
      rerender();
    }));
    main.querySelector('#lite-write').addEventListener('click', () => this.startTrip(profile));
  },

  startTrip(profile) {
    const all = getIdeaMateIdeas();
    const ideas = this.selected.map((id) => all.find((idea) => idea.id === id)).filter(Boolean)
      .map((idea) => ({ id: idea.id, title: idea.title, description: idea.description || '', evidence: idea.evidence || '', category: idea.category || '', subcategory: idea.subcategory || '' }));
    if (!ideas.length) return;
    liteSaveTrip({ ideas: ideas.map((idea) => ({ ...idea, answer: '' })), stage: 'answer', prompt: '', promptEdited: false, createdAt: new Date().toISOString(), sentAt: null });
    this.selected = [];
    this.pinned = [];
    this.pickedBanner = false;
    this.go('write');
  },

  /* ----- Write: the one trip to ChatGPT ----- */

  renderWrite(main, profile) {
    const trip = liteGetTrip();
    if (!trip) { this.go('ideas'); return; }
    const stage = trip.stage || (trip.parsed ? 'review' : 'send');
    if (stage === 'answer') { this.renderAnswers(main, profile, trip); return; }
    if (stage === 'review') { this.renderReview(main, profile, trip); return; }
    if (!trip.prompt) {
      trip.prompt = liteBuildPrompt(profile, trip.ideas);
      liteSaveTrip(trip);
    }
    const sent = Boolean(trip.sentAt);
    const n = trip.ideas.length;
    const answered = trip.ideas.filter((idea) => String(idea.answer || '').trim()).length;

    main.innerHTML = `
      <div class="lite-page lite-page-write">
        <button class="lite-back" id="lite-trip-cancel">← Cancel</button>
        <div class="lite-progress" aria-label="Step 2 of 3"><span class="done"></span><span class="on"></span><span></span></div>
        <section class="lite-hello">
          <h1>Let’s get ${n} ${n === 1 ? 'script' : 'scripts'} written</h1>
          <p>I’ve turned ${answered ? `your ${answered === 1 ? 'answer' : 'answers'}` : 'the questions'} into instructions. ChatGPT (free is fine) does the writing. You just carry them over and back.</p>
        </section>
        <ol class="lite-steps">
          <li class="lite-step ${sent ? 'done' : 'current'}">
            <div class="lite-step-num">${sent ? '✓' : '1'}</div>
            <div class="lite-step-body">
              <h3>Send to ChatGPT</h3>
              <p>I’ll copy the instructions and open ChatGPT. Paste them in the message box and press send.</p>
              <details class="lite-details"><summary>${n} ${n === 1 ? 'question' : 'questions'} included${answered ? ` · ${answered} with your answer` : ''}</summary><ul>${trip.ideas.map((idea) => `<li>${escapeHtml(idea.title)}${String(idea.answer || '').trim() ? ' <span class="lite-ans-tag">your answer</span>' : ''}</li>`).join('')}</ul></details>
              <details class="lite-details lite-prompt-box" id="lite-prompt-box">
                <summary>See or edit the prompt${trip.promptEdited ? ' · edited' : ''}</summary>
                <textarea id="lite-prompt-edit" class="lite-textarea lite-prompt-text" rows="12" spellcheck="false">${escapeHtml(trip.prompt)}</textarea>
                <div class="lite-prompt-tools"><span id="lite-prompt-saved" class="lite-muted">Changes save automatically.</span><button class="lite-link" id="lite-prompt-reset" ${trip.promptEdited ? '' : 'hidden'}>Undo my edits</button></div>
              </details>
              <div class="lite-actions">
                <button class="lite-btn ${sent ? 'lite-btn-secondary' : 'lite-btn-primary'}" id="lite-send">${sent ? 'Copy & open again' : 'Copy & open ChatGPT ↗'}</button>
                <button class="lite-btn lite-btn-ghost" id="lite-edit-answers">← Change my answers</button>
              </div>
            </div>
          </li>
          <li class="lite-step ${sent ? 'current' : ''}">
            <div class="lite-step-num">2</div>
            <div class="lite-step-body">
              <h3>Bring the reply back</h3>
              <p>When ChatGPT finishes, tap <strong>Copy</strong> on its code box, come back, and paste it here.</p>
              <div class="lite-actions"><button class="lite-btn ${sent ? 'lite-btn-primary' : 'lite-btn-secondary'}" id="lite-paste-btn">📋 Paste ChatGPT’s reply</button></div>
              <textarea id="lite-paste" class="lite-textarea" rows="4" placeholder="…or long-press here and paste"></textarea>
              <div id="lite-paste-error" class="lite-error hidden" role="alert"></div>
            </div>
          </li>
          <li class="lite-step">
            <div class="lite-step-num">3</div>
            <div class="lite-step-body"><h3>Check, then I schedule</h3><p>You read the scripts and change anything you like. Then they land on your calendar.</p></div>
          </li>
        </ol>
      </div>`;

    let importing = false;
    const tryImport = (text) => {
      if (importing) return;
      const errorBox = main.querySelector('#lite-paste-error');
      try {
        const parsed = liteParseReply(text, trip);
        importing = true;
        errorBox.classList.add('hidden');
        const next = { ...liteGetTrip(), parsed, stage: 'review' };
        liteSaveTrip(next);
        const withCaption = parsed.filter((item) => item.caption).length;
        liteThink(main, {
          title: 'Reading ChatGPT’s reply…',
          steps: [`Found ${parsed.length} ${parsed.length === 1 ? 'script' : 'scripts'}`, 'Matching each one to its patient question', 'Checking hooks and closing lines', withCaption === parsed.length ? 'Captions are all there' : `Captions found for ${withCaption} of ${parsed.length}`],
          stepMs: 420
        }).then(() => this.renderReview(main, profile, next));
      } catch (error) {
        const fix = 'Please send the complete JSON again in one code block.';
        errorBox.innerHTML = `<strong>Hmm, that didn’t work.</strong> ${escapeHtml(error.message)}<button class="lite-btn lite-btn-ghost lite-btn-sm" id="lite-copy-fix">Copy a message for ChatGPT</button>`;
        errorBox.classList.remove('hidden');
        errorBox.querySelector('#lite-copy-fix').addEventListener('click', () => liteCopy(fix, 'Copied. Paste it to ChatGPT and send.'));
      }
    };

    main.querySelector('#lite-trip-cancel').addEventListener('click', () => this.cancelTrip());
    const promptArea = main.querySelector('#lite-prompt-edit');
    let promptTimer = null;
    promptArea.addEventListener('input', () => {
      clearTimeout(promptTimer);
      promptTimer = setTimeout(() => {
        liteSaveTrip({ ...liteGetTrip(), prompt: promptArea.value, promptEdited: true });
        main.querySelector('#lite-prompt-saved').textContent = 'Saved. ChatGPT gets your version.';
        main.querySelector('#lite-prompt-reset').hidden = false;
      }, 300);
    });
    main.querySelector('#lite-prompt-reset').addEventListener('click', () => {
      const latest = liteGetTrip();
      liteSaveTrip({ ...latest, prompt: liteBuildPrompt(profile, latest.ideas), promptEdited: false });
      this.renderWrite(main, profile);
      main.querySelector('#lite-prompt-box')?.setAttribute('open', '');
    });
    main.querySelector('#lite-edit-answers').addEventListener('click', () => {
      const latest = liteGetTrip();
      if (latest.promptEdited && !confirm('Going back rebuilds the prompt from your answers, so your prompt edits will be replaced. Continue?')) return;
      liteSaveTrip({ ...latest, stage: 'answer' });
      this.renderWrite(main, profile);
    });
    main.querySelector('#lite-send').addEventListener('click', async () => {
      clearTimeout(promptTimer);
      const latest = { ...liteGetTrip(), prompt: promptArea.value };
      await liteCopy(latest.prompt, 'Instructions copied. Paste them into ChatGPT and send.');
      window.open('https://chatgpt.com/', '_blank', 'noopener');
      liteSaveTrip({ ...latest, sentAt: new Date().toISOString() });
      setTimeout(() => this.renderWrite(main, profile), 400);
    });
    main.querySelector('#lite-paste-btn').addEventListener('click', async () => {
      try {
        const text = await navigator.clipboard.readText();
        if (text && text.trim()) { tryImport(text); return; }
        showToast('Your clipboard is empty. Copy ChatGPT’s reply first.', 'info');
      } catch {
        showToast('Paste the reply into the box below.', 'info');
      }
      main.querySelector('#lite-paste').focus();
    });
    const area = main.querySelector('#lite-paste');
    area.addEventListener('paste', () => setTimeout(() => tryImport(area.value), 0));
    area.addEventListener('input', () => { if (area.value.trim().endsWith('}') || area.value.trim().endsWith('```')) tryImport(area.value); });
  },

  cancelTrip() {
    if (!confirm('Cancel these scripts? Your ideas stay in the idea list.')) return;
    liteSaveTrip(null);
    this.go('ideas');
  },

  /* Step 1: the doctor answers each patient question in their own words. */
  renderAnswers(main, profile, trip) {
    const n = trip.ideas.length;
    main.innerHTML = `
      <div class="lite-page lite-page-write">
        <button class="lite-back" id="lite-trip-cancel">← Cancel</button>
        <div class="lite-progress" aria-label="Step 1 of 3"><span class="on"></span><span></span><span></span></div>
        <section class="lite-hello">
          <h1>How would you answer ${n === 1 ? 'this' : 'these'}?</h1>
          <p>Write it the way you’d say it to a patient: a few lines or bullet points is plenty. I’ll shape it into a script that sounds like you. Leave one blank and I’ll handle it.</p>
        </section>
        <div class="lite-answers">
          ${trip.ideas.map((idea, i) => `
            <section class="lite-card lite-answer" style="animation-delay:${i * 70}ms">
              <div class="lite-card-kicker">Question ${i + 1} of ${n}</div>
              <h2>${escapeHtml(idea.title)}</h2>
              ${idea.description && !/^Research priority/i.test(idea.description) ? `<p class="lite-answer-hint">${escapeHtml(idea.description)}</p>` : ''}
              <textarea class="lite-textarea" data-answer="${i}" rows="4" placeholder="e.g. Most of the time it’s… I tell my patients to… See a doctor straight away if…">${escapeHtml(idea.answer || '')}</textarea>
            </section>`).join('')}
        </div>
        <div class="lite-actions lite-actions-center">
          <button class="lite-btn lite-btn-primary lite-btn-lg" id="lite-answers-done">Make my ChatGPT prompt →</button>
        </div>
        <p class="lite-footnote">Your answers save as you type.</p>
      </div>`;

    const save = () => {
      const latest = liteGetTrip() || trip;
      main.querySelectorAll('[data-answer]').forEach((area) => {
        const idea = latest.ideas[Number(area.dataset.answer)];
        if (idea) idea.answer = area.value;
      });
      liteSaveTrip(latest);
      return latest;
    };
    let timer = null;
    main.querySelectorAll('[data-answer]').forEach((area) => area.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(save, 300); }));
    main.querySelector('#lite-trip-cancel').addEventListener('click', () => this.cancelTrip());
    main.querySelector('#lite-answers-done').addEventListener('click', () => {
      clearTimeout(timer);
      const latest = save();
      liteSaveTrip({ ...latest, stage: 'send', prompt: liteBuildPrompt(profile, latest.ideas), promptEdited: false });
      window.scrollTo(0, 0);
      this.renderWrite(main, profile);
    });
  },

  /* Step 3: read and edit every script before anything is scheduled. */
  renderReview(main, profile, trip) {
    const parsed = trip.parsed || [];
    const editing = this.reviewEditing ?? null;
    const n = parsed.length;

    const view = (item, i) => `
      <section class="lite-card lite-review-card" data-card="${i}">
        <div class="lite-card-kicker">Script ${i + 1} of ${n}<span class="lite-chip">${escapeHtml(item.format || 'Reel')}</span></div>
        <h2>${escapeHtml(item.title)}</h2>
        <div class="lite-script">${item.hook ? `<p class="lite-script-hook">${liteFormatScript(item.hook)}</p>` : ''}<p>${liteFormatScript(item.script)}</p>${item.cta ? `<p class="lite-script-cta">${liteFormatScript(item.cta)}</p>` : ''}</div>
        ${item.caption ? `<details class="lite-details"><summary>Caption</summary><div class="lite-caption">${escapeHtml(item.caption).replace(/\n/g, '<br>')}</div></details>` : ''}
        <div class="lite-actions">
          <button class="lite-btn lite-btn-secondary" data-edit="${i}">✎ Edit</button>
          <button class="lite-btn lite-btn-ghost" data-drop="${i}">Don’t use this one</button>
        </div>
      </section>`;
    const form = (item, i) => `
      <section class="lite-card lite-review-card editing" data-card="${i}">
        <div class="lite-card-kicker">Editing script ${i + 1}</div>
        <label class="lite-label" for="lr-title">Title</label><input id="lr-title" class="lite-input" value="${escapeHtml(item.title)}">
        <label class="lite-label" for="lr-hook">Opening line</label><textarea id="lr-hook" class="lite-textarea" rows="2">${escapeHtml(item.hook)}</textarea>
        <label class="lite-label" for="lr-body">Script</label><textarea id="lr-body" class="lite-textarea" rows="9">${escapeHtml(item.script)}</textarea>
        <label class="lite-label" for="lr-cta">Closing line</label><textarea id="lr-cta" class="lite-textarea" rows="2">${escapeHtml(item.cta)}</textarea>
        <label class="lite-label" for="lr-caption">Caption</label><textarea id="lr-caption" class="lite-textarea" rows="4">${escapeHtml(item.caption)}</textarea>
        <div class="lite-actions"><button class="lite-btn lite-btn-ghost" id="lr-cancel">Cancel</button><button class="lite-btn lite-btn-primary" id="lr-save">Save changes</button></div>
      </section>`;

    main.innerHTML = `
      <div class="lite-page lite-page-write">
        <button class="lite-back" id="lite-review-back">← Paste a different reply</button>
        <div class="lite-progress" aria-label="Step 3 of 3"><span class="done"></span><span class="done"></span><span class="on"></span></div>
        <section class="lite-hello">
          <h1>${n ? `Your ${n} ${n === 1 ? 'script is' : 'scripts are'} here` : 'No scripts left'}</h1>
          <p>${n ? 'Read them over and tap <strong>Edit</strong> to change anything. Nothing is scheduled until you say so.' : 'You removed every script. Paste a different reply, or cancel.'}</p>
        </section>
        ${parsed.map((item, i) => (i === editing ? form(item, i) : view(item, i))).join('')}
        <div class="lite-actions lite-actions-center">
          ${n ? `<button class="lite-btn lite-btn-primary lite-btn-lg" id="lite-schedule" ${editing !== null ? 'disabled' : ''}>Looks good, schedule ${n === 1 ? 'it' : 'them'} →</button>` : '<button class="lite-btn lite-btn-secondary" id="lite-review-cancel">Cancel these scripts</button>'}
        </div>
        ${editing !== null ? '<p class="lite-footnote">Save or cancel your edit first.</p>' : ''}
      </div>`;

    const rerender = () => this.renderReview(main, profile, liteGetTrip());
    const update = (fn) => { const latest = liteGetTrip(); fn(latest.parsed); liteSaveTrip(latest); };

    main.querySelector('#lite-review-back').addEventListener('click', () => {
      if (!confirm('Go back and paste a different reply? Edits to these scripts will be lost.')) return;
      this.reviewEditing = null;
      liteSaveTrip({ ...liteGetTrip(), parsed: null, stage: 'send' });
      this.renderWrite(main, profile);
    });
    main.querySelector('#lite-review-cancel')?.addEventListener('click', () => this.cancelTrip());
    main.querySelectorAll('[data-edit]').forEach((btn) => btn.addEventListener('click', () => {
      this.reviewEditing = Number(btn.dataset.edit);
      rerender();
      main.querySelector(`[data-card="${this.reviewEditing}"]`)?.scrollIntoView({ block: 'start', behavior: 'smooth' });
    }));
    main.querySelectorAll('[data-drop]').forEach((btn) => btn.addEventListener('click', () => {
      const i = Number(btn.dataset.drop);
      update((list) => list.splice(i, 1));
      showToast('Removed. That idea stays in your list for next time.', 'info');
      rerender();
    }));
    main.querySelector('#lr-cancel')?.addEventListener('click', () => { this.reviewEditing = null; rerender(); });
    main.querySelector('#lr-save')?.addEventListener('click', () => {
      const i = this.reviewEditing;
      update((list) => {
        Object.assign(list[i], {
          title: main.querySelector('#lr-title').value.trim() || list[i].title,
          hook: main.querySelector('#lr-hook').value.trim(),
          script: main.querySelector('#lr-body').value.trim(),
          cta: main.querySelector('#lr-cta').value.trim(),
          caption: main.querySelector('#lr-caption').value.trim()
        });
      });
      this.reviewEditing = null;
      showToast('Saved.', 'success');
      rerender();
    });
    main.querySelector('#lite-schedule')?.addEventListener('click', (event) => {
      event.currentTarget.disabled = true;
      const latest = liteGetTrip();
      this.reviewEditing = null;
      this.finishTrip(main, latest.parsed, latest);
    });
  },

  async finishTrip(main, parsed, trip) {
    const profile = await db.getProfile();
    const freq = liteFrequency(profile);
    const [created] = await Promise.all([
      liteSaveScripts(parsed, trip),
      liteThink(main, {
        title: `Arranging ${parsed.length} ${parsed.length === 1 ? 'post' : 'posts'} on your calendar…`,
        steps: [`Reading your ${parsed.length} ${parsed.length === 1 ? 'script' : 'scripts'}`, 'Spacing out similar formats so no two feel the same back to back', `Finding your next free days (${freq.label.toLowerCase()})`, 'Attaching a caption to each post']
      })
    ]);
    liteSaveTrip(null);
    const missing = trip.ideas.length - created.length;
    main.innerHTML = `
      <div class="lite-page lite-page-done">
        <div class="lite-burst" aria-hidden="true">✨</div>
        <h1>Done! ${created.length} ${created.length === 1 ? 'post is' : 'posts are'} scheduled.</h1>
        <p>Scripts and captions are ready. I’ll show you what to film on the day.${missing > 0 ? ` (${missing} ${missing === 1 ? 'idea wasn’t' : 'ideas weren’t'} scripted this time. ${missing === 1 ? 'It stays' : 'They stay'} in your idea list.)` : ''}</p>
        <div class="lite-list lite-list-reveal">${created.map((reel, index) => `<div class="lite-placed" style="animation-delay:${index * 110}ms">${this.rowHtml(reel)}${reel.lite_why ? `<p class="lite-why lite-placed-why">✦ ${escapeHtml(liteDayLabel(reel.scheduled_date))}: ${escapeHtml(reel.lite_why)}</p>` : ''}</div>`).join('')}</div>
        <div class="lite-actions lite-actions-center">
          <button class="lite-btn lite-btn-secondary" id="lite-done-cal">See calendar</button>
          <button class="lite-btn lite-btn-primary" id="lite-done-home">Back to home</button>
        </div>
      </div>`;
    this.bindCommon(main);
    main.querySelector('#lite-done-cal').addEventListener('click', () => this.go('calendar'));
    main.querySelector('#lite-done-home').addEventListener('click', () => this.go('home'));
    if (!localStorage.getItem('cm_lite_first_batch')) {
      localStorage.setItem('cm_lite_first_batch', '1');
      setTimeout(() => showInstallPrompt(), 1800);
    }
  },

  /* ----- Calendar ----- */

  async renderCalendar(main, profile) {
    const reels = (await db.getScheduledReels()).filter((reel) => reel.status !== 'archived' && reel.scheduled_date);
    const today = liteToday();
    const upcoming = reels.filter((reel) => reel.scheduled_date >= today).sort((a, b) => a.scheduled_date.localeCompare(b.scheduled_date));
    const recent = reels.filter((reel) => reel.scheduled_date < today && reel.status === 'posted').sort((a, b) => b.scheduled_date.localeCompare(a.scheduled_date)).slice(0, 6);
    const freq = liteFrequency(profile);

    const weekStart = (dateStr) => {
      const d = liteParseDate(dateStr);
      d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
      return formatDateForInput(d);
    };
    const thisWeek = weekStart(today);
    const groups = [];
    upcoming.forEach((reel) => {
      const key = weekStart(reel.scheduled_date);
      let group = groups.find((g) => g.key === key);
      if (!group) { group = { key, reels: [] }; groups.push(group); }
      group.reels.push(reel);
    });
    const weekLabel = (key) => {
      const diff = Math.round((liteParseDate(key) - liteParseDate(thisWeek)) / (7 * 86400000));
      if (diff === 0) return 'This week';
      if (diff === 1) return 'Next week';
      return `Week of ${liteParseDate(key).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`;
    };

    main.innerHTML = `
      <div class="lite-page">
        <section class="lite-hello">
          <h1>Your posting plan</h1>
          <p>Posting ${escapeHtml(freq.label.toLowerCase())}. <button class="lite-link" id="lite-change-freq">Change</button></p>
        </section>
        ${groups.length ? groups.map((group) => `
          <section class="lite-section">
            <div class="lite-section-head"><h3>${weekLabel(group.key)}</h3><span class="lite-count">${group.reels.length} ${group.reels.length === 1 ? 'post' : 'posts'}</span></div>
            <div class="lite-list">${group.reels.map((reel) => this.rowHtml(reel)).join('')}</div>
          </section>`).join('') : `
          <div class="lite-card lite-card-cta">
            <h2>Nothing scheduled yet</h2>
            <p>Pick a few ideas and I’ll fill your calendar.</p>
            <div class="lite-actions"><button class="lite-btn lite-btn-primary" data-act="pick-week">Line up ${freq.perWeek} posts →</button></div>
          </div>`}
        ${groups.length ? `<div class="lite-actions lite-actions-center"><button class="lite-btn lite-btn-secondary" data-act="pick-week">+ Add more posts</button></div>` : ''}
        ${recent.length ? `<section class="lite-section lite-section-muted"><div class="lite-section-head"><h3>Recently posted</h3></div><div class="lite-list">${recent.map((reel) => this.rowHtml(reel)).join('')}</div></section>` : ''}
      </div>`;
    this.bindCommon(main);
    main.querySelector('#lite-change-freq').addEventListener('click', () => this.openSettings());
  },

  /* ----- Sheets ----- */

  openScript(reel) {
    this.app.openModal('custom', {
      title: liteDayLabel(reel.scheduled_date),
      render: (body, close) => {
        const fullScript = [reel.hook, reel.script, reel.cta].filter(Boolean).join('\n\n');
        const caption = reel.caption || buildCaption(reel);
        const view = () => {
          body.innerHTML = `
            <div class="lite-sheet">
              <div class="lite-sheet-meta"><span class="lite-chip">${escapeHtml(reel.format || 'Reel')}</span>${reel.estimated_duration ? `<span>~${escapeHtml(reel.estimated_duration)}</span>` : ''}</div>
              <h2 class="lite-sheet-title">${escapeHtml(reel.title)}</h2>
              <div class="lite-script">${reel.hook ? `<p class="lite-script-hook">${liteFormatScript(reel.hook)}</p>` : ''}<p>${liteFormatScript(reel.script)}</p>${reel.cta ? `<p class="lite-script-cta">${liteFormatScript(reel.cta)}</p>` : ''}</div>
              <div class="lite-sheet-block"><div class="lite-sheet-label">Caption</div><div class="lite-caption">${escapeHtml(caption).replace(/\n/g, '<br>')}</div></div>
              <div class="lite-actions">
                <button class="lite-btn lite-btn-primary" id="ls-copy-script">Copy script</button>
                <button class="lite-btn lite-btn-secondary" id="ls-copy-caption">Copy caption</button>
              </div>
              <div class="lite-sheet-more">
                <button class="lite-link" id="ls-edit">Edit</button>
                <label class="lite-link lite-move">Move to another day<input type="date" id="ls-date" value="${escapeHtml(reel.scheduled_date)}" min="${liteToday()}"></label>
                <button class="lite-link lite-link-danger" id="ls-delete">Delete</button>
              </div>
            </div>`;
          body.querySelector('#ls-copy-script').addEventListener('click', () => liteCopy(fullScript, 'Script copied.'));
          body.querySelector('#ls-copy-caption').addEventListener('click', () => liteCopy(caption, 'Caption copied.'));
          body.querySelector('#ls-edit').addEventListener('click', edit);
          body.querySelector('#ls-date').addEventListener('change', async (event) => {
            if (!event.target.value) return;
            const newDate = event.target.value;
            const sameDay = (await db.getScheduledReels()).filter((other) => other.id !== reel.id && other.status !== 'archived' && other.scheduled_date === newDate).length;
            await db.saveScheduledReel({ ...reel, scheduled_date: newDate, date_set_by_user: true, updated_at: new Date().toISOString() });
            showToast(sameDay ? `Moved to ${liteDayLabel(newDate)}. You’ll have ${sameDay + 1} posts that day, and that’s fine.` : `Moved to ${liteDayLabel(newDate)}.`, 'success');
            close();
            this.go(this.tab);
          });
          body.querySelector('#ls-delete').addEventListener('click', async () => {
            if (!confirm('Delete this post and its script? This can’t be undone.')) return;
            await db.deleteScheduledReel(reel.id);
            showToast('Post deleted.', 'success');
            close();
            this.go(this.tab);
          });
        };
        const edit = () => {
          body.innerHTML = `
            <div class="lite-sheet">
              <label class="lite-label" for="ls-title">Title</label><input id="ls-title" class="lite-input" value="${escapeHtml(reel.title)}">
              <label class="lite-label" for="ls-hook">Opening line</label><textarea id="ls-hook" class="lite-textarea" rows="2">${escapeHtml(reel.hook || '')}</textarea>
              <label class="lite-label" for="ls-body">Script</label><textarea id="ls-body" class="lite-textarea" rows="9">${escapeHtml(reel.script || '')}</textarea>
              <label class="lite-label" for="ls-cta">Closing line</label><textarea id="ls-cta" class="lite-textarea" rows="2">${escapeHtml(reel.cta || '')}</textarea>
              <label class="lite-label" for="ls-caption">Caption</label><textarea id="ls-caption" class="lite-textarea" rows="4">${escapeHtml(caption)}</textarea>
              <div class="lite-actions"><button class="lite-btn lite-btn-ghost" id="ls-cancel">Cancel</button><button class="lite-btn lite-btn-primary" id="ls-save">Save</button></div>
            </div>`;
          body.querySelector('#ls-cancel').addEventListener('click', view);
          body.querySelector('#ls-save').addEventListener('click', async () => {
            Object.assign(reel, {
              title: body.querySelector('#ls-title').value.trim() || reel.title,
              hook: body.querySelector('#ls-hook').value.trim(),
              script: body.querySelector('#ls-body').value.trim(),
              cta: body.querySelector('#ls-cta').value.trim(),
              caption: body.querySelector('#ls-caption').value.trim(),
              updated_at: new Date().toISOString()
            });
            await db.saveScheduledReel(reel);
            showToast('Saved.', 'success');
            close();
            this.go(this.tab);
          });
        };
        view();
      }
    });
  },

  async openSettings() {
    const profile = await db.getProfile();
    const specialty = liteMatchSpecialty(profile.specialty);
    const freq = liteFrequency(profile);
    this.app.openModal('custom', {
      title: 'Your settings',
      render: (body, close) => {
        body.innerHTML = `
          <form class="lite-sheet" id="lite-settings">
            <label class="lite-label" for="lst-name">Your name</label><input id="lst-name" class="lite-input" value="${escapeHtml(profile.name || '')}" placeholder="Dr. Ananya Shah">
            <label class="lite-label" for="lst-specialty">Specialty</label>
            <select id="lst-specialty" class="lite-input">${LITE_SPECIALTIES.map((s) => `<option ${s === specialty ? 'selected' : ''}>${escapeHtml(s)}</option>`).join('')}</select>
            <label class="lite-label" for="lst-language">Language of your videos</label>
            <select id="lst-language" class="lite-input">${LITE_LANGUAGES.map((l) => `<option ${l === (profile.language || 'English') ? 'selected' : ''}>${l}</option>`).join('')}</select>
            <label class="lite-label">How often to post</label>
            <div class="lite-chips" id="lst-freq">${LITE_FREQUENCIES.map((f) => `<button type="button" class="lite-choice ${f.perWeek === freq.perWeek ? 'active' : ''}" data-per="${f.perWeek}">${f.label}</button>`).join('')}</div>
            <label class="lite-label" for="lst-length">Video length</label>
            <select id="lst-length" class="lite-input">${LITE_LENGTHS.map((l) => `<option ${l === (LITE_LENGTHS.includes(profile.reelLength) ? profile.reelLength : '40s') ? 'selected' : ''}>${l}</option>`).join('')}</select>
            <div class="lite-actions"><button class="lite-btn lite-btn-primary" type="submit">Save</button></div>
            <div class="lite-sheet-block lite-pro-box">
              <div><strong>Want more features?</strong><p>Pro adds trial reels, card-by-card script review, notes, a script library, cloud sync and fine-grained controls. It’s free too. Your posts and ideas come with you, and you can switch back anytime.</p></div>
              <button type="button" class="lite-btn lite-btn-secondary" id="lst-pro">Check out Pro ⚡</button>
            </div>
            <div class="lite-sheet-more"><button type="button" class="lite-link" id="lst-tour">Replay the tour</button><button type="button" class="lite-link" id="lst-install">Add to home screen</button><button type="button" class="lite-link" id="lst-backup">Download a backup</button></div>
          </form>`;
        let per = freq.perWeek;
        body.querySelectorAll('[data-per]').forEach((btn) => btn.addEventListener('click', () => {
          per = Number(btn.dataset.per);
          body.querySelectorAll('[data-per]').forEach((b) => b.classList.toggle('active', b === btn));
        }));
        body.querySelector('#lite-settings').addEventListener('submit', async (event) => {
          event.preventDefault();
          const chosen = LITE_FREQUENCIES.find((f) => f.perWeek === per) || LITE_FREQUENCIES[1];
          const latest = await db.getProfile();
          const name = body.querySelector('#lst-name').value.trim();
          await db.saveProfile({
            ...latest, name, specialty: body.querySelector('#lst-specialty').value, language: body.querySelector('#lst-language').value,
            reelLength: body.querySelector('#lst-length').value, litePostsPerWeek: chosen.perWeek, postingDays: chosen.days
          });
          localStorage.setItem('ideamate_specialty', body.querySelector('#lst-specialty').value);
          const sideName = document.getElementById('sidebar-dr-name');
          if (sideName) sideName.textContent = name || 'Doctor Workspace';
          showToast('Settings saved.', 'success');
          close();
          this.go(this.tab);
        });
        body.querySelector('#lst-pro').addEventListener('click', () => window.dispatchEvent(new CustomEvent('contentmate-set-mode', { detail: { mode: 'pro' } })));
        body.querySelector('#lst-tour').addEventListener('click', () => { close(); this.startTour(); });
        body.querySelector('#lst-install').addEventListener('click', () => { close(); window.dispatchEvent(new CustomEvent('contentmate-show-install-prompt')); });
        body.querySelector('#lst-backup').addEventListener('click', async () => {
          const data = await db.exportFullDatabase();
          const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
          const link = document.createElement('a');
          link.href = URL.createObjectURL(blob);
          link.download = `content-mate-backup-${liteToday()}.json`;
          link.click();
          setTimeout(() => URL.revokeObjectURL(link.href), 1000);
        });
      }
    });
  },

  /* ----- First run ----- */

  async renderOnboarding(profile) {
    const draft = {
      name: profile.name || '', phone: profile.phone || '', language: LITE_LANGUAGES.includes(profile.language) ? profile.language : 'English',
      specialty: profile.specialty ? liteMatchSpecialty(profile.specialty) : '', perWeek: 3
    };
    this.root.innerHTML = '<div class="lite-onboard" id="lite-onboard"></div>';
    const box = this.root.querySelector('#lite-onboard');

    const stepOne = () => {
      box.innerHTML = `
        <div class="lite-onboard-card">
          <img src="favicon.svg" alt="" class="lite-onboard-logo">
          <p class="lite-eyebrow">Content Mate Lite</p>
          <h1>Meet your content intern.</h1>
          <p class="lite-onboard-sub">I find ideas, prepare the scripts and plan your posting days. You just film.</p>
          <form id="lite-ob-form" class="lite-onboard-form">
            <label class="lite-label" for="lob-name">Your name</label>
            <input id="lob-name" class="lite-input" value="${escapeHtml(draft.name)}" placeholder="e.g. Dr. Ananya Shah" required autocomplete="name">
            <label class="lite-label" for="lob-specialty">Your specialty</label>
            <select id="lob-specialty" class="lite-input" required><option value="">Choose your specialty</option>${LITE_SPECIALTIES.map((s) => `<option ${s === draft.specialty ? 'selected' : ''}>${escapeHtml(s)}</option>`).join('')}</select>
            <label class="lite-label" for="lob-phone">Phone number</label>
            <input id="lob-phone" type="tel" class="lite-input" value="${escapeHtml(draft.phone)}" placeholder="e.g. +91 98765 43210" required autocomplete="tel">
            <label class="lite-label" for="lob-language">Language of your videos</label>
            <select id="lob-language" class="lite-input">${LITE_LANGUAGES.map((l) => `<option ${l === draft.language ? 'selected' : ''}>${l}</option>`).join('')}</select>
            <button class="lite-btn lite-btn-primary lite-btn-lg" type="submit">Find me ideas →</button>
          </form>
          <button class="lite-link lite-onboard-pro" id="lob-pro">I’m a power user, open the full version (Pro)</button>
        </div>`;
      box.querySelector('#lite-ob-form').addEventListener('submit', (event) => {
        event.preventDefault();
        draft.name = box.querySelector('#lob-name').value.trim();
        draft.specialty = box.querySelector('#lob-specialty').value;
        draft.phone = box.querySelector('#lob-phone').value.trim();
        draft.language = box.querySelector('#lob-language').value;
        stepTwo();
      });
      box.querySelector('#lob-pro').addEventListener('click', () => {
        window.dispatchEvent(new CustomEvent('contentmate-set-mode', { detail: { mode: 'pro' } }));
      });
    };

    const stepTwo = () => {
      const { bank } = liteGetIdeas(draft.specialty);
      box.innerHTML = `
        <div class="lite-onboard-card">
          <div id="lob-searching"></div>
          <div id="lob-found" class="lite-found hidden">
            <p class="lite-eyebrow">Found them</p>
            <h1>${bank.length} questions your patients are asking.</h1>
            <div class="lite-preview">${bank.slice(0, 4).map((idea, i) => `<div class="lite-preview-item" style="animation-delay:${i * 120}ms">“${escapeHtml(idea.title)}”</div>`).join('')}</div>
            <h3 class="lite-onboard-q">How often do you want to post?</h3>
            <div class="lite-chips">${LITE_FREQUENCIES.map((f) => `<button type="button" class="lite-choice ${f.perWeek === draft.perWeek ? 'active' : ''}" data-per="${f.perWeek}">${f.label}</button>`).join('')}</div>
            <p class="lite-onboard-hint">Most doctors start with 3× a week. You can change it anytime.</p>
            <button class="lite-btn lite-btn-primary lite-btn-lg" id="lob-go">Pick my first week →</button>
          </div>
        </div>`;
      const searching = box.querySelector('#lob-searching');
      liteThink(searching, {
        title: `Getting to know ${draft.specialty}…`,
        steps: [`Opening the ${draft.specialty} question bank`, 'Sorting by what patients ask most', 'Setting aside a starter set for you'],
        stepMs: 420
      }).then(() => {
        searching.classList.add('hidden');
        box.querySelector('#lob-found')?.classList.remove('hidden');
      });
      box.querySelectorAll('[data-per]').forEach((btn) => btn.addEventListener('click', () => {
        draft.perWeek = Number(btn.dataset.per);
        box.querySelectorAll('[data-per]').forEach((b) => b.classList.toggle('active', b === btn));
      }));
      box.querySelector('#lob-go').addEventListener('click', finish);
    };

    const finish = async () => {
      const chosen = LITE_FREQUENCIES.find((f) => f.perWeek === draft.perWeek) || LITE_FREQUENCIES[1];
      const latest = await db.getProfile();
      await db.saveProfile({
        ...latest, name: draft.name, specialty: draft.specialty, phone: draft.phone, language: draft.language, audience: latest.audience || 'Patients',
        reelLength: LITE_LENGTHS.includes(latest.reelLength) ? latest.reelLength : '40s', litePostsPerWeek: chosen.perWeek,
        postingDays: chosen.days, appMode: 'lite', onboarded: true, tutorialSeen: true
      });
      localStorage.setItem('ideamate_specialty', draft.specialty);
      localStorage.setItem('ideamate_welcome_seen_v2', '1');
      submitOnboardingLead({ ...draft, audience: 'Patients', mode: 'lite' });
      this.root.innerHTML = '';
      this.selected = litePickIdeas(draft.specialty, chosen.perWeek);
      this.pinned = [...this.selected];
      this.pickedBanner = true;
      await this.go('ideas');
      setTimeout(() => this.startTour(), 500);
    };

    stepOne();
  }
};
