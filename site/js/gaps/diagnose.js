// One cause for one flagged move (#355, story GF-1).
//
// diagnose(record) says why a move was a mistake: one primary cause, the group it belongs to, one plain
// sentence and the board facts behind it. It is meant to replace the three classifiers that answer this
// question today (classify.js, themes.js and report/mistakes.js) and disagree; no page uses it yet.
//
// The rules it keeps:
//   * A cause is claimed only when the board and the engine's two stored lines prove it: the better line
//     from the position, and the reply line after the move. The rest is "other". A wrong cause is worse.
//   * When a move did two things wrong, the one that moved more material is the cause.
//   * Material is counted cautiously. The stored lines are four plies long and can stop in the middle of an
//     exchange, so a capture still open at the end of a line is counted against the claim.
//   * The phase of the game (opening, middlegame, ending), a win that slipped and a low clock are recorded
//     next to the cause. They say when a mistake happened or what it cost, not why.
//
// It takes both record shapes: the stored one (snake_case, MoveRecord.public()) and the MoveRecord of
// analyse.js. No DOM, no engine, no clock, no network: the same record always gives the same answer.

import {
  Position, WHITE, PAWN, KNIGHT, BISHOP, ROOK, QUEEN, KING, moveFromUci, sameMove, square, squareFile, squareRank,
  squareName, parseSquare,
} from './board.js';
import {
  Line, NAME, VALUE, balance, consequential, evalCp, exchangeGain, isPassed, motifAfter, moveFacts,
  sanOf, threats, withTurn,
} from './facts.js';
import { GAP_TYPES, OPENING_MOVES, TIME_TROUBLE_SHARE, shelter } from './classify.js';
import { evalsOf } from './themes.js';

/** The groups a cause can belong to: the gap types of classify.js, and four that it has no name for. */
export const PARENTS = [...GAP_TYPES, 'bad_trade', 'missed_defence', 'piece_activity', 'pawn_play'];

/** Every cause and its group. The order is not a ranking; diagnose() decides which one is primary. */
export const CAUSES = {
  // mates, read off a line that ends in checkmate
  missed_mate: 'missed_tactic',
  allowed_mate: 'king_safety',
  back_rank_mate: 'king_safety',
  // material lost in the reply line
  hung_piece: 'hung_piece',
  missed_defence: 'missed_defence',
  bad_trade: 'bad_trade',
  unsound_sacrifice: 'bad_trade',
  trapped_piece: 'piece_activity',
  allowed_fork: 'missed_tactic',
  allowed_pin: 'missed_tactic',
  allowed_skewer: 'missed_tactic',
  allowed_discovered: 'missed_tactic',
  allowed_combination: 'missed_tactic',
  allowed_promotion: 'pawn_play',
  lost_pawn: 'pawn_play',
  // material won in the better line
  missed_capture: 'hung_piece',
  missed_fork: 'missed_tactic',
  missed_pin: 'missed_tactic',
  missed_skewer: 'missed_tactic',
  missed_discovered: 'missed_tactic',
  missed_trap: 'missed_tactic',
  missed_combination: 'missed_tactic',
  missed_promotion: 'pawn_play',
  missed_quiet_win: 'threw_away_win',
  // no material changes hands
  wrong_capture: 'bad_trade',
  exposed_king: 'king_safety',
  lost_castling: 'king_safety',
  lost_ending: 'bad_trade',
  missed_trade: 'bad_trade',
  missed_prevention: 'missed_defence',
  pawn_weakness: 'pawn_play',
  missed_passed_pawn: 'pawn_play',
  passive_piece: 'piece_activity',
  missed_ending_win: 'threw_away_win',
  low_clock: 'time_trouble',
  other: 'other',
};

/** Expected scores of the player (0 to 1), as in report/mistakes.js: winning, no longer winning, lost, was not lost. */
export const WON = 0.8;
export const NOT_WON = 0.6;
export const LOST = 0.25;
export const WAS_FINE = 0.4;
/** An ending: each side has at most this much besides pawns and the king. */
export const ENDING_PIECES = 10;
/** A piece is passive when the engine's square for it reaches at least this many more safe squares, and twice as many. */
export const REACH_GAP = 4;
/** Material (pawns) a line without a named pattern must move before it is called a combination. */
export const COMBINATION = 2;

/** The engine's score must move by at least this many centipawns for each pawn of material a claim names, up to SCORE_ENOUGH. */
export const SCORE_PER_PAWN = 50;
export const SCORE_ENOUGH = 150;
/** One pawn does not explain a score that moved by more than this many centipawns. */
export const PAWN_EXPLAINS = 300;

const TACTICS = ['fork', 'skewer', 'discovered', 'pin'];

const pawns = (n) => (n === 1 ? 'a pawn' : `${n} pawns`);
const article = (name) => `${/^[aeiou]/.test(name) ? 'an' : 'a'} ${name}`;
const pts = (n) => Math.round(n * 100);
const pieceMaterial = (board, color) => board.pieceMap()
  .reduce((sum, [, p]) => (p.color === color && p.type !== PAWN ? sum + VALUE[p.type] : sum), 0);
