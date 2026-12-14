/**
 * Content OS for Doctors — Intelligent Auto-Scheduler
 * Balances content formats and medical topics across calendar days.
 * New reels go into the next free slot; nothing already planned moves unless
 * the doctor asks to tidy the schedule.
 */

import { db } from './db.js';
import { getFormatById } from './formats.js';
import { uuidv4, formatDateForInput, getSystemDate } from './utils.js';

/**
 * Returns an array of target posting dates starting from startDate,
 * matching the doctor's posting schedule (e.g. Mon/Wed/Fri or Daily).
 */
export function getNextPostingDates(startDate, count, postingDays = ['Mon', 'Wed', 'Fri']) {
  const dates = [];
  let current = new Date(startDate);
  current.setHours(0, 0, 0, 0);

  const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const allowAllDays = !postingDays || postingDays.length === 0 || postingDays.includes('Daily');

  let safetyCount = 0;
  while (dates.length < count && safetyCount < 365) {
    const dayName = dayNames[current.getDay()];

    if (allowAllDays || postingDays.includes(dayName)) {
      dates.push(formatDateForInput(current));
    }
    current.setDate(current.getDate() + 1);
    safetyCount++;
  }

  return dates;
}

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function isPostingDay(date, postingDays) {
  if (!postingDays || postingDays.length === 0 || postingDays.includes('Daily')) return true;
  return postingDays.includes(DAY_NAMES[date.getDay()]);
}

/** Which daily limit a reel counts against: main reels have their own, everything else is a trial. */
export function reelKind(reel) {
  return reel?.is_main_reel === true ? 'main' : 'trial';
}

const DEFAULT_DAILY_CAP = { main: 1, trial: 2 };

/**
 * The doctor's daily limit (1-3) for one kind of reel: 'main' or 'trial'.
 * Only automatic scheduling obeys it. A date the doctor picks by hand is
 * always allowed, even past the limit.
 */
export function getDailyCap(profile, kind = 'trial') {
  const key = kind === 'main' ? 'maxMainPerDay' : 'maxTrialPerDay';
  const value = Number(profile?.[key]) || DEFAULT_DAILY_CAP[kind === 'main' ? 'main' : 'trial'];
  return Math.min(3, Math.max(1, value));
}

/**
 * Posts already on each date, ignoring archived reels and any ids in
 * `skipIds`. Pass `kind` to count only main or only trial reels.
 */
export function countPostsByDate(reels, skipIds = new Set(), kind = null) {
  const counts = {};
  reels.forEach((reel) => {
    if (!reel.scheduled_date || reel.status === 'archived' || skipIds.has(reel.id)) return;
    if (kind && reelKind(reel) !== kind) return;
    counts[reel.scheduled_date] = (counts[reel.scheduled_date] || 0) + 1;
  });
  return counts;
}

function startOfDay(date) {
  const d = new Date(date);
  d.setHours(0, 0, 0, 0);
  return d;
}

function shiftDate(dateStr, days) {
  const [y, m, d] = String(dateStr).split('-').map(Number);
  const date = y ? new Date(y, m - 1, d) : startOfDay(getSystemDate());
  date.setDate(date.getDate() + days);
  return date;
}

/**
 * Picks `count` free posting slots from `startDate`, one week at a time:
 * every posting day in a week gets one post before any day gets a second,
 * and no day goes past the daily cap. Existing posts in `counts` are
 * respected. Returns dates in calendar order.
 */
export function pickPostingSlots(startDate, count, postingDays, cap, counts = {}) {
  const slots = [];
  const taken = { ...counts };
  const start = startOfDay(startDate);
  for (let week = 0; slots.length < count && week < 260; week++) {
    const days = [];
    for (let i = 0; i < 7; i++) {
      const d = new Date(start);
      d.setDate(start.getDate() + week * 7 + i);
      if (isPostingDay(d, postingDays)) days.push(formatDateForInput(d));
    }
    for (let level = 1; level <= cap && slots.length < count; level++) {
      for (const date of days) {
        if (slots.length >= count) break;
        if ((taken[date] || 0) < level) {
          taken[date] = (taken[date] || 0) + 1;
          slots.push(date);
        }
      }
    }
  }
  return slots.sort();
}

