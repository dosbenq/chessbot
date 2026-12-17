// Middlegame themes of a flagged move (#242, story CB-31).
//
// tagMove(record) looks at one stored record (fen, move, best line, reply line and
// the expected scores before and after) and tags the move with zero or more of four
// middlegame themes. Each tag carries a reason that states only what was checked on
// the board with the facts of facts.js: where the pieces stand, what the reply line
// takes, how much material changes hands. It is an extra layer: classify.js (which
// mirrors the Python classifier) is not touched and not called.
//
//   optimistic_attack   pieces or pawns go toward the enemy king, the defence holds
//                       (the reply line is the refutation) and the attack wins nothing
//   hanging_piece       a piece is left attacked and not adequately defended, and the
//                       reply wins it
//   unsound_sacrifice   material is given up on purpose (a capture into a defended
//                       square, or a piece left en prise with a check or an attack)
//                       and the engine's score shows no compensation
//   king_safety         the move weakens its own king (shelter pawn moved, king walked
//                       out, a line opened toward it) and the reply goes for the king
//
// No DOM, so Node can test it. Nothing is read from a clock or the network.

import { Position, PAWN, KING, moveFromUci, squareFile, squareRank, squareName, squareDistance, WHITE } from './board.js';
import {
  Line, NAME, balance, moveFacts, attackedTargets, exchangeGain, withTurn,
} from './facts.js';
import { shelter } from './classify.js';

export const THEME_IDS = ['optimistic_attack', 'hanging_piece', 'unsound_sacrifice', 'king_safety'];

/** The order a record's themes are listed in (the most specific first). */
const PRIORITY = ['unsound_sacrifice', 'hanging_piece', 'king_safety', 'optimistic_attack'];

/** A move must cost at least this much expected score (0 to 1) to be tagged. */
export const MIN_DROP = 0.1;
/** Material (pawns) the line must take for a hanging piece or a sacrifice. */
export const MIN_LOSS = 2;
/** An attack is "toward the king" when the piece or pawn ends this near it, and nearer than it began. */
export const NEAR_KING = 3;