const isEnding = (board) => pieceMaterial(board, true) <= ENDING_PIECES && pieceMaterial(board, false) <= ENDING_PIECES;
const captureSquare = (board, move) => (board.isEnPassant(move) ? square(squareFile(move.to), squareRank(move.from)) : move.to);
const isQuiet = (board, move) => !board.isCapture(move) && !move.promotion && !board.pushed(move).isCheck();

/** Both record shapes as one. */
function read(r) {
  const pick = (snake, camel) => r[snake] ?? r[camel];
  const before = pick('expected_before', 'expectedBefore');
  const after = pick('expected_after', 'expectedAfter');
  const drop = Number.isFinite(r.drop) ? r.drop : before - after;
  return {
    fen: r.fen, move: r.move, drop: Number.isFinite(drop) ? drop : null, clock: r.clock ?? null, result: r.result ?? 'unknown',
    best_line: pick('best_line', 'bestLine') ?? [], reply_line: pick('reply_line', 'replyLine') ?? [],
    expected_before: before, expected_after: after,
    move_number: pick('move_number', 'moveNumber'), initial_clock: pick('initial_clock', 'initialClock') ?? null,
  };
}

// ------------------------------------------------------------------ material, counted cautiously

/** How many captures deep an open exchange is followed. */
const QUIET_DEPTH = 6;

/**
 * `color`'s material balance once the captures on the board are played out: each side takes what pays, anywhere on the
 * board, or stops. (settled() in facts.js plays out one square; two pieces can hang at the end of a line.)
 */
export function quietBalance(board, color) {
  const best = resolve(board, -Infinity, Infinity, QUIET_DEPTH);
  return board.turn === color ? best : -best;
}

function resolve(board, low, high, depth) {
  const stop = balance(board, board.turn);
  let best = stop;
  if (depth === 0 || best >= high) return best;
  let floor = Math.max(low, best);
  const captures = board.legalMoves.filter((m) => board.isCapture(m))
    .map((m) => ({ m, gain: VALUE[board.pieceTypeAt(m.to)] || 1, cost: VALUE[board.pieceTypeAt(m.from)] }))
    .sort((a, b) => b.gain - a.gain || a.cost - b.cost);
  for (const { m, gain } of captures) {
    if (!m.promotion && stop + gain <= floor) continue; // even for free it would not be enough
    best = Math.max(best, -resolve(board.pushed(m), -high, -floor, depth - 1));
    floor = Math.max(floor, best);
    if (best >= high) break;
  }
  return best;
}

/**
 * The least material `color` can be said to have at the end of a line. The other side's open captures are played out. Its
 * own are not counted, except taking back on the square of the last move: the line does not show them. And a sacrifice the
 * other side ends the line with is not taken to be a gift: it could have left it, so the lower count holds.
 */
function atLeast(line, color) {
  if (!line.moves.length || line.end.turn !== color) return quietBalance(line.end, color);
  const end = Math.min(line.settledBalance(color), quietBalance(line.end, color));
  const last = line.moves[line.moves.length - 1];
  const board = line.boards[line.moves.length - 1];
  return board.isCapture(last) && exchangeGain(board, last) < 0 ? Math.min(end, quietBalance(board, color)) : end;
}

/** The most `color` can be said to have: what is left when the other side is counted at its least. */
const atMost = (line, color) => -atLeast(line, !color);

/** A piece with nowhere to go: it is attacked, and on every square it can reach it would be lost for less. */
function isTrapped(board, sq) {
  const p = board.pieceAt(sq);
  if (!p || p.type === PAWN || p.type === KING || p.color !== board.turn) return false;
  const turned = withTurn(board, !p.color);
  if (turned === null || !threats(turned, p.color).has(sq)) return false;
  return board.legalMoves.filter((m) => m.from === sq).every((m) => {
    const taken = board.pieceAt(m.to);
    const next = board.pushed(m);
    return (threats(next, p.color).get(m.to) ?? 0) > (taken ? VALUE[taken.type] : 0);
  });
}

/** The same position with `color` to move, also when the other king is in check (withTurn() has no answer there). */
const handTo = (board, color) => (board.turn === color ? board
  : new Position(board.squares.slice(), color, { ...board.castling }, null, 0, board.fullmoveNumber));

/**
 * Is something still open for `side` at the end of a line: could it, with the move, win material with a capture that the
 * count does not hold yet, or fork two pieces from a square where the forking piece is safe? Then a count of material at
 * the end proves nothing.
 */
function hasThreat(board, side) {
  const turned = handTo(board, side);
  if (board.turn !== side && threats(turned, !side).size > 0) return true;
  return turned.legalMoves.some((m) => motifAfter(turned, m, '').some((f) => f.kind === 'fork')
    && !threats(turned.pushed(m), side).has(m.to));
}

/**
 * What `color`, to move at the end of a line, will still lose there: a piece it cannot save because it is in check or the
 * piece has no safe square, or the lesser of two pieces attacked at once. (With the other side to move, atLeast() has
 * counted it.)
 */
function stillLoses(board, color) {
  if (board.turn !== color) return 0;
  const open = [...threats(handTo(board, !color), color)].sort((a, b) => b[1] - a[1]);
  const doomed = open.filter(([sq]) => board.isCheck() || isTrapped(board, sq)).map(([, gain]) => gain);
  return Math.max(0, open[1]?.[1] ?? 0, ...doomed);
}

