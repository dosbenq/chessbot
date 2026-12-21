// Small pieces of the review page's interface (#339): the icons, which moves get a badge in the move list,
// when the page may scroll the board into view, and the one-line header. No DOM, so it can be tested in Node.

// Lucide icons (ISC licence, lucide.dev), 24 by 24, drawn with a 2 px round stroke.
const PATHS = {
  first: '<path d="m17 18-6-6 6-6"/><path d="M7 6v12"/>',
  prev: '<path d="m15 18-6-6 6-6"/>',
  play: '<path d="M6 4.2v15.6a1 1 0 0 0 1.5.86l12.4-7.8a1 1 0 0 0 0-1.72L7.5 3.34A1 1 0 0 0 6 4.2Z" fill="currentColor"/>',
  pause: '<rect x="6" y="4" width="4" height="16" rx="1" fill="currentColor"/><rect x="14" y="4" width="4" height="16" rx="1" fill="currentColor"/>',
  next: '<path d="m9 18 6-6-6-6"/>',
  last: '<path d="m7 18 6-6-6-6"/><path d="M17 6v12"/>',
  flip: '<path d="m21 16-4 4-4-4"/><path d="M17 20V4"/><path d="m3 8 4-4 4 4"/><path d="M7 4v16"/>',
  settings: '<path d="M20 7h-9"/><path d="M14 17H5"/><circle cx="17" cy="17" r="3"/><circle cx="7" cy="7" r="3"/>',
  list: '<path d="M8 6h13"/><path d="M8 12h13"/><path d="M8 18h13"/><path d="M3 6h.01"/><path d="M3 12h.01"/><path d="M3 18h.01"/>',
  info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/>',
  keyboard: '<rect width="20" height="16" x="2" y="4" rx="2"/><path d="M6 8h.01"/><path d="M10 8h.01"/><path d="M14 8h.01"/><path d="M18 8h.01"/><path d="M8 12h.01"/><path d="M12 12h.01"/><path d="M16 12h.01"/><path d="M7 16h10"/>',
  x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
};

/** An icon as inline SVG markup, hidden from screen readers (its button carries the label). */
export function icon(name, cls = '') {
  return `<svg class="i${cls ? ` ${cls}` : ''}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${PATHS[name] || ''}</svg>`;
}
export const ICONS = Object.keys(PATHS);

/** The classes that get a badge in the move list: the notable ones. Book, best, excellent and good stay plain. */
export const LIST_BADGES = new Set(['brilliant', 'great', 'inaccuracy', 'mistake', 'miss', 'blunder']);
export const listBadge = (cls) => LIST_BADGES.has(cls);

/** Where a narrow screen stacks the board above the panel (css/review.css uses the same width). */
export const NARROW_PX = 900;

/**
 * Whether the page may scroll to bring the board into view after a pick in the panel (#339). Only on a narrow
 * screen, where the board sits above the panel; only when no part of the board is on the screen; and never for
 * a move made on the board itself, where the user is already looking. `top` and `bottom` are the board's edges
 * relative to the window, `height` the window's height.
 */
export function shouldReveal({ top, bottom, height, width, fromBoard = false }) {
  if (fromBoard || width > NARROW_PX) return false;
  return bottom <= 0 || top >= height;
}

/** A game result as shown in the header: "1–0", "0–1", "½–½", or '' when the game has none. */
export function resultMark(result) {
  return { '1-0': '1–0', '0-1': '0–1', '1/2-1/2': '½–½' }[result] || '';
}

/**
 * Which game moves have their final mark, from the grading searches done so far (`positions`, one more than `grades`;
 * null where there is none yet). A mark rests on the search before the move, the grade in it, the search after the
 * move, and the grade of the move before (a miss needs a mistake before it). Until all are there it is provisional.
 */
export function finalMoves(positions, grades) {
  const graded = (i) => !!grades[i] && !!positions[i];
  return grades.map((_, i) => graded(i) && !!positions[i + 1] && (i === 0 || graded(i - 1)));
}

/**
 * The words beside the tabs while a review runs, or null when there is nothing to say (done, kept, or no engine):
 * {phase, text, title, said, share}; `share` of the present pass is done, `said` is for screen readers, once a phase.
 */
export function reviewStatus({ done = false, problem = false, kept = false, quickSeen = 0, quickDone = false, filled = false, progress }) {
  if (done || kept || (problem && !filled)) return null;
  const { done: n, total } = progress;
  if (problem) return { phase: 'stopped', text: 'Provisional', title: 'The review stopped before every move was checked.', said: '', share: n / total };
  if (!quickDone) {
    const left = Math.max(1, total - n);
    return { phase: 'quick', text: 'Quick look', title: 'A first look at every position. The numbers fill in as it goes.', said: 'Reviewing the game: a quick look first.', share: Math.min(1, quickSeen / left) };
  }
  return { phase: 'grading', text: `Provisional · ${n} of ${total}`, title: `${n} of ${total} positions checked in full. Until all are, the numbers come partly from a quick look.`, said: 'Provisional summary ready. Every move is now checked in full.', share: n / total };
}
