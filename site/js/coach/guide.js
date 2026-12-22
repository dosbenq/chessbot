// "Guide me": what the coach says about a position, in three levels (#332). Pure: no page, no engine.
//
//   thinkStep({ fen, view, threat })   level 1, what to think about: threats, loose pieces, king safety,
//                                      pieces with few squares (never the move)
//   planStep({ fen, view })            level 2, the idea behind the engine's move, without naming it
//   moveStep({ fen, view })            level 3, the move, why, and the line it leads to
//
// A view is what the engine found in a position, scores from White's side:
//   { fen, lines: [{ ucis: ['g1f3', ...], score: {cp, mate} | {winner} | null }], depth }
// best first, every first move legal and different (engine.js builds it). `threat` is the view of the same
// position with the other side to move (a pass), or null.
//
// Everything said is one of three things and nothing else: a fact counted on the board (who attacks and
// defends a square, how many squares a piece can go to, where the king's pawns are), a fact of the gap
// finder checked against the engine's line and score (../gaps/facts.js: material won, forks, pins and so on
// only when the line takes what they name), or the engine's own numbers and moves. A step is
//   { level, title, items: [{ text, marks }], marks, mood, uci?, san?, line? }

import { Position, WHITE, PAWN, KNIGHT, BISHOP, ROOK, QUEEN, KING, moveFromUci, sameMove, squareName, squareFile, squareRank, square, parseSquare } from '../gaps/board.js';
import { NAME, VALUE, moveFacts, exchangeGain, withTurn, isPassed } from '../gaps/facts.js';
import { makeEvaluation } from '../gaps/analyse.js';
import { shelter } from '../gaps/classify.js';
import { isRealThreat, scoreWords, passFen } from '../analysis/helpers.js';

/** scoreWords as a clause: "White is slightly better", "the position is about level". */
const standingWords = (s) => { const w = scoreWords(s).replace(/\.$/, ''); return w === 'Level' ? 'the position is about level' : w; };
import { evalText } from '../analysis/depth.js';
import { playLine, materialBalance } from '../replay/explain.js';
import { spellLine } from '../replay/session.js';
import { numberLine } from '../replay/explore.js';
import { KEEP_PLIES } from './engine.js';

export const LEVELS = Object.freeze(['think', 'plan', 'move']);
/** Most things said at level 1: the most pressing first. */
export const THINK_MAX = 5;
/** Plies of the engine's line shown and playable at level 3: the same line levels 1 and 2 count from, so
 * the three levels never disagree about what it wins. */
export const LINE_PLIES = KEEP_PLIES;
/** A piece of the side to move with this many squares or fewer is "short of squares". */
export const FEW_SQUARES = 1;

