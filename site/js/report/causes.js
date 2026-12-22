// The cause of every costly move, for every page (GF-12, #366).
//
// withCauses(results) takes the stored results and gives back the same shape with one answer in it: for each flagged move
// the cause that js/gaps/diagnose.js proves from the stored record, and the counts that follow from it. Both readers of the
// stored results (results.js here and ../plan/stored.js) return its answer, so the report, "mistakes by type", the
// Middlegame page, the plan, the puzzles and the replay page all count the same moves in the same groups.
//
// The stored results themselves do not change. The causes are worked out from them, so results saved by an older version of
// the site, games added later and restored backups get them too. That takes a few milliseconds a move, half a second for 50
// games, so the answers are kept in the browser under a key of their own, CAUSES_KEY:
//   {rules: RULES, savedAt, moves: {"<game>:<ply>": [record, previous, cause, phase, reason, facts, also]}}
// An answer is used only when all of these fit: the rules' version, the ``savedAt`` of the results and the fingerprint of the
// record it was worked out from. Anything else, and anything damaged, is worked out again. An import fills it a game at a time
// (causeOf) and saves it after the results (saveResults); a page that finds none works it out in short slices (prepareCauses)
// and saves it. It never takes room from the results: saveResults removes it first and writes it last, and a browser with no
// room keeps it for the tab only.
//
// What withCauses changes in ``report``:
//   positions  every flagged move of the stored games (the stored list holds only the costliest dozen of each kind), by
//              game and ply. When the browser had no room for all the games, the moves and the counts are those of the games
//              that are left, so they still agree. ``gap`` is now
//              {label, cause, reason, phase, facts, also}: label is the group (names.js, GROUPS or "other").
//   gaps       {group: {measured, games}} counted from those, for every group; time_trouble only where games have clocks
//   phases     {opening, middlegame, ending: {moves, games}}: when the same moves were played. Not a gap, and never ranked with them
//   unnamed    {moves, total}: how many of the flagged moves have no proven cause ("other"), and of how many
// The sample report's counts are made up (sample.js), so they are kept; its positions get their causes like any other.
//
// No DOM and no engine.

import { CAUSES, WON, diagnose } from '../gaps/diagnose.js';
import { parsePgn } from '../gaps/pgn.js';
import { moveUci } from '../gaps/board.js';
import { DERIVED_PREFIX } from '../app/derived.js';
import { browser } from '../app/store.js';
import { GROUPS, PHASES, UNNAMED } from './names.js';

export const CAUSES_KEY = 'gapfinder.causes.v1';
/** Raise this when js/gaps/ gives another answer for a record: the answers saved before are then not used (a test says when). */
export const RULES = 1;
/** The same answers for this tab only, when the browser has no room. */
const TAB_KEY = `${DERIVED_PREFIX}causes`;

const memo = new Map(); // what a record says -> its gap, for this page
const MEMO_MAX = 6000;
const earlier = new Map(); // game, ply and record -> the move before it, for positions that are stored without it

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** Everything of a record that diagnose() reads, as text. */
const textOf = (r) => [r.fen, r.move, r.best_line, r.reply_line, r.expected_before, r.expected_after, r.drop, r.clock, r.initial_clock, r.move_number].join('|');

/** A short fingerprint (FNV-1a, 32 bits). */
function hash(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(36);
}

function remember(map, key, value) {
  if (map.size >= MEMO_MAX) map.delete(map.keys().next().value);
  map.set(key, value);
  return value;
}

/** The ``gap`` of a flagged move, as every page reads it: {label, cause, reason, phase, facts, also}. Never throws. */
export function gapOf(record) {
  let key = null;
  try { key = textOf(record); } catch { /* not a record: diagnose() says so */ }
  const known = memo.get(key);
  if (known) return { ...known };
  const { cause, parent, reason, phase, facts, also } = diagnose(record ?? {});
  const gap = { label: parent, cause, reason, phase, facts, also };
  if (key !== null) remember(memo, key, gap);
  return { ...gap };
}

