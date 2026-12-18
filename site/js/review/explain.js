// One line of why, for the review page (#291). Only what the board checks: the facts of
// ../gaps/facts.js (the same ones the report's reasons rest on) put into a sentence that describes
// the position. Nothing here speaks to the player or about "your game": the position is on the
// board, the sentence says what happens in it.

import { Position, moveFromUci } from '../gaps/board.js';
import { moveFacts, attackedTargets, sanOf, NAME, VALUE } from '../gaps/facts.js';
import { squareName } from '../gaps/board.js';
import { gapsEvaluation } from './classify.js';

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const points = (n) => plural(n, 'point', 'points');
const a = (word) => (/^[aeiou]/.test(word) ? `an ${word}` : `a ${word}`);
const list = (items) => (items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`);
const byKind = (facts) => new Map(facts.map((f) => [f.kind, f.data]));

/** The facts for a move: [playedFacts, betterFacts], or [[], []] when they cannot be built. */
export function factsFor({ fen, uci, best, bestLine, replyLine, before, after, whiteToMoveBefore }) {
  try {
    const board = Position.fromFen(fen);
    let move = moveFromUci(uci);
    const white = whiteToMoveBefore ?? board.turn;
    const evalBefore = gapsEvaluation(before, white);
    const evalAfter = gapsEvaluation(after, !white);
    if (uci !== best) return moveFacts(board, move, evalBefore, evalAfter, bestLine, replyLine);
    // The facts module only states a better move when it differs from the one played, so ask it about another
    // legal move to read what the best one does.
    const other = board.legalMoves.find((m) => m.from !== move.from || m.to !== move.to || m.promotion !== move.promotion);
    if (!other) return [[], []];
    const [, betterFacts] = moveFacts(board, other, evalBefore, evalAfter, bestLine, replyLine);
    return [[], betterFacts];
  } catch {
    return [[], []];
  }
}

const HOW = {
  undefended: (d) => `This leaves the ${d.piece} on ${d.square} undefended, so ${d.by} wins it.`,
  defender_moved: (d) => `Moving this piece takes away the defence of the ${d.piece} on ${d.square}, so ${d.by} wins it.`,
  outnumbered: (d) => `The ${d.piece} on ${d.square} is attacked more often than it is defended, so ${d.by} wins material.`,
  ignored_threat: (d) => `The ${d.piece} on ${d.square} was already attacked and is still not safe: ${d.by} wins it.`,
  moved_piece: (d) => `The ${d.piece} on ${d.square} can be taken: ${d.by} wins ${points(d.loss)} of material.`,
};

/** What the move allows or gives away, as one sentence, or null when the facts say nothing definite. */
export function playedSentence(facts) {
  const k = byKind(facts);
  if (k.has('allows_mate')) {
    const d = k.get('allows_mate');
    return d.back_rank ? `This allows a back-rank mate in ${d.in}.` : `This allows mate in ${d.in}.`;
  }
  if (k.has('loses_material')) {
    const d = k.get('loses_material');
    return (HOW[d.how] || ((x) => `${x.by} wins the ${x.piece} on ${x.square}, a gain of ${points(x.loss)} of material.`))(d);
  }
  for (const kind of ['fork', 'pin', 'skewer', 'discovered']) if (k.has(kind)) return tactic(kind, k.get(kind), k.get(kind).by || 'The reply');
  if (k.has('allows_promotion')) {
    const d = k.get('allows_promotion');
    return `The pawn on ${d.square} gets through to promote after ${d.by}.`;
  }
  if (k.has('knight_rim')) {
    const d = k.get('knight_rim');
    return `A knight on ${d.square} covers ${plural(d.reach, 'square', 'squares')}; on ${d.better_square} it would cover ${d.better_reach}.`;
  }
  if (k.has('early_queen')) {
    const d = k.get('early_queen');
    return d.chased_by ? `The queen comes out early to ${d.square} and is chased by ${d.chased_by}.` : `The queen comes out early to ${d.square}, before the minor pieces are developed.`;
  }
  if (k.has('same_piece_twice')) {
    const d = k.get('same_piece_twice');
    return `The ${d.piece} moves again to ${d.square} while other pieces are still at home.`;
  }
  if (k.has('gives_up_castling')) return 'The king moves and castling is no longer possible.';
  return null;
}

/** A fork, pin, skewer or discovered attack with `who` (a move in notation) as its subject. */
function tactic(kind, d, who) {
  const sq = (s) => `the piece on ${s}`;
  if (kind === 'fork') return `${who} forks the pieces on ${list(d.targets)}${d.check ? ', one of them the king' : ''}.`;
  if (kind === 'pin') return `${who} pins ${sq(d.pinned)} to ${d.absolute ? 'the king' : sq(d.behind)}.`;
  if (kind === 'skewer') return `${who} skewers ${sq(d.front)} with ${sq(d.behind)} behind it.`;
  return `${who} uncovers an attack from ${d.square} on ${d.target}${d.check ? ' with check' : ''}.`;
}

/** What the best move does, as one sentence (`san` is the move in notation), or null. */
export function betterSentence(facts, san) {
  const k = byKind(facts);
  if (k.has('mates')) return `${san} is checkmate.`;
  if (k.has('forces_mate')) return `${san} forces mate in ${k.get('forces_mate').in}.`;
  if (k.has('wins_material')) {
    const d = k.get('wins_material');
    return d.takes ? `${san} takes the ${d.taken} on ${d.takes} and comes out ${points(d.gain)} of material ahead.` : `${san} comes out ${points(d.gain)} of material ahead.`;
  }
  for (const kind of ['fork', 'skewer', 'discovered', 'pin']) {
    if (k.has(kind)) return tactic(kind, k.get(kind), san);
  }
  if (k.has('saves_piece')) { const d = k.get('saves_piece'); return `${san} moves the ${d.piece} on ${d.square} out of danger.`; }
  if (k.has('trades_instead')) { const d = k.get('trades_instead'); return `${san} trades the ${d.piece} for the ${d.for} on ${d.square} instead of leaving it attacked.`; }
  if (k.has('check')) return `${san} gives check.`;
  if (k.has('castles')) return `${san} brings the king to safety${k.get('castles').open ? ', on an open file' : ''}.`;
  if (k.has('passed_pawn')) { const d = k.get('passed_pawn'); return d.promotes ? `${san} promotes the pawn.` : `${san} pushes the passed pawn to ${d.square}.`; }
  if (k.has('develops')) { const d = k.get('develops'); return `${san} develops the ${d.piece} to ${d.to}.`; }
  if (k.has('centre')) return `${san} takes a central square.`;
  if (k.has('trade_when_ahead')) { const d = k.get('trade_when_ahead'); return `${san} trades the ${d.piece} on ${d.square} while ${points(d.lead)} ahead.`; }
  return null;
}

/** The sentence for the sacrifice a brilliant move makes: what is left to be taken (`what` is {piece, square}). */
export function sacrificeSentence(pawns, what = null) {
  const left = what ? `The ${what.piece} on ${what.square} is left to be taken` : `This leaves ${points(pawns)} of material to be taken`;
  return `${left}, and the position is still at least as good afterwards.`;
}

/**
 * What the engine's reply to the move does, as one sentence: the reply in notation and what it takes,
 * attacks or checks. Never null when the reply line has a legal move; null only without a line.
 */
export function replySentence(fen, uci, replyLine) {
  try {
    const board = Position.fromFen(fen).pushed(moveFromUci(uci));
    const reply = replyLine?.[0] ? moveFromUci(replyLine[0]) : null;
    if (!reply || !board.isLegal(reply)) return null;
    const label = sanOf(board, reply);
    const victim = board.pieceAt(reply.to);
    const next = board.pushed(reply);
    if (next.isCheckmate()) return `After this, ${label} is checkmate.`;
    if (victim) return `After this, ${label} is strong: it takes the ${NAME[victim.type]} on ${squareName(reply.to)}.`;
    if (next.isCheck()) return `After this, ${label} is strong: it gives check.`;
    const targets = attackedTargets(next, reply.to).filter((t) => VALUE[next.pieceAt(t).type] >= 3 || next.pieceAt(t).type === 6);
    if (targets.length) return `After this, ${label} is strong: it attacks ${list(targets.map((t) => `the ${NAME[next.pieceAt(t).type]} on ${squareName(t)}`))}.`;
    return `After this, ${label} is the strongest reply.`;
  } catch {
    return null;
  }
}

/** The checked sentences for move `m` (a classified move) of a game: {played, better, reply}. */
export function explainMove(m, positions) {
  const i = m.index;
  const [playedFacts, betterFacts] = factsFor({
    fen: m.fenBefore, uci: m.uci, best: m.best,
    bestLine: positions[i].pv, replyLine: positions[i + 1].pv,
    before: positions[i], after: positions[i + 1],
  });
  return {
    played: playedSentence(playedFacts),
    better: m.bestSan ? betterSentence(betterFacts, m.bestSan) : null,
    reply: replySentence(m.fenBefore, m.uci, positions[i + 1].pv),
  };
}

const BAD_CLASSES = new Set(['inaccuracy', 'mistake', 'miss', 'blunder']);

/** The one-line reason for a move's mark: the board's own sentence, else what the engine's reply does. Not empty for a played move with a line. */
export function reasonFor(m, ex) {
  if (BAD_CLASSES.has(m.class)) return ex.played || ex.better || ex.reply || '';
  if (m.class === 'brilliant') return ex.better || sacrificeSentence(m.sacrifice, m.sacrificeWhat);
  if (m.class === 'great') return ex.better || `Every other move is worse: the next best one loses ${Math.round((m.gap ?? 0) * 100)} points of winning chances.`;
  return ex.better || ex.reply || '';
}

export { a, plural };