const MATE = 10000;
const sideName = (white) => (white ? 'White' : 'Black');
const listOf = (items) => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`);
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const LETTER = { [KNIGHT]: 'N', [BISHOP]: 'B', [ROOK]: 'R', [QUEEN]: 'Q', [KING]: 'K' };

/** What a score is worth to `white` (true: White), clamped like the analysis board's moveValue: a mate is ±10000 less ten a move. */
export function valueFor(score, white) {
  if (!score) return null;
  let v;
  if (score.winner) v = score.winner === 'white' ? MATE : -MATE;
  else if (score.mate !== null && score.mate !== undefined) v = score.mate === 0 ? -MATE : Math.sign(score.mate) * (MATE - 10 * Math.abs(score.mate));
  else v = Math.max(-1000, Math.min(1000, score.cp));
  return white ? v : -v;
}

/** The score as the gap finder's Evaluation (White's side), or null. */
export const evaluationOf = (score) => (score ? makeEvaluation({ cp: score.cp ?? null, mate: score.mate ?? null, winner: score.winner ?? null }) : null);

const WORTH = { pawn: 1, knight: 3, bishop: 3, rook: 5, queen: 9 };
const COUNT = ['', 'a', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight'];

/**
 * What a confirmed win of material (a gap finder "wins_material" fact, with its private lists of the pieces
 * taken and given) comes to in words: "a rook", "a knight and a pawn", "the exchange", else "3 pawns of
 * material". The pieces are named only when they add up to the gain exactly.
 */
export function gainWords(fact) {
  const d = fact?.data ?? fact ?? {};
  const gain = d.gain;
  const taken = d._types ?? [];
  const given = d._given ?? [];
  const sum = (xs) => xs.reduce((s, t) => s + (WORTH[t] ?? 0), 0);
  if (taken.length && !given.length && sum(taken) === gain) {
    const parts = ['queen', 'rook', 'bishop', 'knight', 'pawn'].map((t) => [t, taken.filter((x) => x === t).length]).filter(([, n]) => n > 0);
    if (parts.every(([, n]) => n < COUNT.length)) return listOf(parts.map(([t, n]) => (n === 1 ? `a ${t}` : `${COUNT[n]} ${t}s`)));
  }
  if (gain === 2 && taken.length === 1 && taken[0] === 'rook' && given.length === 1 && ['knight', 'bishop'].includes(given[0])) return 'the exchange';
  if (taken.length === 1 && given.length === 1 && sum(taken) - sum(given) === gain) return `a ${taken[0]} for a ${given[0]}`;
  return `${plural(gain, 'pawn')} of material`;
}

/** Does the line `ucis` from `fen` have `color` capture on one of `squares` (names)? */
export function lineTakes(fen, ucis, squares, color) {
  let b = Position.fromFen(fen);
  const want = new Set(squares);
  for (const uci of ucis ?? []) {
    let m;
    try { m = moveFromUci(uci); } catch { return false; }
    if (!b.isLegal(m)) return false;
    if (b.turn === color && b.isCapture(m) && want.has(squareName(m.to))) return true;
    b = b.pushed(m);
  }
  return false;
}

// ------------------------------------------------------------------ board facts for level 1

/** Pieces of `color` (not pawns, not the king) that no piece of theirs defends: [{sq, type, attacked}] by square. */
export function loosePieces(board, color) {
  const out = [];
  for (const [sq, p] of board.pieceMap()) {
    if (p.color !== color || p.type === PAWN || p.type === KING) continue;
    if (board.attackers(color, sq).length) continue;
    out.push({ sq, type: p.type, attacked: board.attackers(!color, sq).length > 0 });
  }
  return out.sort((a, b) => b.attacked - a.attacked || VALUE[b.type] - VALUE[a.type] || a.sq - b.sq);
}

/** Pawns of `color` that are attacked and that nothing of theirs defends, by square. */
export function hangingPawns(board, color) {
  return board.pieces(PAWN, color).filter((sq) => board.attackers(!color, sq).length && !board.attackers(color, sq).length).sort((a, b) => a - b);
}

/** Pieces of `color` attacked by an enemy piece worth less (a pawn on a knight, a bishop on a rook): [{sq, type, by}] */
export function chasedPieces(board, color) {
  const out = [];
  for (const [sq, p] of board.pieceMap()) {
    if (p.color !== color || p.type === PAWN || p.type === KING) continue;
    const cheaper = board.attackers(!color, sq).filter((a) => VALUE[board.pieceTypeAt(a)] < VALUE[p.type] && board.pieceTypeAt(a) !== KING);
    if (cheaper.length) {
      const by = cheaper.sort((a, b) => VALUE[board.pieceTypeAt(a)] - VALUE[board.pieceTypeAt(b)] || a - b)[0];
      out.push({ sq, type: p.type, by, byType: board.pieceTypeAt(by) });
    }
  }
  return out.sort((a, b) => VALUE[b.type] - VALUE[a.type] || a.sq - b.sq);
}

/** Pieces of the side to move (knights, bishops, rooks, queen) that have FEW_SQUARES legal moves or fewer, off their home rank. */
export function shortOfSquares(board) {
  if (board.isCheck()) return [];
  const color = board.turn;
  const home = color === WHITE ? 0 : 7;
  const count = new Map();
  for (const m of board.legalMoves) count.set(m.from, (count.get(m.from) ?? 0) + 1);
  const out = [];
  for (const [sq, p] of board.pieceMap()) {
    if (p.color !== color || ![KNIGHT, BISHOP, ROOK, QUEEN].includes(p.type)) continue;
    if (squareRank(sq) === home) continue; // a piece at home is "not developed", said apart
    const n = count.get(sq) ?? 0;
    if (n <= FEW_SQUARES) out.push({ sq, type: p.type, moves: n });
  }
  return out.sort((a, b) => a.moves - b.moves || VALUE[b.type] - VALUE[a.type] || a.sq - b.sq);
}

/** Knights and bishops of `color` still on their starting squares. */
export function undeveloped(board, color) {
  const home = color === WHITE ? 0 : 7;
  const starts = { [KNIGHT]: [1, 6], [BISHOP]: [2, 5] };
  const out = [];
  for (const type of [KNIGHT, BISHOP]) {
    for (const f of starts[type]) {
      const sq = square(f, home);
      const p = board.pieceAt(sq);
      if (p && p.type === type && p.color === color) out.push({ sq, type });
    }
  }
  return out.sort((a, b) => a.sq - b.sq);
}

/** Facts about `color`'s king: {inCheck, centre, canCastle, bare} (bare: on its back rank to one side, with no pawn in front). */
export function kingFacts(board, color) {
  const k = board.king(color);
  if (k === null) return null;
  const home = color === WHITE ? 0 : 7;
  const rights = board.castlingRights();
  const canCastle = color === WHITE ? !!(rights.K || rights.Q) : !!(rights.k || rights.q);
  const file = squareFile(k);
  const centre = squareRank(k) === home && file >= 3 && file <= 4;
  const enemyQueen = board.pieces(QUEEN, !color).length > 0;
  const bare = squareRank(k) === home && (file <= 2 || file >= 5) && enemyQueen && shelter(board, color) === 0;
  return { square: squareName(k), inCheck: board.turn === color && board.isCheck(), centre, canCastle, bare, enemyQueen };
}

const pieceName = (type) => NAME[type];
const at = (type, sq) => `${LETTER[type] ?? ''}${squareName(sq)}`;

// ------------------------------------------------------------------ the threat (a pass)

/**
 * What the other side would do if the side to move passed, when that is a real threat. null otherwise.
 *   {san, uci, from, to, text, mateIn, gain}
 *
 * The pass search must make it real by the analysis board's rule (isRealThreat), and then the threat itself
 * must be proved on its own, not by how much the side to move could win now (a piece of theirs left hanging
 * makes any pass look like a big swing):
 *   - a mate the pass search finds, or
 *   - a capture or a check whose line wins material by the gap finder's own check (the pass line takes it,
 *     and the pass score bears it out against the material now).
 * A quiet move is never called a threat, and neither is a piece of theirs that the side to move attacks
 * simply moving away (a retreat), unless it mates.
 */
export function threatOf(fen, view, threat) {
  if (!threat || !threat.lines?.length || !view?.lines?.length) return null;
  const board = Position.fromFen(fen);
  const me = board.turn;
  const here = valueFor(view.lines[0].score, me);
  const there = valueFor(threat.lines[0].score, !me);
  if (here === null || there === null || !isRealThreat({ hereValue: here, thereValue: there })) return null;
  const pfen = passFen(fen);
  if (!pfen) return null;
  const turned = Position.fromFen(pfen);
  const uci = threat.lines[0].ucis[0];
  let move;
  try { move = moveFromUci(uci); } catch { return null; }
  if (!turned.isLegal(move)) return null;
  const san = turned.san(move);
  const who = sideName(!me);
  const s = threat.lines[0].score;
  const mateIn = s && s.mate !== null && s.mate !== undefined && s.mate !== 0 && (s.mate > 0) === !me ? Math.abs(s.mate) : null;
  const capture = turned.isCapture(move);
  const gain = capture ? exchangeGain(turned, move) : 0;
  const base = { san, uci, from: squareName(move.from), to: squareName(move.to), mateIn, gain };
  if (mateIn !== null) {
    return { ...base, text: san.endsWith('#') ? `${who} threatens ${san}, checkmate.` : `${who} threatens mate in ${mateIn}, starting with ${san}.` };
  }
  const check = turned.pushed(move).isCheck();
  if (!capture && !check) return null; // a quiet move is a plan, not a threat
  if (!capture && board.attackers(me, move.from).length) return null; // a retreat of a piece the side to move attacks
  const win = bestFactsRaw(pfen, threat).find((f) => f.kind === 'wins_material');
  if (!win) return null;
  const victim = turned.pieceAt(move.to);
  let text;
  if (capture && gain === win.data.gain && victim && VALUE[victim.type] === gain) text = `${who} threatens ${san}, winning the ${pieceName(victim.type)} on ${squareName(move.to)}.`;
  else text = `${who} threatens ${san}, and the engine's line wins ${gainWords(win)}.`;
  return { ...base, text };
}

