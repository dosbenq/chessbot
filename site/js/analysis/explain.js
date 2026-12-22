// The coach's words for the analysis board (#310). Pure: the engine's lines and the position go in,
// steps come out. A step is what the coach says at one point of its walk through a position, with the
// arrows and rings to draw:
//
//   {key, kind: 'overview' | 'reply' | 'book', title, paras: [{label?, text, mono?}], marks, mood, uci?, san?}
//
// Everything the coach says comes from three places and nothing else: the engine's lines (scores and
// moves, quoted with their depth), facts checked on the board (../gaps/facts.js and ./plans.js, each a
// template filled from something counted) and the opening table (names and how many named lines pass
// through a move). Every arrow is a legal move of the position, or the next move of the engine's own
// line after it (a test checks both).

import { Position, moveFromUci, moveUci, parseSquare, WHITE } from '../gaps/board.js';
import { Line, moveFacts, exchangeGain, NAME } from '../gaps/facts.js';
import { makeEvaluation } from '../gaps/analyse.js';
import { describeFacts, moveValue, scoreWords, CLEAR_GAP } from './helpers.js';
import { whiteView, evalText } from './depth.js';
import { overview } from './plans.js';
import { moveIdeas, positionThreats } from './ideas.js';

export const MATE_VALUE = 10000;
const ORDINAL = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth'];
const sideName = (white) => (white ? 'White' : 'Black');
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const strip = (s) => s.replace(/\.$/, '');
/** scoreWords without its full stop, and "Level" as a sentence: "White is slightly better", "the position is level". */
const wordsOf = (score) => { const w = strip(scoreWords(score)); return w === 'Level' ? 'the position is level' : w; };
/** "0.3 pawns": the number as the person sees it (one decimal), then "pawns". */
const pawnsText = (pawns) => `${pawns.toFixed(1)} pawns`;
const listOf = (items) => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`);

/** "3.Bc4" for White, "3...Nc6" for Black: the move with its number, written the way the coach's text parser reads it. */
export function moveLabel(board, san) {
  return `${board.fullmoveNumber}${board.turn === WHITE ? '.' : '...'}${san}`;
}

/** The line as numbered notation from the position, at most `plies` moves ("3.Bc4 Bc5 4.c3"). */
export function lineText(board, ucis, plies = 6) {
  return Line.fromUcis(board, ucis.slice(0, plies)).numbered();
}

/**
 * A move with the engine's verdict on it, in the form the coach works from:
 * {uci, san, pv, line, score: {cp, mate} (White's side), value (for the mover, see moveValue)}.
 * `result` is what the search of the position AFTER the move gave ({score, mate, pv}, for the side to move there).
 */
export function candidate(board, uci, result) {
  const mover = board.turn;
  const san = board.san(moveFromUci(uci));
  const forMover = { score: result.mate !== null && result.mate !== undefined ? null : -result.score, mate: result.mate === null || result.mate === undefined ? null : -result.mate };
  const pv = [uci, ...(result.pv ?? [])];
  return { uci, san, pv, line: pv.slice(0, 5), score: whiteView(forMover, mover), value: moveValue(forMover) };
}

/**
 * Search each move of `ucis` from `fen` (the position after it, at `nodes`), one after the other.
 * Returns the candidates; `onEach(done, total)` is called after each. `engine.analyse({fen, nodes, signal})`.
 */
export async function evaluateMoves(engine, fen, ucis, { nodes, signal, onEach } = {}) {
  const board = Position.fromFen(fen);
  const out = [];
  for (const uci of ucis) {
    const after = board.pushed(moveFromUci(uci));
    if (after.isCheckmate()) {
      const mate = { score: null, mate: 1 }; // the move itself mates: mate in one for the mover
      out.push({ uci, san: board.san(moveFromUci(uci)), pv: [uci], line: [uci], score: whiteView(mate, board.turn), value: moveValue(mate) });
    } else {
      const result = after.isGameOver() ? { score: 0, mate: null, pv: [] } : await engine.analyse({ fen: after.fen(), nodes, multipv: 1, signal });
      out.push(candidate(board, uci, result));
    }
    onEach?.(out.length, ucis.length);
  }
  return out;
}

const evalOf = (score, uci, pv) => makeEvaluation({ cp: score.cp, mate: score.mate, best: uci, pv });

/** Sentences about a move from the engine's numbers alone: [good, bad]. `best` is the highest-valued move of the set. */
function engineWords(m, best, mover) {
  const good = [];
  const bad = [];
  const gap = best.value - m.value;
  if (m === best) {
    if (m.value >= MATE_VALUE - 1000) good.push(`The engine finds a forced mate in ${Math.abs(m.score.mate)}.`);
    else good.push('The engine rates it highest of the moves it looked at.');
  } else if (best.value >= MATE_VALUE - 1000 && m.value < MATE_VALUE - 1000) {
    bad.push(`${best.san} forces mate, and this move does not.`);
  } else if (m.value <= -(MATE_VALUE - 1000)) {
    bad.push(`The engine sees ${sideName(mover)} getting mated by force after it.`);
  } else if (gap < CLEAR_GAP) {
    good.push(`The engine rates it about as well as ${best.san}, its highest.`);
  } else {
    bad.push(`The engine rates ${best.san} higher, by ${pawnsText(gap / 100)}.`);
  }
  return [good, bad];
}

/** Name the pieces a pin fact is about (the fact only carries squares), looked up on the board the pin stands on. */
function namePin(fact, board) {
  if (fact.kind !== 'pin') return fact;
  const name = (sq) => NAME[board.pieceTypeAt(parseSquare(sq))] ?? 'piece';
  return { ...fact, pinned_piece: name(fact.pinned), behind_piece: fact.absolute ? 'king' : name(fact.behind) };
}

/**
 * The checked facts of a move: {good: [sentence], bad: [sentence], danger: boolean} (see ../gaps/facts.js).
 * facts.js reads material off the whole engine line; the coach credits it to the move itself only when the
 * move (or the capture that answers it) wins it by exchange on the board where it is played. Material that
 * changes hands further down the line is worded as what happens "later in the engine's line".
 */
export function factsOfMove(board, m, best) {
  const mover = board.turn;
  const move = moveFromUci(m.uci);
  const bestEval = evalOf(best.score, best.uci, best.pv);
  const thisEval = evalOf(m.score, m.uci, m.pv);
  const afterBoard = board.pushed(move);
  const reply = m.pv.length > 1 && afterBoard.isLegal(moveFromUci(m.pv[1])) ? moveFromUci(m.pv[1]) : null;
  // What the move allows: the facts of "played" against the engine's best line.
  const [playedFacts] = moveFacts(board, move, bestEval, thisEval, best.pv, m.pv.slice(1));
  // What the move does: the facts of "better" for a line that starts with it. The other move only has to be a different legal one.
  const other = board.legalMoves.find((x) => !(x.from === move.from && x.to === move.to && x.promotion === move.promotion));
  const betterFacts = other ? moveFacts(board, other, thisEval, thisEval, m.pv, [])[1] : [];
  const afterReply = reply ? afterBoard.pushed(reply) : null;
  const recaptured = reply && afterBoard.isCapture(reply) && reply.to === move.to;

  const bad = [];
  for (const fact of playedFacts.map((f) => f.public())) {
    if (fact.kind === 'loses_material') {
      // Red arrow and "wins the piece" only when the punishing capture itself wins material by exchange.
      const gain = reply && afterBoard.isCapture(reply) ? exchangeGain(afterBoard, reply) : 0;
      if (gain > 0) bad.push({ ...fact, loss: gain });
      else bad.push({ kind: 'loses_late', loss: fact.loss });
    } else bad.push(afterReply ? namePin(fact, afterReply) : fact);
  }
  const good = [];
  for (const fact of betterFacts.map((f) => f.public())) {
    if (fact.kind === 'wins_material') {
      const gain = board.isCapture(move) ? exchangeGain(board, move) : 0;
      if (gain > 0) good.push({ ...fact, gain });
      else good.push({ kind: 'wins_late', gain: fact.gain });
    } else if (fact.kind === 'centre' && recaptured) continue; // a pawn taken straight back holds nothing
    else good.push(namePin(fact, afterBoard));
  }
  return { good: describeFacts(good), bad: describeFacts(bad), danger: bad.some((f) => ['loses_material', 'allows_mate', 'allows_promotion', 'fork', 'pin', 'skewer', 'discovered'].includes(f.kind)), mover };
}

const arrow = (uci, color) => ({ from: uci.slice(0, 2), to: uci.slice(2, 4), color });

/** The step for one move. `info` is what opening theory says about it ({name, eco, rows}) or null; `rank` its place in the list. */
export function replyStep({ board, move, best, info = null, rank = 0, mode = 'explain', staleDepth = null }) {
  const mover = board.turn;
  const label = moveLabel(board, move.san);
  const [eGood, eBad] = engineWords(move, best, mover);
  const facts = factsOfMove(board, move, best);
  const good = [...facts.good, ...eGood];
  const bad = [...facts.bad, ...eBad];
  if (info?.rows >= 2) good.push(`Opening theory knows it well: ${plural(info.rows, 'named line')} go through it.`);
  const lead = [];
  if (staleDepth !== null) lead.push(`${label} is no longer among the engine\u2019s top three; the numbers below are from depth ${staleDepth}.`);
  else if (info?.name) lead.push(`${label} leads to the ${info.name}${info.eco ? ` (${info.eco})` : ''}.`);
  else if (mode === 'explain') lead.push(`${label} is the engine's ${ORDINAL[rank] ?? `number ${rank + 1}`} choice.`);
  else if (move === best) lead.push(`${label} is the engine\u2019s choice here; opening theory has no named line for it.`);
  else lead.push(`${label} is not a named line; the engine looked at it as well.`);
  // What the move is for, when the board proves it (ideas.js): it stops a mate, threatens one, or threatens a piece.
  const ideas = moveIdeas(board, moveFromUci(move.uci));
  const rating = `After it the engine rates the position ${evalText(move.score)}: ${wordsOf(move.score)}.`;
  const marks = [arrow(move.uci, move === best ? 'green' : 'amber')];
  if (facts.danger && move.pv.length > 1) {
    const afterBoard = board.pushed(moveFromUci(move.uci));
    const reply = moveFromUci(move.pv[1]);
    if (afterBoard.isLegal(reply)) marks.push(arrow(move.pv[1], 'red'));
  }
  const paras = [{ text: lead.join(' ') }];
  // One real sentence about the move up front: its idea, or else its first checked board fact (which then
  // is not repeated under "The good").
  const upFront = ideas.length ? [] : facts.good.slice(0, 1);
  const goodLeft = good.filter((t) => !upFront.includes(t));
  if (ideas.length) paras.push({ text: ideas.map((i) => i.text).join(' '), items: ideas.map((i) => ({ text: i.text, marks: i.marks })), tone: 'good' });
  else if (upFront.length) paras.push({ text: upFront[0], items: upFront, tone: 'good' });
  paras.push({ text: rating });
  // An empty paragraph says the opposite of its label: its tone follows the sentence, not the label
  // ("nothing against it" is good news, so Pip is pleased and the move is drawn green, never red).
  if (goodLeft.length) paras.push({ label: 'The good', text: goodLeft.join(' ') });
  else if (!upFront.length && !ideas.length) paras.push({ label: 'The good', text: 'No board fact stands out; its value is in the engine\u2019s score.', tone: 'neutral' });
  paras.push(bad.length ? { label: 'The bad', text: bad.join(' ') } : { label: 'The bad', text: 'Nothing the checked facts or the engine count against it.', tone: 'good' });
  const line = lineText(board, move.pv);
  if (line) paras.push({ label: 'Line', text: line, mono: true });
  return {
    key: move.uci, kind: mode === 'explain' ? 'reply' : 'book', title: label, uci: move.uci, san: move.san,
    paras, marks, mood: marks.length > 1 ? 'warn' : 'talk', score: move.score, good, bad, pv: move.pv, fen: board.fen(),
  };
}

