// The player's own openings against the engine (#341), for the Your openings and Prepare views of the openings page (#369). Pure: the player's stored games and the engine's answers go
// in; the openings they play, their usual line, where the engine's line leaves it, and why, come out.
//
//   openingRows(rep, color)                  the openings of one colour, most played first, with their numbers
//   findBranch({ ucis, color, judge })       the first of the player's own moves in the usual line that the
//                                            engine rates clearly lower than its own choice
//   branchReasons({ fen, played, best })     why the engine's move is better, as sentences with marks, from the
//                                            engine's numbers and facts checked on the board only
//   opponentReplies(games, fen)              what the player's opponents played in this position, most often first
//
// A "candidate" is explain.js's: {uci, san, pv, score (White's side), value (for the mover)}.

import { Position, WHITE, KING, KNIGHT, BISHOP, moveFromUci, squareName, parseSquare } from '../gaps/board.js';
import { NAME, VALUE } from '../gaps/facts.js';
import { START_FEN, CLEAR_GAP } from './helpers.js';
import { moveLabel, factsOfMove, evaluateMoves } from './explain.js';
import { evalText } from './depth.js';
import { marksFor } from '../coach/pointing.js';
import { odds } from '../coach/pieceinfo.js';

/** Plies of the usual line that are read: the opening, about eight moves each. */
export const USUAL_PLIES = 16;
/** Plies of the engine's line shown after the branch. */
export const BEST_PLIES = 8;
/** How much better (centipawns, for the mover) the engine's move must be to count as a branch: as the analysis board's "clearly best". */
export const BRANCH_GAP = CLEAR_GAP;

const pct = (score) => (score === null || score === undefined ? null : Math.round(score * 100));

/**
 * The openings of `color` as rows for the list: families with their two most played variations (two or more
 * games) under them. {id, name, sub, games, score (percent or null), wins, draws, losses, list}.
 */
export function openingRows(rep, color, limit = 8) {
  const side = rep?.[color];
  if (!side) return [];
  const rows = [];
  for (const f of side.families.slice(0, limit)) {
    rows.push({ id: f.id, name: f.name, sub: '', eco: f.eco, games: f.games, score: pct(f.score), wins: f.wins, draws: f.draws, losses: f.losses, list: f.games_list, level: 0 });
    for (const v of f.variations.filter((x) => x.games >= 2).slice(0, 2)) {
      rows.push({ id: v.id, name: v.name, sub: f.name, eco: v.eco, games: v.games, score: pct(v.score), wins: v.wins, draws: v.draws, losses: v.losses, list: v.games_list, level: 1 });
    }
  }
  return rows;
}

/** FENs along a line of UCI moves from `start`: fens[i] is the position before ucis[i]. Stops at the first illegal move. */
export function fensOf(ucis, start = START_FEN) {
  let board = Position.fromFen(start);
  const fens = [board.fen()];
  const sans = [];
  for (const uci of ucis) {
    const m = moveFromUci(uci);
    if (!board.isLegal(m)) break;
    sans.push(board.san(m));
    board = board.pushed(m);
    fens.push(board.fen());
  }
  return { fens, sans, length: sans.length };
}

/**
 * Walk the usual line and find the first move of the player (`color`: 'white' | 'black') that the engine rates at
 * least `gap` below its own choice. `judge(fen, uci)` resolves to {played, best} candidates of that position, both
 * searched the same way. Returns {ply, fen, played, best, gap, checked} or {ply: null, checked} when every move of
 * the player holds up. `isStale()` stops the walk (the player chose another opening).
 */
export async function findBranch({ ucis, color, judge, start = START_FEN, gap = BRANCH_GAP, isStale = () => false }) {
  const { fens, length } = fensOf(ucis, start);
  const white = color === 'white';
  let checked = 0;
  for (let ply = 0; ply < length; ply += 1) {
    const board = Position.fromFen(fens[ply]);
    if (board.turn !== white) continue;
    const verdict = await judge(fens[ply], ucis[ply]);
    if (isStale()) return null;
    checked += 1;
    if (!verdict?.best || !verdict?.played) continue;
    const { played, best } = verdict;
    if (best.uci !== played.uci && best.value - played.value >= gap) {
      return { ply, fen: fens[ply], played, best, gap: best.value - played.value, checked };
    }
  }
  return { ply: null, checked };
}

/** Nodes for each search of the walk: about depth 14, a fraction of a second each in the browser. */
export const JUDGE_NODES = 150000;

/**
 * The judge findBranch uses, over an engine with analyse({fen, nodes, multipv}): the engine's choice in the
 * position, then the usual move and that choice each searched from the position after it, at the same nodes,
 * so the two numbers are comparable.
 */
export function makeJudge(engine, { nodes = JUDGE_NODES, signal } = {}) {
  return async (fen, uci) => {
    const r = await engine.analyse({ fen, nodes, multipv: 1, signal });
    const top = r?.bestmove && r.bestmove !== '0000' ? r.bestmove : null;
    const list = top && top !== uci ? [uci, top] : [uci];
    const found = await evaluateMoves(engine, fen, list, { nodes, signal });
    return { played: found[0], best: found[found.length - 1] };
  };
}