/** The same with the group under the name diagnose.js gives it: {cause, parent, reason, phase, facts, also}. */
export function causeOf(record) {
  const { label, ...rest } = gapOf(record);
  return { ...rest, parent: label };
}

const recordsOf = (g) => (Array.isArray(g?.records) ? g.records : []);
const keyOf = (index, record) => `${index}:${record.ply}`;
const placeOf = ({ game, record }) => `${keyOf(game.index, record)}|${textOf(record)}`;

/** A flagged move that has what the pages show of it. (The stored positions were checked by the reader.) */
const usable = (r) => !!r?.severity && ['fen', 'move', 'best', 'san'].every((k) => typeof r[k] === 'string') && Number.isInteger(r.ply)
  && Number.isFinite(r.drop) && Array.isArray(r.best_line) && Array.isArray(r.reply_line);

/** Every flagged move of the results, once: [{game: {index}, previous, record}] by game and ply. ``previous`` is undefined where it is not stored. */
function flaggedMoves(results) {
  const all = new Map();
  const games = (results.games || []).filter(isObj);
  for (const g of games) {
    for (const record of recordsOf(g)) if (usable(record)) all.set(keyOf(g.index, record), { game: { index: g.index }, record });
  }
  const kept = new Set(games.map((g) => g.index));
  for (const p of results.report.positions || []) if (!kept.size || kept.has(p.game.index)) all.set(keyOf(p.game.index, p.record), { ...p, previous: p.previous ?? null });
  return [...all.values()].sort((a, b) => a.game.index - b.game.index || a.record.ply - b.record.ply);
}

/** Is the move before this position still to be read from its game? */
const lacksPrevious = (p) => p.previous === undefined && p.record.ply > 0 && !earlier.has(placeOf(p));

/** Read the move before each of these positions, all of one game, from the game's PGN. */
function readPrevious(game, positions) {
  let moves = [];
  try { moves = parsePgn(game?.pgn).moves; } catch { /* without the game there is no move before it to show */ }
  for (const p of positions) {
    const before = moves[p.record.ply - 1];
    remember(earlier, placeOf(p), before ? moveUci(before.move) : null);
  }
}

const byGame = (positions) => {
  const out = new Map();
  for (const p of positions) out.set(p.game.index, [...(out.get(p.game.index) || []), p]);
  return out;
};

/** The move before each of these positions, where it is known already (the analysis has it), so that no game is read for it. */
export function notePrevious(positions) {
  for (const p of positions) if (p.previous) remember(earlier, placeOf(p), p.previous);
}

// ------------------------------------------------------------------ the answers kept in the browser

const held = new WeakMap(); // storage -> savedAt of the results whose answers it is known to hold
/** Where the answers are: ``storage``, or the browser's (../app/store.js, which keeps them in its database). */
const storeOf = (storage) => (storage === undefined ? browser : storage);
/** This tab's own storage, which only stands in for the browser's. */
const tabFor = (storage) => { try { return storeOf(storage) === browser ? globalThis.sessionStorage ?? null : null; } catch { return null; } };

/** An answer as it is stored, back in shape, or null when it is not one. */
function readEntry(e) {
  if (!Array.isArray(e) || e.length !== 7) return null;
  const [, previous, cause, phase, reason, facts, also] = e;
  const fits = (previous === null || typeof previous === 'string') && Object.hasOwn(CAUSES, cause) && (phase === null || Object.hasOwn(PHASES, phase))
    && typeof reason === 'string' && isObj(facts) && Array.isArray(also) && also.every((x) => Object.hasOwn(CAUSES, x));
  return fits ? { previous, gap: { label: CAUSES[cause], cause, reason, phase, facts, also } } : null;
}