const wants = (list) => ({ text: list.map((p) => p.text).join(' '), items: list.map((p) => p.text) });

/** The overview step: who is to move, the engine's reading, what each side wants. */
export function overviewStep({ fen, best, depth }) {
  const board = Position.fromFen(fen);
  const o = overview(fen);
  const paras = [];
  const first = [`${sideName(board.turn)} to move.`];
  // A mate on the board comes before everything else, and Pip says it first (ideas.js checks it move by move).
  const threats = positionThreats(board);
  if (threats.length) paras.push({ text: threats.map((t) => t.text).join(' '), items: threats.map((t) => ({ text: t.text, marks: t.marks })), tone: threats.some((t) => t.danger) ? 'bad' : 'good' });
  if (best) first.push(`The engine rates the position ${evalText(best.score)}${depth ? ` at depth ${depth}` : ''}: ${wordsOf(best.score)}.`);
  first.push(...o.lead);
  if (threats.length) first.shift(); // "Black to move." goes: the threat comes first
  paras.push({ text: first.join(' ') });
  const [a, b] = board.turn === WHITE ? ['white', 'black'] : ['black', 'white'];
  for (const s of [a, b]) {
    paras.push({ label: `${s === 'white' ? 'White' : 'Black'} wants`, ...(o[s].length ? wants(o[s]) : { text: 'Nothing stands out on the board for this side.' }) });
  }
  if (best?.pv?.length) paras.push({ label: 'The engine\u2019s plan', text: lineText(board, best.pv), mono: true });
  const marks = o.rings.map((r) => ({ square: r.square, color: r.color }));
  return { key: 'overview', kind: 'overview', title: 'The position', paras, marks, mood: threats.some((t) => t.danger) || marks.some((m) => m.color === 'red') ? 'warn' : 'talk', score: best?.score ?? null, pv: best?.pv ?? null, fen };
}