/** The first capture `side` makes in a line: {index, sq, piece}, or null. */
function firstTake(line, side) {
  const index = line.moves.findIndex((m, i) => line.boards[i].turn === side && line.boards[i].isCapture(m));
  if (index < 0) return null;
  const sq = captureSquare(line.boards[index], line.moves[index]);
  return { index, sq, piece: line.boards[index].pieceAt(sq) };
}

/**
 * The tactic `side` starts a line with, if the line collects on it: a Fact, or null.
 * A pin counts only when the line takes the pinned piece or the one behind it, a discovered check only when the time it
 * wins is used for a capture.
 */
function tacticOf(line, side) {
  const found = motifAfter(line.start, line.moves[0], '');
  for (const kind of TACTICS) {
    const hit = found.find((f) => {
      if (f.kind !== kind) return false;
      if (kind === 'discovered') return f.data.check ? line.moves.length > 2 && line.boards[2].isCapture(line.moves[2]) : takes(line, side, [f.data.target]);
      return kind === 'pin' ? takes(line, side, [f.data.pinned, f.data.behind]) : consequential(f, line, side);
    });
    if (hit) return hit;
  }
  return null;
}

/** Does `side` capture a piece on one of these squares later in the line than its first move? */
const takes = (line, side, names) => line.moves.some((m, i) => i > 0 && line.boards[i].turn === side && line.boards[i].isCapture(m)
  && names.includes(squareName(m.to)));

const TACTIC_WORDS = {
  fork: (d) => `a fork by the ${d.piece} on ${d.square} (it attacks ${d.targets.join(' and ')})`,
  skewer: (d) => `a skewer by the ${d.piece} on ${d.square} (${d.front}, with ${d.behind} behind it)`,
  discovered: (d) => (d.check ? `a discovered check from the ${d.piece} on ${d.square}` : `a discovered attack by the ${d.piece} on ${d.square} against ${d.target}`),
  pin: (d) => `a pin by the ${d.piece} on ${d.square} (${d.pinned}, with ${d.behind} behind it)`,
};

/** A promotion by `side` in a line whose new piece is not taken straight back, in notation, or null. */
function promotionIn(line, side) {
  const i = line.moves.findIndex((m, k) => m.promotion && line.boards[k].turn === side);
  if (i < 0 || (line.moves[i + 1] && line.moves[i + 1].to === line.moves[i].to)) return null;
  return line.sans[i];
}

// ------------------------------------------------------------------ what the rules look at

function context(r) {
  const board = Position.fromFen(r.fen);
  const move = moveFromUci(r.move);
  if (!board.isLegal(move)) return null;
  const mover = board.turn;
  const after = board.pushed(move);
  const better = Line.fromUcis(board, r.best_line);
  const reply = Line.fromUcis(after, r.reply_line);
  const [evalBefore, evalAfter] = evalsOf(r, mover === WHITE);
  const best = better.moves.length && !sameMove(better.moves[0], move) ? better.moves[0] : null;
  const now = balance(board, mover);
  const c = {
    r, board, move, mover, after, better, reply, best,
    san: board.san(move), type: board.pieceTypeAt(move.from), capture: board.isCapture(move),
    taken: board.isCapture(move) ? board.pieceTypeAt(captureSquare(board, move)) : null,
    now, lost: 0, missed: 0, lostWhole: 0, wonWhole: 0,
  };
  // Material the reply line takes from the player, and material the better line wins: each only as far as the two lines
  // differ (the whole amounts are kept for the sentences), and only when the engine's score moved enough to match (and, for a single pawn, not far more than a pawn).
  const swing = evalCp(evalBefore, mover) - evalCp(evalAfter, mover);
  c.swing = swing;
  const fits = (n, whole) => n >= 1 && swing >= Math.min(SCORE_ENOUGH, SCORE_PER_PAWN * n) && (whole > 1 || swing <= PAWN_EXPLAINS);
  const kept = reply.moves.length ? atMost(reply, mover) : now;
  const could = best && better.moves.length ? atLeast(better, mover) : null;
  if (reply.moves.length) {
    const lost = Math.min(now - kept, could === null || better.moves.length < 2 ? Infinity : could - kept);
    if (fits(lost, now - kept)) { c.lost = lost; c.lostWhole = now - kept; }
  }
  if (could !== null) {
    const missed = Math.min(could - now, could - kept);
    if (fits(missed, could - now)) { c.missed = missed; c.wonWhole = could - now; }
  }
  return c;
}

const claim = (cause, reason, facts = {}) => ({ cause, reason, facts });

// ------------------------------------------------------------------ mates

/** At this expected score for the side that mates, a mate one move past the end of the line is believed. */
const MATE_SCORE = 0.99;

/**
 * The line, if it ends in checkmate by `mater`; the line with the mating move added, if it stops one move short of one and
 * the engine's score for `mater` is that of a mate; else null.
 */
function matingLine(line, mater, score) {
  if (!line.moves.length) return null;
  if (line.end.isCheckmate()) return line.end.turn === mater ? null : line;
  if (line.end.turn !== mater || !(score >= MATE_SCORE)) return null;
  const last = line.end.legalMoves.find((m) => line.end.pushed(m).isCheckmate());
  if (!last) return null;
  return new Line(line.start, [...line.moves, last], [...line.boards, line.end.pushed(last)], [...line.sans, line.end.san(last)]);
}

