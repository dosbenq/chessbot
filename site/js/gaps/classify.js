// Put one gap label on each flagged move (#207, story CB-15). A port of
// chessbot/gaps/classify.py: the same labels, the same order of checks, the same reason
// sentences. Every reason states only what was checked on the board, with the facts of
// facts.js (the port of chessbot/web2/explain.py). No engine is run here.

import { KING, PAWN, Position, moveFromUci, squareFile, squareRank, square, squareDistance, parseSquare } from './board.js';
import {
  Line, exchangeGain, moveFacts,
} from './facts.js';
import { fixed } from './format.js';

/** The gap types in order of precedence; "other" is last and only used when no other holds. */
export const GAP_TYPES = ['time_trouble', 'hung_piece', 'missed_tactic', 'king_safety', 'threw_away_win', 'opening_trouble', 'other'];
export const TIME_TROUBLE_SHARE = 0.10;
export const WINNING = 0.85;
export const LOST_WIN = 0.70;
export const HUNG_MATERIAL = 2;
export const OPENING_MOVES = 12;
export const SHORT_MATE = 2;
export const TACTICS = ['fork', 'pin', 'skewer', 'discovered'];

/** Gap: the label of one flagged move, with the reason in words and the facts behind it. */
export class Gap {
  constructor(label, reason, also = [], facts = []) {
    this.label = label;
    this.reason = reason;
    this.also = also;
    this.facts = facts;
  }

  public() { return { label: this.label, reason: this.reason, also: [...this.also], facts: this.facts }; }
}

const byKind = (facts) => new Map(facts.map((f) => [f.kind, f])); // the last fact of a kind wins, as in the Python dict

/** _context */
function context(record) {
  const board = Position.fromFen(record.fen);
  const move = moveFromUci(record.move);
  const after = board.pushed(move);
  const better = Line.fromUcis(board, record.bestLine);
  const reply = Line.fromUcis(after, record.replyLine);
  let played = [];
  let betterFacts = [];
  try {
    [played, betterFacts] = moveFacts(board, move, record.before, record.after, record.bestLine, record.replyLine);
  } catch (error) {
    // facts that cannot be built are not stated: the move is labelled from what remains
    played = [];
    betterFacts = [];
  }
  return {
    record, board, move, after, better, reply, played, betterFacts,
    mover: board.turn, playedKinds: byKind(played), betterKinds: byKind(betterFacts),
  };
}

// ------------------------------------------------------------------ rules (each returns a reason or null)

function timeTrouble(c) {
  const r = c.record;
  if (r.clock === null || r.clock === undefined || !r.initialClock) return null;
  if (r.clock < TIME_TROUBLE_SHARE * r.initialClock) {
    return `${r.san} was played with ${fixed(r.clock, 0)}s of ${fixed(r.initialClock, 0)}s left on the clock.`;
  }
  return null;
}

function threwAwayWin(c) {
  const r = c.record;
  if (r.expectedBefore < WINNING) return null;
  if (r.expectedAfter < LOST_WIN) {
    return `${r.san} took the expected score from ${fixed(r.expectedBefore, 2)} (winning) to ${fixed(r.expectedAfter, 2)}.`;
  }
  if (r.result === 'draw' || r.result === 'loss') {
    return `${r.san} took the expected score from ${fixed(r.expectedBefore, 2)} (winning) to ${fixed(r.expectedAfter, 2)}, and the game was a ${r.result}.`;
  }
  return null;
}

function hungPiece(c) {
  const lost = c.playedKinds.get('loses_material');
  if (lost !== undefined && lost.data.how && lost.data.piece !== 'pawn' && lost.data.loss >= HUNG_MATERIAL && c.reply.moves.length) {
    const sq = parseSquare(lost.data.square);
    const first = c.reply.moves[0];
    if (first.to === sq && c.after.isCapture(first) && exchangeGain(c.after, first) >= HUNG_MATERIAL) {
      return `${c.record.san} left the ${lost.data.piece} on ${lost.data.square} en prise: ${lost.data.by} wins ${lost.data.loss} pawns of material by exchange.`;
    }
  }
  const best = c.better.moves.length ? c.better.moves[0] : null;
  if (best !== null && !(best.from === c.move.from && best.to === c.move.to && best.promotion === c.move.promotion) && c.board.isCapture(best)) {
    const wins = c.betterKinds.get('wins_material');
    const gain = exchangeGain(c.board, best);
    if (wins !== undefined && 'takes' in wins.data && gain >= HUNG_MATERIAL) {
      return `${c.record.san} missed a free capture: ${c.better.sans[0]} takes the ${wins.data.taken} on ${wins.data.takes} and wins ${gain} pawns of material by exchange.`;
    }
  }
  return null;
}

/** _mate_length: moves of `mater` in the line up to checkmate on the board; null if the line does not mate. */
function mateLength(line, mater) {
  if (!line.moves.length || !line.end.isCheckmate() || line.end.turn === mater) return null;
  return line.boards.slice(0, -1).filter((b) => b.turn === mater).length;
}

