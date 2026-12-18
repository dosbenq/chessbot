// A small board for the gap finder's port (#207, story CB-15): the parts of
// python-chess's chess.Board that chessbot/gaps/*.py and chessbot/web2/explain.py use,
// with the same names in camelCase and the same square numbers (a1 = 0, b1 = 1, ... h8 = 63).
//
// Legality and notation come from the vendored chess.js (site/vendor/chess.js/); this
// file never decides what is legal. Everything else (what attacks what, null moves,
// the FEN python-chess writes) is arithmetic on the 64 squares, written to give
// python-chess's answers. A Position is never changed: pushed(move) returns a new one.

import { Chess } from '../../vendor/chess.js/chess.js';

export const WHITE = true;
export const BLACK = false;
export const PAWN = 1;
export const KNIGHT = 2;
export const BISHOP = 3;
export const ROOK = 4;
export const QUEEN = 5;
export const KING = 6;

const LETTERS = { p: PAWN, n: KNIGHT, b: BISHOP, r: ROOK, q: QUEEN, k: KING };
const SYMBOLS = [null, 'p', 'n', 'b', 'r', 'q', 'k'];
const FILES = 'abcdefgh';

// Pieces are interned: the same colour and type is always the same object, so === is
// python-chess's Piece equality.
const PIECES = {
  true: [null, ...[1, 2, 3, 4, 5, 6].map((type) => Object.freeze({ type, color: true }))],
  false: [null, ...[1, 2, 3, 4, 5, 6].map((type) => Object.freeze({ type, color: false }))],
};
export const piece = (type, color) => PIECES[color][type];

// ------------------------------------------------------------------ squares

export const squareFile = (sq) => sq & 7;
export const squareRank = (sq) => sq >> 3;
export const square = (file, rank) => rank * 8 + file;
export const squareName = (sq) => FILES[sq & 7] + String((sq >> 3) + 1);
export const squareDistance = (a, b) => Math.max(Math.abs(squareFile(a) - squareFile(b)), Math.abs(squareRank(a) - squareRank(b)));

/** chess.parse_square: "e4" -> 28. */
export function parseSquare(name) {
  const file = FILES.indexOf(name[0]);
  const rank = Number(name[1]) - 1;
  if (name.length !== 2 || file < 0 || !(rank >= 0 && rank < 8)) throw new UciError(`invalid square name: ${name}`);
  return square(file, rank);
}

// ------------------------------------------------------------------ moves

/** python-chess raises ValueError for a move it cannot read; this is its twin. */
export class UciError extends Error {}

/** A move is {from, to, promotion} (promotion a piece type or null); the null move has `null: true`. */
export const NULL_MOVE = Object.freeze({ from: 0, to: 0, promotion: null, null: true });

/** chess.Move.from_uci. */
export function moveFromUci(uci) {
  if (uci === '0000') return NULL_MOVE;
  if (typeof uci !== 'string' || uci.length < 4 || uci.length > 5) throw new UciError(`expected uci string to be of length 4 or 5: ${uci}`);
  const from = parseSquare(uci.slice(0, 2));
  const to = parseSquare(uci.slice(2, 4));
  let promotion = null;
  if (uci.length === 5) {
    promotion = LETTERS[uci[4]] ?? null;
    if (promotion === null) throw new UciError(`invalid promotion piece: ${uci}`);
  }
  if (from === to) throw new UciError(`invalid uci (use 0000 for null moves): ${uci}`);
  return { from, to, promotion };
}

export function moveUci(move) {
  if (move.null) return '0000';
  return squareName(move.from) + squareName(move.to) + (move.promotion ? SYMBOLS[move.promotion] : '');
}

export const sameMove = (a, b) => a.from === b.from && a.to === b.to && a.promotion === b.promotion && !!a.null === !!b.null;

// ------------------------------------------------------------------ geometry

const KNIGHT_STEPS = [[1, 2], [2, 1], [2, -1], [1, -2], [-1, -2], [-2, -1], [-2, 1], [-1, 2]];
const KING_STEPS = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];
const DIAGONALS = [[1, 1], [-1, 1], [-1, -1], [1, -1]];
const STRAIGHTS = [[1, 0], [0, 1], [-1, 0], [0, -1]];

// ------------------------------------------------------------------ legality (chess.js)

const legalCache = new Map();
const CACHE_LIMIT = 20000;

// ------------------------------------------------------------------ the position