const mateLength = (line, mater) => line.boards.slice(0, -1).filter((b) => b.turn === mater).length;

/** A rook or queen mates along the home rank of a king whose own pieces fill every square in front of it. */
function isBackRank(line, victim) {
  const king = line.end.king(victim);
  const last = line.moves[line.moves.length - 1];
  if (squareRank(king) !== (victim === WHITE ? 0 : 7) || squareRank(last.to) !== squareRank(king)) return false;
  if (![ROOK, QUEEN].includes(line.end.pieceTypeAt(last.to))) return false;
  const front = squareRank(king) + (victim === WHITE ? 1 : -1);
  return [-1, 0, 1].map((d) => squareFile(king) + d).filter((f) => f >= 0 && f < 8)
    .every((f) => line.end.pieceAt(square(f, front))?.color === victim);
}

function missedMate(c) {
  const line = c.best ? matingLine(c.better, c.mover, c.r.expected_before) : null;
  if (line === null) return null;
  const length = mateLength(line, c.mover);
  return claim('missed_mate', `${c.san} missed mate in ${length}: ${line.numbered()}.`, { mate: length, line: line.numbered() });
}

function allowedMate(c) {
  const line = matingLine(c.reply, !c.mover, 1 - c.r.expected_after);
  if (line === null) return null;
  const length = mateLength(line, !c.mover);
  const back = isBackRank(line, c.mover);
  return claim(back ? 'back_rank_mate' : 'allowed_mate', `${c.san} allowed ${back ? 'a back-rank mate' : 'mate'} in ${length}: ${line.numbered()}.`,
    { mate: length, line: line.numbered() });
}

// ------------------------------------------------------------------ material lost

function lostMaterial(c) {
  if (!c.lost) return null;
  const { board, after, mover, move, reply, san, lost, lostWhole } = c;
  const first = reply.moves[0];
  const line = reply.numbered();
  const by = sanOf(after, first);
  const facts = { material: lostWhole, difference: lost, by, line };
  const take = firstTake(reply, !mover);

  const promoted = promotionIn(reply, !mover);
  if (promoted) return claim('allowed_promotion', `${san} let a pawn promote: ${line}.`, { ...facts, promotes: promoted });

  if (take && take.index === 0) {
    const gain = exchangeGain(after, first);
    const name = NAME[take.piece.type];
    const on = squareName(take.sq);
    const here = { ...facts, square: on, piece: name, exchange: gain };
    // The exchange on this one square has to match the loss, give or take half. Far less: the cause is what comes after it.
    // Far more: the better line loses that piece too, so leaving it there was not the mistake.
    const net = c.capture && take.sq === move.to ? gain - VALUE[c.taken] : gain;
    // And one pawn does not explain a score that moved by far more.
    const tooSmall = take.piece.type === PAWN && gain === 1 && c.swing > PAWN_EXPLAINS;
    if (!tooSmall && net >= 1 && net * 2 >= lost && lost * 2 >= net) {
      if (take.sq === move.to && c.capture) {
        const got = NAME[c.taken];
        if (c.taken === PAWN && take.piece.type !== PAWN) {
          // The whole piece went for a pawn, or the other side is taken back in turn and only part of it is lost.
          return net === VALUE[take.piece.type] - 1
            ? claim('unsound_sacrifice', `${san} gave up the ${name} for a pawn: ${by} takes it, and the engine's line (${line}) does not win it back.`, { ...here, took: got })
            : claim('bad_trade', `${san} started an exchange on ${on} that costs you ${pawns(net)} of material: ${line}.`, { ...here, took: got });
        }
        return claim('bad_trade', `${san} gave the ${name} for ${article(got)}: after ${by} the exchange on ${on} costs you ${pawns(net)} of material.`, { ...here, took: got });
      }
      if (take.piece.type === PAWN) {
        return claim('lost_pawn', `${san} let the pawn on ${on} go: ${by} takes it and wins ${pawns(gain)} of material.`, here);
      }
      if (take.sq === move.to) {
        return claim('hung_piece', `${san} put the ${name} on ${on}, where ${by} takes it and wins ${pawns(gain)} of material.`, { ...here, how: 'moved_piece' });
      }
      const turned = withTurn(board, !mover);
      const already = turned !== null && threats(turned, mover).has(take.sq);
      if (already || turned === null) {
        // A defence was missed only if the engine's move is one: after it, the piece can no longer be won.
        const saved = already && c.best && (threats(c.better.boards[1], mover).get(c.best.from === take.sq ? c.best.to : take.sq) ?? 0) === 0;
        if (saved) {
          return claim('missed_defence', `The ${name} on ${on} was already attacked and ${san} did not save it: ${by} wins ${pawns(gain)} of material. ${c.better.sans[0]} kept it safe.`, { ...here, how: 'ignored_threat', defence: c.better.sans[0] });
        }
        return claim('hung_piece', `${san} left the ${name} on ${on} to be taken: ${by} wins ${pawns(gain)} of material.`, { ...here, how: already ? 'ignored_threat' : 'left_there' });
      }
      const guarded = board.attackers(mover, take.sq).includes(move.from) && !after.attackers(mover, take.sq).includes(move.to);
      const what = guarded ? `moved a defender of the ${name} on ${on} away` : `left the ${name} on ${on} open to capture`;
      return claim('hung_piece', `${san} ${what}: ${by} wins ${pawns(gain)} of material.`, { ...here, how: guarded ? 'defender_moved' : 'left_open' });
    }
  }

  // From here on the claim rests on the count at the end of the reply line: only what still holds there is claimed.
  const open = stillLoses(reply.end, !mover);
  const kept = lostWhole - open;
  if (lost - open < 1) return null;
  const tactic = tacticOf(reply, !mover);
  if (tactic) {
    const data = { ...facts, material: kept, difference: lost - open, tactic: tactic.public() };
    return claim(`allowed_${tactic.kind}`, `${san} allowed ${TACTIC_WORDS[tactic.kind](tactic.data)}: ${line} wins ${pawns(kept)} of material.`, data);
  }

  // Trapped: attacked after the reply, no square to go to, and taken in the line; not when it is only exchanged there.
  const gone = take && (lost - open) * 2 >= VALUE[take.piece.type];
  if (gone && take.index === 2 && isTrapped(reply.boards[1], take.sq)) {
    const name = NAME[take.piece.type];
    const on = squareName(take.sq);
    return claim('trapped_piece', `${san} left the ${name} on ${on} without a safe square: ${by} attacks it and it is lost (${line}).`, { ...facts, square: on, piece: name });
  }
  // Attacked before the move, still there after it, and taken two plies later.
  if (gone && take.index === 2 && take.piece.type !== PAWN && board.pieceAt(take.sq) === take.piece && after.pieceAt(take.sq) === take.piece) {
    const turned = withTurn(board, !mover);
    const saved = c.best && (threats(c.better.boards[1], mover).get(c.best.from === take.sq ? c.best.to : take.sq) ?? 0) === 0;
    if (saved && turned !== null && threats(turned, mover).has(take.sq)) {
      const name = NAME[take.piece.type];
      const on = squareName(take.sq);
      return claim('missed_defence', `The ${name} on ${on} was already attacked and ${san} did not save it: ${reply.sans[2]} takes it (${line}). ${c.better.sans[0]} kept it safe.`, { ...facts, square: on, piece: name, how: 'ignored_threat', defence: c.better.sans[0] });
    }
  }
  // No pattern to name: the count is all there is, so nothing may be open for the player at the end.
  if (hasThreat(reply.end, mover)) return null;
  if (lost >= COMBINATION) {
    return claim('allowed_combination', `${san} allowed a line that wins ${pawns(lostWhole)} of material: ${line}.`, facts);
  }
  // One pawn, when that explains the score: name the pawn that is taken and not won back on the same square.
  if (c.swing > PAWN_EXPLAINS) return null;
  const at = reply.moves.findIndex((m, i) => reply.boards[i].turn !== mover && reply.boards[i].isCapture(m)
    && reply.boards[i].pieceTypeAt(captureSquare(reply.boards[i], m)) === PAWN && reply.moves[i + 1]?.to !== m.to);
  if (at >= 0) {
    const on = squareName(captureSquare(reply.boards[at], reply.moves[at]));
    return claim('lost_pawn', `${san} costs a pawn: in the engine's line the pawn on ${on} is taken (${line}).`, { ...facts, square: on, piece: 'pawn' });
  }
  return null;
}