/**
 * Intelligently interleaves scripts so adjacent dates have distinct formats and topics.
 */
export function balanceContentQueue(items) {
  if (!items || items.length <= 1) return items;

  const remaining = [...items];
  const balanced = [];

  // Pick first item
  balanced.push(remaining.shift());

  while (remaining.length > 0) {
    const lastItem = balanced[balanced.length - 1];
    const lastFormat = lastItem.format;
    const lastCategory = getFormatById(lastFormat).category;
    const lastInsight = lastItem.insight_id;

    // Find best candidate: different topic, different format, different category
    let bestIdx = remaining.findIndex(
      (item) => item.insight_id !== lastInsight && item.format !== lastFormat && getFormatById(item.format).category !== lastCategory
    );

    // Fallback 1: different format
    if (bestIdx === -1) {
      bestIdx = remaining.findIndex((item) => item.format !== lastFormat);
    }

    // Fallback 2: different insight
    if (bestIdx === -1) {
      bestIdx = remaining.findIndex((item) => item.insight_id !== lastInsight);
    }

    // Fallback 3: take next available
    if (bestIdx === -1) {
      bestIdx = 0;
    }

    const [chosen] = remaining.splice(bestIdx, 1);
    balanced.push(chosen);
  }

  return balanced;
}

/** Reels the scheduler must never move on its own. */
function isFrozenReel(reel, todayStr) {
  if (['posted', 'archived', 'winner'].includes(reel.status)) return true;
  if (reel.status === 'filmed' || reel.is_filmed) return true;
  if (reel.is_locked === true || reel.is_main_reel === true) return true;
  if (reel.edit_job) return true;
  // A date the doctor picked by hand stays put unless it has already passed.
  return reel.date_set_by_user === true && reel.scheduled_date >= todayStr;
}

/**
 * "Tidy schedule": re-spaces every movable reel (unposted, unfilmed, unpinned,
 * not a main reel, not hand-dated) into an even run from today. Order is kept
 * (earliest first) apart from nudging formats/topics apart, so pressing it
 * twice gives the same calendar. Nothing calls this automatically except the
 * schedule settings and the demo workspace.
 */
export async function recalculateFutureSchedule() {
  const profile = await db.getProfile();
  const allReels = await db.getScheduledReels();
  const todayStr = formatDateForInput(getSystemDate());
  const postingDays = profile.postingDays || ['Daily'];

  const frozenReels = allReels.filter((reel) => isFrozenReel(reel, todayStr));
  const frozenIds = new Set(frozenReels.map((reel) => reel.id));
  const mutableReels = allReels.filter((reel) => !frozenIds.has(reel.id));
  if (mutableReels.length === 0) return { updatedCount: 0, totalReels: allReels.length };

  const futureFrozen = frozenReels.filter((reel) => reel.scheduled_date >= todayStr);
  const byDateThenAge = (a, b) => String(a.scheduled_date || '').localeCompare(String(b.scheduled_date || '')) || String(a.created_at || '').localeCompare(String(b.created_at || ''));
  const now = new Date().toISOString();
  const changed = [];

  // Main and trial reels each fill their own daily limit.
  ['main', 'trial'].forEach((kind) => {
    const queue = balanceContentQueue(mutableReels.filter((reel) => reelKind(reel) === kind).sort(byDateThenAge));
    if (!queue.length) return;
    const counts = countPostsByDate(futureFrozen, new Set(), kind);
    const dates = pickPostingSlots(getSystemDate(), queue.length, postingDays, getDailyCap(profile, kind), counts);

    // Keep a reel and its mirrored trial at least two slots apart when possible.
    const lastSlot = new Map();
    queue.forEach((reel, idx) => {
      const key = reel.parent_trial_reel_id || reel.id;
      const previous = lastSlot.get(key);
      if (previous !== undefined && idx - previous < 2) {
        const swapIdx = Math.min(queue.length - 1, previous + 2);
        if (swapIdx > idx) [dates[idx], dates[swapIdx]] = [dates[swapIdx], dates[idx]];
      }
      lastSlot.set(key, idx);
    });

    queue.forEach((reel, idx) => changed.push({ ...reel, scheduled_date: dates[idx] || reel.scheduled_date || todayStr, date_set_by_user: false, updated_at: now }));
  });

  await db.saveScheduledReels(changed);
  return { updatedCount: changed.length, totalReels: allReels.length };
}

