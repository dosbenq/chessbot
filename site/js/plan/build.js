// The plan builder (#216, story CB-19). No DOM, so Node can test it.
//
// buildPlan(report, { start }) turns the report's top gaps into practice:
// for each gap a short series of sessions that mixes the three exercise types,
// easiest first (two replays, then puzzles, then play it out). The same
// report and start date always give the same plan: nothing is random, nothing
// reads the clock, and ties are broken by game number.
//
// A report is shaped like site/js/report/sample.js.

import { per100, rankByImpact } from '../report/data.js';
import { GAPS } from '../report/copy.js';
import { OPENING_SET } from '../report/names.js';
import { countPhases } from '../report/causes.js';
import { repairHref } from '../report/mistakes.js';
import { KINDS, GOALS, FOCUS, OPENING, PLAN_DAYS } from './copy.js';

export const TOP = 3;
/** Costly opening moves in this many games give the plan an opening step. */
export const OPENING_GAMES = 3;

/**
 * The gaps the plan works on: the report's own ranking (rankByImpact), so the plan starts with what the report shows
 * first. A gap that never showed up is no step, and neither are the moves without a proven cause.
 */
export const topGaps = (report) => rankByImpact(report).filter((r) => r.games > 0).slice(0, TOP);

// ------------------------------------------------------------------- dates

const ISO = /^(\d{4})-(\d{2})-(\d{2})$/;

/** True for a real calendar date written YYYY-MM-DD. */
export function isIsoDate(s) {
  const m = ISO.exec(String(s));
  if (!m) return false;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
}

export function addDays(iso, n) {
  const m = ISO.exec(iso);
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3] + n));
  return d.toISOString().slice(0, 10);
}

// ---------------------------------------------------------------- the links

/** Query string without "+" for spaces, so a FEN stays readable and unambiguous. */
function query(pairs) {
  return pairs.map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');
}

/** ``gap`` null: the game with all its flagged moves, from this one on. */
export const replayHref = (gap, game, ply) => `${KINDS.replay.page}?${query([...(gap ? [['gap', gap]] : []), ['game', game], ['ply', ply]])}`;
export const puzzlesHref = (gap) => `${KINDS.puzzles.page}?${query([['gap', gap]])}`;
export const playHref = (fen, goal) => `${KINDS.play.page}?${query([['fen', fen], ['goal', goal]])}`;

/**
 * What to aim for when playing a position on. The side to move had this
 * expected score (0 to 1) before its mistake: a won game is played to win, a
 * clearly worse one to hold the draw, anything between to keep the balance.
 */
export function goalFor(type, expectedBefore) {
  if (type === 'threw_away_win') return 'win';
  if (expectedBefore >= 0.6) return 'win';
  if (expectedBefore <= 0.3) return 'draw';
  return 'keep';
}

// ----------------------------------------------------------------- sessions

/** A position from the player's own game, as the practice pages need it. */
function spot(p, gameBase = 0) {
  const r = p.record;
  return {
    game: String(p.game.index),
    gameNo: p.game.index + gameBase,
    ply: r.ply,
    moveNumber: r.move_number,
    color: r.color,
    fen: r.fen,
    san: r.san,
    expected: r.expected_before,
    drop: r.drop,
  };
}

/** Easiest to find first: the biggest drop in expected score, then the lowest game number, then ply. */
const byEase = (a, b) => b.drop - a.drop || +a.game - +b.game || a.ply - b.ply;

function replaySession(type, s, nth) {
  return {
    kind: 'replay',
    title: nth === 1 ? 'Find the move' : 'Find another move',
    detail: `Move ${s.moveNumber}, ${s.color} to move.`,
    href: replayHref(type === OPENING_SET ? null : type, s.game, s.ply), // the replay page knows gaps, not phases
    position: { game: s.game, ply: s.ply, moveNumber: s.moveNumber, color: s.color, fen: s.fen },
  };
}

function puzzleSession(type) {
  return {
    kind: 'puzzles',
    title: `Puzzles: ${type === OPENING_SET ? 'opening moves' : GAPS[type].short.toLowerCase()}`,
    detail: FOCUS[type],
    href: puzzlesHref(type),
  };
}

function playSession(type, s) {
  const goal = goalFor(type, s.expected);
  return {
    kind: 'play',
    title: 'Play it out',
    detail: `Move ${s.moveNumber}, ${s.color} to move: ${GOALS[goal].verb}.`,
    href: playHref(s.fen, goal),
    goal,
    position: { game: s.game, ply: s.ply, moveNumber: s.moveNumber, color: s.color, fen: s.fen },
  };
}

/**
 * The sessions for one gap, easiest first: two replays (the move to find sits
 * in a game you already played), then puzzles on the gap, then playing a
 * position out with nobody pointing at the mistake. With fewer positions the
 * series is shorter, never padded.
 */
export function sessionsForGap(type, positions, gameBase = 0) {
  const spots = positions.map((p) => spot(p, gameBase)).sort(byEase);
  const out = [];
  if (spots[0]) out.push(replaySession(type, spots[0], 1));
  if (spots[1]) out.push(replaySession(type, spots[1], 2));
  out.push(puzzleSession(type));
  const last = spots[2] || spots[1] || spots[0];
  if (last) out.push(playSession(type, last));
  return out;
}

