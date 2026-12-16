// The board facts the gap classifier uses (#207, story CB-15): a port of the parts of
// chessbot/web2/explain.py that chessbot/gaps/classify.py calls: exchange_gain, Line,
// the motifs, and the facts explain_move builds for a flagged move. Names follow the
// Python in camelCase; the comment on each function says where it comes from.
//
// Not ported: the wording (_played_text, _better_text, ...), voices and praise. The
// classifier reads only the facts, and the facts are built before the wording.
//
// Squares are python-chess's (a1 = 0 ... h8 = 63); see board.js.

import {
  WHITE, PAWN, KNIGHT, BISHOP, ROOK, QUEEN, KING, NULL_MOVE, moveFromUci, moveUci, sameMove,
  squareFile, squareRank, square, squareName, parseSquare, UciError,
} from './board.js';

export const VALUE = [0, 1, 3, 3, 5, 9, 0]; // by piece type
export const NAME = [null, 'pawn', 'knight', 'bishop', 'rook', 'queen', 'king'];
export const CENTRE = [27, 28, 35, 36]; // d4, e4, d5, e5

// ------------------------------------------------------------------ board facts (explain.py)

/** material */
export function material(board, color) {
  return board.pieceMap().filter(([, p]) => p.color === color).reduce((sum, [, p]) => sum + VALUE[p.type], 0);
}

/** balance: color's material minus the other side's, in pawns. */
export const balance = (board, color) => material(board, color) - material(board, !color);

/** _captured_value */
function capturedValue(board, move) {
  if (board.isEnPassant(move)) return 1;
  const victim = board.pieceAt(move.to);
  let gain = victim ? VALUE[victim.type] : 0;
  if (move.promotion) gain += VALUE[move.promotion] - 1;
  return gain;
}

// The Python picks the first of the cheapest capturers in python-chess's move order: pieces
// other than pawns from the highest square down, then pawns from the highest square down,
// queen promotion first. The tie matters only through what is left on the board.
const PROMOTION_ORDER = [QUEEN, ROOK, BISHOP, KNIGHT];

/** _exchange_on: what the side to move gains by capturing on `sq`, cheapest piece first. */
function exchangeOn(board, sq) {
  if (board.pieceAt(sq) === null) return 0;
  const captures = board.legalMoves.filter((m) => m.to === sq);
  if (captures.length === 0) return 0;
  const cost = (m) => VALUE[board.pieceTypeAt(m.from)] || 100;
  let move = captures[0];
  const rank = (m) => [cost(m), board.pieceTypeAt(m.from) === PAWN ? 1 : 0, -m.from, m.promotion ? PROMOTION_ORDER.indexOf(m.promotion) : 0];
  for (const m of captures.slice(1)) {
    const a = rank(m);
    const b = rank(move);
    for (let i = 0; i < a.length; i += 1) {
      if (a[i] !== b[i]) { if (a[i] < b[i]) move = m; break; }
    }
  }
  const gain = capturedValue(board, move);
  return Math.max(0, gain - exchangeOn(board.pushed(move), sq));
}

/** exchange_gain: material the side to move wins with the capture `move`, after the best replies. */
export function exchangeGain(board, move) {
  const gain = capturedValue(board, move);
  return gain - exchangeOn(board.pushed(move), move.to);
}

/** threats: Map {square of victim's piece -> what the other side would win there}. */
export function threats(board, victim) {
  const found = new Map();
  if (board.turn === victim) return found;
  for (const move of board.legalMoves) {
    const p = board.pieceAt(move.to);
    if (p === null || p.color !== victim || p.type === KING) continue;
    const gain = exchangeGain(board, move);
    if (gain > 0 && gain > (found.get(move.to) ?? 0)) found.set(move.to, gain);
  }
  return found;
}

/** with_turn: a copy with `color` to move (a null move if needed); null if that is impossible (check). */
export function withTurn(board, color) {
  let work = board.copy();
  if (work.turn !== color) {
    if (work.isCheck()) return null;
    work = work.pushed(NULL_MOVE);
  }
  return work;
}