// ------------------------------------------------------------------ material missed

function missedMaterial(c) {
  if (!c.missed) return null;
  const { board, better, best, mover, san, missed, wonWhole } = c;
  const line = better.numbered();
  const bestSan = better.sans[0];
  const facts = { material: wonWhole, difference: missed, best: bestSan, line };
  // Both moves take on the same square: the choice of piece was the mistake.
  if (c.capture && best.to === c.move.to) return null; // wrongCapture says it
  const promoted = promotionIn(better, mover);
  if (promoted) return claim('missed_promotion', `${san} missed a promotion: ${line}.`, { ...facts, promotes: promoted });
  if (board.isCapture(best)) {
    const gain = exchangeGain(board, best);
    if (gain >= 1 && gain * 2 >= missed && missed * 2 >= gain) {
      const sq = captureSquare(board, best);
      const name = NAME[board.pieceTypeAt(sq)];
      return claim('missed_capture', `${san} missed a capture: ${bestSan} takes the ${name} on ${squareName(sq)} and wins ${pawns(gain)} of material.`,
        { ...facts, square: squareName(sq), piece: name, exchange: gain });
    }
  }
  // From here on the claim rests on the count at the end of the better line: only what still holds there is claimed, and a
  // line that is said to come out ahead must not be one the engine scores as about equal.
  const equal = !(c.r.expected_before > NOT_WON);
  const open = stillLoses(better.end, mover);
  const more = missed - open;
  const kept = wonWhole - open;
  if (more < 1 || (equal && c.now + kept > 0)) return null;
  facts.material = kept;
  facts.difference = more;
  // When the move played wins something too, say how much more the better line wins.
  const wins = more < kept ? `comes out ${pawns(more)} of material ahead of it` : `wins ${pawns(more)} of material`;
  const tactic = tacticOf(better, mover);
  if (tactic) {
    return claim(`missed_${tactic.kind}`, `${san} missed ${TACTIC_WORDS[tactic.kind](tactic.data)}: ${line} ${wins}.`, { ...facts, tactic: tactic.public() });
  }
  const take = firstTake(better, mover);
  if (take && take.index === 2 && more * 2 >= VALUE[take.piece.type] && isTrapped(better.boards[1], take.sq)) {
    const name = NAME[take.piece.type];
    return claim('missed_trap', `${san} missed trapping the ${name} on ${squareName(take.sq)}: ${line}.`, { ...facts, square: squareName(take.sq), piece: name });
  }
  if (more < COMBINATION || equal || hasThreat(better.end, !mover)) return null;
  if (isQuiet(board, best)) {
    return claim('missed_quiet_win', `${san} missed the quiet ${bestSan}, which ${wins}: ${line}.`, facts);
  }
  return claim('missed_combination', `${san} missed a line that ${wins}: ${line}.`, facts);
}

