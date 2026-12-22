// The analysis depth picker (#210, story CB-17): three presets, each with a time
// estimate measured on the visitor's own device. The measuring is the adapter's
// calibrate() (a small search, timed); this file turns its answer into words and
// keeps the radio cards in step. The pure parts are checked in test/units.test.mjs.

import { GRADE_DEPTH } from '../engine/grade.js';

/**
 * Engine (Stockfish, #285) nodes searched per position. The same for every preset on purpose: the
 * estimates on the cards come from one timing, and a preset differs in how many
 * games it reads, not in how hard it looks at each move. Nodes, never time, so
 * the same games give the same answer on any device.
 */
export const NODES_PER_POSITION = 12000;

/**
 * The first pass over many games is a quick look, node-limited on purpose so dozens of games stay cheap. The moves
 * it flags are looked at again at RECHECK_DEPTH before they count (recheck.js, #356), so every mistake in the report
 * has held up at that depth; the scores of the other moves are still the quick look's, and are never shown as a
 * move's grade: the game review grades a game again, at depth 18 and more (engine/grade.js, #347), when it is opened.
 * A page that shows a first-pass number can say so with `label`.
 */
export const FIRST_PASS = Object.freeze({ nodes: NODES_PER_POSITION, quick: true, label: 'quick look' });

/** The depth at which a flagged move is looked at again: where every grade of the site starts. A depth, never time. */
export const RECHECK_DEPTH = GRADE_DEPTH;

/** Searches of the first pass in a typical game: one per move of the player, plus the positions after them. */
export const FIRST_PASS_SEARCHES = 55;
/**
 * What the second look costs in a typical game, counted in first-pass searches as calibrate() times them: about
 * three flagged moves a game, each about 75 such searches long. Measured on real runs in a browser, not worked out
 * from node counts, because a short search spends part of its time on its set-up: with this value the estimate for a
 * whole run came to 62 s against 65 s measured (20 games) and 47 s against 50 s (15 games of another player).
 */
export const RECHECK_SEARCHES = 235;
/** The work of a typical game, in first-pass searches: what the estimates on the cards are made from. */
export const SEARCHES_PER_GAME = FIRST_PASS_SEARCHES + RECHECK_SEARCHES;

/** Presets. ``limit`` is how many games are read at most; the card shows the range. */
export const PRESETS = {
  quick: { id: 'quick', label: 'Quick', min: 10, limit: 20, nodes: NODES_PER_POSITION },
  standard: { id: 'standard', label: 'Standard', min: 25, limit: 50, nodes: NODES_PER_POSITION },
  deep: { id: 'deep', label: 'Deep', min: 100, limit: 200, nodes: NODES_PER_POSITION },
};

export const DEFAULT_PRESET = 'standard';

/** The first report is built from this many games; it sharpens as more finish. */
export const FIRST_REPORT_GAMES = 10;

/** Roughly how long the download takes, added to every estimate. */
const FETCH_MS = 3000;

/** Total time for ``limit`` games when one game takes ``msPerGame`` here. */
export function estimateMs(limit, msPerGame) {
  return FETCH_MS + limit * msPerGame;
}

/** "~20 s", "~1 min", "~4 min": coarse on purpose, an estimate is not a promise. */
export function formatEstimate(ms) {
  const s = ms / 1000;
  if (s < 45) return `~${Math.max(10, Math.round(s / 5) * 5)} s`;
  if (s < 90) return '~1 min';
  if (s < 600) return `~${Math.round(s / 60)} min`;
  return `~${Math.round(s / 300) * 5} min`;
}

/** The sentence under the cards, by calibration status. */
export function noteFor(status, msPerGame) {
  if (status === 'measuring') return 'Measuring how fast this device is\u2026';
  if (status === 'failed') return 'We couldn\u2019t time this device, so there are no estimates. Every depth still works.';
  const perGame = msPerGame >= 10000 ? `${Math.round(msPerGame / 1000)} s` : `${(msPerGame / 1000).toFixed(1)} s`;
  return `About ${perGame} a game on this device.`;
}

/**
 * Wire the picker. ``root`` is the fieldset (data-status: measuring, ready, failed).
 * Returns {value, setValue, setStatus(status, msPerGame), setDisabled(on), limit}.
 */
export function createDepthPicker(root, { initial = DEFAULT_PRESET, onChange = () => {} } = {}) {
  const radios = [...root.querySelectorAll('input[name="depth"]')];
  const note = root.querySelector('.depth-note');
  let status = 'measuring';
  let msPerGame = 0;

  const api = {
    get value() { return radios.find((r) => r.checked)?.value || DEFAULT_PRESET; },
    get limit() { return PRESETS[api.value].limit; },
    get nodes() { return PRESETS[api.value].nodes; },
    get msPerGame() { return status === 'ready' ? msPerGame : null; },
    setValue(id) {
      const r = radios.find((x) => x.value === id);
      if (r) r.checked = true;
    },
    setDisabled(on) {
      for (const r of radios) r.disabled = on;
      root.disabled = on;
    },
    setStatus(next, ms = 0) {
      status = next;
      msPerGame = ms;
      root.dataset.status = next;
      for (const el of root.querySelectorAll('[data-time]')) {
        const p = PRESETS[el.dataset.time];
        el.textContent = next === 'ready' ? formatEstimate(estimateMs(p.limit, ms)) : next === 'failed' ? 'no estimate' : 'Measuring';
      }
      note.textContent = noteFor(next, ms);
    },
  };

  api.setValue(initial);
  api.setStatus('measuring');
  for (const r of radios) r.addEventListener('change', () => onChange(api.value));
  return api;
}