/** Take the answers kept for these results into this page's memory. True when nothing is left to work out. */
function recall(results, storage) {
  const positions = flaggedMoves(results);
  const open = () => positions.some((p) => !memo.has(textOf(p.record)) || lacksPrevious(p));
  if (!open()) return true;
  for (const [store, key] of [[storeOf(storage), CAUSES_KEY], [tabFor(storage), TAB_KEY]]) {
    let kept = null;
    try { kept = JSON.parse(store.getItem(key)); } catch { /* none, blocked or damaged */ }
    if (!isObj(kept) || kept.rules !== RULES || typeof kept.savedAt !== 'string' || kept.savedAt !== results.savedAt || !isObj(kept.moves)) continue;
    for (const p of positions) {
      const place = keyOf(p.game.index, p.record);
      const entry = Object.hasOwn(kept.moves, place) ? kept.moves[place] : null;
      const text = textOf(p.record);
      if (entry?.[0] !== hash(text)) continue;
      const answer = readEntry(entry);
      if (!answer) continue;
      if (!memo.has(text)) remember(memo, text, answer.gap);
      if (lacksPrevious(p)) remember(earlier, placeOf(p), answer.previous);
    }
    if (!open()) { held.set(storeOf(storage), results.savedAt); return true; }
  }
  return false;
}

/**
 * Keep the answers for these results, which must be the ones stored, for the next page. Returns where: 'browser', 'tab' (no
 * room in the browser) or null. It never throws and changes nothing else.
 */
export function keepCauses(results, storage) {
  if (typeof results?.savedAt !== 'string' || !results.savedAt) return null;
  let text;
  try {
    const moves = {};
    for (const { game, record, previous, gap } of withCauses(results).report.positions) {
      moves[keyOf(game.index, record)] = [hash(textOf(record)), previous, gap.cause, gap.phase, gap.reason, gap.facts, gap.also];
    }
    text = JSON.stringify({ rules: RULES, savedAt: results.savedAt, moves });
  } catch { return null; }
  const store = storeOf(storage);
  if (!store) return null;
  held.set(store, results.savedAt); // one try is enough, also when it fails
  try {
    store.setItem(CAUSES_KEY, text);
    return 'browser';
  } catch { /* full, blocked or read-only */ }
  try {
    tabFor(storage).setItem(TAB_KEY, text);
    return 'tab';
  } catch { return null; }
}

/** Forget the kept answers, so that the results being saved have all the room there is. */
export function dropCauses(storage) {
  try {
    const store = storeOf(storage);
    held.delete(store);
    store.removeItem(CAUSES_KEY);
  } catch { /* nothing kept */ }
}

/** Forget what this page worked out (tests). */
export function clearCauseMemory() { memo.clear(); earlier.clear(); }

// ------------------------------------------------------------------ working them out without holding the page up

const SLICE = 8; // ms of work before the page gets a turn
/** Let the page draw and answer. Not a timer: those are slowed to one a second in a tab that is not in front. */
const breathe = () => new Promise((go) => {
  const { port1, port2 } = new MessageChannel();
  port1.onmessage = () => { port1.close(); go(); };
  port2.postMessage(0);
});

/** Work out what withCauses(results) needs, a move at a time. True when there was anything to do. */
export async function prepareCauses(results, storage) {
  if (recall(results, storage)) return false;
  const jobs = [];
  const games = new Map((results.games || []).filter(isObj).map((g) => [g.index, g]));
  for (const [index, list] of byGame(flaggedMoves(results))) {
    for (const p of list) jobs.push(() => gapOf(p.record));
    const lacking = list.filter(lacksPrevious);
    if (lacking.length) jobs.push(() => readPrevious(games.get(index), lacking));
  }
  let from = performance.now();
  for (const job of jobs) {
    job();
    if (performance.now() - from < SLICE) continue;
    await breathe();
    from = performance.now();
  }
  return true;
}

/**
 * withCauses() for results that were read from ``storage``: with the answers kept there, and keeping them when there were none.
 * With nothing kept this holds the page up, so a page that can wait calls prepareCauses() first.
 */
export function storedCauses(results, storage) {
  recall(results, storage);
  const store = storeOf(storage);
  if (store && held.get(store) !== results.savedAt) keepCauses(results, storage);
  return withCauses(results);
}

// ------------------------------------------------------------------ counting

