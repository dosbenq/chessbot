// The short way to a player's brilliant and great moves (find-my-brilliant-moves). No DOM.
//
// A full review searches every position of a game to depth 18 or more. Only a few moves of a game can be
// brilliant or great, so this looks at each of the player's own positions at QUICK_DEPTH first and runs the
// grading searches for the moves that could still earn the mark. The mark itself is never given by the quick
// look: it comes from classifyGame over the same grading searches a full review makes of those positions.
//
// What was found is kept per game under STARS_KEY, so a game is looked through once. A game with a full review
// is never searched here: its review already has the answer.

import { createGrader, compactGrade, lineOf, lossBetween } from '../engine/grade.js';
import { expectedPoints, secondBestGap } from '../engine/score.js';
import { Position, moveFromUci } from '../gaps/board.js';
import { exchangeGain } from '../gaps/facts.js';
import { defaultNamer } from '../openings/names.js';
import { walk, compact, ENGINE_ID, GRADE_DEPTH, MAX_DEPTH, MULTIPV, QUICK_DEPTH, KEEP_PLIES } from './analyse.js';
import { classifyGame, sacrifice, GREAT_GAP, GREAT_KEEPS, SACRIFICE_MIN } from './classify.js';

/** The quick look lets a move through when its lead over the second move is at least this (a great move needs GREAT_GAP). */
export const MAYBE_GAP = GREAT_GAP * 0.4;
/** ...or when it gives up material; then it may trail the quick look's first choice by this much (expected points). */
export const MAYBE_LOSS = 0.05;
/** The mover's expected points in the quick look, at least: the marks need GREAT_KEEPS after a deeper search. */
export const MAYBE_KEEPS = GREAT_KEEPS - 0.12;

const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

/** The evaluation after the best move, read from the search before it: the same line seen from the other side. */
const mirrored = (before) => {
  const top = before.lines[0];
  const mate = top.mate ?? null;
  return { score: mate === null ? -(top.score ?? 0) : null, mate: mate === null ? null : mate > 0 ? -(mate - 1) : -mate, bestmove: top.pv?.[1] ?? null, pv: (top.pv || []).slice(1), lines: [] };
};
const LEVEL = { score: 0, mate: null, bestmove: null, pv: [], lines: [] };

/**
 * The player's brilliant and great moves of a game, as classifyGame's moves (see foundMoves in finder.js).
 *   moves    UCI moves from the start; side 'white' or 'black': whose moves
 *   engines  one or more engines; the positions are shared out, the answer does not depend on how many there are
 *   onProgress(part)  0 to 1
 * Resolves to {moves}: only the moves with a mark.
 */