/**
 * Moves missed, unfilmed posts into the next free slots. Everything else on
 * the calendar stays exactly where it is.
 */
export async function rescheduleMissedPosts() {
  const profile = await db.getProfile();
  const allReels = await db.getScheduledReels();
  const todayStr = formatDateForInput(getSystemDate());
  const postingDays = profile.postingDays || ['Daily'];

  const missedReels = allReels
    .filter((reel) => reel.scheduled_date && reel.scheduled_date < todayStr && reel.status === 'scheduled' && !reel.is_filmed && !reel.is_locked)
    .sort((a, b) => a.scheduled_date.localeCompare(b.scheduled_date));
  if (missedReels.length === 0) return { rescheduledCount: 0, totalMissed: 0 };

  const missedIds = new Set(missedReels.map((reel) => reel.id));
  const future = allReels.filter((reel) => reel.scheduled_date >= todayStr);
  const now = new Date().toISOString();
  const moved = [];
  ['main', 'trial'].forEach((kind) => {
    const ofKind = missedReels.filter((reel) => reelKind(reel) === kind);
    if (!ofKind.length) return;
    const counts = countPostsByDate(future, missedIds, kind);
    const slots = pickPostingSlots(getSystemDate(), ofKind.length, postingDays, getDailyCap(profile, kind), counts);
    ofKind.forEach((reel, index) => moved.push({ ...reel, scheduled_date: slots[index] || todayStr, date_set_by_user: false, updated_at: now, rescheduled_at: now }));
  });
  await db.saveScheduledReels(moved);
  return { rescheduledCount: moved.length, totalMissed: missedReels.length };
}

/** Next free slot for one new reel of `kind` ('main' or 'trial'), on or after `fromDate`. */
async function nextFreeSlot(fromDate, kind, extraCounts = {}) {
  const [profile, reels] = await Promise.all([db.getProfile(), db.getScheduledReels()]);
  const counts = countPostsByDate(reels, new Set(), kind);
  Object.entries(extraCounts).forEach(([date, n]) => { counts[date] = (counts[date] || 0) + n; });
  return pickPostingSlots(fromDate, 1, profile.postingDays || ['Daily'], getDailyCap(profile, kind), counts)[0];
}

/**
 * Puts an accepted script on the calendar in the next free slot. Nothing
 * already on the calendar moves.
 */
export async function scheduleAcceptedScript(script, reelType = 'trial') {
  const profile = await db.getProfile();
  const existingReels = await db.getScheduledReels();
  const duplicate = existingReels.find((r) => r.script_id === script.id && r.status !== 'archived');
  if (duplicate) return duplicate;

  const now = new Date().toISOString();
  const date = await nextFreeSlot(getSystemDate(), reelType === 'main' ? 'main' : 'trial');
  const newReel = {
    id: uuidv4(),
    script_id: script.id,
    insight_id: script.insight_id,
    title: script.title,
    format: script.format,
    hook: script.hook,
    script: script.script,
    cta: script.cta,
    estimated_duration: script.estimated_duration || '45s',
    scheduled_date: date,
    status: 'scheduled',
    is_locked: false,
    is_main_reel: reelType === 'main',
    is_trial_reel: reelType === 'trial',
    created_at: now,
    updated_at: now
  };

  const reelsToSave = [newReel];
  // A mirrored trial is a separate reel, placed a couple of days after its
  // parent so it can reach a fresh audience.
  if (reelType === 'trial' && profile.enableMirroredTrialWorkflow === true && profile.enableTrialReelWorkflow !== false) {
    const mirrorDate = await nextFreeSlot(shiftDate(date, 2), 'trial', { [date]: 1 });
    reelsToSave.push({
      ...newReel,
      id: uuidv4(),
      title: `🔁 [Mirrored Trial] ${script.title}`,
      scheduled_date: mirrorDate,
      variant: 'mirrored_trial',
      is_mirrored_trial: true,
      mirror_edit_required: true,
      parent_trial_reel_id: newReel.id
    });
  }

  await db.saveScheduledReels(reelsToSave);
  return newReel;
}