// ------------------------------------------------------------------ the engine's move, checked

/**
 * The checked facts of the engine's first move (gap finder's "better" facts): it must be legal, and the
 * material and tactics are stated only when the line and the score bear them out. [] without a line.
 */
export function bestFacts(fen, view) {
  return bestFactsRaw(fen, view).map((f) => (f.kind === 'wins_material' ? { ...f.public(), words: gainWords(f) } : f.public()));
}

/**
 * The same as gap finder Facts (with their private data). A pin is kept only when the line goes on to take
 * the pinned piece or the one behind it: a pin the line does not use is not why the move is good.
 */
function bestFactsRaw(fen, view) {
  const line = view?.lines?.[0];
  if (!line?.ucis?.length) return [];
  const board = Position.fromFen(fen);
  let best;
  try { best = moveFromUci(line.ucis[0]); } catch { return []; }
  if (!board.isLegal(best)) return [];
  // moveFacts explains a played move against the best; any other legal move stands in for "played", and
  // only the facts of the best line are kept.
  const other = board.legalMoves.find((m) => !sameMove(m, best));
  if (!other) return [];
  const [, better] = moveFacts(board, other, evaluationOf(line.score), null, line.ucis, []);
  return better.filter((f) => f.kind !== 'pin' || lineTakes(fen, line.ucis, [f.data.pinned, f.data.behind], board.turn));
}