/** The step for a position the game is over in. */
export function overStep(fen) {
  const board = Position.fromFen(fen);
  const text = board.isCheckmate() ? `Checkmate. ${sideName(!board.turn)} has won.` : 'The game is drawn.';
  return { key: 'overview', kind: 'overview', title: 'The position', paras: [{ text }], marks: [], mood: 'talk', score: null, fen };
}

/**
 * The coach's walk through a position: the overview, then one step for each move of `moves`.
 *   fen, moves   the position, and the candidate() moves to talk about (best first in explain mode)
 *   depth        the depth the engine reached, quoted in the overview
 *   book         {uci: {name, eco, rows}} what opening theory says of the moves
 */
export function explainSteps({ fen, moves, depth = null, book = {}, mode = 'explain' }) {
  const board = Position.fromFen(fen);
  if (board.isGameOver()) return [overStep(fen)];
  if (!moves.length) return [overviewStep({ fen, best: null, depth })];
  const best = moves.reduce((b, m) => (m.value > b.value ? m : b), moves[0]);
  const steps = [overviewStep({ fen, best, depth })];
  moves.forEach((move, rank) => steps.push(replyStep({ board, move, best, info: book[move.uci] ?? null, rank, mode })));
  return steps;
}

/**
 * The first step of "prepare an opening": the name of the opening the moves so far are in, who wants what,
 * and the moves theory continues with, all drawn as arrows (the best one green).
 *   opening   {eco, name} or null     replies  [{san, uci, name, rows}]     best  the best candidate's uci or null
 */
