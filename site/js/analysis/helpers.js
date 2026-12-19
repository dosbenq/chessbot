// Pure helpers for the analysis board (#212, story CB-23). Nothing here touches the page, a
// clock or the engine, so every function is tested in Node (test/helpers.test.mjs).
//
// Input handling, the game as a list of positions, the engine's score as a bar and as text,
// and the sentences of the "why?" panel. Every sentence is a template filled from a fact that
// site/js/gaps/facts.js has checked on the board; a fact kind with no template is left out,
// and there is no free text.

import { Position, moveFromUci, moveUci, WHITE } from '../gaps/board.js';
import { parsePgn } from '../gaps/pgn.js';
import { expected } from '../gaps/analyse.js';
import { Chess } from '../../vendor/chess.js/chess.js';

export const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

// ------------------------------------------------------------------ reading what the person pasted

const FEN_ROW = /^[pnbrqkPNBRQK1-8]{1,8}$/;

/** Does the text look like a FEN (rows, side to move, ...) and not like a PGN? */
export function looksLikeFen(text) {
  const parts = String(text).trim().split(/\s+/);
  if (parts.length < 2 || parts.length > 6) return false;
  const rows = parts[0].split('/');
  return rows.length === 8 && rows.every((r) => FEN_ROW.test(r)) && /^[wb]$/.test(parts[1]);
}

/** The FEN with its missing fields filled in (castling "-", en passant "-", clocks 0 and 1). */
export function completeFen(text) {
  const parts = String(text).trim().split(/\s+/);
  const defaults = [null, 'w', '-', '-', '0', '1'];
  for (let i = parts.length; i < 6; i += 1) parts.push(defaults[i]);
  return parts.join(' ');
}

/** A game: the start FEN, the moves as UCI and SAN, and the FEN before and after each move. */
export function buildGame(startFen, ucis, headers = {}) {
  let position = Position.fromFen(startFen);
  const fens = [position.fen()];
  const moves = [];
  const sans = [];
  for (const uci of ucis) {
    const move = moveFromUci(uci);
    if (!position.isLegal(move)) break;
    sans.push(position.san(move));
    moves.push(moveUci(move));
    position = position.pushed(move);
    fens.push(position.fen());
  }
  return { start: fens[0], fens, moves, sans, headers };
}

/**
 * readInput: what a pasted FEN or PGN gives. {ok: true, game, kind} or {ok: false, error}.
 * Errors are short sentences for the person, never an exception.
 */