/**
 * Does the move `uci` take away the threat `t` (threatOf), as the board shows it: the threatening move is no
 * longer legal, a threatened mate in one is no longer mate, or the capture no longer wins as much. Only
 * these are checked; for a longer mate or a positional threat it says false (nothing is claimed).
 */
export function stopsThreat(fen, uci, t) {
  if (!t) return false;
  const board = Position.fromFen(fen);
  const move = moveFromUci(uci);
  if (!board.isLegal(move)) return false;
  const after = board.pushed(move);
  if (after.isCheckmate()) return false; // mating is not "stopping" anything
  const tm = moveFromUci(t.uci);
  if (!after.isLegal(tm)) return true;
  if (t.mateIn === 1 && t.san.endsWith('#')) return !after.pushed(tm).isCheckmate();
  if (t.gain > 0 && after.isCapture(tm)) return exchangeGain(after, tm) < t.gain;
  return false;
}

/** Is the engine's best move clearly better than the second (by 0.3 of a pawn), or are there several? */
export function severalGood(fen, view) {
  const lines = view?.lines || [];
  if (lines.length < 2 || !lines[0].score || !lines[1].score) return false;
  const white = Position.fromFen(fen).turn;
  return valueFor(lines[0].score, white) - valueFor(lines[1].score, white) < 30;
}

// ------------------------------------------------------------------ level 1: what to think about