export function openingStep({ fen, opening, replies, best, plans = true }) {
  const board = Position.fromFen(fen);
  const o = overview(fen);
  const paras = [];
  const where = opening ? `You are in the ${opening.name} (${opening.eco}).` : (board.fullmoveNumber > 1 || board.turn !== WHITE ? 'This is not a named opening line.' : 'This is the starting position.');
  paras.push({ text: where });
  if (replies.length) {
    const names = replies.map((r) => `${moveLabel(board, r.san)}${r.name ? ` (${r.name})` : ''}`);
    paras.push({ label: 'Theory goes on with', text: `${listOf(names)}.`, items: names.map((n) => `${n}.`) });
  } else {
    paras.push({ text: 'Opening theory has no named move here, so the coach shows the engine\u2019s choices instead.' });
  }
  if (plans) {
    const [a, b] = board.turn === WHITE ? ['white', 'black'] : ['black', 'white'];
    for (const s of [a, b]) if (o[s].length) paras.push({ label: `${s === 'white' ? 'White' : 'Black'} wants`, ...wants(o[s].slice(0, 1)) });
  }
  // Arrows for the three most used replies and the best one; the chips reach the rest (five arrows would hide the pieces).
  const marks = replies.filter((r, i) => i < 3 || r.uci === best).map((r) => arrow(r.uci, r.uci === best ? 'green' : 'amber'));
  return { key: 'overview', kind: 'overview', title: opening ? opening.name : 'The position', paras, marks, mood: 'talk', score: null, fen };
}

/** Is the mark list legal for the position? Every arrow is a legal move here, or the move that follows in `lines`. Used by the tests. */
export function marksAreLegal(fen, step, lines = []) {
  const board = Position.fromFen(fen);
  for (const m of step.marks) {
    if (!m.from) continue; // a ring
    const uci = m.from + m.to;
    const move = board.legalMoves.find((x) => moveUci(x).startsWith(uci));
    if (move) continue;
    const follows = lines.some((pv) => {
      if (pv.length < 2 || !pv[1].startsWith(uci)) return false;
      const after = board.pushed(moveFromUci(pv[0]));
      return after.isLegal(moveFromUci(pv[1]));
    });
    if (!follows) return false;
  }
  return true;
}