export async function mirrorFutureTrialReels() {
  const [profile, reels] = await Promise.all([db.getProfile(), db.getScheduledReels()]);
  const today = formatDateForInput(getSystemDate());
  const now = new Date().toISOString();
  const cap = getDailyCap(profile, 'trial');
  const postingDays = profile.postingDays || ['Daily'];
  const counts = countPostsByDate(reels, new Set(), 'trial');
  const mirrored = new Set(reels.filter((reel) => reel.is_mirrored_trial).map((reel) => reel.parent_trial_reel_id));
  const mirrors = reels.filter((reel) => (
    reel.is_trial_reel && !reel.is_mirrored_trial && !reel.is_main_reel && !mirrored.has(reel.id) &&
    reel.status === 'scheduled' && !reel.is_filmed && !reel.is_locked &&
    reel.scheduled_date >= today
  )).map((reel) => {
    const date = pickPostingSlots(shiftDate(reel.scheduled_date, 2), 1, postingDays, cap, counts)[0];
    counts[date] = (counts[date] || 0) + 1;
    return {
      ...reel,
      id: uuidv4(),
      title: `🔁 [Mirrored Trial] ${reel.title}`,
      scheduled_date: date,
      variant: 'mirrored_trial',
      is_mirrored_trial: true,
      mirror_edit_required: true,
      parent_trial_reel_id: reel.id,
      created_at: now,
      updated_at: now
    };
  });
  if (mirrors.length) await db.saveScheduledReels(mirrors);
  return mirrors.length;
}

/**
 * Adds a hand-written script on the exact date the doctor chose. The date is
 * remembered as hand-picked, so tidying the schedule leaves it alone. The
 * daily limits only steer automatic scheduling, so a hand-placed script is
 * always allowed, even on a day that is already full.
 */
export async function scheduleManualScript({ title, script, scheduledDate, cta = '' }) {
  const now = new Date().toISOString();
  const newReel = {
    id: uuidv4(),
    script_id: null,
    insight_id: null,
    source: 'manual',
    title,
    format: 'Custom Script',
    hook: title,
    script,
    cta,
    estimated_duration: '',
    scheduled_date: scheduledDate,
    date_set_by_user: true,
    status: 'scheduled',
    is_locked: false,
    is_main_reel: false,
    created_at: now,
    updated_at: now
  };

  await db.saveScheduledReel(newReel);
  return newReel;
}

/**
 * Promotes a tested Trial Reel to a permanent Main Reel, placed in the first
 * free slot three or more days out. Nothing else moves.
 */
export async function promoteToMainReel(trialReelId) {
  const reel = await db.getScheduledReel(trialReelId);
  if (!reel) throw new Error('Reel not found');

  const today = formatDateForInput(getSystemDate());
  const mainReelDate = await nextFreeSlot(shiftDate(today, 3), 'main');
  const now = new Date().toISOString();

  const mainReel = {
    id: uuidv4(),
    parent_trial_reel_id: reel.id,
    script_id: reel.script_id,
    insight_id: reel.insight_id,
    title: `⭐ [Main Reel] ${reel.title}`,
    format: reel.format,
    hook: reel.hook,
    script: reel.script,
    cta: reel.cta,
    estimated_duration: reel.estimated_duration,
    scheduled_date: mainReelDate,
    status: 'scheduled',
    is_locked: false,
    is_main_reel: true,
    created_at: now,
    updated_at: now
  };

  reel.status = 'winner';
  reel.promoted_to_main_reel_id = mainReel.id;
  reel.is_main_reel_winner = true;
  reel.updated_at = now;

  await db.saveScheduledReels([reel, mainReel]);
  return mainReel;
}
