// Plain-words explanations of a move, from facts that can be checked on the board and from the
// engine's line (#311). Pure: no DOM, no engine. Every sentence is built from what the line does
// (who captures what, check, mate) and from the evaluation numbers, never guessed.
//
//   const steps = playLine(fen, ['f3d5', 'e6d5']);        // [{san, uci, color, piece, captured, from, to, check, mate}]
//   fmtEval({ cp: 120, mate: null })                       // "+1.2"
//   bestWhy({ steps, ev })                                 // "Bxc6 wins a knight."
//   wrongWhy({ steps, ev, evBest })                        // "Qd5 drops the queen on d5: exd5 takes it ..."
//
// An evaluation is {cp, mate} from the point of view of the side that makes the first move of the
// line: ``cp`` centipawns (null with a mate), ``mate`` K when it mates in K moves, -K when it is mated.

import { Chess } from '../../vendor/chess.js/chess.js';

const VALUE = { p: 1, n: 3, b: 3, r: 5, q: 9 };
const NAME = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };

/** An evaluation as a signed number of pawns ("+1.2", "-0.4"), or "+M3" / "-M2" for a mate. */
export function fmtEval(ev) {
  if (!ev) return '';
  if (ev.mate !== null && ev.mate !== undefined) return ev.mate > 0 ? `+M${ev.mate}` : `-M${-ev.mate}`;
  const tenths = Math.round(Math.abs(ev.cp) / 10); // half a tenth rounds away from zero, for both sides
  return `${tenths && ev.cp > 0 ? '+' : tenths && ev.cp < 0 ? '-' : ''}${(tenths / 10).toFixed(1)}`;
}

/** The evaluation for a side's own point of view in words: "winning", "clearly better", "about equal". */
export function standing(ev) {
  if (ev.mate !== null && ev.mate !== undefined) return ev.mate > 0 ? 'winning' : 'lost';
  const cp = ev.cp;
  if (cp >= 300) return 'winning';
  if (cp >= 100) return 'clearly better';
  if (cp >= 30) return 'slightly better';
  if (cp > -30) return 'about equal';
  if (cp > -100) return 'slightly worse';
  if (cp > -300) return 'clearly worse';
  return 'losing';
}

/** A line of UCI moves from ``fen`` played out: [{uci, san, color, piece, captured, promotion, from, to, check, mate}]. Stops at an illegal move. */
export function playLine(fen, ucis) {
  const chess = new Chess(fen);
  const out = [];
  for (const uci of ucis) {
    let m = null;
    try { m = chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci.length > 4 ? uci[4] : undefined }); } catch { m = null; }
    if (!m) break;
    out.push({ uci, san: m.san, color: m.color, piece: m.piece, captured: m.captured || null, promotion: m.promotion || null, from: m.from, to: m.to, check: chess.isCheck(), mate: chess.isCheckmate() });
  }
  return out;
}

/** How many plies of a line count as the exchange that follows a move. */
export const FORCING_PLIES = 6;

/**
 * The forcing start of a line: the plies up to the last capture, promotion or check, ending where two quiet
 * plies in a row begin, and at most FORCING_PLIES long. What comes after is not part of the exchange.
 */
export function forcingPart(steps) {
  let end = 0;
  let quiet = 0;
  for (let i = 0; i < Math.min(steps.length, FORCING_PLIES); i += 1) {
    const s = steps[i];
    if (s.captured || s.promotion || s.check) { quiet = 0; end = i + 1; } else if (++quiet >= 2) break;
  }
  return steps.slice(0, end);
}

const gainOf = (s) => (s.captured ? VALUE[s.captured] || 0 : 0) + (s.promotion ? VALUE[s.promotion] - 1 : 0);

/**
 * Material the side of the first move gains over the forcing part of the line (forcingPart), in pawns:
 * what it takes minus what it loses, so a trade is 0 and a recapture only gets back what was lost.
 * Negative when it loses material.
 */
export function netMaterial(steps) {
  if (!steps.length) return 0;
  const side = steps[0].color;
  let net = 0;
  for (const s of forcingPart(steps)) net += s.color === side ? gainOf(s) : -gainOf(s);
  return net;
}

/** The material balance of a position in pawns, from ``color``'s point of view ('w' or 'b'). */
export function materialBalance(fen, color) {
  let bal = 0;
  for (const row of new Chess(fen).board()) {
    for (const sq of row) if (sq && VALUE[sq.type]) bal += (sq.color === color ? 1 : -1) * VALUE[sq.type];
  }
  return bal;
}

/** Material in words: 1 "a pawn", 3 "a piece", 5 "a rook", 9 "a queen"; anything else as points. */
export function materialWords(n) {
  const k = Math.abs(n);
  const table = { 1: 'a pawn', 2: 'two pawns', 3: 'a piece', 4: 'a piece and a pawn', 5: 'a rook', 6: 'a rook and a pawn', 9: 'a queen' };
  return table[k] || `${k} points of material`;
}

/** The net material of a line in words; a rook for a minor piece is "the exchange". */
function netWords(steps, net) {
  const side = steps[0].color;
  if (Math.abs(net) === 2) {
    const took = (own) => forcingPart(steps).filter((s) => (s.color === side) === own && s.captured).map((s) => s.captured);
    const [rook, minor] = net > 0 ? [took(true), took(false)] : [took(false), took(true)];
    if (rook.includes('r') && minor.some((p) => p === 'n' || p === 'b')) return 'the exchange';
  }
  return materialWords(net);
}

