// A line of moves played out, with what each move does, and the material on a board. Pure: no DOM, no engine.
// The words about a move are why.js.
//
//   const steps = playLine(fen, ['f3d5', 'e6d5']);        // [{san, uci, color, piece, captured, from, to, check, mate}]

import { Chess } from '../../vendor/chess.js/chess.js';

const VALUE = { p: 1, n: 3, b: 3, r: 5, q: 9 };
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

/** The material balance of a position in pawns, from ``color``'s point of view ('w' or 'b'). */
export function materialBalance(fen, color) {
  let bal = 0;
  for (const row of new Chess(fen).board()) {
    for (const sq of row) if (sq && VALUE[sq.type]) bal += (sq.color === color ? 1 : -1) * VALUE[sq.type];
  }
  return bal;
}

/** "1. e4 e5 2. Nf3": the SAN of ``steps`` with move numbers, the first ply being ``ply0`` (0 = White's first move). */
export function numberedLine(steps, ply0) {
  return steps.map((s, i) => {
    const ply = ply0 + i;
    const n = Math.floor(ply / 2) + 1;
    return { ...s, label: ply % 2 === 0 ? `${n}. ${s.san}` : (i === 0 ? `${n}... ${s.san}` : s.san) };
  });
}