export class Position {
  /**
   * @param {Array} squares  64 entries: null or an interned piece
   * @param {boolean} turn
   * @param {{K:boolean,Q:boolean,k:boolean,q:boolean}} castling  the rights as the FEN gave them; see castlingRights()
   * @param {number|null} ep  the square a pawn just passed over (python-chess keeps it after any double step)
   */
  constructor(squares, turn, castling, ep, halfmoveClock, fullmoveNumber) {
    this.squares = squares;
    this.turn = turn;
    this.castling = castling;
    this.ep = ep;
    this.halfmoveClock = halfmoveClock;
    this.fullmoveNumber = fullmoveNumber;
    this._legal = null;
  }

  /** chess.Board(fen). */
  static fromFen(fen) {
    const parts = String(fen).trim().split(/\s+/);
    if (parts.length < 2 || parts.length > 6) throw new UciError(`invalid fen: ${fen}`);
    const squares = new Array(64).fill(null);
    const rows = parts[0].split('/');
    if (rows.length !== 8) throw new UciError(`expected 8 rows in fen: ${fen}`);
    rows.forEach((row, i) => {
      const rank = 7 - i;
      let file = 0;
      for (const ch of row) {
        if (ch >= '1' && ch <= '8') file += Number(ch);
        else {
          const type = LETTERS[ch.toLowerCase()];
          if (!type || file > 7) throw new UciError(`invalid fen: ${fen}`);
          squares[square(file, rank)] = piece(type, ch === ch.toUpperCase());
          file += 1;
        }
      }
      if (file !== 8) throw new UciError(`invalid fen row: ${row}`);
    });
    const turn = parts[1] === 'w';
    const rights = parts[2] ?? '-';
    const castling = { K: rights.includes('K'), Q: rights.includes('Q'), k: rights.includes('k'), q: rights.includes('q') };
    const ep = (parts[3] ?? '-') === '-' ? null : parseSquare(parts[3]);
    return new Position(squares, turn, castling, ep, Number(parts[4] ?? 0), Number(parts[5] ?? 1));
  }

  copy() {
    return new Position(this.squares.slice(), this.turn, { ...this.castling }, this.ep, this.halfmoveClock, this.fullmoveNumber);
  }

  pieceAt(sq) { return this.squares[sq]; }

  pieceTypeAt(sq) { return this.squares[sq]?.type ?? null; }

  /** Squares holding `type` of `color`, ascending (python-chess's SquareSet order). */
  pieces(type, color) {
    const out = [];
    for (let sq = 0; sq < 64; sq += 1) if (this.squares[sq] === piece(type, color)) out.push(sq);
    return out;
  }

  /** [[square, piece], ...] ascending (Board.piece_map). */
  pieceMap() {
    const out = [];
    for (let sq = 0; sq < 64; sq += 1) if (this.squares[sq]) out.push([sq, this.squares[sq]]);
    return out;
  }

  /** Board.king: the king's square, or null. */
  king(color) {
    for (let sq = 63; sq >= 0; sq -= 1) if (this.squares[sq] === piece(KING, color)) return sq;
    return null;
  }

  // ---- attacks

  /** Board.attacks: the squares the piece on `sq` attacks, ascending (own pieces included, pins ignored). */
  attacks(sq) {
    const p = this.squares[sq];
    if (!p) return [];
    const file = squareFile(sq);
    const rank = squareRank(sq);
    const out = [];
    const add = (f, r) => { if (f >= 0 && f < 8 && r >= 0 && r < 8) out.push(square(f, r)); };
    if (p.type === PAWN) {
      const dr = p.color ? 1 : -1;
      add(file - 1, rank + dr);
      add(file + 1, rank + dr);
    } else if (p.type === KNIGHT || p.type === KING) {
      for (const [df, dr] of p.type === KNIGHT ? KNIGHT_STEPS : KING_STEPS) add(file + df, rank + dr);
    } else {
      const dirs = p.type === BISHOP ? DIAGONALS : p.type === ROOK ? STRAIGHTS : [...DIAGONALS, ...STRAIGHTS];
      for (const [df, dr] of dirs) {
        let f = file + df;
        let r = rank + dr;
        while (f >= 0 && f < 8 && r >= 0 && r < 8) {
          const target = square(f, r);
          out.push(target);
          if (this.squares[target]) break;
          f += df;
          r += dr;
        }
      }
    }
    return out.sort((a, b) => a - b);
  }

  /** Board.attackers: squares of `color`'s pieces that attack `sq`, ascending (pins ignored). */
  attackers(color, sq) {
    const out = [];
    for (let s = 0; s < 64; s += 1) {
      const p = this.squares[s];
      if (p && p.color === color && this.attacks(s).includes(sq)) out.push(s);
    }
    return out;
  }

  isCheck() {
    const king = this.king(this.turn);
    return king !== null && this.attackers(!this.turn, king).length > 0;
  }