const pts = (drop) => Math.round(drop * 100);
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** Centipawns (white's point of view) for an expected score of `mover` (0 to 1). */
export function cpFromExpected(expected, moverIsWhite) {
  const e = Math.min(0.9999, Math.max(0.0001, moverIsWhite ? expected : 1 - expected));
  return Math.round(400 * Math.log10(e / (1 - e)));
}

/** A record's before and after scores in the form facts.js reads ({cp}, white's view). */
export function evalsOf(record, moverIsWhite) {
  return [{ cp: cpFromExpected(record.expected_before, moverIsWhite) }, { cp: cpFromExpected(record.expected_after, moverIsWhite) }];
}

/** Where a move is going: "the knight on f5". */
const pieceOn = (board, sq) => `${NAME[board.pieceTypeAt(sq)]} on ${squareName(sq)}`;

/** The first move of the other side that checks `victim`'s king or takes next to it: its notation, or null. */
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

/** The squares next to `king` and the king's own, as a list. */
function zone(king) {
  const out = [];
  for (let df = -1; df <= 1; df += 1) {
    for (let dr = -1; dr <= 1; dr += 1) {
      const f = squareFile(king) + df;
      const r = squareRank(king) + dr;
      if (f >= 0 && f < 8 && r >= 0 && r < 8) out.push(r * 8 + f);
    }
  }
  return out;
}

/** How many squares of the king's zone the other side's rooks, bishops and queens attack. */
function sliderPressure(board, color) {
  const king = board.king(color);
  if (king === null) return 0;
  const near = new Set(zone(king));
  const hit = new Set();
  for (const [sq, p] of board.pieceMap()) {
    if (p.color === color || p.type < 3 || p.type === KING) continue;
    for (const t of board.attacks(sq)) if (near.has(t)) hit.add(t);
  }
  return hit.size;
}

const HOW = {
  moved_piece: (piece, sq) => `moved the ${piece} to ${sq}, where it can be taken`,
  defender_moved: (piece, sq) => `moved the defender of the ${piece} on ${sq} away`,
  undefended: (piece, sq) => `left the ${piece} on ${sq} with nothing defending it`,
  outnumbered: (piece, sq) => `left the ${piece} on ${sq} with more attackers than defenders`,
  ignored_threat: (piece, sq) => `did not answer the threat to the ${piece} on ${sq}`,
};

/** Everything the four checks share, built once per record. */
function context(record) {
  const board = Position.fromFen(record.fen);
  const move = moveFromUci(record.move);
  if (!board.isLegal(move)) return null;
  const mover = board.turn;
  const after = board.pushed(move);
  const [before, afterEval] = evalsOf(record, mover === WHITE);
  const reply = Line.fromUcis(after, record.reply_line);
  const better = Line.fromUcis(board, record.best_line);
  const [played] = moveFacts(board, move, before, afterEval, record.best_line, record.reply_line);
  const san = board.san(move);
  return { record, board, move, mover, after, reply, better, played, san, afterEval };
}

/** Enemy units the moved piece attacks where taking one would win material (a real threat, not a pawn that is defended). */
function realThreats(c) {
  const { after, move, mover } = c;
  const turned = withTurn(after, mover);
  if (turned === null) return [];
  return attackedTargets(after, move.to).filter((t) => {
    const take = turned.legalMoves.find((m) => m.from === move.to && m.to === t);
    return take !== undefined && exchangeGain(turned, take) > 0;
  });
}

function sacrifice(c) {
  const fact = c.played.find((f) => f.kind === 'loses_material');
  if (!fact || fact.data.loss < MIN_LOSS) return null;
  const to = squareName(c.move.to);
  if (fact.data.square !== to || fact.data._index !== 0) return null;
  const { board, move, after } = c;
  const capture = board.isCapture(move);
  const gives = after.isCheck();
  const attacks = realThreats(c);
  if (!capture && !gives && !attacks.length) return null;
  const purpose = capture
    ? `captured on ${to} into a square the other side defends`
    : gives ? `gave check from ${to} with the ${fact.data.piece} en prise` : `attacked ${attacks.map(squareName).join(' and ')} with the ${fact.data.piece} en prise`;
  const took = capture ? ` and took a ${NAME[board.pieceTypeAt(move.to)] ?? 'pawn'}` : '';
  return {
    theme: 'unsound_sacrifice',
    reason: `${c.san} ${purpose}${took}. ${fact.data.by} takes the ${fact.data.piece} and the line ${c.reply.numbered()} leaves ${plural(fact.data.loss, 'pawn')} of material lost; the engine's score shows no compensation (${pts(c.record.drop)} points of expected score lost).`,
    line: c.reply.numbered(),
    square: to,
    loss: fact.data.loss,
  };
}

function hanging(c, isSacrifice) {
  if (isSacrifice) return null;
  const fact = c.played.find((f) => f.kind === 'loses_material');
  if (!fact || fact.data.loss < MIN_LOSS || fact.data.piece === 'pawn') return null;
  const how = fact.data.how && HOW[fact.data.how] ? HOW[fact.data.how](fact.data.piece, fact.data.square) : `left the ${fact.data.piece} on ${fact.data.square} to be won`;
  return {
    theme: 'hanging_piece',
    reason: `${c.san} ${how}. ${fact.data.by} wins it (${c.reply.numbered()}), ${plural(fact.data.loss, 'pawn')} of material.`,
    line: c.reply.numbered(),
    square: fact.data.square,
    loss: fact.data.loss,
  };
}

function kingSafety(c) {
  const { board, move, after, mover, reply } = c;
  const type = board.pieceTypeAt(move.from);
  let weakened = null;
  if (type === PAWN && shelter(after, mover) < shelter(board, mover)) {
    weakened = `moved a pawn of its own king's shelter (${shelter(board, mover)} shelter pawns became ${shelter(after, mover)})`;
  } else if (type === KING && !board.isCastling(move)) {
    const backRank = mover === WHITE ? 0 : 7;
    const facts = [];
    if (squareRank(move.from) === backRank && squareRank(move.to) !== backRank) facts.push('left its back rank');
    if (board.hasCastlingRights(mover)) facts.push('gave up castling');
    if (facts.length) weakened = `moved the king from ${squareName(move.from)} to ${squareName(move.to)} and ${facts.join(' and ')}`;
  } else if (type !== KING && sliderPressure(after, mover) > sliderPressure(board, mover)) {
    weakened = `opened a line toward its own king (${plural(sliderPressure(after, mover), 'square')} next to it are now attacked from a distance, were ${sliderPressure(board, mover)})`;
  }
  const length = reply.moves.length && reply.end.isCheckmate() && reply.end.turn === mover ? reply.boards.slice(0, -1).filter((b) => b.turn !== mover).length : null;
  const hit = kingHit(reply, mover);
  if (length !== null && weakened === null) {
    return { theme: 'king_safety', reason: `${c.san} allowed mate: ${reply.numbered()}.`, line: reply.numbered(), square: squareName(board.king(mover)), loss: 0 };
  }
  if (weakened === null || hit === null) return null;
  return {
    theme: 'king_safety',
    reason: `${c.san} ${weakened}, and ${hit} (${reply.numbered()}) goes for the king.`,
    line: reply.numbered(),
    square: squareName(after.king(mover)),
    loss: 0,
  };
}

function optimistic(c) {
  const { board, move, after, mover, reply, better } = c;
  const type = board.pieceTypeAt(move.from);
  if (type === KING || c.record.drop < MIN_DROP || !reply.moves.length) return null;
  const king = after.king(!mover);
  if (king === null) return null;
  const nearer = squareDistance(move.to, king) < squareDistance(move.from, king);
  const near = squareDistance(move.to, king) <= NEAR_KING;
  if (!nearer || !near) return null;
  // A capture the reply takes straight back is an even trade, not an attack.
  if (board.isCapture(move) && reply.moves[0].to === move.to) return null;
  // The moved piece must attack a square next to the enemy king.
  const kingZone = new Set(zone(king));
  const hits = after.attacks(move.to).filter((t) => kingZone.has(t));
  if (!hits.length) return null;
  if (type === PAWN && Math.abs(squareFile(move.to) - squareFile(king)) > 2) return null;
  // The defence holds: the reply line takes the move's attack apart without it winning anything.
  if (reply.end.isCheckmate() && reply.end.turn === !mover) return null;
  const won = reply.settledBalance(mover) - balance(board, mover);
  if (won !== 0) return null; // material won or lost is the business of the other themes
  // The better move (if there is one) is not the same attack.
  if (better.moves.length && better.moves[0].from === move.from && better.moves[0].to === move.to) return null;
  const what = type === PAWN ? `pawn to ${squareName(move.to)}` : `${NAME[type]} to ${squareName(move.to)}`;
  return {
    theme: 'optimistic_attack',
    reason: `${c.san} sent the ${what}, ${squareDistance(move.to, king)} ${squareDistance(move.to, king) === 1 ? 'square' : 'squares'} from the king on ${squareName(king)}, where it now attacks ${hits.map(squareName).join(' and ')} next to the king. The defence holds: ${reply.numbered()}. The attack won no material and the expected score fell by ${pts(c.record.drop)} points.`,
    line: reply.numbered(),
    square: squareName(move.to),
    loss: 0,
  };
}

/**
 * The themes of one record, most specific first: [{theme, reason, line, square, loss}].
 * Empty when the move cost less than MIN_DROP, its position or move cannot be read, or none applies.
 * `line` is the reply line (the refutation) in notation; `reason` states only checked facts.
 */
export function tagMove(record) {
  if (!record || !(record.drop >= MIN_DROP)) return [];
  let c;
  try { c = context(record); } catch { return []; }
  if (c === null) return [];
  const found = [];
  const sac = sacrifice(c);
  if (sac) found.push(sac);
  const hang = hanging(c, sac !== null);
  if (hang) found.push(hang);
  const safety = kingSafety(c);
  if (safety) found.push(safety);
  const opt = optimistic(c);
  if (opt) found.push(opt);
  return found.sort((a, b) => PRIORITY.indexOf(a.theme) - PRIORITY.indexOf(b.theme));
}
