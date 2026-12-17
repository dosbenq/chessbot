// Reading the player's stored results (#230, story CB-27).
//
// The start page writes the finished analysis to localStorage under
// ``gapfinder.results.v1`` (see the contract in issue #230):
//   { version: 1, savedAt, report: <shape of SAMPLE>, games: [...] }
// Nothing here is sent anywhere. Storage may be missing, blocked or corrupt, so
// every failure falls back to the sample report and says why in ``reason``.

import { GAPS } from './copy.js';
import { SAMPLE } from './sample.js';

export const RESULTS_KEY = 'gapfinder.results.v1';

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

/** The first thing wrong with a stored report, or null when it is usable. */
export function problemWith(report) {
  if (!isObj(report)) return 'no report';
  const { player, games, engine, gaps, norms, positions } = report;
  if (!isObj(player) || typeof player.username !== 'string' || !isNum(player.band) || !isNum(player.nextBand)) return 'player';
  if (!isObj(games) || !isNum(games.analysed) || games.analysed < 1) return 'games';
  if (!isObj(engine) || !isNum(engine.nodes) || !isNum(engine.threshold)) return 'engine';
  if (!isObj(gaps) || !Object.keys(gaps).some((t) => GAPS[t])) return 'gaps';
  for (const t of Object.keys(gaps)) {
    if (GAPS[t] && !(isObj(gaps[t]) && isNum(gaps[t].measured) && isNum(gaps[t].games))) return `gap ${t}`;
  }
  if (!isObj(norms) || !isObj(norms[player.band]) || !isObj(norms[player.nextBand])) return 'norms';
  for (const t of Object.keys(gaps)) {
    if (GAPS[t] && !(isNum(norms[player.band][t]) && isNum(norms[player.nextBand][t]))) return `norms ${t}`;
  }
  if (!Array.isArray(positions)) return 'positions';
  for (const p of positions) {
    if (!isObj(p) || !isObj(p.game) || !isNum(p.game.index) || !isObj(p.record) || !isObj(p.gap) || !GAPS[p.gap.label]) return 'position';
    const r = p.record;
    if (typeof r.fen !== 'string' || typeof r.move !== 'string' || typeof r.best !== 'string' || typeof r.san !== 'string'
      || !isNum(r.ply) || !isNum(r.move_number) || (r.color !== 'white' && r.color !== 'black') || typeof p.gap.reason !== 'string') return 'position record';
  }
  return null;
}

/**
 * Parse stored text. Returns ``{report, games, savedAt}`` or ``{error}``.
 * Never throws.
 */
export function parseResults(text) {
  if (text === null || text === undefined || text === '') return { error: 'missing' };
  let data;
  try { data = JSON.parse(text); } catch { return { error: 'corrupt' }; }
  if (!isObj(data) || data.version !== 1) return { error: 'version' };
  const bad = problemWith(data.report);
  if (bad) return { error: `invalid: ${bad}` };
  return {
    report: { ...data.report, sample: false },
    games: Array.isArray(data.games) ? data.games : [],
    savedAt: typeof data.savedAt === 'string' ? data.savedAt : null,
  };
}

/**
 * The report to show: the player's own when stored and usable, the sample
 * otherwise. ``storage`` is anything with getItem (default: localStorage).
 * @returns {{real: boolean, report: object, games: object[], savedAt: string|null, reason: string|null}}
 */
export function loadResults(storage) {
  let text = null;
  try {
    const s = storage === undefined ? globalThis.localStorage : storage;
    text = s ? s.getItem(RESULTS_KEY) : null;
  } catch {
    return { real: false, report: SAMPLE, games: [], savedAt: null, reason: 'blocked' };
  }
  const got = parseResults(text);
  if (got.error) return { real: false, report: SAMPLE, games: [], savedAt: null, reason: got.error };
  return { real: true, report: got.report, games: got.games, savedAt: got.savedAt, reason: null };
}

/** Where "Practise these positions" goes for a gap. */
export const practiseHref = (gap) => `plan.html#${gap}`;

/** Where "Find the move" goes for a position. */
export const findMoveHref = (p) => `replay.html?gap=${encodeURIComponent(p.gap.label)}&game=${p.game.index}&ply=${p.record.ply}`;