export async function findStars({ moves, side, engines, namer = defaultNamer, onProgress = () => {}, signal }) {
  const list = Array.isArray(engines) ? engines : [engines];
  const aborted = () => Object.assign(new Error('aborted'), { name: 'AbortError' });
  const where = walk(moves);
  const boards = [Position.fromFen(START)];
  for (const uci of moves) boards.push(boards[boards.length - 1].pushed(moveFromUci(uci)));
  const book = moves.length ? (namer.lookup(where.slice(1).map((w) => w.san))?.plies ?? 0) : 0;

  /** Run `job(engine, item)` over the items, each engine taking the next one. */
  const share = async (items, job) => {
    const queue = [...items];
    const ends = await Promise.allSettled(list.map(async (e) => {
      try {
        while (queue.length) {
          if (signal?.aborted) throw aborted();
          await job(e, queue.shift());
        }
      } catch (error) {
        queue.length = 0; // one failed: the others finish the move they are on and stop
        throw error;
      }
    }));
    const failed = ends.find((x) => x.status === 'rejected');
    if (failed) throw failed.reason;
  };

  // ---- the quick look at the player's own positions
  const mine = [];
  for (let k = side === 'black' ? 1 : 0; k < moves.length; k += 2) {
    // a book move is "book", a forced move is no choice, and mate in one is "best"
    if (k >= book && boards[k].legalMoves.length > 1 && !boards[k + 1].isCheckmate()) mine.push(k);
  }
  const maybe = [];
  let done = 0;
  await share(mine, async (e, k) => {
    const r = await e.analyse({ fen: where[k].fen, depth: QUICK_DEPTH, multipv: MULTIPV, signal });
    done += 1;
    onProgress((done / mine.length) * 0.4);
    const line = lineOf(r.lines, moves[k]);
    if (!line || expectedPoints(r.lines[0]) < MAYBE_KEEPS) return;
    const move = moveFromUci(moves[k]);
    const gives = !boards[k].isCheck() && sacrifice(boards[k], move) >= SACRIFICE_MIN;
    const first = line === r.lines[0];
    const last = k ? moveFromUci(moves[k - 1]) : null;
    const recapture = last && boards[k - 1].isCapture(last) && boards[k].isCapture(move) && move.to === last.to;
    if (gives ? lossBetween(r.lines[0], line) <= MAYBE_LOSS : first && !recapture && secondBestGap(r.lines) >= MAYBE_GAP) maybe.push({ k, gives });
  });

  // ---- the grading searches a full review would make, for those moves only
  const positions = where.map((w) => w.terminal ?? LEVEL);
  const grades = new Array(moves.length).fill(null);
  const deep = async (e, k) => {
    const grader = createGrader((req) => e.analyse({ ...req, signal }), { multipv: MULTIPV });
    const uci = k < moves.length ? moves[k] : null;
    const r = compact(await grader.root(where[k].fen, { uci }));
    if (uci) grades[k] = compactGrade(await grader.grade(where[k].fen, uci), KEEP_PLIES);
    return r;
  };
  done = 0;
  const marked = new Set();
  const guessed = new Set(); // moves whose next position was read from the search before them
  await share(maybe.sort((a, b) => a.k - b.k), async (e, { k, gives }) => {
    const before = await deep(e, k);
    if (grades[k]?.class === 'best') {
      marked.add(k);
      positions[k] = before;
      if (!where[k + 1].terminal) {
        // The position after the move is searched here when something in it clearly decides the mark: the reply to
        // a sacrifice, or whether the mover stands well enough. For the others it waits until there is a mark.
        const near = Math.abs(expectedPoints(before.lines[0]) - GREAT_KEEPS) < 0.12;
        if (gives || near) positions[k + 1] = await deep(e, k + 1);
        else { positions[k + 1] = mirrored(before); guessed.add(k); }
      }
      // Taking what the last move left hanging is no great move: that needs the grade of the last move.
      const move = moveFromUci(moves[k]);
      if (k && boards[k].isCapture(move) && exchangeGain(boards[k], move) > 0) await deep(e, k - 1);
    }
    done += 1;
    onProgress(0.4 + (done / maybe.length) * 0.5);
  });
  const starred = () => classifyGame({ moves, positions, grades, namer }).moves
    .filter((m) => marked.has(m.index) && (m.class === 'brilliant' || m.class === 'great'));
  // No mark rests on a guess: the position after each marked move gets its own search, as in a full review.
  await share(starred().filter((m) => guessed.has(m.index)), async (e, m) => { positions[m.index + 1] = await deep(e, m.index + 1); });
  onProgress(1);
  return { moves: starred() };
}

// ------------------------------------------------------------------ what is kept

export const STARS_KEY = 'gapfinder.stars.v1';
/** What the marks rest on: another engine or depth makes the kept ones void. */
const RULE = `${ENGINE_ID}.q${QUICK_DEPTH}.d${GRADE_DEPTH}-${MAX_DEPTH}`;

/** A short print of a game's moves and the player's side, so a kept answer is never shown for another game with the same number. */
export function printOf({ moves, player }) {
  let h = 5381;
  for (const ch of moves.join(' ')) h = ((h * 33) ^ ch.charCodeAt(0)) >>> 0;
  return `${player === 'black' ? 'b' : 'w'}${moves.length}.${h.toString(36)}`;
}

function readAll(storage) {
  try {
    const data = JSON.parse(storage.getItem(STARS_KEY));
    if (data?.v === 1 && data.rule === RULE && data.games && typeof data.games === 'object') return data;
  } catch { /* nothing kept, damaged or blocked */ }
  return { v: 1, rule: RULE, games: {} };
}

/** The kept answer for a game as {moves} (as findStars gives it, with what a card needs), or null when it was not looked through. */
export function readStars(game, storage = globalThis.localStorage) {
  const kept = readAll(storage).games[game.id];
  if (!kept || kept.print !== printOf(game) || !Array.isArray(kept.found)) return null;
  if (!kept.found.length) return { moves: [] };
  const where = walk(game.moves);
  return {
    moves: kept.found.filter((f) => f.ply >= 1 && f.ply <= game.moves.length).map(({ ply, class: cls }) => ({
      ply, class: cls, color: ply % 2 ? 'white' : 'black', uci: game.moves[ply - 1], san: where[ply].san, fenBefore: where[ply - 1].fen,
    })),
  };
}

/** Keep the answer for a game. False when the browser has no room. */
export function writeStars(game, { moves }, storage = globalThis.localStorage) {
  const data = readAll(storage);
  data.games[game.id] = { print: printOf(game), found: moves.map((m) => ({ ply: m.ply, class: m.class })) };
  try { storage.setItem(STARS_KEY, JSON.stringify(data)); return true; } catch { return false; }
}
