// Classifying every move of a game, chess.com Game Review style (#291). Pure: no DOM, no engine.
//
// Input is one engine evaluation per position of the game (see analyse.js): positions[k] is the
// search of the position after k plies, from the side to move, with its best two lines. The
// thresholds come from ../engine/score.js, the same ones the find-the-move page (#292) uses, so a
// move has one class everywhere on the site.
//
// Classes, best to worst: brilliant, great, best, excellent, good, book, inaccuracy, mistake, miss,
// blunder. The rules, in the order they are tried for the move at ply i (mover M):
//   book        the game so far is a named opening of the table (../openings/names.js)
//   brilliant   the engine's move (or a great one) that leaves material to be taken, when M was not
//               already completely winning, and is not worse afterwards
//   great       the engine's move, and every other move loses >= GREAT_GAP expected points
//   best        the engine's move
//   miss        the opponent's last move was a mistake or blunder, M's move loses >= MISS_LOSS and
//               the best move would have won; M still stands no worse than equal afterwards
//   otherwise   by expected-points loss: excellent, good, inaccuracy, mistake, blunder

import {
  winPercent, expectedPoints, classifyMove, secondBestGap, gameAccuracy,
} from '../engine/score.js';
import { Position, moveFromUci, WHITE } from '../gaps/board.js';
import { balance, settled } from '../gaps/facts.js';
import { defaultNamer } from '../openings/names.js';

/** Every other move loses at least this many expected points: the move is "great". */
export const GREAT_GAP = 0.10;
/** A great move must leave the mover at least this well off (it "keeps or wins the game"). */
export const GREAT_KEEPS = 0.40;
/** "Completely winning": a brilliant move is not given when the mover's win percent was this high. */
export const BRILLIANT_MAX_WIN = 97;
/** A brilliant move leaves the mover at least this well off. */
export const BRILLIANT_KEEPS = 0.45;
/** A sacrifice gives up at least this much material, in pawns (a minor piece for a pawn). */
export const SACRIFICE_MIN = 2;
/** A miss loses at least this many expected points... */
export const MISS_LOSS = 0.10;
/** ...from a position the best move would have won (expected points). */
export const MISS_WON = 0.70;
/** ...and leaves the mover at least this well off; below it the move is a mistake or a blunder as usual. */
export const MISS_KEEPS = 0.45;

/** Class ids best first, with the label and the figure used on the move list. */
export const CLASSES = [
  { id: 'brilliant', label: 'Brilliant', mark: '!!' },
  { id: 'great', label: 'Great', mark: '!' },
  { id: 'best', label: 'Best', mark: '' },
  { id: 'excellent', label: 'Excellent', mark: '' },
  { id: 'good', label: 'Good', mark: '' },
  { id: 'book', label: 'Book', mark: '' },
  { id: 'inaccuracy', label: 'Inaccuracy', mark: '?!' },
  { id: 'mistake', label: 'Mistake', mark: '?' },
  { id: 'miss', label: 'Miss', mark: '' },
  { id: 'blunder', label: 'Blunder', mark: '??' },
];
export const CLASS_BY_ID = Object.fromEntries(CLASSES.map((c) => [c.id, c]));
const BAD = new Set(['mistake', 'blunder']);

// ------------------------------------------------------------------ positions

/**
 * The evaluation of a position nobody can move in: mated (mate 0, the side to move has lost) or a
 * draw. null when the game goes on there.
 */
export function terminalEvaluation(board) {
  if (board.isCheckmate()) return { score: null, mate: 0, bestmove: null, pv: [], lines: [], terminal: 'checkmate' };
  if (board.isStalemate() || board.isInsufficientMaterial()) return { score: 0, mate: null, bestmove: null, pv: [], lines: [], terminal: 'draw' };
  return null;
}

/** White's win percent in a position, from its evaluation (which is from the side to move). */
export const whiteWin = (evaluation, whiteToMove) => (whiteToMove ? winPercent(evaluation) : 100 - winPercent(evaluation));

/** An evaluation in the shape ../gaps/facts.js reads: white's point of view, centipawns or mate. */
export function gapsEvaluation(evaluation, whiteToMove) {
  const sign = whiteToMove ? 1 : -1;
  const mate = evaluation.mate ?? null;
  if (mate === 0) return { cp: null, mate: null, winner: whiteToMove ? 'black' : 'white', nodes: 0, engine: '', best: null, pv: [] };
  return {
    cp: mate === null ? sign * (evaluation.score ?? 0) : null,
    mate: mate === null ? null : sign * mate,
    winner: null, nodes: 0, engine: '', best: evaluation.bestmove ?? null, pv: evaluation.pv ?? [],
  };
}

/** The evaluation as text for the side the number is for: "+0.4", "-1.3", "M3", "-M2". `pawns` is already white's view. */
export function evalText(evaluation, whiteToMove = true) {
  const sign = whiteToMove ? 1 : -1;
  if (evaluation.mate !== null && evaluation.mate !== undefined) {
    if (evaluation.mate === 0) return whiteToMove ? '0-1' : '1-0';
    const m = sign * evaluation.mate;
    return `${m < 0 ? '-' : ''}M${Math.abs(m)}`;
  }
  const pawns = (sign * (evaluation.score ?? 0)) / 100;
  const text = Math.abs(pawns).toFixed(1);
  return pawns > 0.05 ? `+${text}` : pawns < -0.05 ? `-${text}` : '0.0';
}

// ------------------------------------------------------------------ sacrifices

