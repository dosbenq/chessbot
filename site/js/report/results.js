// Reading the player's stored results (#230, story CB-27).
//
// The start page keeps the finished analysis in this browser (../app/store.js) under
// ``gapfinder.results.v1`` (see the contract in issue #230):
//   { version: 1, savedAt, report: <shape of SAMPLE>, games: [...] }
// The report page does not read ``norms`` (there are no band figures to show, #287)
// and works out the band from ``player.rating`` itself (bandFor in data.js).
// The causes and the counts are worked out here, on reading, by withCauses (causes.js): what an older
// version stored under ``gaps`` and ``gap`` is only checked for its shape.
// Nothing here is sent anywhere. Storage may be missing, blocked or corrupt, so
// every failure falls back to the sample report and says why in ``reason``. With 'shut' (a saved analysis that does not
// open just now) the header hides the page and says so instead (../nav/nav.js).

import { browser, CAUSES_KEY } from '../app/store.js';
import { prepareCauses, storedCauses, withCauses } from './causes.js';
import { SAMPLE } from './sample.js';

export const RESULTS_KEY = 'gapfinder.results.v1';

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

/** The first thing wrong with a stored report, or null when it is usable. */
export function problemWith(report) {
  if (!isObj(report)) return 'no report';
  const { player, games, engine, gaps, positions } = report;
  if (!isObj(player) || typeof player.username !== 'string' || !(player.band === null || isNum(player.band)) || !(player.nextBand === null || isNum(player.nextBand))) return 'player';
  if (!isObj(games) || !isNum(games.analysed) || games.analysed < 1) return 'games';
  if (!isObj(engine) || !isNum(engine.nodes) || !isNum(engine.threshold)) return 'engine';
  if (!isObj(gaps)) return 'gaps';
  for (const t of Object.keys(gaps)) {
    if (!(isObj(gaps[t]) && isNum(gaps[t].measured) && isNum(gaps[t].games))) return `gap ${t}`;
  }
  if (!Array.isArray(positions)) return 'positions';
  for (const p of positions) {
    if (!isObj(p) || !isObj(p.game) || !isNum(p.game.index) || !isObj(p.record) || !isObj(p.gap) || typeof p.gap.label !== 'string') return 'position';
    const r = p.record;
    if (typeof r.fen !== 'string' || typeof r.move !== 'string' || typeof r.best !== 'string' || typeof r.san !== 'string'
      || !isNum(r.ply) || !isNum(r.move_number) || (r.color !== 'white' && r.color !== 'black') || typeof p.gap.reason !== 'string') return 'position record';
  }
  return null;
}

/** Stored text as a results object whose shape was checked: {data}, or {error}. */
function read(text) {
  if (text === null || text === undefined || text === '') return { error: 'missing' };
  let data;
  try { data = JSON.parse(text); } catch { return { error: 'corrupt' }; }
  if (!isObj(data) || data.version !== 1) return { error: 'version' };
  const bad = problemWith(data.report);
  if (bad) return { error: `invalid: ${bad}` };
  return { data: { ...data, games: Array.isArray(data.games) ? data.games : [] } };
}

function shown(data, storage) {
  const { report, games } = storedCauses(data, storage);
  return {
    report: { ...report, sample: false },
    games,
    savedAt: typeof data.savedAt === 'string' ? data.savedAt : null,
  };
}

/**
 * Parse stored text. Returns ``{report, games, savedAt}`` or ``{error}``.
 * Never throws. ``storage`` is where the causes are kept (causes.js; default: the browser's).
 */
export function parseResults(text, storage) {
  const { data, error } = read(text);
  return error ? { error } : shown(data, storage);
}

/** The same without holding the page up when the causes still have to be worked out (results of an older version, a restored backup). */
export async function parseResultsSoon(text, storage) {
  const { data, error } = read(text);
  if (error) return { error };
  await prepareCauses(data, storage);
  return shown(data, storage);
}

/** The sample report, its positions with their causes. */
export const sample = () => withCauses({ report: SAMPLE, games: [] }).report;

/**
 * The report to show: the player's own when stored and usable, the sample
 * otherwise. ``storage`` is anything with getItem (default: the browser's, loaded before: loadResultsSoon() does that itself).
 * @returns {{real: boolean, report: object, games: object[], savedAt: string|null, reason: string|null}}
 */
export function loadResults(storage) {
  const { text, blocked, shut } = textIn(storage);
  return toShow(blocked || shut ? { error: shut ? 'shut' : 'blocked' } : parseResults(text, storage));
}

/** loadResults() without holding the page up (parseResultsSoon). */
export async function loadResultsSoon(storage) {
  if (storage === undefined) await browser.load(RESULTS_KEY, CAUSES_KEY);
  const { text, blocked, shut } = textIn(storage);
  return toShow(blocked || shut ? { error: shut ? 'shut' : 'blocked' } : await parseResultsSoon(text, storage));
}

function textIn(storage) {
  try {
    const text = (storage === undefined ? browser : storage)?.getItem(RESULTS_KEY) ?? null;
    return { text, shut: text === null && storage === undefined && browser.unread };
  } catch {
    return { blocked: true };
  }
}

function toShow(got) {
  if (got.error) return { real: false, report: sample(), games: [], savedAt: null, reason: got.error };
  return { real: true, report: got.report, games: got.games, savedAt: got.savedAt, reason: null };
}

/** Where "Practise these positions" goes for a gap. */
export const practiseHref = (gap) => `plan.html#${gap}`;

/** Where "Find the move" goes for a position. */
export const findMoveHref = (p) => `replay.html?gap=${encodeURIComponent(p.gap.label)}&game=${p.game.index}&ply=${p.record.ply}`;