const hasClock = (g) => (recordsOf(g).length ? g.records.some((r) => r?.clock !== null && r?.clock !== undefined && r.initial_clock) : /%clk/.test(g.pgn || ''));

/** What one stored game showed: {groups: Set, won, clock}. ``won``: the player was winning at some point. */
function shownIn(game, gaps) {
  const groups = new Set(gaps.map((x) => x.label));
  return { groups, won: groups.has('threw_away_win') || recordsOf(game).some((r) => r?.expected_before >= WON), clock: hasClock(game) };
}

/** Was the game stored without the moves that were not flagged? Then it no longer says whether the player was winning. */
const slimmed = (g) => recordsOf(g).every((r) => r?.severity);

function count(results, positions) {
  const stored = (results.games || []).filter((g) => Array.isArray(g?.records));
  const gapsIn = new Map([...byGame(positions)].map(([index, list]) => [index, list.map((p) => p.gap)]));
  // Without the stored games there is only the list of positions to count from.
  const games = stored.length ? stored.map((g) => shownIn(g, gapsIn.get(g.index) || []))
    : [...gapsIn.values()].map((gaps) => ({ groups: new Set(gaps.map((x) => x.label)), won: false, clock: false }));
  const n = stored.length || results.report.games.analysed;
  const before = results.report.gaps || {};
  const gaps = {};
  for (const id of Object.keys(GROUPS)) {
    const seen = games.filter((g) => g.groups.has(id)).length;
    let measured = n;
    if (id === 'threw_away_win') {
      measured = games.filter((g) => g.won).length;
      if (stored.some(slimmed)) measured = Math.min(n, Math.max(measured, before[id]?.measured ?? 0));
    } else if (id === 'time_trouble') {
      measured = games.filter((g) => g.clock || g.groups.has(id)).length;
      if (!measured) continue; // no clocks in these games: nothing to say about time trouble
    }
    gaps[id] = { measured, games: seen };
  }
  return gaps;
}

/** When the moves were played: {opening, middlegame, ending: {moves, games}}, whatever their cause. The report and the plan both count it here. */
export function countPhases(positions) {
  return Object.fromEntries(Object.keys(PHASES).map((phase) => {
    const mine = positions.filter((p) => p.gap.phase === phase);
    return [phase, { moves: mine.length, games: new Set(mine.map((p) => p.game.index)).size }];
  }));
}

/** Every flagged move with its cause, but for the move before it, which is not needed for a count. */
const named = (results) => flaggedMoves(results).map((p) => ({ ...p, gap: gapOf(p.record) }));

/** The gap counts of these results: withCauses(results).report.gaps, without reading a game. */
export const countGaps = (results) => count(results, named(results));

/** The stored results with a cause for every flagged move and the counts that follow (see the top of this file). ``results`` is not changed. */
export function withCauses(results) {
  const { report } = results;
  const games = (results.games || []).filter(isObj); // a damaged entry is no game
  const found = named(results);
  for (const [index, list] of byGame(found.filter(lacksPrevious))) readPrevious(games.find((g) => g.index === index), list);
  const positions = found.map((p) => ({ ...p, previous: p.previous ?? earlier.get(placeOf(p)) ?? null }));
  return {
    ...results,
    games,
    report: {
      ...report,
      positions,
      gaps: report.sample ? report.gaps : count(results, positions),
      phases: countPhases(positions),
      unnamed: { moves: positions.filter((p) => p.gap.label === UNNAMED).length, total: positions.length },
    },
  };
}

/** The groups each stored game showed, for the comparison with the last report: Map(game index -> {groups, won, clock}). Takes withCauses()'s answer. */
export function groupsByGame({ report, games }) {
  return new Map(games.map((g) => [g.index, shownIn(g, report.positions.filter((p) => p.game.index === g.index).map((p) => p.gap))]));
}

/** Were these counts made by the rules of this file? Those before #366 had other groups, so the two are never compared. */
export const countedByCause = (gaps) => Object.hasOwn(gaps, 'bad_trade');