function missedTactic(c) {
  const better = c.betterKinds;
  const bestSan = c.better.sans.length ? c.better.sans[0] : null;
  const m0 = c.better.moves[0];
  if (bestSan !== null && !(m0.from === c.move.from && m0.to === c.move.to && m0.promotion === c.move.promotion)) {
    if (better.has('mates')) return `${c.record.san} missed mate in one: ${bestSan}.`;
    const length = mateLength(c.better, c.mover);
    if (length !== null && length <= SHORT_MATE) return `${c.record.san} missed mate in ${length}: ${c.better.numbered()}.`;
    if (better.has('wins_material')) {
      for (const kind of TACTICS) {
        if (better.has(kind)) {
          const gain = better.get('wins_material').data.gain;
          return `${c.record.san} missed a ${kind}: ${c.better.numbered()} wins ${gain} pawns of material.`;
        }
      }
    }
  }
  const played = c.playedKinds;
  if (played.has('loses_material')) {
    for (const kind of TACTICS) {
      if (played.has(kind)) {
        return `${c.record.san} allowed a ${kind}: ${played.get(kind).data.by} (${c.reply.numbered()}) wins ${played.get('loses_material').data.loss} pawns of material.`;
      }
    }
  }
  return null;
}

/** shelter: color's pawns on the king's file and the files beside it, one or two ranks in front of it. */
export function shelter(board, color) {
  const king = board.king(color);
  if (king === null) return 0;
  const step = color ? 1 : -1;
  const kf = squareFile(king);
  const kr = squareRank(king);
  let count = 0;
  for (const f of [kf - 1, kf, kf + 1]) {
    for (const d of [1, 2]) {
      const r = kr + step * d;
      if (f >= 0 && f < 8 && r >= 0 && r < 8 && board.pieceAt(square(f, r))?.type === PAWN && board.pieceAt(square(f, r)).color === color) count += 1;
    }
  }
  return count;
}

/** _king_hit: the first move of the other side that checks `victim`'s king or captures next to it, in notation. */
function kingHit(line, victim) {
  for (let i = 0; i < line.moves.length; i += 1) {
    const board = line.boards[i];
    const move = line.moves[i];
    if (board.turn === victim) continue;
    if (board.pushed(move).isCheck()) return line.sans[i];
    const king = board.king(victim);
    if (king !== null && board.isCapture(move) && squareDistance(king, move.to) <= 1) return line.sans[i];
  }
  return null;
}

function kingSafety(c) {
  const length = mateLength(c.reply, !c.mover);
  if (length !== null) return `${c.record.san} allowed mate: ${c.reply.numbered()}.`;
  const piece = c.board.pieceTypeAt(c.move.from);
  let weakened = null;
  if (piece === PAWN && shelter(c.after, c.mover) < shelter(c.board, c.mover)) weakened = "moved a pawn of the king's shelter";
  else if (piece === KING && !c.board.isCastling(c.move)) {
    weakened = `stepped the king out${c.board.hasCastlingRights(c.mover) ? ' and gave up castling' : ''}`;
  }
  if (weakened === null) return null;
  const hit = kingHit(c.reply, c.mover);
  if (hit === null) return null;
  return `${c.record.san} ${weakened}, and ${hit} (${c.reply.numbered()}) goes for the king.`;
}

function openingTrouble(c) {
  if (c.record.moveNumber > OPENING_MOVES) return null;
  const habits = c.played.map((f) => f.kind).filter((k) => ['early_queen', 'knight_rim', 'same_piece_twice', 'gives_up_castling'].includes(k));
  const extra = habits.length ? ` (${habits.map((k) => k.replace(/_/g, ' ')).join(', ')})` : '';
  return `${c.record.san} on move ${c.record.moveNumber} cost ${fixed(c.record.drop, 2)} of the expected score${extra}.`;
}

const RULES = [['time_trouble', timeTrouble], ['hung_piece', hungPiece], ['missed_tactic', missedTactic],
  ['king_safety', kingSafety], ['threw_away_win', threwAwayWin], ['opening_trouble', openingTrouble]];

/** classify_move: the gap label of one flagged move (an unflagged record is treated as a mistake). */
export function classifyMove(record) {
  const c = context(record);
  const found = [];
  for (const [name, rule] of RULES) {
    const reason = rule(c);
    if (reason !== null) found.push([name, reason]);
  }
  const facts = [...c.played, ...c.betterFacts].map((f) => f.public());
  if (!found.length) {
    return new Gap('other', `${record.san} cost ${fixed(record.drop, 2)} of the expected score; no gap was verified.`, [], facts);
  }
  const [[label, reason], ...rest] = found;
  return new Gap(label, reason, rest.map(([name]) => name), facts);
}

/** classify_game: every flagged move of an analysis with its gap, as [record, gap] pairs. */
export function classifyGame(analysis) {
  return analysis.flagged.map((record) => [record, classifyMove(record)]);
}
