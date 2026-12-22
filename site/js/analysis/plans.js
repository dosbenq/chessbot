// What each side wants in a position, from facts checked on the board (#310). Pure: no page, no engine.
// Every sentence is a template filled from something that can be counted or looked up on the board
// (a piece still on its home square, a file with no pawns, a pawn with no enemy pawn in front of it,
// a piece the other side wins by capturing). Nothing is guessed, and a position that shows none of
// these says so instead of making something up.

import { Position, WHITE, BLACK, PAWN, KNIGHT, BISHOP, ROOK, QUEEN, square, squareFile, squareRank, squareName } from '../gaps/board.js';
import { NAME, balance, isPassed, filePawns, threats, withTurn } from '../gaps/facts.js';

const FILES = 'abcdefgh';
const side = (color) => (color === WHITE ? 'White' : 'Black');
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const article = (word) => (/^[aeiou]/.test(word) ? 'an' : 'a');
const listOf = (items) => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`);
const LETTER = { [KNIGHT]: 'N', [BISHOP]: 'B' };

/** The facts of one side. Everything is a number, a square or a flag. */
export function sideFacts(board, color) {
  const home = color === WHITE ? 0 : 7;
  const king = board.king(color);
  const rights = board.castlingRights();
  const canCastle = color === WHITE ? rights.K || rights.Q : rights.k || rights.q;
  const atHome = [];
  for (const type of [KNIGHT, BISHOP]) {
    for (const sq of board.pieces(type, color)) if (squareRank(sq) === home) atHome.push({ type, square: squareName(sq) });
  }
  const centre = [];
  for (const sq of board.pieces(PAWN, color)) {
    const name = squareName(sq);
    if (['d4', 'e4', 'd5', 'e5'].includes(name)) centre.push(name);
  }
  const passed = board.pieces(PAWN, color).filter((sq) => isPassed(board, sq)).map(squareName);
  const hasHeavy = [ROOK, QUEEN].some((t) => board.pieces(t, color).length > 0);
  const rooks = board.pieces(ROOK, color);
  const open = [];
  const half = [];
  for (let f = 0; f < 8; f += 1) {
    const [w, b] = filePawns(board, f);
    const own = color === WHITE ? w : b;
    const other = color === WHITE ? b : w;
    if (own === 0 && other === 0) open.push(FILES[f]);
    else if (own === 0) half.push(FILES[f]);
  }
  const rookFiles = new Set(rooks.map((sq) => FILES[squareFile(sq)]));
  return {
    color, king: king === null ? null : squareName(king), kingAtHome: king !== null && king === square(4, home),
    canCastle, atHome, centre, passed, hasHeavy,
    openRookFiles: open.filter((f) => rookFiles.has(f)), openFiles: open,
    halfOpenRookFiles: half.filter((f) => rookFiles.has(f)),
    bishopPair: board.pieces(BISHOP, color).length >= 2 && board.pieces(BISHOP, !color).length < 2,
    lead: balance(board, color),
  };
}

/** What the side `color` could win by capturing, when it is (or would be) its turn: [{square, piece, gain}] (not pawns for the count's sake: all non-king pieces). */
export function winnable(board, color) {
  const turned = withTurn(board, color);
  if (turned === null) return [];
  const out = [];
  for (const [sq, gain] of threats(turned, !color)) {
    const p = board.pieceAt(sq);
    if (p) out.push({ square: squareName(sq), piece: NAME[p.type], gain });
  }
  return out.sort((a, b) => b.gain - a.gain || (a.square < b.square ? -1 : 1));
}

/**
 * The plans of `color` as sentences, most pressing first, with the squares they are about:
 * [{text, rings: [square...]}]. `limit` caps the list.
 */
export function plansOf(board, color, limit = 3) {
  const f = sideFacts(board, color);
  const who = side(color);
  const out = [];
  const turn = board.turn === color;
  // In the first ten moves a pawn that can be taken is usually a gambit pawn that is won back, so it is not called a threat.
  const early = board.fullmoveNumber <= 10;
  for (const w of winnable(board, color).filter((x) => !(early && x.piece === 'pawn')).slice(0, 2)) {
    out.push({
      text: turn ? `${who} can win the ${w.piece} on ${w.square} by capturing it.` : `${who} threatens to win the ${w.piece} on ${w.square}.`,
      rings: [w.square], danger: true,
    });
  }
  // "Castle to be safe" is true of both sides in every opening position, so it is said only when it sets this side apart.
  const other = sideFacts(board, !color);
  const bothCastle = f.canCastle && f.kingAtHome && other.canCastle && other.kingAtHome;
  if (f.canCastle && f.kingAtHome && !bothCastle) out.push({ text: `${who} still has the right to castle, and wants to use it to bring the king to safety.`, rings: [] });
  if (f.atHome.length >= 2 && board.fullmoveNumber <= 15) {
    const names = f.atHome.map((p) => `${LETTER[p.type]}${p.square}`);
    out.push({ text: `${who} wants to bring out the pieces still at home: ${listOf(names)}.`, rings: [] });
  }
  for (const sq of f.passed.slice(0, 1)) {
    const rank = Number(sq[1]);
    const far = color === WHITE ? rank >= 5 : rank <= 4;
    out.push({ text: `${who} has a passed pawn on ${sq}, with no enemy pawn in front of it${far ? ', and wants to push it' : ''}.`, rings: [sq], passed: true });
  }
  if (f.openRookFiles.length) out.push({ text: `${who} has a rook on the open ${f.openRookFiles[0]}-file and wants to use it.`, rings: [] });
  else if (f.hasHeavy && f.openFiles.length) out.push({ text: `The ${f.openFiles[0]}-file is open, and ${who} wants a rook there.`, rings: [] });
  else if (f.halfOpenRookFiles.length) out.push({ text: `${who} has a rook on the half-open ${f.halfOpenRookFiles[0]}-file, pressing on the enemy pawn.`, rings: [] });
  if (f.bishopPair) out.push({ text: `${who} has the two bishops against fewer, and wants to keep them.`, rings: [] });
  if (f.lead >= 3) out.push({ text: `${who} is ahead by ${plural(f.lead, 'pawn')} of material and wants to trade pieces.`, rings: [] });
  if (f.centre.length >= 2 && out.length < limit) out.push({ text: `${who} holds the centre with pawns on ${listOf(f.centre)}.`, rings: [] });
  return out.slice(0, limit);
}

/** The material, in words from White's side: "White is ahead by 3 pawns of material", or null when it is level. */
export function materialWords(board) {
  const d = balance(board, WHITE);
  if (d === 0) return null;
  return `${d > 0 ? 'White' : 'Black'} is ahead by ${plural(Math.abs(d), 'pawn')} of material.`;
}

/**
 * The overview of a position: sentences for each side (the side to move first) and the rings to draw.
 *   {lead: [sentence], white: [{text}], black: [{text}], rings: [{square, color}], plans: [{text, side}]}
 */
export function overview(fen) {
  const board = Position.fromFen(fen);
  const order = board.turn === WHITE ? [WHITE, BLACK] : [BLACK, WHITE];
  const plans = [];
  const rings = [];
  const bySide = { white: [], black: [] };
  for (const color of order) {
    for (const plan of plansOf(board, color)) {
      bySide[color === WHITE ? 'white' : 'black'].push(plan);
      plans.push({ text: plan.text, side: color === WHITE ? 'white' : 'black' });
      for (const sq of plan.rings) rings.push({ square: sq, color: plan.danger ? 'red' : 'amber' });
    }
  }
  const lead = [];
  const material = materialWords(board);
  if (material) lead.push(material);
  return { lead, white: bySide.white, black: bySide.black, rings, plans, turn: board.turn };
}