export function readInput(text) {
  const raw = String(text ?? '').trim();
  if (raw === '') return { ok: false, error: 'Paste a FEN or a PGN first.' };
  try {
    if (looksLikeFen(raw.split(/\r?\n/)[0]) && !raw.includes('[')) {
      const fen = completeFen(raw.split(/\r?\n/)[0]);
      new Chess(fen); // chess.js refuses a position that cannot be played (no king, ...)
      return { ok: true, kind: 'fen', game: buildGame(fen, []) };
    }
    const parsed = parsePgn(raw);
    if (!parsed) return { ok: false, error: 'That is neither a FEN nor a PGN.' };
    const start = parsed.board();
    if (!parsed.moves.length && !/\[|\d\./.test(raw)) return { ok: false, error: 'That is neither a FEN nor a PGN.' };
    const game = buildGame(start.fen(), parsed.moves.map((n) => moveUci(n.move)), parsed.headers);
    return { ok: true, kind: 'pgn', game };
  } catch (error) {
    return { ok: false, error: 'That position cannot be loaded. Check the FEN: eight rows, a side to move, a king for each side.' };
  }
}

/** The game after the move `uci` is played at `ply`: the same game moved on, or the rest replaced. */
export function withMove(game, ply, uci) {
  if (game.moves[ply] === uci) return { game, ply: ply + 1 };
  const next = buildGame(game.start, [...game.moves.slice(0, ply), uci], game.headers);
  return { game: next, ply: Math.min(ply + 1, next.moves.length) };
}

/** Moves as rows for the move list: [{number, white: {ply, san}, black: {ply, san} | null}], from a FEN with either side to move. */
export function moveRows(game) {
  const first = Position.fromFen(game.start);
  const rows = [];
  game.sans.forEach((san, i) => {
    const white = first.turn === WHITE ? i % 2 === 0 : i % 2 === 1;
    const number = first.fullmoveNumber + Math.floor((i + (first.turn === WHITE ? 0 : 1)) / 2);
    if (white || !rows.length) rows.push({ number, white: white ? { ply: i + 1, san } : null, black: white ? null : { ply: i + 1, san } });
    else rows[rows.length - 1].black = { ply: i + 1, san };
  });
  return rows;
}

// ------------------------------------------------------------------ the score

/**
 * Score from white's point of view as the engine's result gives it (side to move's).
 * {cp, mate} with one of them null. `turn` is true for white to move.
 */
export function whiteScore(result, turn) {
  const sign = turn === WHITE ? 1 : -1;
  const isMate = result.mate !== null && result.mate !== undefined;
  return { cp: isMate ? null : sign * result.score, mate: isMate ? sign * result.mate : null };
}

/** The score as text: "+0.35", "-1.20", "M3" (white mates in 3), "-M2" (black mates in 2). */
export function scoreText(score) {
  if (score.winner) return score.winner === 'white' ? '1-0' : '0-1';
  if (score.mate !== null && score.mate !== undefined) return score.mate === 0 ? '0-1' : `${score.mate < 0 ? '-' : ''}M${Math.abs(score.mate)}`;
  const pawns = score.cp / 100;
  if (Math.abs(pawns) < 0.005) return '0.00';
  return `${pawns > 0 ? '+' : '-'}${Math.abs(pawns).toFixed(2)}`;
}

/** Share of the bar that is white's, 0 to 100, from the logistic curve the gap finder uses. A mate fills the bar. */
export function barShare(score) {
  if (score.winner) return score.winner === 'white' ? 100 : 0;
  if (score.mate !== null && score.mate !== undefined) return score.mate > 0 ? 100 : 0;
  return Math.round(expected(score.cp) * 1000) / 10;
}

/** Plain words for the score, from white's point of view. */
export function scoreWords(score) {
  if (score.winner) return `${score.winner === 'white' ? 'White' : 'Black'} has won.`;
  if (score.mate !== null && score.mate !== undefined) {
    if (score.mate === 0) return 'Black has won.';
    return `${score.mate > 0 ? 'White' : 'Black'} mates in ${Math.abs(score.mate)}.`;
  }
  const a = Math.abs(Math.round(score.cp / 10) * 10); // by the number the person sees (one decimal), so "+0.3" always gets the same words
  if (a < 30) return 'Level.';
  const side = score.cp > 0 ? 'White' : 'Black';
  if (a < 80) return `${side} is slightly better.`;
  if (a < 200) return `${side} is better.`;
  if (a < 500) return `${side} is clearly better.`;
  return `${side} is winning.`;
}

/** The score for the side `color` (true: white): cp or mate, the other null. */
export function scoreFor(score, color) {
  if (color === WHITE) return score;
  if (score.winner) return { cp: null, mate: null, winner: score.winner === 'white' ? 'black' : 'white' };
  return { cp: score.cp === null ? null : -score.cp, mate: score.mate === null ? null : -score.mate };
}

// ------------------------------------------------------------------ best move and threat

/** A move is clearly best when it beats the second move by this many centipawns (0.3 of a pawn). */
export const CLEAR_GAP = 30;
/** A pass is a threat when it is worth this much to the other side (1.5 pawns), or is a mate. */
export const THREAT_SWING = 150;
const MATE_VALUE = 10000;

/**
 * What a line is worth to the side to move, in centipawns: its score clamped to +-1000 (past
 * that the position is simply won), and a mate as +-10000 less ten per move, so a shorter mate
 * is worth more. `line` is one of the engine's lines ({score, mate}), both for the side to move.
 */
export function moveValue(line) {
  if (line.mate !== null && line.mate !== undefined) {
    if (line.mate === 0) return -MATE_VALUE;
    return Math.sign(line.mate) * (MATE_VALUE - 10 * Math.abs(line.mate));
  }
  return Math.max(-1000, Math.min(1000, line.score));
}

/**
 * Does the engine's best move stand out? `moves` are its best lines, best first, each {uci, san, value}.
 *   {kind: 'only', moves: [m]}      one legal move
 *   {kind: 'clear', moves: [m], gap}  the best is at least CLEAR_GAP ahead of the second
 *   {kind: 'several', moves, gap}   two or more moves within CLEAR_GAP of the best: none is picked out
 *   null                            no move at all
 */
export function bestVerdict(moves) {
  if (!moves.length) return null;
  if (moves.length === 1) return { kind: 'only', moves: [moves[0]], gap: Infinity };
  const gap = moves[0].value - moves[1].value;
  if (gap >= CLEAR_GAP) return { kind: 'clear', moves: [moves[0]], gap };
  return { kind: 'several', moves: moves.filter((m) => moves[0].value - m.value < CLEAR_GAP), gap };
}

/**
 * Is what the other side would do on a pass a real threat? `hereValue` is the position's value for
 * the side to move, `thereValue` the value of the pass position for the side that would then move
 * (both from moveValue). A threat is a mate that is not already on the board, or a swing of
 * THREAT_SWING centipawns or more in the other side's favour.
 */
export function isRealThreat({ hereValue, thereValue }) {
  // The side to move mates: whatever the other side could do on a pass is only a defence, not a threat.
  if (hereValue >= MATE_VALUE - 1000) return false;
  // A threat is something the other side gains, so the pass must be good for them in itself.
  if (thereValue <= 0) return false;
  const already = -hereValue; // what the position is worth to the other side now
  if (thereValue >= MATE_VALUE - 1000 && already < MATE_VALUE - 1000) return true;
  return thereValue - already >= THREAT_SWING;
}

/** "Black threatens Nxe4, winning a pawn." from what the pass search found. */
export function threatText({ attacker, san, mateIn, gain, taken, swing }) {
  const who = attacker === WHITE ? 'White' : 'Black';
  const head = `${who} threatens ${san}`;
  if (mateIn !== null && mateIn !== undefined) return san.endsWith('#') ? `${head}, checkmate.` : `${head}, with mate in ${mateIn}.`;
  if (gain > 0) {
    if (gain === 1) return `${head}, winning a pawn.`;
    const value = { pawn: 1, knight: 3, bishop: 3, rook: 5, queen: 9 }[taken];
    return value === gain ? `${head}, winning ${article(taken)} ${taken}.` : `${head}, winning ${pawns(gain)} of material.`;
  }
  return `${head}, with a strong attack.`;
}

/**
 * How to introduce several equal moves, by what they are worth to the side to move.
 * {label, intro, arrow}: `intro` is followed by the moves; `arrow` is true when the first should be drawn
 * (every move mates, so the first is as good as any). `moves` are {san, value}, best first.
 */
export function severalWords(moves) {
  const value = moves[0].value;
  if (value >= MATE_VALUE - 1000) {
    const sans = moves.map((m) => m.san);
    const all = moves.length === 2 ? 'both' : 'all';
    return { label: 'Moves', intro: '', outro: sans.every((s) => s.endsWith('#')) ? ` ${all} give checkmate.` : ` ${all} force mate.`, arrow: true };
  }
  if (value >= 300) return { label: 'Moves', intro: 'Several moves win equally well: ', outro: '', arrow: false };
  if (value <= -300) return { label: 'Moves', intro: 'Every move loses; these last longest: ', outro: '', arrow: false };
  if (value <= -100) return { label: 'Moves', intro: 'These moves defend about equally well: ', outro: '', arrow: false };
  return { label: 'Moves', intro: 'Several moves are fine here: ', outro: '', arrow: false };
}

/** The FEN with the other side to move, as if the side to move passed. null while in check or when the game is over. */
export function passFen(fen) {
  const board = Position.fromFen(fen);
  if (board.isCheck() || board.isGameOver()) return null;
  return board.pushed({ from: 0, to: 0, promotion: null, null: true }).fen();
}

// ------------------------------------------------------------------ sentences from facts

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const pawns = (n) => plural(n, 'pawn');
const article = (name) => (/^[aeiou]/.test(name) ? 'an' : 'a');
const list = (items) => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`);

const TEXT = {
  // facts about the move that was played ("played") ...
  allows_mate: (d) => `It allows mate in ${d.in}${d.back_rank ? ' on the back rank' : ''}.`,
  loses_material: (d) => `It lets ${d.by} win the ${d.piece} on ${d.square}; the exchange costs ${pawns(d.loss)} of material${d.how === 'undefended' ? ', and nothing guarded it' : d.how === 'ignored_threat' ? ', a threat that was already there' : d.how === 'defender_moved' ? ', since the piece guarding it moved away' : ''}.`,
  loses_late: (d) => `Later in the engine\u2019s line it costs ${pawns(d.loss)} of material.`,
  allows_promotion: (d) => `It allows ${d.by}, a pawn reaching the last rank.`,
  knight_rim: (d) => `The knight on ${d.square} reaches ${d.reach} squares; on ${d.better_square} it would reach ${d.better_reach}.`,
  early_queen: (d) => `The queen came out early to ${d.square}${d.chased_by ? ` and ${d.chased_by} chases it` : ''}.`,
  same_piece_twice: (d) => `The ${d.piece} moves again to ${d.square} while other pieces are still at home.`,
  gives_up_castling: () => 'It gives up the right to castle.',
  // ... and about the engine's move ("better")
  mates: () => 'It is checkmate.',
  forces_mate: (d) => `It forces mate in ${d.in}.`,
  wins_material: (d) => `It wins ${pawns(d.gain)} of material${d.takes ? `, taking the ${d.taken} on ${d.takes}` : ''}.`,
  wins_late: (d) => `Later in the engine\u2019s line it wins ${pawns(d.gain)} of material.`,
  trades_instead: (d) => `It trades the ${d.piece} for a ${d.for} on ${d.square} instead of leaving it attacked.`,
  saves_piece: (d) => `It moves the attacked ${d.piece} from ${d.square} to ${d.to}, where it is safe.`,
  castles: (d) => `It castles, with the king on the ${d.file}-file${d.open === true ? ' (open)' : d.open === false ? ' (half open)' : ''}.`,
  passed_pawn: (d) => `It ${d.promotes ? 'promotes a pawn' : d.seventh ? 'puts a passed pawn on the seventh rank' : 'advances a passed pawn'} on ${d.square}.`,
  develops: (d) => `It develops the ${d.piece} to ${d.to}.`,
  centre: (d) => `It takes the centre with a pawn on ${d.square}.`,
  trade_when_ahead: (d) => `It trades a ${d.piece} on ${d.square} while ${pawns(d.lead)} ahead.`,
  // tactics, from either side
  fork: (d) => `${cap(article(d.piece))} ${d.piece} on ${d.square} attacks ${list(d.targets)} at once${d.check ? ', with check' : ''}.`,
  pin: (d) => `The ${d.piece} on ${d.square} pins the ${d.pinned_piece ?? 'piece'} on ${d.pinned} to the ${d.behind_piece ?? (d.absolute ? 'king' : 'piece')} on ${d.behind}.`,
  skewer: (d) => `The ${d.piece} on ${d.square} attacks ${d.front}, and the piece behind it on ${d.behind} is left to be taken.`,
  discovered: (d) => `Moving the ${d.moved ? 'piece on ' + d.moved : 'piece'} opens the ${d.piece} on ${d.square} against ${d.target}${d.check ? ', with check' : ''}.`,
  check: (d) => `It gives check from ${d.square}.`,
};

function cap(text) { return text.charAt(0).toUpperCase() + text.slice(1); }

/** The sentence for one fact (as Fact.public() gives it), or null for a kind with no template. */
export function describeFact(fact) {
  const make = TEXT[fact.kind];
  return make ? make(fact) : null;
}

/** Sentences for a list of facts, in order, without the kinds that have no template. */
export function describeFacts(facts) {
  const out = [];
  for (const fact of facts) {
    const text = describeFact(fact);
    if (text !== null && !out.includes(text)) out.push(text);
  }
  return out;
}

/** How costly a drop in expected score is, in the gap finder's own words and thresholds. */
export function dropWords(drop) {
  if (drop >= 0.30) return 'a blunder';
  if (drop >= 0.15) return 'a mistake';
  if (drop >= 0.07) return 'an inaccuracy';
  return null;
}

/**
 * The words for a grade's class (../engine/grade.js), as the "why" card says them after "<move> was": null for
 * the engine's first choice (the card says so in its own words).
 */
export function gradeWords(cls) {
  return {
    excellent: 'excellent, level with the engine\u2019s choice',
    good: 'good, a little behind the engine\u2019s choice',
    inaccuracy: 'an inaccuracy',
    mistake: 'a mistake',
    blunder: 'a blunder',
  }[cls] ?? null;
}

/** The expected score (0 to 1) of `color` for an engine score from white's point of view. */
export function expectedOf(score, color) {
  if (score.winner) return (score.winner === 'white') === (color === WHITE) ? 1 : 0;
  const white = score.mate !== null && score.mate !== undefined ? (score.mate > 0 ? 1 : 0) : expected(score.cp);
  return color === WHITE ? white : 1 - white;
}
