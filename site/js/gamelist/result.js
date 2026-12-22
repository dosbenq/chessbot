// How a game ended, for every list of games (#408). No DOM.
//
// The Result tag says it for a finished game. Some PGNs have no Result tag, or "*" although the game was
// finished, so the other places that say it are read too, in this order: the result written after the last
// move, chess.com's Termination tag ("hana won by resignation", "Game drawn by agreement") and the final
// position (checkmate, stalemate, too little material). Nothing is guessed: a game that says it nowhere is
// "Unfinished".

import { parsePgn } from '../gaps/pgn.js';

const KNOWN = new Set(['1-0', '0-1', '1/2-1/2']);
const fold = (s) => String(s ?? '').trim().toLowerCase();

/** '1-0', '0-1' or '1/2-1/2' from the Termination tag, or null. A side is named by its player's name. */
export function resultFromTermination({ Termination, White, Black } = {}) {
  const t = fold(Termination);
  if (!t) return null;
  const drawn = /^(?:game )?drawn\b/.test(t);
  const won = (name) => fold(name) !== '' && fold(name) !== '?' && t.startsWith(`${fold(name)} won `);
  const white = won(White);
  const black = won(Black);
  if (white !== black) return white ? '1-0' : '0-1';
  return drawn && !white ? '1/2-1/2' : null;
}

/** '1-0', '0-1', '1/2-1/2', or null when the game does not say. `parsed` is parsePgn's answer. */
export function resultOfParsed(parsed) {
  if (!parsed) return null;
  const { headers, moves } = parsed;
  if (KNOWN.has(headers.Result)) return headers.Result;
  if (KNOWN.has(parsed.result)) return parsed.result;
  const said = resultFromTermination(headers);
  if (said) return said;
  if (!moves.length) return null;
  let board = parsed.board();
  for (const m of moves) board = board.pushed(m.move);
  if (board.isCheckmate()) return board.fen().split(' ')[1] === 'b' ? '1-0' : '0-1';
  return board.isStalemate() || board.isInsufficientMaterial() ? '1/2-1/2' : null;
}

/** The same from PGN text. The moves are only read when the tags do not say. */
export function resultOfPgn(pgn) {
  const tag = /^\[Result\s+"([^"]*)"\]/m.exec(pgn)?.[1];
  if (KNOWN.has(tag)) return tag;
  try { return resultOfParsed(parsePgn(pgn)); } catch { return null; }
}

/** The result from one side: 'won', 'lost', 'drawn', or 'unknown' (unfinished, or no side given). */
export function outcomeFor(result, side) {
  if (result === '1/2-1/2') return 'drawn';
  if ((result !== '1-0' && result !== '0-1') || (side !== 'white' && side !== 'black')) return 'unknown';
  return (result === '1-0') === (side === 'white') ? 'won' : 'lost';
}

export const OUTCOME_WORD = { won: 'Won', lost: 'Lost', drawn: 'Draw', unknown: 'Unfinished' };