const pieceWord = (p) => NAME[p] || 'piece';
const sideName = (c) => (c === 'w' ? 'White' : 'Black');

/**
 * Why a move is good. ``steps`` is the line from the move (playLine), ``ev`` its evaluation (or null without
 * the engine), ``rank`` 'best' or 'good' (a move that is nearly as good), ``fen`` the position before the move
 * (to tell a recapture from a win). One or two short sentences; an empty string when nothing checkable can
 * be said.
 */
export function bestWhy({ steps, ev, rank = 'best', fen = null }) {
  if (!steps.length) return '';
  const first = steps[0];
  const san = first.san;
  if (first.mate) return `${san} is checkmate.`;
  if (ev && ev.mate > 0) return `${san} forces mate in ${ev.mate}.`;
  const check = first.check ? ', with check' : '';
  const before = fen ? materialBalance(fen, first.color) : 0;
  if (first.captured && before < 0 && VALUE[first.captured] <= -before) return `${san} takes back the ${pieceWord(first.captured)}${check}.`;
  const net = netMaterial(steps);
  if (net >= 1) return `${san} wins ${netWords(steps, net)}${check}.`;
  if (ev && ev.mate < 0) return `${san} is the stubborn defence: every move loses to mate, this one holds out longest.`;
  const how = rank === 'best' ? 'keeps the best evaluation here' : 'keeps almost the same evaluation';
  const rated = ev ? ` (${fmtEval(ev)}), ${standing(ev)} for ${sideName(first.color)}` : '';
  if (first.check) return ev ? `${san} gives check and ${how}${rated}.` : `${san} gives check.`;
  return ev ? `${san} ${how}${rated}.` : '';
}

/**
 * What goes wrong after a move that is not good enough. ``steps`` is the line from that move (the move,
 * then the engine's reply and so on), ``ev`` what the move is worth, ``evBest`` what the best move is worth
 * (both for the side that moved), ``bestSteps`` the best move's line and ``fen`` the position before the move.
 * The material is counted over the forcing part of the line only, and the move is compared with the best line.
 * Never names the best move.
 */
export function wrongWhy({ steps, ev, evBest, bestSteps = [], fen = null }) {
  if (!steps.length) return '';
  const [first, reply, back] = steps;
  const san = first.san;
  if (ev && ev.mate < 0) return `${san} allows mate in ${-ev.mate}${reply ? `: ${reply.san} is the start of it` : ''}.`;
  if (reply && reply.captured && reply.to === first.to && first.piece !== 'p') {
    const name = pieceWord(first.piece);
    if (back && back.captured && back.to === first.to && netMaterial(steps) >= 0) return `${san} walks into ${reply.san}: after ${back.san} the pieces are traded, and it still leaves the position worse${ev ? ` (${fmtEval(ev)})` : ''}.`;
    return `${san} drops the ${name} on ${first.to}: ${reply.san} takes it${back && back.captured && back.to === first.to ? ', and taking back does not make up for it' : ' and it cannot be taken back'}.`;
  }
  const net = netMaterial(steps);
  if (net <= -1) return `${san} loses ${netWords(steps, net)}: ${reply ? `${reply.san} ${reply.captured ? 'wins it' : 'starts it'}` : 'the line loses it'}.`;
  if (reply && reply.mate) return `${san} allows ${reply.san}, checkmate.`;
  const against = ev && evBest ? ` (${fmtEval(ev)} against ${fmtEval(evBest)})` : '';
  // The best line takes something that this move leaves where it is.
  const bf = bestSteps[0];
  if (bf && bf.captured && !(first.captured && first.to === bf.to)) {
    const opp = sideName(first.color === 'w' ? 'b' : 'w');
    let after = '';
    if (fen) {
      const start = materialBalance(fen, first.color);
      const end = start + net;
      if (end < 0) after = `: ${opp} ${start < 0 ? 'stays' : 'is'} ${materialWords(end)} up`;
    }
    return `${san} leaves the ${pieceWord(bf.captured)} on ${bf.to} alive${after}${against}.`;
  }
  const askew = reply && (reply.captured || reply.check) && reply.uci !== bestSteps[1]?.uci ? `: ${reply.san} is the answer to it` : '';
  if (ev && evBest) return `${san} is rated ${fmtEval(ev)} here, while the best move keeps ${fmtEval(evBest)}${askew}.`;
  return `${san} gives up too much of the position${askew}.`;
}

/** The headline for a verdict: 'best', 'equal' (another good move), 'worse', 'missed'. */
export function headline(verdict) {
  return { best: 'Best move!', equal: 'Good move, also strong', worse: 'Not quite', played: 'Not quite', missed: 'The best move' }[verdict] || '';
}

/** "1. e4 e5 2. Nf3": the SAN of ``steps`` with move numbers, the first ply being ``ply0`` (0 = White's first move). */
export function numberedLine(steps, ply0) {
  return steps.map((s, i) => {
    const ply = ply0 + i;
    const n = Math.floor(ply / 2) + 1;
    return { ...s, label: ply % 2 === 0 ? `${n}. ${s.san}` : (i === 0 ? `${n}... ${s.san}` : s.san) };
  });
}