/** attacked_targets: enemy pieces the piece on `sq` attacks, ascending. */
export function attackedTargets(board, sq) {
  const p = board.pieceAt(sq);
  if (p === null) return [];
  return board.attacks(sq).filter((t) => board.pieceAt(t) !== null && board.pieceAt(t).color !== p.color);
}

/** is_passed */
export function isPassed(board, sq) {
  const p = board.pieceAt(sq);
  if (p === null || p.type !== PAWN) return false;
  const file = squareFile(sq);
  const rank = squareRank(sq);
  const ahead = [];
  if (p.color === WHITE) for (let r = rank + 1; r < 8; r += 1) ahead.push(r);
  else for (let r = rank - 1; r >= 0; r -= 1) ahead.push(r);
  for (const r of ahead) {
    for (const f of [file - 1, file, file + 1]) {
      if (f >= 0 && f < 8) {
        const other = board.pieceAt(square(f, r));
        if (other !== null && other.type === PAWN && other.color !== p.color) return false;
      }
    }
  }
  return true;
}

/** file_pawns: [white pawns, black pawns] on `file`. */
export function filePawns(board, file) {
  let w = 0;
  let b = 0;
  for (let r = 0; r < 8; r += 1) {
    const p = board.pieceAt(square(file, r));
    if (p && p.type === PAWN) { if (p.color) w += 1; else b += 1; }
  }
  return [w, b];
}

const sign = (n) => (n > 0) - (n < 0);

/** _ray_beyond: the first occupied square beyond `target` on the line from `origin` through it. */
function rayBeyond(board, origin, target) {
  const df = squareFile(target) - squareFile(origin);
  const dr = squareRank(target) - squareRank(origin);
  if (df && dr && Math.abs(df) !== Math.abs(dr)) return null;
  const stepF = sign(df);
  const stepR = sign(dr);
  let f = squareFile(target) + stepF;
  let r = squareRank(target) + stepR;
  while (f >= 0 && f < 8 && r >= 0 && r < 8) {
    const sq = square(f, r);
    if (board.pieceAt(sq) !== null) return sq;
    f += stepF;
    r += stepR;
  }
  return null;
}

/** _slides_along */
function slidesAlong(p, origin, target) {
  const df = Math.abs(squareFile(target) - squareFile(origin));
  const dr = Math.abs(squareRank(target) - squareRank(origin));
  if (p.type === QUEEN) return df === 0 || dr === 0 || df === dr;
  if (p.type === ROOK) return df === 0 || dr === 0;
  if (p.type === BISHOP) return df === dr;
  return false;
}

// ------------------------------------------------------------------ facts

/** Fact: one verified statement. Data keys starting with "_" stay out of public(). */
export class Fact {
  constructor(kind, side, data = {}) {
    this.kind = kind;
    this.side = side;
    this.data = data;
  }

  public() {
    const out = { kind: this.kind, side: this.side };
    for (const [k, v] of Object.entries(this.data)) if (!k.startsWith('_')) out[k] = v;
    return out;
  }
}

