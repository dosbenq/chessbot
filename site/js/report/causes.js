// The cause of every costly move, for every page (GF-12, #366).
//
// withCauses(results) takes the stored results and gives back the same shape with one answer in it: for each flagged move
// the cause that js/gaps/diagnose.js proves from the stored record, and the counts that follow from it. Both readers of the
// stored results (results.js here and ../plan/stored.js) return its answer, so the report, "mistakes by type", the
// Middlegame page, the plan, the puzzles and the replay page all count the same moves in the same groups.
//
// Nothing new is stored. The causes are worked out when the results are read, so results saved by an older version of the
// site, games added later and restored backups get them too. What it changes in ``report``:
//   positions  every flagged move of the stored games (the stored list holds only the costliest dozen of each kind), by
//              game and ply. When the browser had no room for all the games, the moves and the counts are those of the games
//              that are left, so they still agree. ``gap`` is now
//              {label, cause, reason, phase, facts, also}: label is the group (names.js, GROUPS or "other").
//   gaps       {group: {measured, games}} counted from those, for every group; time_trouble only where games have clocks
//   unnamed    {moves, total}: how many of the flagged moves have no proven cause ("other"), and of how many
// The sample report's counts are made up (sample.js), so they are kept; its positions get their causes like any other.
//
// No DOM and no engine. diagnose() takes a few milliseconds a move, so the answers are kept for the visit (derived.js).

import { WON, diagnose } from '../gaps/diagnose.js';
import { parsePgn } from '../gaps/pgn.js';
import { moveUci } from '../gaps/board.js';
import { derived } from '../app/derived.js';
import { GROUPS, UNNAMED } from './names.js';

const memo = new Map();
const MEMO_MAX = 2000;

/** diagnose(record), remembered for this page: {cause, parent, phase, reason, facts, also, ...}. Never throws. */
export function causeOf(record) {
  let key;
  try {
    key = [record.fen, record.move, record.best_line, record.reply_line, record.expected_before, record.expected_after, record.clock, record.move_number].join('|');
  } catch { return diagnose(record ?? {}); }
  let d = memo.get(key);
  if (!d) {
    d = diagnose(record);
    if (memo.size >= MEMO_MAX) memo.clear();
    memo.set(key, d);
  }
  return d;
}

/** The ``gap`` of a flagged move, as every page reads it. */
export function gapOf(record) {
  const { cause, parent, reason, phase, facts, also } = causeOf(record);
  return { label: parent, cause, reason, phase, facts, also };
}

const recordsOf = (g) => (Array.isArray(g?.records) ? g.records : []);
const keyOf = (index, record) => `${index}:${record.ply}`;
const sameMove = (r) => `${r.fen} ${r.move}`;

/** A flagged move that has what the pages show of it. (The stored positions were checked by the reader.) */
const usable = (r) => !!r?.severity && ['fen', 'move', 'best', 'san'].every((k) => typeof r[k] === 'string') && Number.isInteger(r.ply)
  && Number.isFinite(r.drop) && Array.isArray(r.best_line) && Array.isArray(r.reply_line);

/** Every flagged move of the results, once: [{game: {index}, previous, record}] by game and ply. ``previous`` is undefined where it is not stored. */
function flaggedMoves(results) {
  const all = new Map();
  for (const g of results.games || []) {
    for (const record of recordsOf(g)) if (usable(record)) all.set(keyOf(g.index, record), { game: { index: g.index }, record });
  }
  const kept = new Set((results.games || []).map((g) => g?.index));
  for (const p of results.report.positions || []) if (!kept.size || kept.has(p.game.index)) all.set(keyOf(p.game.index, p.record), { ...p, previous: p.previous ?? null });
  return [...all.values()].sort((a, b) => a.game.index - b.game.index || a.record.ply - b.record.ply);
}

/** What is slow to work out, as plain JSON: {"<game>:<ply>": {is, gap, previous}}. */
function workOut(results) {
  const out = {};
  const games = new Map((results.games || []).map((g) => [g.index, g]));
  const played = new Map(); // game index -> its moves, read only when a position lacks the move before it
  const movesOf = (index) => {
    if (!played.has(index)) {
      let moves = [];
      try { moves = parsePgn(games.get(index)?.pgn).moves; } catch { /* without the game there is no move before it to show */ }
      played.set(index, moves);
    }
    return played.get(index);
  };
  for (const p of flaggedMoves(results)) {
    const before = p.previous === undefined && p.record.ply > 0 ? movesOf(p.game.index)[p.record.ply - 1] : null;
    out[keyOf(p.game.index, p.record)] = { is: sameMove(p.record), gap: gapOf(p.record), previous: p.previous ?? (before ? moveUci(before.move) : null) };
  }
  return out;
}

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
  const byGame = new Map();
  for (const p of positions) byGame.set(p.game.index, [...(byGame.get(p.game.index) || []), p.gap]);
  // Without the stored games there is only the list of positions to count from.
  const games = stored.length ? stored.map((g) => shownIn(g, byGame.get(g.index) || []))
    : [...byGame.values()].map((gaps) => ({ groups: new Set(gaps.map((x) => x.label)), won: false, clock: false }));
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

/** The stored results with a cause for every flagged move and the counts that follow (see the top of this file). ``results`` is not changed. */
export function withCauses(results) {
  const { report } = results;
  const known = derived('causes', results, workOut);
  const positions = flaggedMoves(results).map((p) => {
    const hit = known[keyOf(p.game.index, p.record)];
    const { gap, previous } = hit?.is === sameMove(p.record) ? hit : { gap: gapOf(p.record), previous: p.previous ?? null };
    return { ...p, previous, gap };
  });
  return {
    ...results,
    report: {
      ...report,
      positions,
      gaps: report.sample ? report.gaps : count(results, positions),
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