/**
 * The opening step, or null when costly opening moves showed up in fewer than OPENING_GAMES games. The opening is a phase, not a
 * gap: the count is the report's "When they happened", the moves are also in the gaps of their causes, and so the step is
 * not ranked with those. It keeps the id it had when "opening trouble" was a gap (#366), so what was ticked stays ticked.
 * ``used`` are the positions the gap steps ask about: another one is taken where there is one.
 */
function openingStep(report, { gameBase = 0, repair = null, used = new Set() }) {
  const { games } = countPhases(report.positions).opening;
  if (games < OPENING_GAMES) return null;
  const mine = report.positions.filter((p) => p.gap.phase === 'opening');
  const fresh = mine.filter((p) => !used.has(placeOf(p.game.index, p.record.ply)));
  const sessions = sessionsForGap(OPENING_SET, fresh.length ? fresh : mine, gameBase).map((s, i) => ({ ...s, id: `${OPENING_SET}-${i + 1}` }));
  // Last: the replays and puzzles tick themselves off, and this is where the moves they asked for are drilled.
  // Without an opening that has enough games to repair, the repair page would have nothing to show.
  if (repair) {
    sessions.push({
      id: `${OPENING_SET}-repair`, kind: 'repair', title: `Repair the ${repair.name}`,
      detail: 'Your costly opening moves came from here most often.', href: repairHref(repair.id),
    });
  }
  const measured = report.gaps.hung_piece?.measured ?? report.games.analysed; // the games counted, as for the gaps
  return { type: OPENING_SET, phase: 'opening', ...OPENING, you: per100(games, measured), games, measured, sessions };
}

const placeOf = (game, ply) => `${game}:${ply}`;

// --------------------------------------------------------------------- plan

/**
 * @param report  a gap report (see site/js/report/sample.js)
 * @param opts    {start: 'YYYY-MM-DD'} the day the plan begins; it only moves the re-scan date;
 *                gameBase: 1 to number a stored game's index from 1 in the text (links keep the index);
 *                repair: the opening to repair, {id, name} (report/mistakes.js, repairFor), or null
 * @returns {{player, start, rescan, days, gaps, sessions}}
 *   gaps:     [{type, rank, short, name, you, games, measured, sessions: [session]}]
 *             (games of measured: the counts behind the per-100 rate you). The opening step, when there is one, is
 *             among them with ``phase: 'opening'``, before the first gap that showed up in fewer games
 *   sessions: the same sessions in plan order, each with
 *             {id, gap, rank, n, of, seq, day, kind, title, detail, href, minutes, position?, goal?}
 */
export function buildPlan(report, opts = {}) {
  if (!isIsoDate(opts.start)) throw new Error('buildPlan needs opts.start as YYYY-MM-DD');
  const sessions = [];
  const gameBase = opts.gameBase || 0;
  const steps = topGaps(report).map((row) => ({
    type: row.type, short: GAPS[row.type].short, name: GAPS[row.type].name, you: row.you, games: row.games, measured: row.measured,
    sessions: sessionsForGap(row.type, row.positions, gameBase).map((s, i) => ({ ...s, id: `${row.type}-${i + 1}` })),
  }));
  const used = new Set(steps.flatMap((g) => g.sessions).filter((s) => s.position).map((s) => placeOf(s.position.game, s.position.ply)));
  const opening = openingStep(report, { gameBase, repair: opts.repair, used });
  if (opening) {
    const at = steps.findIndex((g) => g.games < opening.games);
    steps.splice(at < 0 ? steps.length : at, 0, opening);
  }
  const gaps = steps.map((g, gi) => ({
    ...g, rank: gi + 1,
    sessions: g.sessions.map((s, i, all) => ({ gap: g.type, rank: gi + 1, n: i + 1, of: all.length, seq: 0, day: 0, minutes: KINDS[s.kind].minutes, ...s })),
  }));
  // One session a day, in order: the series stays inside the re-scan window.
  for (const g of gaps) for (const s of g.sessions) { s.seq = sessions.length + 1; s.day = s.seq; sessions.push(s); }
  return {
    player: report.player,
    start: opts.start,
    rescan: addDays(opts.start, PLAN_DAYS),
    days: PLAN_DAYS,
    gaps,
    sessions,
  };
}

/** The session to do today: the first one not yet ticked off, or null when all are done. */
export function todaySession(plan, done) {
  const set = done instanceof Set ? done : new Set(done);
  return plan.sessions.find((s) => !set.has(s.id)) || null;
}

/** Counts for the whole plan and for one gap: {done, total}. */
export function tally(plan, done) {
  const set = done instanceof Set ? done : new Set(done);
  const count = (list) => ({ done: list.filter((s) => set.has(s.id)).length, total: list.length });
  return { all: count(plan.sessions), byGap: Object.fromEntries(plan.gaps.map((g) => [g.type, count(g.sessions)])) };
}