// ------------------------------------------------------------------ no material changes hands

/** The player and the engine both take on the same square, with different pieces. */
function wrongCapture(c) {
  if (!c.best || !c.capture || c.best.to !== c.move.to || c.best.from === c.move.from) return null;
  const [used, better] = [NAME[c.type], NAME[c.board.pieceTypeAt(c.best.from)]];
  const on = squareName(c.move.to);
  const which = used === better ? `the other ${better} (from ${squareName(c.best.from)})` : `the ${better}`;
  return claim('wrong_capture', `${c.san} took on ${on} with the wrong piece: the engine takes with ${which}, ${c.better.sans[0]}.`,
    { square: on, used, better, best: c.better.sans[0] });
}

/** The move swaps pieces of equal value and the engine did not want the swap. */
function badTrade(c) {
  const { board, after, move, reply, better, san, r } = c;
  if (!c.capture || !c.best || !reply.moves.length || c.taken === PAWN) return null;
  const back = reply.moves[0];
  if (back.to !== move.to || !after.isCapture(back) || VALUE[c.taken] !== VALUE[c.type]) return null;
  if (better.moves.some((m, i) => better.boards[i].turn === c.mover && better.boards[i].isCapture(m) && m.to === move.to)) return null;
  // The better move starts a forcing line that the stored plies cut off: what it wins is the cause, and it is not shown.
  const forcing = board.isCapture(better.moves[0]) || better.boards[1].isCheck();
  if (forcing && (atLeast(better, c.mover) < c.now || hasThreat(better.end, c.mover))) return null;
  const on = squareName(move.to);
  const facts = { square: on, piece: NAME[c.type], took: NAME[c.taken], by: reply.sans[0], best: better.sans[0], line: reply.numbered() };
  if (!isEnding(board) && isEnding(reply.boards[1]) && r.expected_before >= WAS_FINE && r.expected_after <= LOST) {
    return claim('lost_ending', `${san} and ${reply.sans[0]} trade into an ending with few pieces left that the engine scores as lost (${pts(r.expected_before)} points before, ${pts(r.expected_after)} after).`, facts);
  }
  return claim('bad_trade', `${san} traded the ${NAME[c.type]} for the ${NAME[c.taken]} on ${on}. The engine plays ${better.sans[0]} instead${r.drop === null ? '' : `; the trade cost ${pts(r.drop)} points`}.`, facts);
}

/** `line` played from the position with the moved piece still on its old square: how many moves are still legal checks or takes. */
function stillWorks(c, index) {
  const squares = c.after.squares.slice();
  squares[c.move.from] = squares[c.move.to];
  squares[c.move.to] = null;
  let board = new Position(squares, c.after.turn, { ...c.board.castling }, null, 0, c.after.fullmoveNumber);
  for (let i = 0; i <= index; i += 1) {
    const m = c.reply.moves[i];
    if (!board.isLegal(m)) return false;
    board = board.pushed(m);
  }
  return board.isCheck();
}

/**
 * The move bared the king: a shelter pawn moved or the king stepped out, and the reply line gives a check that would not
 * be there with that pawn or king still on its old square.
 */
function exposedKing(c) {
  const { board, move, after, mover, reply, san } = c;
  let how = null;
  if (c.type === PAWN && !c.capture && shelter(after, mover) < shelter(board, mover)) how = 'moved a pawn that sheltered the king';
  else if (c.type === KING && !board.isCastling(move) && !isEnding(board)) how = board.hasCastlingRights(mover) ? 'moved the king and gave up castling' : `moved the king to ${squareName(move.to)}`;
  if (how === null) return null;
  const index = reply.moves.findIndex((m, i) => reply.boards[i].turn !== mover && reply.boards[i + 1].isCheck());
  // A king that stepped into a check is checked at once; for a pawn the king must not have moved in between.
  if (index < 0 || (c.type === KING && index > 0) || reply.boards[index].king(mover) !== after.king(mover) || stillWorks(c, index)) return null;
  const same = c.better.moves.some((m, i) => sameMove(m, reply.moves[index]) && c.better.boards[i + 1].isCheck());
  if (same) return null; // the better line meets the same check
  return claim('exposed_king', `${san} ${how}, which makes the check ${reply.sans[index]} possible (${reply.numbered()}).`,
    { king: squareName(after.king(mover)), check: reply.sans[index], line: reply.numbered() });
}

/**
 * A king move that gives up castling, when the better line keeps the right or castles. Not when the king was in check (it
 * may have had to move) and not when the reply line takes something: then castling is not the main cost.
 */
