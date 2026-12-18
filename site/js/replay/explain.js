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

/**
 * Material the side of the first move gains over the line, in pawns, counted up to the last capture
 * (what comes after it is not part of an exchange). Negative when it loses material.
 */
export function netMaterial(steps) {
  if (!steps.length) return 0;
  const side = steps[0].color;
  let last = -1;
  steps.forEach((s, i) => { if (s.captured || s.promotion) last = i; });
  let net = 0;
  for (const s of steps.slice(0, last + 1)) {
    const gain = (s.captured ? VALUE[s.captured] || 0 : 0) + (s.promotion ? VALUE[s.promotion] - 1 : 0);
    net += s.color === side ? gain : -gain;
  }
  return net;
}

/** Material in words: 1 "a pawn", 3 "a piece", 5 "a rook", 9 "a queen"; anything else as points. */
export function materialWords(n) {
  const k = Math.abs(n);
  const table = { 1: 'a pawn', 2: 'two pawns', 3: 'a piece', 4: 'a piece and a pawn', 5: 'a rook', 6: 'a rook and a pawn', 9: 'a queen' };
  return table[k] || `${k} points of material`;
}

const pieceWord = (p) => NAME[p] || 'piece';

/**
 * Why a move is good. ``steps`` is the line from the move (playLine), ``ev`` its evaluation (or null without
 * the engine), ``rank`` 'best' or 'good' (a move that is nearly as good). One or two short sentences; an
 * empty string when nothing checkable can be said.
 */
export function bestWhy({ steps, ev, rank = 'best' }) {
  if (!steps.length) return '';
  const first = steps[0];
  const san = first.san;
  if (first.mate) return `${san} is checkmate.`;
  if (ev && ev.mate > 0) return `${san} forces mate in ${ev.mate}.`;
  const net = netMaterial(steps);
  if (net >= 1) return `${san} wins ${materialWords(net)}${first.check ? ', with check' : ''}.`;
  if (ev && ev.mate < 0) return `${san} is the stubborn defence: every move loses to mate, this one holds out longest.`;
  const how = rank === 'best' ? 'keeps the best evaluation here' : 'keeps almost the same evaluation';
  const rated = ev ? ` (${fmtEval(ev)}), ${standing(ev)} for the side to move` : '';
  if (first.check) return ev ? `${san} gives check and ${how}${rated}.` : `${san} gives check.`;
  return ev ? `${san} ${how}${rated}.` : '';
}

/**
 * What goes wrong after a move that is not good enough. ``steps`` is the line from that move (the move,
 * then the engine's reply and so on), ``ev`` what the move is worth, ``evBest`` what the best move is worth
 * (both for the side that moved). Never names the best move.
 */
export function wrongWhy({ steps, ev, evBest }) {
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
  if (net <= -1) return `${san} loses ${materialWords(net)}: ${reply ? `${reply.san} ${reply.captured ? 'wins it' : 'starts it'}` : 'the line loses it'}.`;
  if (reply && reply.mate) return `${san} allows ${reply.san}, checkmate.`;
  if (ev && evBest) return `${san} is rated ${fmtEval(ev)} here, while the best move keeps ${fmtEval(evBest)}${reply ? `: ${reply.san} is the answer to it` : ''}.`;
  return `${san} gives up too much of the position${reply ? `: ${reply.san} is the answer to it` : ''}.`;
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


