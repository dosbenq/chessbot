// The plan builder (#216, story CB-19). No DOM, so Node can test it.
//
// buildPlan(report, { start }) turns the report's top gaps into practice:
// for each gap a short series of sessions that mixes the three exercise types,
// easiest first (two replays, then puzzles, then play it out). The same
// report and start date always give the same plan: nothing is random, nothing
// reads the clock, and ties are broken by game number.
//
// A report is shaped like site/js/report/sample.js.

import { rankGaps, per100 } from '../report/data.js';
import { GAPS } from '../report/copy.js';
import { KINDS, GOALS, FOCUS, PLAN_DAYS } from './copy.js';

export const TOP = 3;

/**
 * The report's gaps, biggest first. With norms for the player's band the report's
 * own ranking is used (distance to the next band). A player with no rating has no
 * band and stored results may carry no norms: then the gaps rank by how often they
 * showed up, and ``next`` is null. The plan never prints a norm, only the order.
 */
export function rankedGaps(report) {
  const { band, nextBand } = report.player;
  const norms = report.norms;
  if (norms && norms[band] && norms[nextBand]) return rankGaps(report);
  const rows = Object.keys(GAPS).filter((t) => report.gaps[t]).map((type) => {
    const g = report.gaps[type];
    return { type, ...g, you: per100(g.games, g.measured), next: null, now: null, positions: report.positions.filter((p) => p.gap.label === type) };
  });
  return rows.sort((a, b) => b.you - a.you || Object.keys(GAPS).indexOf(a.type) - Object.keys(GAPS).indexOf(b.type));
}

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

export const replayHref = (gap, game, ply) => `${KINDS.replay.page}?${query([['gap', gap], ['game', game], ['ply', ply]])}`;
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
    href: replayHref(type, s.game, s.ply),
    position: { game: s.game, ply: s.ply, moveNumber: s.moveNumber, color: s.color, fen: s.fen },
  };
}

function puzzleSession(type) {
  return {
    kind: 'puzzles',
    title: `Puzzles: ${GAPS[type].short.toLowerCase()}`,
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

// --------------------------------------------------------------------- plan

/**
 * @param report  a gap report (see site/js/report/sample.js)
 * @param opts    {start: 'YYYY-MM-DD'} the day the plan begins; it only moves the re-scan date;
 *                gameBase: 1 to number a stored game's index from 1 in the text (links keep the index)
 * @returns {{player, start, rescan, days, gaps, sessions}}
 *   gaps:     [{type, rank, short, name, you, next, games, measured, sessions: [session]}]
 *             (games of measured: the counts behind the per-100 rate you)
 *   sessions: the same sessions in plan order, each with
 *             {id, gap, rank, n, of, seq, day, kind, title, detail, href, minutes, position?, goal?}
 */
export function buildPlan(report, opts = {}) {
  if (!isIsoDate(opts.start)) throw new Error('buildPlan needs opts.start as YYYY-MM-DD');
  const rows = rankedGaps(report).slice(0, TOP);
  const sessions = [];
  const gaps = rows.map((row, gi) => {
    const list = sessionsForGap(row.type, row.positions, opts.gameBase || 0).map((s, i, all) => {
      return {
        id: `${row.type}-${i + 1}`,
        gap: row.type,
        rank: gi + 1,
        n: i + 1,
        of: all.length,
        seq: 0,
        day: 0,
        minutes: KINDS[s.kind].minutes,
        ...s,
      };
    });
    return { type: row.type, rank: gi + 1, short: GAPS[row.type].short, name: GAPS[row.type].name, you: row.you, next: row.next, games: row.games, measured: row.measured, sessions: list };
  });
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