function lostCastling(c) {
  const { board, move, mover, better, san } = c;
  if (!c.best || c.type !== KING || board.isCastling(move) || !board.hasCastlingRights(mover) || isEnding(board)) return null;
  if (board.isCheck() || firstTake(c.reply, !mover)) return null;
  const castled = better.moves.some((m, i) => better.boards[i].turn === mover && better.boards[i].isCastling(m));
  if (!castled && !better.end.hasCastlingRights(mover)) return null;
  return claim('lost_castling', `${san} moved the king and gave up castling; ${castled ? 'the engine castles' : 'the engine keeps the right to castle'} (${better.numbered()}).`,
    { king: squareName(move.to), best: better.sans[0], line: better.numbered() });
}

/** The engine would have traded off the very piece that now makes the reply. */
function missedTrade(c) {
  const { board, best, better, reply, after, san } = c;
  if (!best || !board.isCapture(best) || !reply.moves.length || reply.moves[0].from !== best.to) return null;
  const type = board.pieceTypeAt(best.to);
  if (type === null || type === PAWN || exchangeGain(board, best) < 0) return null;
  const name = NAME[type];
  const by = sanOf(after, reply.moves[0]);
  const gain = exchangeGain(board, best);
  // What the capture wins on its square can be lost elsewhere at once: then it is a trade.
  const held = Math.min(gain, atLeast(better, c.mover) - c.now);
  if (held >= 1) {
    return claim('missed_capture', `${san} left the ${name} on ${squareName(best.to)}, which ${better.sans[0]} takes for ${pawns(held)} of material, and now it plays ${by}.`,
      { piece: name, square: squareName(best.to), exchange: gain, best: better.sans[0], by, line: reply.numbered() });
  }
  return claim('missed_trade', `${san} left the ${name} on ${squareName(best.to)} on the board, and it plays ${by}. The engine trades it off first with ${better.sans[0]}.`,
    { piece: name, square: squareName(best.to), best: better.sans[0], by, line: reply.numbered() });
}

/**
 * The reply was already possible before the move, and the engine's quiet move stops it: it takes the square away, blocks
 * the way, or makes going there lose material. The reply has to be good for the other side: it stands better after it, and
 * its line loses nothing.
 */
function missedPrevention(c) {
  const { board, best, better, reply, after, mover, san } = c;
  if (!best || !isQuiet(board, best) || !reply.moves.length) return null;
  const hit = reply.moves[0];
  const turned = withTurn(board, !mover);
  if (turned === null || after.isCapture(hit) || !turned.isLegal(hit) || turned.isCapture(hit)) return null;
  if (!(c.r.expected_after < 0.5) || Math.min(balance(reply.end, !mover), atLeast(reply, !mover)) < -c.now) return null;
  const then = better.boards[1];
  const cost = (b) => threats(b.pushed(hit), !mover).get(hit.to) ?? 0;
  let how = null;
  if (best.to === hit.to) how = 'takes that square first';
  else if (!then.isLegal(hit)) how = 'makes it impossible';
  else if (cost(then) > 0 && cost(after) === 0 && cost(turned) === 0) how = 'makes it lose material';
  if (how === null) return null;
  const by = sanOf(after, hit);
  return claim('missed_prevention', `${san} let ${by} happen. The engine's ${better.sans[0]} ${how}.`, { by, best: better.sans[0], line: reply.numbered() });
}

/** Can a pawn of `color` ever guard `sq`: is there one on a neighbouring file that has not passed it? */
function pawnCanGuard(board, color, sq) {
  return board.pieces(PAWN, color).some((p) => Math.abs(squareFile(p) - squareFile(sq)) === 1
    && (color === WHITE ? squareRank(p) < squareRank(sq) : squareRank(p) > squareRank(sq)));
}

/** A pawn move gave up a square for good, and the reply line puts a piece on it that stays there. */
function pawnWeakness(c) {
  const { board, move, after, mover, reply, san } = c;
  if (c.type !== PAWN || move.promotion) return null;
  for (let i = 0; i < reply.moves.length; i += 2) {
    const m = reply.moves[i];
    const type = reply.boards[i].pieceTypeAt(m.from);
    if (![KNIGHT, BISHOP, ROOK, QUEEN].includes(type)) continue;
    if (!pawnCanGuard(board, mover, m.to) || pawnCanGuard(after, mover, m.to)) continue;
    if (!board.attacks(move.from).includes(m.to)) continue; // the pawn guarded it until this move
    if (reply.moves.slice(i + 1).some((x) => x.to === m.to || x.from === m.to)) continue;
    if ((threats(withTurn(reply.boards[i + 1], mover) ?? reply.boards[i + 1], !mover).get(m.to) ?? 0) > 0) continue;
    const on = squareName(m.to);
    return claim('pawn_weakness', `${san} gave up the pawn's guard of ${on}, and no other pawn can cover it: ${sanOf(reply.boards[i], m)} puts a ${NAME[type]} there (${reply.numbered()}).`,
      { square: on, piece: NAME[type], line: reply.numbered() });
  }
  return null;
}

/** The engine's move pushes a passed pawn to the sixth rank or further. */
function missedPassedPawn(c) {
  const { board, best, better, mover, san } = c;
  if (!best || board.pieceTypeAt(best.from) !== PAWN || board.isCapture(best) || !isPassed(better.boards[1], best.to)) return null;
  const rank = mover === WHITE ? squareRank(best.to) + 1 : 8 - squareRank(best.to);
  if (rank < 6) return null;
  const left = 8 - rank;
  return claim('missed_passed_pawn', `${san} missed pushing the passed pawn: after ${better.sans[0]} it is ${left === 1 ? 'one square' : `${left} squares`} from promoting.`,
    { square: squareName(best.to), best: better.sans[0], line: better.numbered() });
}