  // ---- moves

  /** Board.legal_moves as an array of {from, to, promotion}, with chess.js's notation kept alongside. */
  _generate() {
    if (this._legal) return this._legal;
    const key = this._key();
    let entry = legalCache.get(key);
    if (!entry) {
      let moves = [];
      try {
        const chess = new Chess(this._chessJsFen());
        if (typeof chess._moves === 'function' && typeof chess._moveToSan === 'function') {
          // chess.js's own list of legal moves, without writing each one in notation (that costs more than the list;
          // san() asks for the notation of one move when it is needed). 0x88 squares: a8 = 0, h1 = 119.
          const sq88 = (s88) => (7 - (s88 >> 4)) * 8 + (s88 & 15);
          const internal = chess._moves({ legal: true });
          const lazy = { fen: this._chessJsFen(), chess: null, all: null }; // rebuilt only if a notation is asked for
          moves = internal.map((m, i) => ({
            from: sq88(m.from), to: sq88(m.to), promotion: m.promotion ? LETTERS[m.promotion] : null,
            enPassant: (m.flags & 8) !== 0, _lazy: lazy, _i: i,
          }));
        } else {
          moves = chess.moves({ verbose: true }).map((m) => ({
            from: parseSquare(m.from), to: parseSquare(m.to), promotion: m.promotion ? LETTERS[m.promotion] : null,
            san: m.san, enPassant: m.flags.includes('e'),
          }));
        }
      } catch (error) {
        // chess.js refuses positions that are not a legal game position (no king, ...): no moves, as a position nobody can play.
        moves = [];
      }
      entry = moves;
      if (legalCache.size > CACHE_LIMIT) legalCache.clear();
      legalCache.set(key, entry);
    }
    this._legal = entry;
    return entry;
  }

  get legalMoves() { return this._generate().map(({ from, to, promotion }) => ({ from, to, promotion })); }

  isLegal(move) { return !move.null && this._generate().some((m) => m.from === move.from && m.to === move.to && m.promotion === move.promotion); }

  /** Board.san: the move in notation. The move must be legal. */
  san(move) {
    const found = this._generate().find((m) => m.from === move.from && m.to === move.to && m.promotion === move.promotion);
    if (!found) throw new UciError(`illegal move: ${moveUci(move)} in ${this.fen()}`);
    if (found.san === undefined) {
      const lazy = found._lazy;
      if (!lazy.chess) { lazy.chess = new Chess(lazy.fen); lazy.all = lazy.chess._moves({ legal: true }); }
      found.san = lazy.chess._moveToSan(lazy.all[found._i], lazy.all);
    }
    return found.san;
  }

  isEnPassant(move) {
    const p = this.squares[move.from];
    return this.ep === move.to && p?.type === PAWN && [7, 9].includes(Math.abs(move.to - move.from)) && !this.squares[move.to];
  }

  isCapture(move) {
    const target = this.squares[move.to];
    return (target !== null && target.color !== this.turn) || this.isEnPassant(move);
  }

  isCastling(move) {
    const p = this.squares[move.from];
    if (p?.type !== KING) return false;
    return Math.abs(squareFile(move.from) - squareFile(move.to)) > 1 || this.squares[move.to] === piece(ROOK, this.turn);
  }

  /** Board.push, returning the new position. The move is not checked. */
  pushed(move) {
    const next = this.copy();
    next.ep = null;
    next.halfmoveClock = this.halfmoveClock + 1;
    if (!this.turn) next.fullmoveNumber = this.fullmoveNumber + 1;
    next.turn = !this.turn;
    if (move.null) return next;
    const mover = this.squares[move.from];
    const captured = this.squares[move.to];
    if (mover.type === PAWN || captured) next.halfmoveClock = 0;
    const sq = next.squares;
    sq[move.from] = null;
    // Castling rights go when a king or a rook moves, or a rook is taken on its corner.
    for (const s of [move.from, move.to]) {
      if (s === 0) next.castling.Q = false;
      if (s === 7) next.castling.K = false;
      if (s === 56) next.castling.q = false;
      if (s === 63) next.castling.k = false;
    }
    if (mover.type === KING) {
      if (this.turn) { next.castling.K = false; next.castling.Q = false; } else { next.castling.k = false; next.castling.q = false; }
    }
    if (mover.type === PAWN) {
      const diff = move.to - move.from;
      if (diff === 16 && squareRank(move.from) === 1) next.ep = move.from + 8;
      else if (diff === -16 && squareRank(move.from) === 6) next.ep = move.from - 8;
      if (this.ep === move.to && [7, 9].includes(Math.abs(diff)) && !captured) {
        sq[move.to + (this.turn ? -8 : 8)] = null; // en passant takes the pawn beside, not on the target
      }
    }
    if (mover.type === KING && Math.abs(squareFile(move.from) - squareFile(move.to)) === 2) {
      const rank = squareRank(move.from);
      const kingside = squareFile(move.to) === 6;
      sq[square(kingside ? 7 : 0, rank)] = null;
      sq[square(kingside ? 5 : 3, rank)] = piece(ROOK, this.turn);
    }
    sq[move.to] = move.promotion ? piece(move.promotion, this.turn) : mover;
    return next;
  }