/** @returns {{level: 1, title, items, marks, mood}} */
export function thinkStep({ fen, view = null, threat = null, showEval = true, solving = false }) {
  const board = Position.fromFen(fen);
  const me = board.turn;
  const you = sideName(me);
  const them = sideName(!me);
  const items = [];
  const add = (text, marks = []) => { if (items.length < THINK_MAX) items.push({ text, marks }); };
  if (board.isGameOver()) {
    const text = board.isCheckmate() ? `${them} has given checkmate.` : 'The game is drawn here: there is nothing left to play for.';
    return { level: 1, title: 'The game is over', items: [{ text, marks: [] }], marks: [], mood: 'talk' };
  }

  const kf = kingFacts(board, me);
  if (kf?.inCheck) add(`Your king on ${kf.square} is in check: the move has to answer it.`, [{ square: kf.square, color: 'red' }]);

  const t = threatOf(fen, view, threat);
  if (t) add(t.text, [{ from: t.from, to: t.to, color: 'red' }]);

  // Something to win, said only when the engine's line proves it, and without the move. Not while solving
  // a puzzle or a question: "there is a mate in one" is half the answer, so level 1 stays general there.
  const facts = solving ? [] : bestFacts(fen, view);
  const kinds = new Set(facts.map((f) => f.kind));
  if (kinds.has('mates')) add('There is a checkmate in one move.');
  else if (kinds.has('forces_mate')) add(`There is a forced mate in ${facts.find((f) => f.kind === 'forces_mate').in}.`);
  else if (kinds.has('wins_material')) add(`There is material to win: the engine's line wins ${facts.find((f) => f.kind === 'wins_material').words}.`);

  // Your pieces in danger: no defender and attacked, or attacked by something cheaper.
  const threatened = new Set(t ? [t.to] : []);
  const chased = chasedPieces(board, me).filter((c) => !threatened.has(squareName(c.sq)));
  for (const c of chased.slice(0, 1)) {
    add(`Your ${pieceName(c.type)} on ${squareName(c.sq)} is attacked by a ${pieceName(c.byType)}.`, [{ square: squareName(c.sq), color: 'red' }]);
    threatened.add(squareName(c.sq));
  }
  // A piece on its own back rank with no defender is the normal state of an opening (the rooks before
  // castling), so only an attacked one is named there.
  const homeRank = (color) => (color === WHITE ? 0 : 7);
  const worth = (color) => (l) => l.attacked || squareRank(l.sq) !== homeRank(color);
  const mineLoose = loosePieces(board, me).filter((l) => !threatened.has(squareName(l.sq))).filter(worth(me));
  const attackedLoose = mineLoose.filter((l) => l.attacked);
  if (attackedLoose.length) {
    const l = attackedLoose[0];
    add(`Your ${pieceName(l.type)} on ${squareName(l.sq)} is attacked and has no defender.`, [{ square: squareName(l.sq), color: 'red' }]);
  } else if (mineLoose.length) {
    const names = mineLoose.slice(0, 3).map((l) => `the ${pieceName(l.type)} on ${squareName(l.sq)}`);
    add(`Loose: nothing defends ${listOf(names)}.`, mineLoose.slice(0, 3).map((l) => ({ square: squareName(l.sq), color: 'red' })));
  }

  // King safety, yours then theirs.
  if (kf && !kf.inCheck) {
    if (kf.centre && kf.canCastle && board.fullmoveNumber >= 8) add(`Your king is still in the centre on ${kf.square}, and you can still castle.`, [{ square: kf.square, color: 'amber' }]);
    else if (kf.centre && !kf.canCastle && kf.enemyQueen && board.fullmoveNumber >= 8) add(`Your king is in the centre on ${kf.square} and can no longer castle.`, [{ square: kf.square, color: 'amber' }]);
    else if (kf.bare) add(`Your king on ${kf.square} has no pawn in front of it.`, [{ square: kf.square, color: 'amber' }]);
  }
  const theirKing = kingFacts(board, !me);
  if (theirKing) {
    if (theirKing.centre && !theirKing.canCastle && theirKing.enemyQueen && board.fullmoveNumber >= 8) add(`${them}'s king is in the centre on ${theirKing.square} and can no longer castle.`, [{ square: theirKing.square, color: 'amber' }]);
    else if (theirKing.bare) add(`${them}'s king on ${theirKing.square} has no pawn in front of it.`, [{ square: theirKing.square, color: 'amber' }]);
  }

  // Their loose pieces.
  const theirLoose = loosePieces(board, !me).filter(worth(!me));
  if (theirLoose.length) {
    const l = theirLoose.slice(0, 2);
    add(`${them}'s ${listOf(l.map((x) => `${pieceName(x.type)} on ${squareName(x.sq)}`))} ${l.length === 1 ? 'has' : 'have'} no defender.`, l.map((x) => ({ square: squareName(x.sq), color: 'amber' })));
  }

  // Their pieces you attack with something cheaper.
  const named = new Set(theirLoose.slice(0, 2).map((x) => x.sq));
  const hit = chasedPieces(board, !me).find((c) => !named.has(c.sq));
  if (hit) add(`${them}'s ${pieceName(hit.type)} on ${squareName(hit.sq)} is attacked by your ${pieceName(hit.byType)}.`, [{ square: squareName(hit.sq), color: 'amber' }]);

  // Pawns left hanging (attacked, no defender), theirs then yours.
  for (const color of [!me, me]) {
    const p = hangingPawns(board, color)[0];
    if (p !== undefined) add(`${color === me ? 'Your' : `${sideName(color)}'s`} pawn on ${squareName(p)} is attacked and has no defender.`, [{ square: squareName(p), color: color === me ? 'red' : 'amber' }]);
  }

  // Pieces doing little.
  const cramped = shortOfSquares(board);
  if (cramped.length) {
    const c = cramped[0];
    add(c.moves === 0 ? `Your ${pieceName(c.type)} on ${squareName(c.sq)} has no square to go to.` : `Your ${pieceName(c.type)} on ${squareName(c.sq)} has only one square to go to.`, [{ square: squareName(c.sq), color: 'amber' }]);
  }
  const home = board.fullmoveNumber >= 10 ? undeveloped(board, me) : [];
  if (home.length) add(`Still on ${home.length === 1 ? 'its starting square' : 'their starting squares'}: ${listOf(home.map((h) => at(h.type, h.sq)))}.`, home.map((h) => ({ square: squareName(h.sq), color: 'amber' })));

  if (showEval && view?.lines?.[0]?.score) {
    const s = view.lines[0].score;
    add(`The engine rates the position ${evalText(s)}: ${standingWords(s)}.`);
  }
  if (!items.length) items.push({ text: 'Nothing is left hanging on either side, and no piece is attacked by a cheaper one. Look for the piece that does the least, and give it a better square.', marks: [] });
  return {
    level: 1,
    title: `${you} to move: what to think about`,
    items,
    marks: items.flatMap((i) => i.marks),
    mood: t || kf?.inCheck ? 'warn' : 'ask',
  };
}

// ------------------------------------------------------------------ level 2: a plan

/** The idea of the engine's move from its checked facts, without the move itself. */
export function planStep({ fen, view = null, threat = null, solving = false }) {
  const board = Position.fromFen(fen);
  const me = board.turn;
  const line = view?.lines?.[0];
  const base = { level: 2, title: 'A plan', mood: 'talk' };
  const legal = board.legalMoves;
  if (!legal.length) return { ...base, items: [{ text: 'There is no move to make here.', marks: [] }], marks: [] };
  if (legal.length === 1) {
    const only = legal[0];
    return { ...base, items: [{ text: `There is only one legal move: the ${pieceName(board.pieceTypeAt(only.from))} on ${squareName(only.from)} has to move.`, marks: [{ square: squareName(only.from), color: 'amber' }] }], marks: [{ square: squareName(only.from), color: 'amber' }] };
  }
  if (!line?.ucis?.length) return { ...base, items: [{ text: 'The plan needs the engine, which is not available here.', marks: [] }], marks: [] };
  const best = moveFromUci(line.ucis[0]);
  const from = squareName(best.from);
  const to = squareName(best.to);
  const piece = pieceName(board.pieceTypeAt(best.from));
  const facts = bestFacts(fen, view);
  const find = (k) => facts.find((f) => f.kind === k);
  const items = [];
  const ring = (sq, color = 'amber') => ({ square: sq, color });
  const tactic = ['fork', 'pin', 'skewer', 'discovered'].map(find).find(Boolean);
  // What stands on a square, as a word: "the rook", "the king".
  const onSq = (sq) => { const p = board.pieceAt(parseSquare(sq)); return p ? `the ${pieceName(p.type)}` : sq; };
  // While solving (a puzzle, the question of find the move) the plan names the idea and the piece, never
  // where the piece goes and never what is won where: that is the answer, kept for level 3.
  if (find('mates')) {
    const k = board.king(!me);
    items.push({ text: `${sideName(!me)}'s king can be checkmated now. Find the move that does it.`, marks: k === null ? [] : [ring(squareName(k), 'red')] });
  } else if (find('forces_mate')) {
    items.push({ text: `There is a forced mate in ${find('forces_mate').in}, and it starts with your ${piece} on ${from}.`, marks: [ring(from)] });
  } else if (tactic) {
    const d = tactic;
    if (solving) {
      if (d.kind === 'fork') items.push({ text: `Look for a fork: your ${piece} on ${from} can attack ${listOf(d.targets.map(onSq))} at once.`, marks: [ring(from)] });
      else if (d.kind === 'pin') items.push({ text: `Look for a pin: your ${piece} on ${from} can pin ${onSq(d.pinned)} to ${onSq(d.behind)}.`, marks: [ring(from)] });
      else if (d.kind === 'skewer') items.push({ text: `Look for a skewer: your ${piece} on ${from} can line up against ${onSq(d.front)}, with ${onSq(d.behind)} behind it.`, marks: [ring(from)] });
      else items.push({ text: `Look for a discovered attack: moving your ${piece} on ${from} opens your ${d.piece} on ${d.square}.`, marks: [ring(from), ring(d.square)] });
    } else {
      if (d.kind === 'fork') items.push({ text: `Your ${d.piece} can attack ${listOf(d.targets)} at once, from ${d.square}.`, marks: [ring(from), ...d.targets.map((sq) => ring(sq, 'red'))] });
      else if (d.kind === 'pin') items.push({ text: `Your ${d.piece} can pin the piece on ${d.pinned} to the ${d.absolute ? 'king' : 'piece'} on ${d.behind}.`, marks: [ring(from), ring(d.pinned, 'red'), ring(d.behind, 'red')] });
      else if (d.kind === 'skewer') items.push({ text: `Your ${d.piece} can line up against ${d.front}, with ${d.behind} behind it.`, marks: [ring(from), ring(d.front, 'red'), ring(d.behind, 'red')] });
      else items.push({ text: `Moving your ${piece} on ${from} opens your ${d.piece} on ${d.square} against ${d.target}${d.check ? ', with check' : ''}.`, marks: [ring(from), ring(d.target, 'red')] });
      const w = find('wins_material');
      if (w) items.push({ text: `The engine's line wins ${w.words}.`, marks: [] });
    }
  } else if (find('wins_material')) {
    const w = find('wins_material');
    if (solving) items.push({ text: `There is something to win. Look at what your ${piece} on ${from} can do.`, marks: [ring(from)] });
    else if (w.takes) items.push({ text: `The ${w.taken} on ${w.takes} can be won: the engine's line wins ${w.words}.`, marks: [ring(w.takes, 'red')] });
    else items.push({ text: `A forcing line wins ${w.words}, starting with your ${piece} on ${from}.`, marks: [ring(from)] });
  } else if (find('trades_instead')) {
    const d = find('trades_instead');
    if (solving) items.push({ text: `Your ${d.piece} on ${from} is attacked. Rather than retreat, look for a trade.`, marks: [ring(from, 'red')] });
    else items.push({ text: `Your ${d.piece} on ${from} is attacked. Rather than leave it, trade it for the ${d.for} on ${d.square}.`, marks: [ring(from, 'red'), ring(d.square)] });
  } else if (find('saves_piece')) {
    const d = find('saves_piece');
    items.push({ text: `Your ${d.piece} on ${d.square} is attacked. Bring it to a safe square first.`, marks: [ring(d.square, 'red')] });
  } else if (find('castles')) {
    items.push({ text: 'Bring the king to safety: castling is the plan.', marks: [ring(from)] });
  } else if (find('passed_pawn') && (find('passed_pawn').promotes || !lineTakes(fen, line.ucis.slice(0, 2), [find('passed_pawn').square], !me))) {
    // (A pawn that the engine's own line takes at once is not called passed.)
    const d = find('passed_pawn');
    // The fact is about the pawn after the move (it is passed on its new square); the pawn on `from` may not
    // be passed yet, so it is called passed only when the board says so.
    const already = isPassed(board, best.from);
    if (d.promotes) items.push({ text: `Your pawn on ${from} can promote.`, marks: [ring(from)] });
    else if (solving) items.push({ text: already ? `Your passed pawn on ${from} wants to run.` : `Your pawn on ${from} can become a passed pawn.`, marks: [ring(from)] });
    else if (board.isCapture(best)) items.push({ text: `Your pawn on ${from} can take on ${d.square} and be a passed pawn there.`, marks: [ring(from), ring(d.square)] });
    else items.push({ text: already ? `Your passed pawn on ${from} wants to run: it goes to ${d.square}.` : `Your pawn on ${from} can go to ${d.square} and be a passed pawn there.`, marks: [ring(from), ring(d.square)] });
  } else if (find('develops')) {
    if (solving) items.push({ text: `Bring out a piece: your ${piece} on ${from} is not in play yet.`, marks: [ring(from)] });
    else items.push({ text: `Bring out your ${piece}: it wants ${to}.`, marks: [ring(from), ring(to)] });
  } else if (find('centre')) {
    if (solving) items.push({ text: `Claim the centre with your pawn on ${from}.`, marks: [ring(from)] });
    else items.push({ text: `Claim the centre: your pawn on ${from} wants ${to}.`, marks: [ring(from), ring(to)] });
  } else if (find('trade_when_ahead')) {
    const d = find('trade_when_ahead');
    if (solving) items.push({ text: `You are ${plural(d.lead, 'pawn')} ahead: look for a trade.`, marks: [] });
    else items.push({ text: `You are ${plural(d.lead, 'pawn')} ahead: trade pieces, starting with the ${d.piece} on ${d.square}.`, marks: [ring(d.square)] });
  } else if (solving) {
    items.push({ text: `The idea starts with your ${piece} on ${from}.`, marks: [ring(from)] });
  } else if (piece === 'pawn') {
    items.push({ text: board.isCapture(best) ? `Your pawn on ${from} takes on ${to}.` : `Push the pawn on ${from} to ${to}.`, marks: [ring(from), ring(to)] });
  } else {
    items.push({ text: `Your ${piece} on ${from} wants ${to}.`, marks: [ring(from), ring(to)] });
  }
  const t = threatOf(fen, view, threat);
  if (t && stopsThreat(fen, line.ucis[0], t)) {
    const arrow = { from: t.from, to: t.to, color: 'red' };
    // The move is about the threat only when nothing stronger was found; otherwise the threat is gone on the way.
    if (tactic || find('mates') || find('forces_mate') || find('wins_material')) items.push({ text: `It also takes away ${sideName(!me)}'s threat, ${t.san}.`, marks: [arrow] });
    else items.unshift({ text: `First, the threat: the engine's move stops ${t.san}.`, marks: [arrow] });
  }
  if (find('check') && !items.some((i) => /check/.test(i.text))) items.push({ text: 'It comes with check.', marks: [] });
  if (severalGood(fen, view)) items.push({ text: 'Other moves are about as good here, so this is one good plan, not the only one.', marks: [] });
  return { ...base, items, marks: items.flatMap((i) => i.marks) };
}

// ------------------------------------------------------------------ level 3: the move

const LETTER_VALUE = { p: 1, n: 3, b: 3, r: 5, q: 9 };

/**
 * Why the engine's move is good, from the same checked facts as levels 1 and 2 (so the three levels never
 * disagree about what the line wins), with no number in it: the score is said once, from White's side,
 * in the sentence after it.
 */
function moveWhy(fen, view, played) {
  const first = played[0];
  const san = first.san;
  if (first.mate) return `${san} is checkmate.`;
  const facts = bestFacts(fen, view);
  const find = (k) => facts.find((f) => f.kind === k);
  const check = first.check ? ', with check' : '';
  if (find('forces_mate')) return `${san} forces mate in ${find('forces_mate').in}.`;
  const short = materialBalance(fen, first.color);
  if (first.captured && short < 0 && LETTER_VALUE[first.captured] <= -short) return `${san} takes back the ${NAME_OF[first.captured]}${check}.`;
  if (find('wins_material')) return `${san} wins ${find('wins_material').words}${check}.`;
  const s = line0Score(view);
  const mover = Position.fromFen(fen).turn;
  if (s && s.mate !== null && s.mate !== undefined && s.mate !== 0 && (s.mate > 0) !== mover) return `${san} is the stubborn defence: every move loses to mate, this one holds out longest.`;
  return first.check ? `${san} gives check, and it is the engine's choice here.` : `${san} is the engine's choice here.`;
}
const NAME_OF = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen' };
const line0Score = (view) => view?.lines?.[0]?.score ?? null;

/** The move with an arrow, why it is good and its line, playable. `showEval: false` leaves the score out. */
export function moveStep({ fen, view = null, showEval = true }) {
  const board = Position.fromFen(fen);
  const line = view?.lines?.[0];
  const base = { level: 3, title: 'The move', mood: 'talk' };
  if (!line?.ucis?.length) return { ...base, items: [{ text: 'The move needs the engine, which is not available here.', marks: [] }], marks: [] };
  const steps = spellLine(fen, line.ucis.slice(0, LINE_PLIES));
  if (!steps.length) return { ...base, items: [{ text: 'The move needs the engine, which is not available here.', marks: [] }], marks: [] };
  const first = steps[0];
  const arrow = { from: first.from, to: first.to, color: 'green' };
  const items = [{ text: moveWhy(fen, view, playLine(fen, line.ucis.slice(0, LINE_PLIES))), marks: [arrow] }];
  // The line itself is shown under the words as moves to play (step.numbered); here only what it is worth.
  if (showEval && steps.length > 1 && line.score) items.push({ text: `The engine rates the line ${evalText(line.score)}: ${standingWords(line.score)}.`, marks: [] });
  return { ...base, items, marks: [arrow], uci: first.uci, san: first.san, line: steps, numbered: numberLine(fen, steps) };
}

/** The step of `level` (1 to 3). */
export function stepAt(level, args) {
  if (level <= 1) return thinkStep(args);
  if (level === 2) return planStep(args);
  return moveStep(args);
}

export { withTurn };
