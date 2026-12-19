// Spaced repetition for repair positions (#324). Pure, with the storage passed in.
//
// A position the player answered wrong comes back the same day, after the others that are due;
// each right answer moves it to a longer wait: INTERVALS[box] days. A position never seen is due now.
// The state is {v: 1, items: {[key]: {box, due, seen, right, wrong}}}, kept in localStorage.

export const STORAGE_KEY = 'gapfinder.openings.repair.v1';
/** Days to wait after a right answer, by box. Box 0 is "come back today". */
export const INTERVALS = [0, 1, 3, 7, 14, 30];
const TOP = INTERVALS.length - 1;

export const emptyState = () => ({ v: 1, items: {} });

/** The local calendar day as a whole number, so "tomorrow" is today + 1 whatever the hour. */
export function dayNumber(date = new Date()) {
  return Math.floor((date.getTime() - date.getTimezoneOffset() * 60000) / 86400000);
}

export function load(storage) {
  try {
    const raw = storage && storage.getItem(STORAGE_KEY);
    const s = raw ? JSON.parse(raw) : null;
    if (s && s.v === 1 && s.items && typeof s.items === 'object') return s;
  } catch { /* unreadable: start again */ }
  return emptyState();
}

export function save(storage, state) {
  try { storage.setItem(STORAGE_KEY, JSON.stringify(state)); return true; } catch { return false; }
}

const fresh = (today) => ({ box: 0, due: today, seen: 0, right: 0, wrong: 0 });

/** What is remembered of a position (never seen: box 0, due today). */
export function itemOf(state, key, today = 0) {
  return state.items[key] || fresh(today);
}

/** The state after the player answered ``key``. Right: one box up. Wrong: box 0, due today. Returns a new state. */
export function review(state, key, correct, today) {
  const item = { ...itemOf(state, key, today) };
  item.seen += 1;
  if (correct) {
    item.right += 1;
    item.box = Math.min(TOP, item.box + 1);
    item.due = today + INTERVALS[item.box];
  } else {
    item.wrong += 1;
    item.box = 0;
    item.due = today;
  }
  return { ...state, items: { ...state.items, [key]: item } };
}

export const isDue = (state, key, today) => itemOf(state, key, today).due <= today;

/**
 * The keys in the order to drill them: the ones due, most overdue first; among equals the ones answered wrong most,
 * then the lower box, then the order given. Not-due keys follow, soonest first. ``after`` (the one just answered) goes
 * last among the due ones, so a wrong answer comes back after the others.
 */
export function queue(keys, state, today, { after = null } = {}) {
  const rows = keys.map((key, i) => ({ key, i, item: itemOf(state, key, today) }));
  const byDue = (a, b) => a.item.due - b.item.due || b.item.wrong - a.item.wrong || a.item.box - b.item.box || a.i - b.i;
  const due = rows.filter((r) => r.item.due <= today).sort(byDue);
  const later = rows.filter((r) => r.item.due > today).sort(byDue);
  if (after !== null && due.length > 1) {
    const k = due.findIndex((r) => r.key === after);
    if (k >= 0) due.push(...due.splice(k, 1));
  }
  return [...due, ...later].map((r) => r.key);
}

/** How many of the keys are due today. */
export const dueCount = (keys, state, today) => keys.filter((k) => isDue(state, k, today)).length;

/** When a position comes back, in words: "later today", "tomorrow", "in 3 days". */
export function whenText(state, key, today) {
  const d = itemOf(state, key, today).due - today;
  if (d <= 0) return 'later today';
  return d === 1 ? 'tomorrow' : `in ${d} days`;
}
