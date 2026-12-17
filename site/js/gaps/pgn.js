// Read one game from PGN text (#207, story CB-15): the headers, the main line as legal moves,
// and the clock after each move from "[%clk h:mm:ss]" comments. It stands in for the part of
// python-chess's chess.pgn.read_game that the gap finder uses (headers, mainline, node.clock()).
// Variations, NAGs and ";" or "{}" comments are skipped. Reading stops at the first move that
// is not legal, as python-chess does, keeping the moves before it.

import { Position } from './board.js';

const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const CLOCK = /\[%clk\s(\d+):(\d+):(\d+(?:\.\d*)?)\]/;
const RESULTS = new Set(['1-0', '0-1', '1/2-1/2', '*']);

/** node.clock(): seconds left after the move, from the first valid [%clk] in the comment, or null. */
export function clockOf(comment) {
  const m = CLOCK.exec(comment);
  return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : null;
}

const plain = (san) => san.replace(/[+#!?=]/g, '').replace(/^0-0-0$/, 'O-O-O').replace(/^0-0$/, 'O-O');

/** The legal move of `position` written `token` (lenient about check signs, "=" and zeros for castling), or null. */
function moveFromSan(position, token) {
  const want = plain(token);
  for (const move of position.legalMoves) if (plain(position.san(move)) === want) return move;
  return null;
}

/**
 * parsePgn: {headers, board(), moves: [{move, comment, clock}], result}. Returns null if there is no text.
 * `board()` gives the starting position (the FEN header if there is one).
 */
export function parsePgn(text) {
  // python-chess starts every game with the seven tag roster's defaults.
  const headers = { Event: '?', Site: '?', Date: '????.??.??', Round: '?', White: '?', Black: '?', Result: '*' };
  let tagged = 0;
  const lines = String(text ?? '').replace(/^\uFEFF/, '').split(/\r?\n/);
  let i = 0;
  for (; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (line === '') { if (tagged) { i += 1; break; } continue; }
    const m = /^\[\s*([A-Za-z0-9_]+)\s+"((?:[^"\\]|\\.)*)"\s*\]$/.exec(line);
    if (!m) break;
    headers[m[1]] = m[2].replace(/\\(["\\])/g, '$1');
    tagged += 1;
  }
  const movetext = lines.slice(i).join('\n');
  const startFen = headers.FEN ?? START_FEN;
  const start = Position.fromFen(startFen);
  const moves = [];
  let result = null;
  let position = start;
  let broken = false;
  let depth = 0;
  const n = movetext.length;
  let p = 0;
  while (p < n) {
    const ch = movetext[p];
    if (ch === '{') {
      const end = movetext.indexOf('}', p);
      const comment = movetext.slice(p + 1, end < 0 ? n : end);
      if (depth === 0 && moves.length) moves[moves.length - 1].comment += (moves[moves.length - 1].comment ? ' ' : '') + comment;
      p = end < 0 ? n : end + 1;
    } else if (ch === ';') {
      const end = movetext.indexOf('\n', p);
      p = end < 0 ? n : end + 1;
    } else if (ch === '(') { depth += 1; p += 1; } else if (ch === ')') { depth = Math.max(0, depth - 1); p += 1; } else if (/\s/.test(ch)) p += 1;
    else {
      let q = p;
      while (q < n && !/[\s{}();]/.test(movetext[q])) q += 1;
      const token = movetext.slice(p, q);
      p = q;
      if (depth > 0 || broken) continue;
      if (RESULTS.has(token)) { result = token; break; }
      if (token.startsWith('$')) continue;
      const san = token.replace(/^\d+\.+/, '');
      if (san === '') continue;
      const move = moveFromSan(position, san);
      if (move === null) { broken = true; continue; }
      moves.push({ move, comment: '', clock: null });
      position = position.pushed(move);
    }
  }
  for (const node of moves) node.clock = clockOf(node.comment);
  // python-chess takes the Result header from the movetext when the header is missing or "*".
  if (result !== null && headers.Result === '*') headers.Result = result;
  return { headers, moves, result, board: () => Position.fromFen(startFen) };
}
