// One line of why, for the review page (#291). Only what the board checks: the facts of
// ../gaps/facts.js (the same ones the report's reasons rest on) put into a sentence that describes
// the position. Nothing here speaks to the player or about "your game": the position is on the
// board, the sentence says what happens in it.
//
// A mistake, a miss or a blunder leads with what the move allows or gives up (#359). A cause is stated only
// when the reply line shows it and the score agrees; material is counted against the claim wherever a line
// stops with a capture still open. With no such cause the sentence gives the change in standing and the line.

import { Position, KING, moveFromUci, moveUci, parseSquare, squareName } from '../gaps/board.js';
import {
  Line, moveFacts, attackedTargets, balance, engineAgrees, evalCp, exchangeGain, firstCaptureOf, mateFor, sanOf, settled, threats, withTurn, NAME, VALUE,
} from '../gaps/facts.js';
import { expectedPointsLoss } from '../engine/score.js';
import { gapsEvaluation } from './classify.js';

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const points = (n) => plural(n, 'point', 'points');
const a = (word) => (/^[aeiou]/.test(word) ? `an ${word}` : `a ${word}`);
const list = (items) => (items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`);
const byKind = (facts) => new Map(facts.map((f) => [f.kind, f.data]));

/** A move that costs at least this many expected points gets a cause, or else the change in plain words. */
const SERIOUS_LOSS = 0.10;
/** How much of the reply line a sentence shows, in plies. */
const SHOW_PLIES = 4;

const lineOf = (board, ucis) => Line.fromUcis(board, ucis);
const sideName = (white) => (white ? 'White' : 'Black');

/** Every capture the side to move could still win at the end of a line: 0 when the count there is final. */
const pending = (line) => { const { end } = line; return Math.abs(settled(end, end.turn) - balance(end, end.turn)); };
/** `color`'s material at the end of a line, read in its favour or against it when a capture is still open there. */
const atBest = (line, color) => (line.end.turn === color ? settled(line.end, color) : balance(line.end, color));
const atWorst = (line, color) => (line.end.turn === color ? balance(line.end, color) : settled(line.end, color));

/**
 * Is `color` ahead of `base` by a point or more at each of the last three positions of the line, once the best
 * capture open there is played out? A pawn that changes hands on the last move is often won straight back.
 */
function held(line, color, base) {
  const n = line.moves.length;
  for (let k = Math.max(1, n - 2); k <= n; k += 1) {
    if (settled(line.boards[k], color) < base + 1) return false;
  }
  return n > 0;
}

/**
 * Does the score carry most of a change of `pawns` in material for `mover`? Stricter than engineAgrees: a side
 * with fair play for a pawn or two has not simply lost them.
 */
function scoreShows(evaluation, mover, board, pawns) {
  const surplus = (evalCp(evaluation, mover) - 100 * balance(board, mover)) * Math.sign(pawns);
  return engineAgrees(evaluation, mover, board, pawns) && surplus >= Math.min(75 * Math.abs(pawns), 500);
}

/** One point is said only of a pawn taken at once: a pawn's difference further on in a line often comes back. */
const solid = (pawns, piece) => pawns >= 2 || (pawns === 1 && piece === 'pawn');

/** The first promotion by `color` in a line, in notation, or null. */
function promotionIn(line, color) {
  const i = line.moves.findIndex((m, k) => m.promotion && line.boards[k].turn === color);
  return i < 0 ? null : sanOf(line.boards[i], line.moves[i]);
}

/** The start of a line with move numbers, written like the page's engine lines: "20.Nxd6+ Rxd6 21.exd6". */
const shown = (board, line, plies = SHOW_PLIES) => lineOf(board, line.moves.slice(0, plies).map(moveUci)).numbered().replace(/(\d\.(?:\.\.)?) /g, '$1');

/** Names for the squares a tactic is about, so a sentence can say "the king and the rook on a1". */
function named(fact, board) {
  const at = (sq) => { const p = board.pieceAt(parseSquare(sq)); return !p ? null : p.type === KING ? 'the king' : `the ${NAME[p.type]} on ${sq}`; };
  const d = fact.data;
  const names = {};
  for (const key of ['pinned', 'front', 'behind', 'target', 'square']) if (d[key]) names[key] = at(d[key]);
  if (d.targets) names.targets = d.targets.map(at).sort((x, y) => (y === 'the king') - (x === 'the king'));
  return { ...fact, data: { ...d, names } };
}

/** Does the piece behind the reply's tactic take one of the pieces it names on the next move of the line? */
function pays(fact, line) {
  const d = fact.data;
  const next = line.moves[2];
  if (!next || !line.boards[2].isCapture(next) || next.from !== parseSquare(d.square)) return false;
  return (d.targets ?? [d.pinned, d.front, d.behind, d.target].filter(Boolean)).includes(squareName(next.to));
}

const TACTICS = ['fork', 'pin', 'skewer', 'discovered'];
const HABITS = ['knight_rim', 'early_queen', 'same_piece_twice'];

/** Why the piece on `sq` could be taken by the reply itself (`capture`), from the boards before and after the move. */
function howLost(board, after, move, capture, sq) {
  const mover = board.turn;
  if (sq === move.to) return 'moved_piece';
  const turned = withTurn(board, !mover);
  if (turned && threats(turned, mover).has(sq)) return 'ignored_threat';
  const defenders = after.attackers(mover, sq).length;
  if (!defenders) return board.attackers(mover, sq).includes(move.from) ? 'defender_moved' : 'undefended';
  if (after.attackers(!mover, sq).length > defenders) return 'outnumbered';
  return VALUE[after.pieceTypeAt(capture.from)] < VALUE[after.pieceTypeAt(sq)] ? 'cheaper_attacker' : null;
}

/** The material the reply line wins from the mover, as a fact, or null when the line and the score do not both show it. */
function materialLost(board, move, reply, better, evalAfter) {
  const mover = board.turn;
  const end = atBest(reply, mover);
  let loss = balance(board, mover) - end;
  if (better.moves.length >= 2) loss = Math.min(loss, atWorst(better, mover) - end);
  const first = firstCaptureOf(reply, mover);
  if (loss < 1 || !first || !scoreShows(evalAfter, mover, board, -loss)) return null;
  const open = pending(reply) > 0;
  if ((open && loss < 2) || !held(reply, !mover, balance(board, !mover))) return null;
  const [index, capture, sq] = first;
  const at = reply.boards[index];
  const piece = NAME[at.pieceTypeAt(sq)];
  // The first capture is the cause only when it wins something on its own square. An even trade there is not: the
  // material falls later, so the line has to show it.
  const direct = index === 0 && exchangeGain(at, capture) > 0;
  if (!solid(loss, direct ? piece : null)) return null;
  const data = {
    piece, square: squareName(sq), by: sanOf(at, capture), loss, open,
    how: direct ? howLost(board, at, move, capture, sq) : 'line',
  };
  if (!direct) {
    data.reply = sanOf(reply.boards[0], reply.moves[0]);
    // the shortest start of the line that already shows the loss
    const whole = [...reply.moves.keys()].find((k) => k >= index && balance(board, mover) - atBest(lineOf(reply.start, reply.moves.slice(0, k + 1).map(moveUci)), mover) >= loss);
    if (whole === undefined || whole >= 6) return null; // too long to show, so not stated
    data.line = shown(reply.start, reply, whole + 1);
  }
  return { kind: 'loses_material', side: 'played', data };
}

/** What the better line wins and the line played does not, as facts. */
function passedUp(board, reply, better, evalBefore, evalAfter) {
  const mover = board.turn;
  const mate = mateFor(evalBefore, mover);
  if (mate > 0) return (mateFor(evalAfter, mover) ?? -1) < 0 ? [{ kind: 'misses_mate', side: 'played', data: { in: mate } }] : [];
  if (!better.moves.length) return [];
  const promotion = promotionIn(better, mover);
  if (promotion && reply.moves.length && !promotionIn(reply, mover)) return [{ kind: 'misses_promotion', side: 'played', data: { by: promotion } }];
  const start = balance(board, mover);
  const low = atWorst(better, mover);
  const gain = Math.min(low - start, low - atBest(reply, mover));
  if (gain < 1 || !reply.moves.length || !scoreShows(evalBefore, mover, board, low - start)) return [];
  const open = pending(better) > 0 || pending(reply) > 0;
  if ((open && gain < 2) || !held(better, mover, start)) return [];
  const data = { gain, open };
  const first = better.moves[0];
  if (board.isCapture(first) && !board.isEnPassant(first)) {
    const taken = reply.moves.some((m, i) => reply.boards[i].turn === mover && m.to === first.to && reply.boards[i].isCapture(m));
    if (!taken) { data.piece = NAME[board.pieceTypeAt(first.to)]; data.square = squareName(first.to); }
  }
  if (!solid(gain, data.piece)) return [];
  return [{ kind: 'misses_material', side: 'played', data }];
}

/** The mover's standing in words, from an evaluation in the shape of gapsEvaluation. */
function standing(evaluation, mover) {
  const cp = evalCp(evaluation, mover);
  if (cp >= 300) return 'winning';
  if (cp >= 100) return 'clearly better';
  if (cp >= 30) return 'slightly better';
  if (cp > -30) return 'level';
  if (cp > -100) return 'slightly worse';
  if (cp > -300) return 'clearly worse';
  return 'losing';
}

/** The facts of a played move that this page states: each one is shown by the reply line, the board or the score. */
function checkedPlayed(facts, { board, move, reply, better, evalBefore, evalAfter, serious }) {
  const mover = board.turn;
  const after = reply.start;
  if (after.isStalemate()) return [{ kind: 'stalemate', side: 'played', data: {} }];
  const mate = facts.find((f) => f.kind === 'allows_mate');
  if (mate) {
    const already = mateFor(evalBefore, mover);
    const by = reply.moves.length ? sanOf(after, reply.moves[0]) : null;
    if (already === null || already > 0) return [{ ...mate, data: { ...mate.data, by } }];
    if (mate.data.in < -already) return [{ kind: 'faster_mate', side: 'played', data: { in: mate.data.in, was: -already } }];
    return [];
  }
  const out = passedUp(board, reply, better, evalBefore, evalAfter);
  const lost = reply.moves.length ? materialLost(board, move, reply, better, evalAfter) : null;
  if (lost) out.push(lost);
  if (reply.moves.length) {
    const next = reply.boards[1];
    const motif = facts.find((f) => TACTICS.includes(f.kind) && pays(f, reply));
    if (motif) out.push(named(motif, next));
    const promotion = promotionIn(reply, !mover);
    if (promotion && !promotionIn(better, !mover)) out.push({ kind: 'allows_promotion', side: 'played', data: { by: promotion } });
  }
  out.push(...facts.filter((f) => f.kind === 'gives_up_castling' || (!serious && HABITS.includes(f.kind))));
  if (serious) {
    const worse = evalCp(evalAfter, mover) < evalCp(evalBefore, mover);
    out.push({
      kind: 'change', side: 'played',
      data: { side: sideName(mover), from: worse ? standing(evalBefore, mover) : null, to: worse ? standing(evalAfter, mover) : null, line: reply.moves.length ? shown(after, reply) : null },
    });
  }
  return out;
}

/** The facts of a better move that this page states. */
function checkedBetter(facts, board, better) {
  if (!better.moves.length) return facts;
  const gain = atWorst(better, board.turn) - balance(board, board.turn);
  const next = better.boards[1];
  return facts.filter((f) => f.kind !== 'wins_material' || gain >= 1).map((f) => {
    if (f.kind === 'wins_material') return { ...f, data: { ...f.data, gain } };
    return TACTICS.includes(f.kind) ? named(f, next) : f;
  });
}

/**
 * The facts for a move: [playedFacts, betterFacts], or [[], []] when they cannot be built. `serious` says that the
 * move is a mistake, a miss or a blunder; without it, that is read from the two evaluations.
 */
export function factsFor({ fen, uci, best, bestLine, replyLine, before, after, whiteToMoveBefore, serious }) {
  try {
    const board = Position.fromFen(fen);
    const move = moveFromUci(uci);
    const white = whiteToMoveBefore ?? board.turn;
    const evalBefore = gapsEvaluation(before, white);
    const evalAfter = gapsEvaluation(after, !white);
    const better = lineOf(board, bestLine);
    if (uci !== best) {
      const [played, betterFacts] = moveFacts(board, move, evalBefore, evalAfter, bestLine, replyLine);
      const reply = lineOf(board.pushed(move), replyLine);
      const bad = serious ?? expectedPointsLoss(before, after) > SERIOUS_LOSS;
      return [checkedPlayed(played, { board, move, reply, better, evalBefore, evalAfter, serious: bad }), checkedBetter(betterFacts, board, better)];
    }
    // The facts module only states a better move when it differs from the one played, so ask it about another
    // legal move to read what the best one does.
    const other = board.legalMoves.find((m) => m.from !== move.from || m.to !== move.to || m.promotion !== move.promotion);
    if (!other) return [[], []];
    const [, betterFacts] = moveFacts(board, other, evalBefore, evalAfter, bestLine, replyLine);
    return [[], checkedBetter(betterFacts, board, better)];
  } catch {
    return [[], []];
  }
}

const PIECE_VALUE = Object.fromEntries(NAME.map((n, i) => [n, VALUE[i]]));

/** "Bxf6 wins it", or what taking it costs in all when that is more or less than the piece. */
function takes(d) {
  const value = PIECE_VALUE[d.piece];
  if (d.loss === value || (d.open && d.loss > value)) return `${d.by} wins it`;
  if (d.loss > value) return `${d.by} wins it, and ${points(d.loss)} of material in all`;
  return d.open ? `${d.by} takes it and wins material` : `${d.by} takes it and wins ${points(d.loss)} of material`;
}

const HOW = {
  undefended: (d) => `This leaves the ${d.piece} on ${d.square} undefended, and ${takes(d)}.`,
  defender_moved: (d) => `This takes away the defence of the ${d.piece} on ${d.square}, and ${takes(d)}.`,
  outnumbered: (d) => `The ${d.piece} on ${d.square} has more attackers than defenders: ${takes(d)}.`,
  cheaper_attacker: (d) => `The ${d.piece} on ${d.square} is attacked by a less valuable piece: ${takes(d)}.`,
  ignored_threat: (d) => `The ${d.piece} on ${d.square} was already under attack and still is: ${takes(d)}.`,
  moved_piece: (d) => `The ${d.piece} on ${d.square} can be taken: ${takes(d).replace('takes it and wins', 'wins')}.`,
  line: (d) => `This allows ${d.reply}, which wins ${d.open ? 'material' : `${points(d.loss)} of material`}: ${d.line}.`,
};

/** What the move allows or gives away, as one or two short sentences, or null when the facts say nothing definite. */
export function playedSentence(facts) {
  const k = byKind(facts);
  if (k.has('stalemate')) return 'This is stalemate, so the game is a draw.';
  if (k.has('allows_mate')) {
    const d = k.get('allows_mate');
    const start = d.by ? (d.in === 1 ? `: ${d.by}` : `, starting with ${d.by}`) : '';
    return `This allows ${d.back_rank ? 'a back-rank mate' : 'mate'} in ${d.in}${start}.`;
  }
  if (k.has('faster_mate')) { const d = k.get('faster_mate'); return `This brings the mate closer: in ${d.in} instead of ${d.was}.`; }
  if (k.has('misses_mate')) return `This misses mate in ${k.get('misses_mate').in}.`;
  const lost = k.get('loses_material');
  const motif = TACTICS.find((kind) => k.has(kind));
  const direct = lost && lost.how !== 'line';
  if (direct) return (HOW[lost.how] || ((x) => `${x.by} takes the ${x.piece} on ${x.square} and wins ${x.open ? 'material' : `${points(x.loss)} of material`}.`))(lost);
  if (motif) {
    const s = tactic(motif, k.get(motif), k.get(motif).by || 'The reply');
    return lost && !lost.open ? `${s.slice(0, -1)}, and wins ${points(lost.loss)} of material.` : s;
  }
  if (k.has('allows_promotion')) return `This lets a pawn through: it promotes with ${k.get('allows_promotion').by}.`;
  if (lost) return HOW.line(lost);
  if (k.has('misses_promotion')) return `This misses a quick promotion: the best line gets to ${k.get('misses_promotion').by}.`;
  if (k.has('misses_material')) {
    const d = k.get('misses_material');
    if (d.piece) return `This passes up the ${d.piece} on ${d.square}, which could be taken.`;
    return d.open ? 'This misses a chance to win material.' : `This misses a chance to win ${points(d.gain)} of material.`;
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
  if (k.has('change')) return changeSentence(k.get('change'));
  return null;
}

/** The change in plain words and the reply line, for a bad move with no cause that can be proven. */
function changeSentence(d) {
  const parts = [];
  if (d.from && d.from !== d.to) parts.push(`${d.side} goes from ${d.from} to ${d.to}.`);
  else if (d.from) parts.push(['winning', 'clearly better', 'slightly better'].includes(d.to) ? `${d.side} is still ${d.to}, but by less.` : `${d.side} was already ${d.to}, and this makes it worse.`);
  if (d.line) parts.push(`The best reply line is ${d.line}.`);
  return parts.join(' ') || null;
}

/** A fork, pin, skewer or discovered attack with `who` (a move in notation) as its subject. */
function tactic(kind, d, who) {
  const sq = (key) => d.names?.[key] ?? `the piece on ${d[key]}`;
  if (kind === 'fork') return d.names ? `${who} forks ${list(d.names.targets)}.` : `${who} forks the pieces on ${list(d.targets)}${d.check ? ', one of them the king' : ''}.`;
  if (kind === 'pin') return `${who} pins ${sq('pinned')} to ${d.absolute ? 'the king' : sq('behind')}.`;
  if (kind === 'skewer') return `${who} skewers ${sq('front')} with ${sq('behind')} behind it.`;
  return `${who} uncovers an attack by ${sq('square')} on ${d.names?.target ?? d.target}${d.check ? ' with check' : ''}.`;
}

/** What the best move does, as one sentence (`san` is the move in notation), or null. */
export function betterSentence(facts, san) {
  const k = byKind(facts);
  if (k.has('mates')) return `${san} is checkmate.`;
  if (k.has('forces_mate')) return `${san} forces mate in ${k.get('forces_mate').in}.`;
  if (k.has('wins_material')) {
    const d = k.get('wins_material');
    return `${san} ${d.takes ? `takes the ${d.taken} on ${d.takes} and ` : ''}gains ${points(d.gain)} of material.`;
  }
  for (const kind of ['fork', 'skewer', 'discovered', 'pin']) {
    if (k.has(kind)) return tactic(kind, k.get(kind), san);
  }
  if (k.has('saves_piece')) { const d = k.get('saves_piece'); return `${san} moves the ${d.piece} on ${d.square} out of danger.`; }
  if (k.has('trades_instead')) { const d = k.get('trades_instead'); return `${san} trades the ${d.piece} for the ${d.for} on ${d.square} instead of leaving it attacked.`; }
  if (k.has('check')) return `${san} gives check.`;
  if (k.has('castles')) return `${san} castles the king out of the centre.`;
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

const SERIOUS = new Set(['mistake', 'miss', 'blunder']);

/** The checked sentences for move `m` (a classified move) of a game: {played, better, reply}. */
export function explainMove(m, positions) {
  const i = m.index;
  // the line of the move that is named as the best one; the search may have put another one first
  const lines = [positions[i].pv, ...(positions[i].lines || []).map((l) => l.pv)];
  const bestLine = m.best ? lines.find((pv) => pv?.[0] === m.best) ?? [m.best] : positions[i].pv;
  const [playedFacts, betterFacts] = factsFor({
    fen: m.fenBefore, uci: m.uci, best: m.best,
    bestLine, replyLine: positions[i + 1].pv,
    before: positions[i], after: positions[i + 1], serious: m.class ? SERIOUS.has(m.class) : undefined,
  });
  // moving a piece out of danger is no advantage over a move that also moved that piece away
  const other = m.uci === m.best ? betterFacts : betterFacts.filter((f) => !(f.kind === 'saves_piece' && f.data.square === m.uci.slice(0, 2)));
  return {
    played: playedSentence(playedFacts),
    better: m.bestSan ? betterSentence(other, m.bestSan) : null,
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
