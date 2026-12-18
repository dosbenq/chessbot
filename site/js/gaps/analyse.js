// Score one game from one player's side and flag the moves that cost them (#207, story CB-15).
// A port of chessbot/gaps/analyse.py: the same constants, the same arithmetic, the same
// order of engine calls. See docs/site/gaps-js.md for how to keep the two in step.
//
// The engine is any object with `analyse({fen, nodes}) -> Promise<{bestmove, score, mate}>`
// (the StockfishEngine of site/js/engine/stockfish.js, or the ChessbotEngine of
// core/wasm/engine-worker.js); `score` is centipawns and `mate` moves to
// mate, both from the side to move, exactly one of them null. Limits are node counts, never time.

import {
  WHITE, BLACK, KNIGHT, BISHOP, ROOK, QUEEN, moveFromUci, moveUci,
} from './board.js';
import { round } from './format.js';

/** The logistic's scale in centipawns (the Elo curve). */
export const SCALE = 400.0;
/** Drops of expected score that flag a move (normal positions). */
export const MISTAKE = 0.15;
export const BLUNDER = 0.30;
/** The same in positions under the endgame guard. */
export const GUARDED_MISTAKE = 0.30;
export const GUARDED_BLUNDER = 0.45;
/** Plies spelt out after the engine's first move in best_line and reply_line. */
export const LINE_PLIES = 3;

/** expected: 1 / (1 + 10 ** (-cp / 400)). */
export const expected = (cp) => 1.0 / (1.0 + Math.pow(10.0, -cp / SCALE));

/** expected_for: `color`'s expected score from an evaluation (white's point of view). */
export function expectedFor(evaluation, color) {
  let white;
  if (evaluation.winner !== null && evaluation.winner !== undefined) white = evaluation.winner === 'white' ? 1.0 : 0.0;
  else if (evaluation.mate !== null && evaluation.mate !== undefined) white = evaluation.mate > 0 ? 1.0 : 0.0;
  else white = expected(evaluation.cp || 0);
  return color === WHITE ? white : 1.0 - white;
}

/** endgame_guard: only kings and pawns, plus at most one knight or bishop for each side. */
export function endgameGuard(board) {
  if (board.pieces(QUEEN, WHITE).length || board.pieces(QUEEN, BLACK).length) return false;
  if (board.pieces(ROOK, WHITE).length || board.pieces(ROOK, BLACK).length) return false;
  for (const color of [WHITE, BLACK]) {
    if (board.pieces(KNIGHT, color).length + board.pieces(BISHOP, color).length > 1) return false;
  }
  return true;
}

/** severity: "blunder", "mistake" or null (not flagged). */
export function severity(drop, guarded) {
  const [mistake, blunder] = guarded ? [GUARDED_MISTAKE, GUARDED_BLUNDER] : [MISTAKE, BLUNDER];
  if (drop >= blunder) return 'blunder';
  if (drop >= mistake) return 'mistake';
  return null;
}

/** initial_seconds: the starting time from a PGN TimeControl header ("600+5", "180"); null otherwise. */
export function initialSeconds(timeControl) {
  if (!timeControl) return null;
  const match = /^\s*(\d+)(?:\+(\d+(?:\.\d+)?))?\s*$/.exec(timeControl);
  if (!match) return null;
  const seconds = Number(match[1]);
  return seconds > 0 ? seconds : null;
}

const casefold = (s) => s.trim().toLowerCase().replace(/\u00df/g, 'ss');

/** player_color: the colour `name` played in the game (names compared without case); null if neither. */
export function playerColor(game, name) {
  const wanted = casefold(name);
  if (casefold(game.headers.White ?? '') === wanted) return WHITE;
  if (casefold(game.headers.Black ?? '') === wanted) return BLACK;
  return null;
}

/** player_result: "win", "draw", "loss" or "unknown" for the player of `color`. */
export function playerResult(game, color) {
  const result = game.headers.Result ?? '*';
  if (result === '1/2-1/2') return 'draw';
  if (result === '1-0' || result === '0-1') return (result === '1-0') === (color === WHITE) ? 'win' : 'loss';
  return 'unknown';
}

// ------------------------------------------------------------------ engine analysers (web2/analysis.py)

/** game_over_evaluation: a finished position needs no search. */
export function gameOverEvaluation(board, engine) {
  if (board.isCheckmate()) return makeEvaluation({ winner: board.turn === WHITE ? 'black' : 'white', engine });
  if (board.isStalemate() || board.isInsufficientMaterial()) return makeEvaluation({ cp: 0, engine });
  return null;
}

/** Evaluation: a score from white's point of view (cp, or mate in full moves; winner when mated). */
export function makeEvaluation({ cp = null, mate = null, nodes = 0, engine = '', winner = null, best = null, pv = [] }) {
  return { cp, mate, nodes, engine, winner, best, pv: [...pv] };
}

/**
 * The compiled core behind its promise API, in the shape analyse_game wants (CoreAnalyzer in
 * Python): `evaluate(position)` and `nextMove(position, nodes)`, both asynchronous.
 */
export class EngineAnalyzer {
  constructor(engine, nodes, description = null) {
    if (!(nodes >= 1)) throw new RangeError('nodes must be at least 1');
    this.engine = engine;
    this.nodes = nodes;
    const name = typeof engine?.engine === 'string' ? engine.engine : 'compiled core'; // a StockfishEngine knows its name and version
    this.description = description ?? `${name} in the browser, ${nodes.toLocaleString('en-US')} nodes per position`;
  }