/** The best line: the usual line up to the branch, then the engine's move and its line. */
export function bestLineOf(ucis, branch, plies = BEST_PLIES) {
  if (!branch || branch.ply === null) return ucis.slice();
  return [...ucis.slice(0, branch.ply), ...branch.best.pv.slice(0, plies)];
}

// ------------------------------------------------------------------ why the other move is better

const HOME = { [WHITE]: ['b1', 'g1', 'c1', 'f1'], [!WHITE]: ['b8', 'g8', 'c8', 'f8'] };
const CENTRE = ['d4', 'e4', 'd5', 'e5'];

/** The board after `uci` and, when it is legal there, the reply `pv[1]`. */
function afterWithReply(board, cand) {
  const after = board.pushed(moveFromUci(cand.uci));
  const replyUci = cand.pv?.[1];
  if (!replyUci) return { board: after, reply: null };
  const reply = moveFromUci(replyUci);
  if (!after.isLegal(reply)) return { board: after, reply: null };
  return { board: after.pushed(reply), reply: { uci: replyUci, san: after.san(reply), label: moveLabel(after, after.san(reply)) } };
}

/**
 * The most valuable piece of `color` (not the king) that is attacked more times than it is defended, or null.
 * Counted on the board as it stands (Board.attackers: pins are not taken into account).
 */
export function outnumbered(board, color) {
  let worst = null;
  for (const [sq, p] of board.pieceMap()) {
    if (p.color !== color || p.type === KING) continue;
    const by = board.attackers(!color, sq);
    if (!by.length) continue;
    const def = board.attackers(color, sq);
    if (by.length <= def.length) continue;
    if (!worst || VALUE[p.type] > VALUE[worst.type]) worst = { sq: squareName(sq), type: p.type, by: by.map(squareName), def: def.map(squareName) };
  }
  return worst;
}

const develops = (board, uci) => {
  const from = uci.slice(0, 2);
  const t = board.pieceTypeAt(parseSquare(from));
  return (t === KNIGHT || t === BISHOP) && HOME[board.turn].includes(from);
};
const castles = (board, uci) => board.pieceTypeAt(parseSquare(uci.slice(0, 2))) === KING && Math.abs(uci.charCodeAt(0) - uci.charCodeAt(2)) === 2;
const centrePawn = (board, uci) => board.pieceTypeAt(parseSquare(uci.slice(0, 2))) === 1 && CENTRE.includes(uci.slice(2, 4));
const arrow = (uci, color) => ({ from: uci.slice(0, 2), to: uci.slice(2, 4), color });

/** The engine's numbers for both moves, from the mover's side ("+0.5" is good for the mover). */
function moverEval(score, white) {
  const s = score.mate !== null && score.mate !== undefined ? { cp: null, mate: white ? score.mate : -score.mate } : { cp: white ? score.cp : -score.cp, mate: null };
  return evalText(s);
}

/**
 * Why `best` is better than `played` in `fen`: [{text, marks, tone, deep}]. The first sentence is always the
 * engine's two numbers. Then the facts that hold for one move and not for the other, each checked on the board
 * (or by facts.js against the engine's lines). `deep` sentences are for "Why?", one level down.
 */