/** Squares a piece can go to without being taken by a pawn or standing on its own side's piece. */
function reach(board, sq) {
  const { color } = board.pieceAt(sq);
  const enemy = board.pieces(PAWN, !color).flatMap((p) => board.attacks(p));
  return board.attacks(sq).filter((t) => board.pieceAt(t)?.color !== color && !enemy.includes(t)).length;
}

/** The right piece on the wrong square: the engine moves the same piece to where it reaches far more. */
function passivePiece(c) {
  const { board, after, move, best, better, san } = c;
  if (!best || best.from !== move.from || c.capture || board.isCapture(best) || [PAWN, KING].includes(c.type)) return null;
  const here = reach(after, move.to);
  const there = reach(better.boards[1], best.to);
  if (there - here < REACH_GAP || there < 2 * here) return null;
  const name = NAME[c.type];
  return claim('passive_piece', `${san} put the ${name} on a passive square: it reaches ${here} safe ${here === 1 ? 'square' : 'squares'} from ${squareName(move.to)}, and ${there} from ${squareName(best.to)} (${better.sans[0]}).`,
    { piece: name, square: squareName(move.to), reach: here, better_square: squareName(best.to), better_reach: there });
}

/** The engine's quiet move kept a winning score and the move played did not. The proof is the score, not a pattern. */
function slippedWin(c) {
  const { r, board, best, better, san } = c;
  if (!best || !(r.expected_before >= WON && r.expected_after <= NOT_WON)) return null;
  const scores = `the score fell from ${pts(r.expected_before)} to ${pts(r.expected_after)} points`;
  const facts = { best: better.sans[0], line: better.numbered(), proof: 'score' };
  if (isQuiet(board, best)) return claim('missed_quiet_win', `${san} let a win slip: the quiet ${better.sans[0]} kept it, and ${scores}.`, facts);
  if (isEnding(board)) return claim('missed_ending_win', `${san} let a won ending slip: ${better.sans[0]} kept it, and ${scores}.`, facts);
  return null;
}

const isLowClock = (r) => r.clock !== null && !!r.initial_clock && r.clock < TIME_TROUBLE_SHARE * r.initial_clock;

function lowClock(c) {
  if (!isLowClock(c.r)) return null;
  return claim('low_clock', `${c.san} was played with ${Math.round(c.r.clock)} of ${Math.round(c.r.initial_clock)} seconds left; the board shows no clearer reason.`,
    { clock: c.r.clock, initial_clock: c.r.initial_clock, proof: 'clock' });
}

const QUIET_RULES = [wrongCapture, exposedKing, lostCastling, badTrade, missedTrade, missedPrevention, pawnWeakness, missedPassedPawn, passivePiece,
  slippedWin, lowClock];

/**
 * diagnose(record): {cause, parent, reason, phase, facts, also, threwWin, lowClock}.
 *   cause     a key of CAUSES; "other" when nothing was proven
 *   parent    the cause's group, one of PARENTS
 *   reason    one or two plain sentences that state only what was checked
 *   phase     'opening' (up to move 12), 'middlegame' or 'ending'; null if the position cannot be read
 *   facts     the squares, pieces, moves and numbers in the reason, as plain JSON
 *   also      the other causes that were proven for the same move, most important first
 *   threwWin  a winning score (WON) before the move and not after it (NOT_WON)
 *   lowClock  less than a tenth of the starting time was left
 * Never throws: a record that cannot be read is "other".
 */
export function diagnose(record) {
  const none = (reason, extra = {}) => ({
    cause: 'other', parent: 'other', reason, phase: null, facts: {}, also: [], threwWin: false, lowClock: false, ...extra,
  });
  let r;
  let c;
  try {
    r = read(record);
    c = context(r);
  } catch {
    return none('The position could not be read.');
  }
  if (c === null) return none('The move is not legal in this position.');

  const found = [];
  const add = (hit) => { if (hit && !found.some((f) => f.cause === hit.cause)) found.push(hit); };
  add(missedMate(c));
  add(allowedMate(c));
  const swings = [[c.lost, lostMaterial(c)], [c.missed, missedMaterial(c)]];
  if (c.missed > c.lost) swings.reverse();
  for (const [, hit] of swings) add(hit);
  for (const rule of QUIET_RULES) add(rule(c));

  const around = {
    phase: isEnding(c.board) ? 'ending' : r.move_number <= OPENING_MOVES ? 'opening' : 'middlegame',
    threwWin: r.expected_before >= WON && r.expected_after <= NOT_WON,
    lowClock: isLowClock(r),
  };
  if (!found.length) return none(r.drop === null ? `The board does not show one clear reason why ${c.san} was a mistake.`
    : `${c.san} cost ${pts(r.drop)} points; the board does not show one clear reason.`, around);
  const [top, ...rest] = found;
  return { cause: top.cause, parent: CAUSES[top.cause], reason: top.reason, ...around, facts: top.facts, also: rest.map((f) => f.cause) };
}