  async evaluate(position) {
    const done = gameOverEvaluation(position, this.description);
    if (done !== null) return done;
    const r = await this.engine.analyse({ fen: position.fen(), nodes: this.nodes });
    const white = position.turn === WHITE ? 1 : -1; // the engine scores for the side to move
    const best = r.bestmove && r.bestmove !== '0000' ? r.bestmove : null;
    // Stockfish reports a long line; the report spells the first move and LINE_PLIES replies, as the Python does.
    const pv = r.pv && r.pv.length ? r.pv.slice(0, LINE_PLIES + 1) : (best ? [best] : []);
    const isMate = r.mate !== null && r.mate !== undefined;
    return makeEvaluation({
      cp: isMate ? null : white * r.score,
      mate: isMate ? white * r.mate : null,
      nodes: r.nodes ?? 0,
      engine: this.description,
      best: pv.length ? pv[0] : null,
      pv,
    });
  }

  /** The engine's move in `position` at `nodes` (UCI), or null. */
  async nextMove(position, nodes) {
    const r = await this.engine.analyse({ fen: position.fen(), nodes });
    return r.bestmove && r.bestmove !== '0000' ? r.bestmove : null;
  }
}

/** spell_line: the engine's line starting with its move `first`; the next `plies` moves are asked at `nodes` each. */
export async function spellLine(analyzer, board, first, plies, nodes) {
  const line = [first];
  try {
    let work = board.pushed(moveFromUci(first));
    for (let i = 0; i < plies; i += 1) {
      if (work.isGameOver()) break;
      const uci = await analyzer.nextMove(work, nodes);
      if (uci === null || uci === undefined) break;
      const move = moveFromUci(uci);
      if (!work.isLegal(move)) break;
      line.push(moveUci(move));
      work = work.pushed(move);
    }
  } catch (error) {
    if (error?.name === 'AbortError') throw error;
    // an unreadable move or a refusal from the engine ends the line, as in the Python
  }
  return line;
}

// ------------------------------------------------------------------ records

/** MoveRecord: one of the player's moves, scored. `severity` is null when it was not flagged. */
export class MoveRecord {
  constructor(fields) {
    Object.assign(this, { clock: null, initialClock: null, result: 'unknown', bestLine: [], replyLine: [] }, fields);
  }

  get flagged() { return this.severity !== null; }

  get best() { return this.before.best; }

  /** The shape of MoveRecord.public() in Python (snake_case keys, floats rounded to four places). */
  public() {
    return {
      ply: this.ply, move_number: this.moveNumber, color: this.color ? 'white' : 'black',
      fen: this.fen, move: this.move, san: this.san, best: this.best,
      best_line: [...this.bestLine], reply_line: [...this.replyLine],
      expected_before: round(this.expectedBefore, 4), expected_after: round(this.expectedAfter, 4),
      drop: round(this.drop, 4), severity: this.severity, endgame_guard: this.endgameGuard,
      clock: this.clock, initial_clock: this.initialClock, result: this.result,
    };
  }
}

/**
 * analyse_game: score every move `color` made in `game` (as parsePgn returns it) and flag the costly ones.
 * `lineNodes` is the budget per move when spelling out lines (default: a tenth of the analyser's nodes).
 * Returns {headers, color, result, engine, moves, flagged}.
 */
export async function analyseGame(game, color, analyzer, lineNodes = null) {
  if (lineNodes === null) lineNodes = Math.max(1, Math.floor((analyzer.nodes ?? 10000) / 10));
  const initial = initialSeconds(game.headers.TimeControl);
  const result = playerResult(game, color);
  const analysis = { headers: { ...game.headers }, color, result, engine: analyzer.description ?? 'engine', moves: [] };

  const boards = [];
  let board = game.board();
  for (const node of game.moves) {
    boards.push(board);
    board = board.pushed(node.move);
  }
  boards.push(board);

  const cache = new Map();
  const evaluation = async (index) => {
    if (!cache.has(index)) cache.set(index, await analyzer.evaluate(boards[index]));
    return cache.get(index);
  };

  for (let ply = 0; ply < game.moves.length; ply += 1) {
    const node = game.moves[ply];
    const beforeBoard = boards[ply];
    if (beforeBoard.turn !== color) continue;
    const before = await evaluation(ply);
    const after = await evaluation(ply + 1);
    const eBefore = expectedFor(before, color);
    const eAfter = expectedFor(after, color);
    const drop = Math.max(0.0, eBefore - eAfter);
    const guarded = endgameGuard(beforeBoard) || endgameGuard(boards[ply + 1]);
    let level = severity(drop, guarded);
    if (before.best !== null && before.best === moveUci(node.move)) level = null; // the engine's own choice is never flagged
    const record = new MoveRecord({
      ply, moveNumber: beforeBoard.fullmoveNumber, color, fen: beforeBoard.fen(),
      move: moveUci(node.move), san: beforeBoard.san(node.move), before, after,
      expectedBefore: eBefore, expectedAfter: eAfter, drop, severity: level, endgameGuard: guarded,
      clock: node.clock, initialClock: initial, result,
    });
    if (level !== null) {
      if (before.best) {
        record.bestLine = before.pv.length > 1 ? [...before.pv] : await spellLine(analyzer, beforeBoard, before.best, LINE_PLIES, lineNodes);
      }
      const afterBoard = boards[ply + 1];
      if (after.best && !afterBoard.isGameOver()) {
        record.replyLine = after.pv.length > 1 ? [...after.pv] : await spellLine(analyzer, afterBoard, after.best, LINE_PLIES, lineNodes);
      }
    }
    analysis.moves.push(record);
  }
  analysis.flagged = analysis.moves.filter((m) => m.flagged);
  return analysis;
}