export function branchReasons({ fen, played, best }) {
  const board = Position.fromFen(fen);
  const mover = board.turn;
  const you = board.turn ? 'White' : 'Black';
  const P = moveLabel(board, played.san);
  const B = moveLabel(board, best.san);
  const out = [];
  out.push({
    text: `The engine prefers ${B}: it rates it ${moverEval(best.score, mover)} for ${you}, and your ${P} ${moverEval(played.score, mover)}.`,
    marks: [arrow(best.uci, 'green'), arrow(played.uci, 'amber')], tone: 'neutral', deep: false,
  });

  // A piece left attacked more often than it is defended, after the engine's reply to the usual move, and not after the better one.
  const a = afterWithReply(board, played);
  const b = afterWithReply(board, best);
  const loose = outnumbered(a.board, mover);
  const looseBest = outnumbered(b.board, mover);
  if (loose && !(looseBest && VALUE[looseBest.type] >= VALUE[loose.type])) {
    // "After 3.f4 d5": the reply follows the numbered move without a number of its own.
    const when = `After ${numbered(board, a.reply ? [played.uci, a.reply.uci] : [played.uci])}`;
    out.push({
      text: `${when}, your ${NAME[loose.type]} on ${loose.sq} is ${odds(loose.by.length, loose.def.length)}.`,
      marks: [{ square: loose.sq, color: 'red' }, ...loose.by.slice(0, 3).map((s) => ({ from: s, to: loose.sq, color: 'red' }))],
      tone: 'bad', deep: false, line: [played.uci, ...(a.reply ? [a.reply.uci] : [])],
    });
  }
  if (castles(board, best.uci) && !castles(board, played.uci)) {
    out.push({ kind: 'castles', text: `${B} castles: the king leaves the centre and a rook comes in.`, marks: [arrow(best.uci, 'green')], tone: 'good', deep: false });
  }
  if (develops(board, best.uci) && !develops(board, played.uci) && !castles(board, played.uci)) {
    const t = board.pieceTypeAt(parseSquare(best.uci.slice(0, 2)));
    out.push({ kind: 'develops', text: `${B} brings a ${NAME[t]} into play; ${played.san} does not develop a piece.`, marks: [arrow(best.uci, 'green')], tone: 'good', deep: false });
  }
  if (centrePawn(board, best.uci) && !centrePawn(board, played.uci)) {
    out.push({ kind: 'centre', text: `${B} puts a pawn in the centre, on ${best.uci.slice(2, 4)}.`, marks: [arrow(best.uci, 'green'), { square: best.uci.slice(2, 4), color: 'green' }], tone: 'good', deep: false });
  }

  // The gap finder's checked facts (facts.js) about each move against the engine's lines. Its sentences
  // begin with "It"; the move takes that place.
  const lead = (label, text) => (/^It /.test(text) ? text.replace(/^It /, `${label} `) : `${label}: ${text.replace(/^./, (c) => c.toLowerCase())}`);
  const fb = factsOfMove(board, best, best);
  const fp = factsOfMove(board, played, best);
  // A fact already said in the words above ("brings a knight into play" and "develops the knight to f3") is not said twice.
  const said = new Set(out.map((r) => r.kind).filter(Boolean));
  const sameAs = (text) => (said.has('develops') && /^It develops /.test(text)) || (said.has('castles') && /^It castles/.test(text)) || (said.has('centre') && /^It takes the centre/.test(text));
  fb.good = fb.good.filter((t) => !sameAs(t));
  for (const text of fp.bad.slice(0, 2)) out.push({ text: lead(P, text), marks: [arrow(played.uci, 'amber'), ...marksFor(fen, text, { line: played.pv, tone: 'bad' })].slice(0, 4), tone: 'bad', deep: false });
  for (const text of fb.good.slice(0, 2)) out.push({ text: lead(B, text), marks: [arrow(best.uci, 'green'), ...marksFor(fen, text, { line: best.pv, tone: 'good' })].slice(0, 4), tone: 'good', deep: false });

  // At most two board facts at the first level, the most concrete first; the rest go one level down.
  let shallow = 0;
  for (const r of out.slice(1)) { shallow += 1; if (shallow > 2) r.deep = true; }

  // The lines themselves, for the deepest level ("Show me" plays them).
  out.push({ text: `The engine's line: ${numbered(board, best.pv)}.`, marks: [arrow(best.uci, 'green')], tone: 'neutral', deep: true, show: best.pv });
  if (played.pv.length > 1) out.push({ text: `Your line: ${numbered(board, played.pv)}.`, marks: [arrow(played.uci, 'amber')], tone: 'neutral', deep: true, show: played.pv });
  return out;
}

/** "3.Bc4 Nf6 4.Ng5" from the position (at most 6 plies). */
export function numbered(board, ucis, plies = 6) {
  let b = board;
  const parts = [];
  for (const uci of ucis.slice(0, plies)) {
    const m = moveFromUci(uci);
    if (!b.isLegal(m)) break;
    const san = b.san(m);
    parts.push(b.turn ? `${b.fullmoveNumber}.${san}` : (parts.length ? san : `${b.fullmoveNumber}...${san}`));
    b = b.pushed(m);
  }
  return parts.join(' ');
}

// ------------------------------------------------------------------ what the player's opponents played

const keyOf = (fen) => fen.split(' ').slice(0, 4).join(' ');

/** An index of the player's games: position (first four FEN fields) -> Map(uci -> count). */
export function positionIndex(games, plies = USUAL_PLIES + 8) {
  const index = new Map();
  for (const g of games) {
    let board = Position.fromFen(START_FEN);
    for (const uci of (g.ucis ?? []).slice(0, plies)) {
      let m;
      try { m = moveFromUci(uci); } catch { break; }
      if (!board.isLegal(m)) break;
      const key = keyOf(board.fen());
      if (!index.has(key)) index.set(key, new Map());
      const counts = index.get(key);
      counts.set(uci, (counts.get(uci) ?? 0) + 1);
      board = board.pushed(m);
    }
  }
  return index;
}

/** The moves played in `fen` in the indexed games, most often first: [{uci, san, count}]. */
export function opponentReplies(index, fen) {
  const counts = index.get(keyOf(fen));
  if (!counts) return [];
  const board = Position.fromFen(fen);
  return [...counts].map(([uci, count]) => ({ uci, san: board.san(moveFromUci(uci)), count }))
    .sort((x, y) => y.count - x.count || (x.san < y.san ? -1 : 1));
}


