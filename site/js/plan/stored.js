// The player's stored results, read by the practice pages (#232, story CB-28).
//
// The start page keeps the finished analysis in this browser under RESULTS_KEY
// (contract in issue #232), in its database (../app/store.js). This module brings it
// into memory as it loads, so a page that imports it can read it without waiting.
// Nothing here is sent anywhere. Storage may be missing, blocked or corrupt, so every
// read is guarded and ends in one of three states, never an exception:
//
//   real     valid results: {state, results}
//   missing  nothing stored (or storage is blocked): the page uses its sample
//   corrupt  something is stored but cannot be used or got at: the page uses its sample
//            and says that the saved results could not be read; with why 'shut' they are there, in a
//            database that does not open just now
//
// The causes of the flagged moves and the counts are worked out on reading, by withCauses
// (../report/causes.js), as for the report page: every page here gets the same ones.
//
// Tolerated, as #237 describes: player.rating null, games.from/to empty or
// missing, games[].records slimmed to flagged moves (or absent), an empty pgn.
//
// No DOM, so Node can test it.

import { SITES } from '../app/config.js';
import { browser, CAUSES_KEY, SHUT } from '../app/store.js';
import { prepareCauses, storedCauses } from '../report/causes.js';
import { currentQuery } from '../report/oldlinks.js';

export const RESULTS_KEY = 'gapfinder.results.v1';

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isStr = (v) => typeof v === 'string' && v !== '';
const isInt = (v) => Number.isInteger(v);
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const isBandOrNull = (v) => v === null || v === undefined || isNum(v);
const isUci = (v) => typeof v === 'string' && /^[a-h][1-8][a-h][1-8][qrbn]?$/.test(v);
const uciList = (v) => Array.isArray(v) && v.every(isUci);

function recordProblem(r) {
  if (!isObj(r)) return 'a record is not an object';
  if (!isInt(r.ply) || r.ply < 0) return 'a record has no ply';
  if (!isInt(r.move_number)) return 'a record has no move number';
  if (r.color !== 'white' && r.color !== 'black') return 'a record has no colour';
  if (!isStr(r.fen) || r.fen.split(' ').length < 4) return 'a record has no position';
  if (!isUci(r.move) || !isUci(r.best)) return 'a record has no moves';
  if (!isStr(r.san)) return 'a record has no SAN';
  if (!uciList(r.best_line) || !uciList(r.reply_line)) return 'a record has no lines';
  if (!isNum(r.drop) || !isNum(r.expected_before)) return 'a record has no scores';
  return null;
}

/** Why ``results`` cannot be used, or null when it is a usable version 1 document. */
export function problemWith(results) {
  if (!isObj(results)) return 'not an object';
  if (results.version !== 1) return 'unknown version';
  const rep = results.report;
  if (!isObj(rep)) return 'no report';
  const p = rep.player;
  if (!isObj(p) || !isStr(p.username) || !isBandOrNull(p.band) || !isBandOrNull(p.nextBand)) return 'no player';
  if (!isObj(rep.games) || !isNum(rep.games.analysed)) return 'no game count';
  if (!isObj(rep.gaps)) return 'no gaps';
  if (!Array.isArray(rep.positions)) return 'no positions';
  for (const pos of rep.positions) {
    if (!isObj(pos) || !isObj(pos.game) || !isInt(pos.game.index)) return 'a position has no game';
    if (!isObj(pos.gap) || !isStr(pos.gap.label) || typeof pos.gap.reason !== 'string') return 'a position has no gap';
    const bad = recordProblem(pos.record);
    if (bad) return bad;
  }
  if (!Array.isArray(results.games)) return 'no games';
  for (const g of results.games) {
    if (!isObj(g) || !isInt(g.index) || typeof g.pgn !== 'string' || (g.headers !== undefined && !isObj(g.headers))) return 'a game is incomplete';
    // An empty pgn only makes that one game unusable for replay; games[].records may be slimmed or absent (not read here).
    if (g.color !== 'white' && g.color !== 'black') return 'a game has no colour';
  }
  return null;
}

/** Stored text, read and checked but without its causes. */
function check(text) {
  if (text === null || text === undefined || text === '') return { state: 'missing' };
  let results;
  try { results = JSON.parse(text); } catch { return { state: 'corrupt', why: 'not JSON' }; }
  const why = problemWith(results);
  return why ? { state: 'corrupt', why } : { state: 'real', results };
}

const finish = (read, storage) => (read.state === 'real' ? { state: 'real', results: storedCauses(read.results, storage) } : read);

/**
 * Parse stored text: {state: 'missing'} for nothing, {state: 'corrupt', why}, or {state: 'real', results}.
 * ``storage`` is where the causes are kept (../report/causes.js; default: the browser's).
 */
export const parseStored = (text, storage) => finish(check(text), storage);

/**
 * A saved link to the replay page may name a kind of mistake of before #366, or one that its position is not of any more.
 * The page's own address is brought up to date before the page reads it, so such a link opens its position.
 */
function updateAddress(results) {
  try {
    if (!/\/replay\.html$/.test(globalThis.location?.pathname ?? '')) return;
    const query = currentQuery(location.search, results.report.positions);
    if (query !== null) history.replaceState(history.state, '', `${location.pathname}${query}${location.hash}`);
  } catch { /* the page then shows what it finds */ }
}

/** The stored text in ``storage``, checked. */
function checkIn(storage) {
  let text = null;
  try { text = (storage === undefined ? browser : storage)?.getItem(RESULTS_KEY) ?? null; } catch { /* blocked: as with nothing stored */ }
  if (text === null && storage === undefined && browser.unread) return { state: 'corrupt', why: 'shut' };
  return check(text);
}

/** Read the stored results from ``storage`` (default: the browser's). Never throws. */
export function readResults(storage) {
  const read = finish(checkIn(storage), storage);
  if (storage === undefined && read.state === 'real') updateAddress(read.results);
  return read;
}

/**
 * The same for a page that can wait: results whose causes are not kept yet (of an older version, a restored backup) are
 * worked out in short slices, so the page answers meanwhile.
 */
export async function readResultsSoon(storage) {
  if (storage === undefined) await browser.load(RESULTS_KEY, CAUSES_KEY);
  const read = checkIn(storage);
  if (read.state === 'real') await prepareCauses(read.results, storage);
  return finish(read, storage);
}

/** "chess.com" or "Lichess" for a stored site id. */
export const siteLabel = (site) => SITES[site]?.label || String(site || '');

/**
 * The one line each practice page shows about where its games come from.
 * ``sampleNote`` is the page's own sample sentence, kept for the missing state.
 */
export function sourceNote(read, { sampleNote, what = 'these' } = {}) {
  if (read.state === 'real') {
    const { player, games } = read.results.report;
    return `From your games, ${player.username}: ${what} come from the ${games.analysed} ${games.analysed === 1 ? 'game' : 'games'} analysed on ${siteLabel(player.site)}. Kept in this browser only.`;
  }
  if (read.why === 'shut') return `${SHUT} Until it opens, this shows sample data. ${sampleNote || ''}`.trim();
  if (read.state === 'corrupt') {
    return `Your saved results could not be read, so this shows sample data. Analyse your games again on the start page to use your own. ${sampleNote || ''}`.trim();
  }
  return `${sampleNote || 'This is sample data.'} Analyse your games on the start page to see your own here.`;
}

// Last, so that everything above is ready whatever happens to the wait. It ends in every case (store.js).
await browser.load(RESULTS_KEY, CAUSES_KEY);