/** motif_after: fork, pin, skewer, discovered attack and check made by `move` (side to move in `board`). */
export function motifAfter(board, move, side) {
  const facts = [];
  const mover = board.turn;
  const p = board.pieceAt(move.from);
  if (p === null) return facts;
  const after = board.pushed(move);
  const to = move.to;
  const moved = after.pieceAt(to);
  const check = after.isCheck();
  // Fork: the moved piece attacks two or more enemy pieces it could win (the king counts by check).
  const targets = [];
  for (const t of attackedTargets(after, to)) {
    const victim = after.pieceAt(t);
    if (victim.type === KING) targets.push(t);
    else if (victim.type !== PAWN && (VALUE[victim.type] > VALUE[moved.type] || after.attackers(victim.color, t).length === 0)) targets.push(t);
  }
  const nonKing = targets.filter((t) => after.pieceTypeAt(t) !== KING);
  if (targets.length >= 2 && nonKing.length) {
    facts.push(new Fact('fork', side, { piece: NAME[moved.type], square: squareName(to), targets: targets.map(squareName), check }));
  }
  // Pin and skewer along the moved piece's lines.
  if ([BISHOP, ROOK, QUEEN].includes(moved.type)) {
    for (const t of attackedTargets(after, to)) {
      const front = after.pieceAt(t);
      const behindSq = rayBeyond(after, to, t);
      if (behindSq === null) continue;
      const behind = after.pieceAt(behindSq);
      if (behind.color === mover) continue;
      if (front.type === KING) {
        // A skewer through the king: the king steps aside and the piece behind it is left to be taken.
        if (behind.type !== PAWN && (after.attackers(behind.color, behindSq).length === 0 || VALUE[behind.type] > VALUE[moved.type])) {
          facts.push(new Fact('skewer', side, { piece: NAME[moved.type], square: squareName(to), front: squareName(t), behind: squareName(behindSq) }));
        }
        continue;
      }
      if (behind.type === KING || VALUE[behind.type] > VALUE[front.type]) {
        if (front.type === PAWN) continue; // a pinned pawn is rarely worth a sentence
        if (after.turn === front.color && after.isLegal({ from: t, to, promotion: null })) continue; // it can simply take the pinning piece
        facts.push(new Fact('pin', side, { piece: NAME[moved.type], square: squareName(to), pinned: squareName(t), behind: squareName(behindSq), absolute: behind.type === KING }));
      } else if (VALUE[front.type] > VALUE[behind.type] && VALUE[front.type] >= 5
        && behind.type !== PAWN && after.attackers(behind.color, behindSq).length === 0) {
        facts.push(new Fact('skewer', side, { piece: NAME[moved.type], square: squareName(to), front: squareName(t), behind: squareName(behindSq) }));
      }
    }
  }
  // Discovered attack: another of the mover's long-range pieces now attacks something it did not.
  const sliders = [...after.pieces(BISHOP, mover), ...after.pieces(ROOK, mover), ...after.pieces(QUEEN, mover)].sort((a, b) => a - b);
  for (const sq of sliders) {
    if (sq === to) continue;
    const beforeTargets = new Set(attackedTargets(board, sq));
    for (const t of attackedTargets(after, sq)) {
      if (beforeTargets.has(t)) continue;
      const victim = after.pieceAt(t);
      if (!slidesAlong(after.pieceAt(sq), sq, t)) continue;
      if (victim.type === KING || (victim.type !== PAWN && (VALUE[victim.type] > VALUE[after.pieceTypeAt(sq)] || after.attackers(victim.color, t).length === 0))) {
        facts.push(new Fact('discovered', side, { piece: NAME[after.pieceTypeAt(sq)], square: squareName(sq), target: squareName(t), check: victim.type === KING, moved: squareName(to) }));
        break;
      }
    }
  }
  if (check && !facts.some((f) => ['fork', 'discovered', 'skewer'].includes(f.kind))) {
    facts.push(new Fact('check', side, { square: squareName(to) }));
  }
  return facts;
}

// ------------------------------------------------------------------ lines

/** san_of: a move in notation, with "..." in front of a black move. */
export function sanOf(board, move) {
  const san = board.san(move);
  return board.turn === WHITE ? san : `...${san}`;
}

/** Line: a line of moves played out from `start`. boards[i] is the position before moves[i]. */
export class Line {
  constructor(start, moves, boards, sans) {
    this.start = start;
    this.moves = moves;
    this.boards = boards;
    this.sans = sans;
  }

  /** Line.from_ucis: stops at the first move that is unreadable or illegal. */
  static fromUcis(start, ucis) {
    let board = start;
    const moves = [];
    const boards = [board];
    const sans = [];
    for (const uci of ucis ?? []) {
      let move;
      try {
        move = moveFromUci(uci);
      } catch (error) {
        if (error instanceof UciError) break;
        throw error;
      }
      if (!board.isLegal(move)) break;
      sans.push(board.san(move));
      board = board.pushed(move);
      moves.push(move);
      boards.push(board);
    }
    return new Line(start, moves, boards, sans);
  }

