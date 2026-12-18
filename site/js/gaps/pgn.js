// Read one game from PGN text (#207, story CB-15): the headers, the main line as legal moves,
// and the clock after each move from "[%clk h:mm:ss]" comments. It stands in for the part of
// python-chess's chess.pgn.read_game that the gap finder uses (headers, mainline, node.clock()).
// Variations, NAGs and ";" or "{}" comments are skipped. Reading stops at the first move that
// is not legal, as python-chess does, keeping the moves before it.

import { Chess } from '../../vendor/chess.js/chess.js';
import { Position, parseSquare } from './board.js';

const PROMOTION = { q: 5, r: 4, b: 3, n: 2 };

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
 * The walker: one chess.js game that follows the PGN, so a move is read by chess.js applying its
 * notation instead of writing the notation of every legal move. Strict, so it only takes moves it
 * would write itself; anything else (lenient spelling, an illegal move) is left to moveFromSan.
 * Returns null when chess.js cannot start from the position.
 */
function startWalker(start) {
  try { return new Chess(start._chessJsFen()); } catch { return null; }
}

/**
 * The move chess.js reads from `san` and plays, as {move, san}, or null when it refuses.
 * chess.js's public move() writes the notation of every legal move three times over; with the
 * private move list it is done once, so that is used when this chess.js has it (the vendored 1.4.0
 * does) and walker.move(san, {strict: true}) otherwise. Both take the same moves: the one whose
 * notation, without check signs, "=" and marks, is the token's.
 */
function walkerMove(walker, token, usePrivate) {
  try {
    if (usePrivate && typeof walker._moves === 'function' && typeof walker._moveToSan === 'function' && typeof walker._makeMove === 'function') {
      const first = token[0];
      const piece = first === 'O' || first === '0' ? 'k' : first >= 'A' && first <= 'Z' ? first.toLowerCase() : 'p';
      const want = plain(token);
      const list = walker._moves({ legal: true, piece });
      for (const m of list) {
        const written = walker._moveToSan(m, list);
        if (plain(written) !== want) continue;
        const move = { from: squareOf(m.from), to: squareOf(m.to), promotion: m.promotion ? PROMOTION[m.promotion] : null };
        walker._makeMove(m);
        return { move, san: written };
      }
      return null;
    }
    const m = walker.move(token, { strict: true });
    if (!m) return null;
    return { move: { from: parseSquare(m.from), to: parseSquare(m.to), promotion: m.promotion ? PROMOTION[m.promotion] : null }, san: m.san };
  } catch {
    return null;
  }
}

// chess.js squares are 0x88 numbers (a8 = 0, h1 = 119); ours are a1 = 0, h8 = 63.
const squareOf = (s88) => (7 - (s88 >> 4)) * 8 + (s88 & 15);

/**
 * parsePgn: {headers, board(), moves: [{move, san, comment, clock}], result}. Returns null if there is no text.
 * `board()` gives the starting position (the FEN header if there is one).
 */
export function parsePgn(text, options = {}) {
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
  let walker = startWalker(start);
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
      let move = null;
      let written = null;
      if (walker) {
        const hit = walkerMove(walker, san, options.privateMoves !== false);
        if (hit) { move = hit.move; written = hit.san; } else walker = null; // out of step from here on
      }
      if (move === null) {
        move = moveFromSan(position, san);
        if (move === null) { broken = true; continue; }
        written = position.san(move);
      }
      moves.push({ move, san: written, comment: '', clock: null });
      position = position.pushed(move);
    }
  }
  for (const node of moves) node.clock = clockOf(node.comment);
  // python-chess takes the Result header from the movetext when the header is missing or "*".
  if (result !== null && headers.Result === '*') headers.Result = result;
  return { headers, moves, result, board: () => Position.fromFen(startFen) };
}