/**
 * How many pawns of material the move gives up, as far as the board shows: the mover's balance before
 * the move minus the balance once the opponent's best captures after it are settled (the checked facts
 * of ../gaps/facts.js: exchange gain, cheapest capturer first). A trade is 0; a piece left to be taken,
 * or an exchange that loses material, is what the opponent could win. The engine's line is not asked:
 * a sacrifice that wins its material back later is still a sacrifice.
 */
export function sacrifice(board, move) {
  const mover = board.turn;
  return Math.max(0, balance(board, mover) - settled(board.pushed(move), mover));
}

// ------------------------------------------------------------------ a game

/**
 * classifyGame: every move of a game.
 *   moves       UCI moves from the start position
 *   positions   the engine's evaluation of each position, moves.length + 1 of them:
 *               {score, mate, bestmove, pv, lines: [{score, mate, pv}]} from the side to move
 *   namer       the opening table (default: the site's)
 * Returns {moves, whiteWin, accuracy: {white, black}, counts: {white, black}, opening, turning}.
 */
export function classifyGame({ moves, positions, namer = defaultNamer, startFen = null }) {
  if (positions.length !== moves.length + 1) throw new RangeError(`need ${moves.length + 1} evaluations, got ${positions.length}`);
  let board = startFen ? Position.fromFen(startFen) : Position.fromFen('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1');
  const boards = [board];
  const sans = [];
  const fens = [board.fen()];
  for (const uci of moves) {
    const m = moveFromUci(uci);
    sans.push(board.san(m));
    board = board.pushed(m);
    boards.push(board);
    fens.push(board.fen());
  }
  const whiteToMove = boards.map((b) => b.turn === WHITE);
  const wins = positions.map((p, k) => whiteWin(p, whiteToMove[k]));

  const out = [];
  // The table names only some sequences, so a move is "book" when it lies on the way to the longest named
  // line the game follows, not only when its own prefix has a name.
  const bookPlies = startFen || !moves.length ? 0 : (namer.lookup(sans)?.plies ?? 0);
  moves.forEach((uci, i) => {
    const before = positions[i];
    const after = positions[i + 1];
    const color = whiteToMove[i] ? 'white' : 'black';
    const { class: byLoss, loss } = classifyMove({ played: uci, bestmove: before.bestmove, before, after });
    const keeps = 1 - expectedPoints(after); // the mover's expected points after the move
    const wasWin = winPercent(before);
    const gap = secondBestGap(before.lines);
    const bestIsPlayed = uci === before.bestmove;

    let id = byLoss;
    let sac = 0;
    const inBook = i < bookPlies;

    if (inBook) {
      id = 'book';
    } else {
      if (bestIsPlayed && gap !== null && gap >= GREAT_GAP && keeps >= GREAT_KEEPS) id = 'great';
      if (bestIsPlayed && (id === 'great' || id === 'best') && wasWin < BRILLIANT_MAX_WIN && keeps >= BRILLIANT_KEEPS
        && !boards[i].isCheck()) { // answering a check is forced, not a sacrifice by choice
        sac = sacrifice(boards[i], moveFromUci(uci));
        if (sac >= SACRIFICE_MIN) id = 'brilliant';
      }
      const prev = out[i - 1];
      if (BAD.has(byLoss) && loss >= MISS_LOSS && prev && BAD.has(prev.byLoss)
        && expectedPoints(before) >= MISS_WON && keeps >= MISS_KEEPS) id = 'miss';
    }

    out.push({
      ply: i + 1, index: i, color, uci, san: sans[i], class: id, byLoss, loss,
      fenBefore: fens[i], fenAfter: fens[i + 1],
      best: before.bestmove, bestSan: before.bestmove ? sanOf(boards[i], before.bestmove) : null,
      bestIsPlayed, gap, sacrifice: sac,
      opening: inBook ? namer.lookup(sans.slice(0, i + 1)) : null,
      winBefore: wins[i], winAfter: wins[i + 1], // white's win percent
    });
  });

  const accuracy = {
    white: gameAccuracy(wins, 'white'),
    black: gameAccuracy(wins, 'black'),
  };
  const counts = { white: emptyCounts(), black: emptyCounts() };
  for (const m of out) counts[m.color][m.class] += 1;

  return {
    moves: out, sans, fens, whiteWin: wins, whiteToMove, accuracy, counts,
    opening: moves.length ? namer.lookup(sans) : null,
    turning: turningPoints(out),
  };
}

function sanOf(board, uci) {
  try { return board.san(moveFromUci(uci)); } catch { return null; }
}

const emptyCounts = () => Object.fromEntries(CLASSES.map((c) => [c.id, 0]));

/**
 * The two or three moments that decided the game, in game order: the biggest losses (mistake, blunder,
 * miss), and when there are fewer than two of those, the best moves that stood out.
 */
export function turningPoints(moves, max = 3) {
  const bad = moves.filter((m) => BAD.has(m.class) || m.class === 'miss').sort((a, b) => b.loss - a.loss);
  let chosen = bad.slice(0, max);
  if (chosen.length < 2) {
    const shine = moves.filter((m) => m.class === 'brilliant' || m.class === 'great')
      .sort((a, b) => (b.class === 'brilliant') - (a.class === 'brilliant') || (b.gap ?? 0) - (a.gap ?? 0));
    chosen = [...chosen, ...shine].slice(0, Math.max(chosen.length, 2));
  }
  return chosen.sort((a, b) => a.ply - b.ply);
}