  get end() { return this.boards[this.boards.length - 1]; }

  /** settled_balance */
  settledBalance(color) {
    if (!this.moves.length) return balance(this.end, color);
    const lastBoard = this.boards[this.boards.length - 2];
    const last = this.moves[this.moves.length - 1];
    if (!lastBoard.isCapture(last)) return balance(this.end, color);
    return settled(this.end, color, last.to);
  }

  /** gain */
  gain(color) { return this.settledBalance(color) - balance(this.start, color); }

  /** numbered: "15. Nd5 Qd8 16. Nxe7+" or "15... Nd5 16. Qd2". */
  numbered() {
    const out = [];
    this.boards.slice(0, this.sans.length).forEach((board, i) => {
      const san = this.sans[i];
      if (board.turn === WHITE) out.push(`${board.fullmoveNumber}. ${san}`);
      else if (!out.length) out.push(`${board.fullmoveNumber}... ${san}`);
      else out.push(san);
    });
    return out.join(' ');
  }
}

/** settled: color's balance once the best capture available to the side to move has been played out. */
export function settled(board, color, sq = null) {
  let best = 0;
  for (const move of board.legalMoves) {
    if (board.isCapture(move) && (sq === null || move.to === sq)) best = Math.max(best, exchangeGain(board, move));
  }
  return balance(board, color) + (board.turn === color ? best : -best);
}

/** capture_forced */
export function captureForced(line, index, sq) {
  if (index === 0) return true;
  if (index !== 2) return false;
  const board = line.boards[1];
  const p = board.pieceAt(sq);
  for (const reply of board.legalMoves) {
    const next = board.pushed(reply);
    if (next.pieceAt(sq) !== p) return false;
    if (!next.legalMoves.some((m) => m.to === sq && exchangeGain(next, m) > 0)) return false;
  }
  return true;
}

/** consequential: a fork, skewer or discovered attack counts only if the line takes a piece it names. */
export function consequential(fact, line, taker) {
  const d = fact.data;
  let targets;
  if (fact.kind === 'fork') targets = d.targets;
  else if (fact.kind === 'skewer') targets = [d.behind, d.front];
  else if (fact.kind === 'discovered') {
    if (d.check) return true;
    targets = [d.target];
  } else return true;
  const squares = new Set(targets.map(parseSquare));
  return line.boards.slice(0, line.moves.length).some((b, i) => b.turn === taker && b.isCapture(line.moves[i]) && squares.has(line.moves[i].to));
}

/** first_capture_of: [index, move, square] of the first move that takes one of victim's pieces, or null. */
export function firstCaptureOf(line, victim) {
  for (let i = 0; i < line.moves.length; i += 1) {
    const board = line.boards[i];
    const move = line.moves[i];
    if (board.turn !== victim && board.isCapture(move)) {
      let sq = move.to;
      if (board.isEnPassant(move)) sq = square(squareFile(move.to), squareRank(move.from));
      return [i, move, sq];
    }
  }
  return null;
}

/** captured_types: names of victim's pieces taken along the line. */
export function capturedTypes(line, victim) {
  const names = [];
  line.moves.forEach((move, i) => {
    const board = line.boards[i];
    if (board.turn !== victim && board.isCapture(move)) names.push(board.isEnPassant(move) ? 'pawn' : NAME[board.pieceTypeAt(move.to)]);
  });
  return names;
}

// ------------------------------------------------------------------ scores

/** mate_for: moves to mate for `mover` (positive) or against it (negative), or null. */
export function mateFor(evaluation, mover) {
  if (evaluation === null || evaluation === undefined) return null;
  if (evaluation.winner !== null && evaluation.winner !== undefined) return (evaluation.winner === 'white') === (mover === WHITE) ? 0 : null;
  if (evaluation.mate === null || evaluation.mate === undefined) return null;
  return mover === WHITE ? evaluation.mate : -evaluation.mate;
}