  // ---- the rules' verdicts

  isCheckmate() { return this.isCheck() && this._generate().length === 0; }

  isStalemate() { return !this.isCheck() && this._generate().length === 0; }

  /** Board.is_insufficient_material (both sides). */
  isInsufficientMaterial() { return this._insufficient(WHITE) && this._insufficient(BLACK); }

  // Board.has_insufficient_material: material only, the colours of the bishops included.
  _insufficient(color) {
    const own = [];
    const other = [];
    let pawns = 0;
    let knights = 0;
    let darkBishops = 0;
    let lightBishops = 0;
    for (const [sq, p] of this.pieceMap()) {
      (p.color === color ? own : other).push(p);
      if (p.type === PAWN) pawns += 1;
      if (p.type === KNIGHT) knights += 1;
      if (p.type === BISHOP) {
        if ((squareFile(sq) + squareRank(sq)) % 2 === 0) darkBishops += 1; // a1 is dark
        else lightBishops += 1;
      }
    }
    if (own.some((p) => [PAWN, ROOK, QUEEN].includes(p.type))) return false;
    if (own.some((p) => p.type === KNIGHT)) {
      return own.length <= 2 && !other.some((p) => ![KING, QUEEN].includes(p.type));
    }
    if (own.some((p) => p.type === BISHOP)) {
      const sameColour = darkBishops === 0 || lightBishops === 0;
      return sameColour && pawns === 0 && knights === 0;
    }
    return true;
  }

  /** Board.is_game_over(): mate, stalemate, insufficient material or the seventy-five-move rule.
   *  (Fivefold repetition needs the move stack, which the gap finder's boards never keep.) */
  isGameOver() {
    return this.isCheckmate() || this.isStalemate() || this.isInsufficientMaterial() || this.halfmoveClock >= 150;
  }

  /** Board.clean_castling_rights for a standard game: a right needs its king and rook at home. */
  castlingRights() {
    const at = (sq, type, color) => this.squares[sq] === piece(type, color);
    const white = at(4, KING, WHITE);
    const black = at(60, KING, BLACK);
    return {
      K: this.castling.K && white && at(7, ROOK, WHITE),
      Q: this.castling.Q && white && at(0, ROOK, WHITE),
      k: this.castling.k && black && at(63, ROOK, BLACK),
      q: this.castling.q && black && at(56, ROOK, BLACK),
    };
  }

  hasCastlingRights(color) {
    const r = this.castlingRights();
    return color ? r.K || r.Q : r.k || r.q;
  }

  // ---- text

  _placement() {
    const rows = [];
    for (let rank = 7; rank >= 0; rank -= 1) {
      let row = '';
      let empty = 0;
      for (let file = 0; file < 8; file += 1) {
        const p = this.squares[square(file, rank)];
        if (!p) { empty += 1; continue; }
        if (empty) { row += String(empty); empty = 0; }
        row += p.color ? SYMBOLS[p.type].toUpperCase() : SYMBOLS[p.type];
      }
      rows.push(row + (empty ? String(empty) : ''));
    }
    return rows.join('/');
  }

  _castlingText() {
    const r = this.castlingRights();
    return (r.K ? 'K' : '') + (r.Q ? 'Q' : '') + (r.k ? 'k' : '') + (r.q ? 'q' : '') || '-';
  }

  _key() { return `${this._placement()} ${this.turn ? 'w' : 'b'} ${this._castlingText()} ${this.ep ?? '-'}`; }

  _chessJsFen() { return `${this._key().replace(/ (\d+|-)$/, ` ${this.ep === null ? '-' : squareName(this.ep)}`)} ${this.halfmoveClock} ${this.fullmoveNumber}`; }

  /** Board.fen(): the en passant square is written only when the capture is legal. */
  fen() {
    const legalEp = this.ep !== null && this._generate().some((m) => m.enPassant);
    return `${this._placement()} ${this.turn ? 'w' : 'b'} ${this._castlingText()} ${legalEp ? squareName(this.ep) : '-'} ${this.halfmoveClock} ${this.fullmoveNumber}`;
  }
}