/** eval_cp: the score in centipawns for `mover` (a mate counts as 10,000). */
export function evalCp(evaluation, mover) {
  if (evaluation === null || evaluation === undefined) return null;
  if (evaluation.winner !== null && evaluation.winner !== undefined) return (evaluation.winner === 'white') === (mover === WHITE) ? 10000 : -10000;
  let value;
  if (evaluation.mate !== null && evaluation.mate !== undefined) value = evaluation.mate > 0 ? 10000 : -10000;
  else value = evaluation.cp || 0;
  return mover === WHITE ? value : -value;
}

/** engine_agrees: does the score back a change of `pawns` of material for `mover`? */
export function engineAgrees(evaluation, mover, board, pawns) {
  const cp = evalCp(evaluation, mover);
  if (cp === null) return false;
  const surplus = cp - 100 * balance(board, mover);
  return pawns > 0 ? surplus >= 50 * pawns : surplus <= 50 * pawns;
}

// ------------------------------------------------------------------ explaining one move (facts only)

/**
 * explain_move, facts only: [playedFacts, betterFacts] for a flagged move.
 * `before` and `after` are the engine's evaluations (white's point of view).
 */
export function moveFacts(board, move, before, after, bestLine, replyLine) {
  const afterBoard = board.pushed(move);
  const better = Line.fromUcis(board, bestLine);
  const reply = Line.fromUcis(afterBoard, replyLine);
  const playedFacts = _playedFacts(board, move, afterBoard, reply, before, after, better);
  const betterFacts = better.moves.length && !sameMove(better.moves[0], move) ? _betterFacts(board, better, before) : [];
  return [playedFacts, betterFacts];
}

/** _played_facts */
function _playedFacts(board, move, afterBoard, reply, before, after, better) {
  const mover = board.turn;
  const facts = [];
  const mate = mateFor(after, mover);
  if (mate !== null && mate < 0) {
    const data = { in: -mate };
    if (reply.moves.length && reply.end.isCheckmate()) {
      data.line_mates = true;
      const lastBoard = reply.boards[reply.boards.length - 2];
      const lastMove = reply.moves[reply.moves.length - 1];
      const king = reply.end.king(mover);
      const back = king !== null ? squareRank(king) === (mover === WHITE ? 0 : 7) : false;
      if (back && [ROOK, QUEEN].includes(lastBoard.pieceTypeAt(lastMove.from)) && squareRank(lastMove.to) === squareRank(king)) data.back_rank = true;
    }
    facts.push(new Fact('allows_mate', 'played', data));
    return facts;
  }
  // Material the engine's punishing line wins from the mover.
  if (reply.moves.length) {
    let loss = balance(board, mover) - reply.settledBalance(mover);
    if (better.moves.length >= 2) loss = Math.min(loss, better.settledBalance(mover) - reply.settledBalance(mover));
    const capture = firstCaptureOf(reply, mover);
    if (loss >= 1 && capture !== null && captureForced(reply, capture[0], capture[2]) && engineAgrees(after, mover, board, -loss)) {
      const [index, capMove, sq] = capture;
      const capBoard = reply.boards[index];
      const victim = capBoard.pieceAt(sq);
      const data = {
        square: squareName(sq), piece: NAME[victim.type], loss, by: sanOf(capBoard, capMove),
        _index: index, _types: capturedTypes(reply, mover), _gained: capturedTypes(reply, !mover),
      };
      if (board.isCapture(move) && sq === move.to) data.took = !board.isEnPassant(move) ? NAME[board.pieceTypeAt(move.to)] : 'pawn';
      let how = null;
      if (index === 0 && afterBoard.pieceAt(sq) !== null) {
        if (sq === move.to) how = 'moved_piece';
        else if (board.pieceAt(sq) !== null && board.attackers(mover, sq).includes(move.from) && afterBoard.attackers(mover, sq).length === 0) how = 'defender_moved';
        else if (afterBoard.attackers(mover, sq).length === 0) how = 'undefended';
        else how = 'outnumbered';
        const turned = withTurn(board, !mover);
        if (how !== 'moved_piece' && turned !== null && threats(turned, mover).has(sq) && board.pieceAt(sq) === afterBoard.pieceAt(sq)) how = 'ignored_threat';
      }
      data.how = how;
      facts.push(new Fact('loses_material', 'played', data));
    }
    // The punishing move's own tactic, if it has one.
    for (const fact of motifAfter(afterBoard, reply.moves[0], 'played')) {
      if (fact.kind === 'discovered' && fact.data.check && !facts.some((f) => f.kind === 'loses_material')) continue;
      if (['fork', 'pin', 'skewer', 'discovered'].includes(fact.kind) && consequential(fact, reply, !mover)) {
        fact.data.by = sanOf(afterBoard, reply.moves[0]);
        facts.push(fact);
        break;
      }
    }
    for (let i = 0; i < reply.moves.length; i += 1) {
      const b = reply.boards[i];
      const m = reply.moves[i];
      if (m.promotion && b.turn !== mover) {
        facts.push(new Fact('allows_promotion', 'played', { square: squareName(m.from), by: sanOf(b, m) }));
        break;
      }
    }
  }
  // Opening habits, stated only with the engine's better move as the contrast.
  const p = board.pieceAt(move.from);
  const home = mover === WHITE ? 0 : 7;
  const best = better.moves.length ? better.moves[0] : null;
  const bestPiece = best !== null ? board.pieceAt(best.from) : null;
  const bestDevelops = best !== null && [KNIGHT, BISHOP].includes(bestPiece.type) && squareRank(best.from) === home;
  if (p.type === KNIGHT && [0, 7].includes(squareFile(move.to)) && !board.isCapture(move)) {
    const reach = afterBoard.attacks(move.to).length;
    if (best !== null && bestPiece.type === KNIGHT && ![0, 7].includes(squareFile(best.to))) {
      const other = board.pushed(best);
      const betterReach = other.attacks(best.to).length;
      if (betterReach > reach) {
        facts.push(new Fact('knight_rim', 'played', { square: squareName(move.to), reach, better_square: squareName(best.to), better_reach: betterReach }));
      }
    }
  }
  if (board.fullmoveNumber <= 10 && p.type === QUEEN && !board.isCapture(move) && bestDevelops) {
    const data = { square: squareName(move.to) };
    if (reply.moves.length && reply.boards[1].attacks(reply.moves[0].to).includes(move.to)) data.chased_by = sanOf(reply.boards[0], reply.moves[0]);
    facts.push(new Fact('early_queen', 'played', data));
  } else if (board.fullmoveNumber <= 10 && [KNIGHT, BISHOP].includes(p.type) && squareRank(move.from) !== home
    && !board.isCapture(move) && bestDevelops) {
    facts.push(new Fact('same_piece_twice', 'played', { piece: NAME[p.type], square: squareName(move.to) }));
  }
  // Giving up castling with a king move while castling was possible.
  if (board.pieceTypeAt(move.from) === KING && !board.isCastling(move) && board.hasCastlingRights(mover)
    && better.moves.length && board.isCastling(better.moves[0])) {
    facts.push(new Fact('gives_up_castling', 'played', {}));
  }
  return facts;
}

/** _better_facts (without the praise option, which the classifier never uses) */
function _betterFacts(board, line, before) {
  const facts = [];
  if (!line.moves.length) return facts;
  const mover = board.turn;
  const move = line.moves[0];
  const after = line.boards[1];
  const mate = mateFor(before, mover);
  if (after.isCheckmate()) return [new Fact('mates', 'better', { in: 1 })];
  if (mate !== null && mate > 0) {
    const data = { in: mate };
    if (line.end.isCheckmate()) data.line_mates = true;
    facts.push(new Fact('forces_mate', 'better', data));
  }
  const motifs = motifAfter(board, move, 'better');
  const gain = line.gain(mover);
  if (gain >= 1 && capturedTypes(line, !mover).length && engineAgrees(before, mover, board, gain)) {
    const data = { gain, _types: capturedTypes(line, !mover), _given: capturedTypes(line, mover) };
    if (board.isCapture(move)) {
      let sq = move.to;
      if (board.isEnPassant(move)) sq = square(squareFile(move.to), squareRank(move.from));
      data.takes = squareName(sq);
      data.taken = NAME[board.pieceTypeAt(sq)];
    }
    facts.push(new Fact('wins_material', 'better', data));
  }
  const confirmed = facts.some((f) => f.kind === 'wins_material');
  for (const fact of motifs) {
    if (fact.kind === 'check' && facts.length) continue;
    if (['fork', 'skewer', 'discovered'].includes(fact.kind) && !(confirmed && consequential(fact, line, mover))) continue;
    facts.push(fact);
  }
  // A piece that was under attack and is now safe.
  const turned = withTurn(board, !mover);
  if (turned !== null) {
    const danger = threats(turned, mover);
    if (danger.has(move.from) && board.pieceTypeAt(move.from) !== PAWN) {
      const turnedAfter = withTurn(after, !mover);
      const taken = board.pieceTypeAt(move.to);
      if (board.isCapture(move) && taken !== null && VALUE[taken] === VALUE[board.pieceTypeAt(move.from)]
        && line.moves.length >= 2 && line.moves[1].to === move.to) {
        facts.push(new Fact('trades_instead', 'better', { piece: NAME[board.pieceTypeAt(move.from)], for: NAME[taken], square: squareName(move.to) }));
      } else if (turnedAfter !== null && !threats(turnedAfter, mover).has(move.to)) {
        facts.push(new Fact('saves_piece', 'better', { square: squareName(move.from), piece: NAME[board.pieceTypeAt(move.from)], to: squareName(move.to) }));
      }
    }
  }
  // Quieter reasons, only when no tactic was found.
  if (!facts.some((f) => ['forces_mate', 'wins_material', 'fork', 'pin', 'skewer', 'discovered', 'saves_piece'].includes(f.kind))) {
    facts.push(..._quietFacts(board, move, after));
  }
  // Trading down when ahead.
  const lead = balance(board, mover);
  if (lead >= 3 && board.isCapture(move) && line.moves.length >= 2 && line.moves[1].to === move.to) {
    const taken = board.pieceTypeAt(move.to);
    if (taken !== null && taken !== PAWN) {
      facts.push(new Fact('trade_when_ahead', 'better', { lead, piece: NAME[taken], square: squareName(move.to) }));
    }
  }
  return facts;
}

/** _quiet_facts */
function _quietFacts(board, move, after) {
  const mover = board.turn;
  const facts = [];
  const p = board.pieceAt(move.from);
  if (board.isCastling(move)) {
    const king = board.king(mover);
    const [w, b] = filePawns(board, squareFile(king));
    const own = mover === WHITE ? w : b;
    const data = { file: 'abcdefgh'[squareFile(king)] };
    if (own === 0) data.open = (w + b) === 0;
    facts.push(new Fact('castles', 'better', data));
    return facts;
  }
  const advanced = mover === WHITE ? squareRank(move.to) >= 4 : squareRank(move.to) <= 3;
  if (p.type === PAWN && (move.promotion || (advanced && isPassed(after, move.to)))) {
    const rank = squareRank(move.to);
    const seventh = rank === (mover === WHITE ? 6 : 1);
    facts.push(new Fact('passed_pawn', 'better', { square: squareName(move.to), promotes: !!move.promotion, seventh }));
    return facts;
  }
  const home = mover === WHITE ? 0 : 7;
  if (board.fullmoveNumber <= 12 && [KNIGHT, BISHOP].includes(p.type) && squareRank(move.from) === home) {
    facts.push(new Fact('develops', 'better', { piece: NAME[p.type], to: squareName(move.to) }));
  }
  if (board.fullmoveNumber <= 15 && p.type === PAWN && CENTRE.includes(move.to)) {
    facts.push(new Fact('centre', 'better', { square: squareName(move.to) }));
  }
  return facts;
}

export { moveUci };
