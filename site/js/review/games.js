// Which games the review page can show (#291): the player's own stored games (see ../replay/stored.js), or the
// sample games when nothing is stored. No DOM.

import { readResults } from '../plan/stored.js';
import { gamesFromStored } from '../replay/stored.js';
import { SAMPLE_GAMES } from '../replay/sample.js';
import { Position, moveFromUci } from '../gaps/board.js';

/** {read, own, games}: `games` have id, white/black {name, rating}, player, date, result, moves (UCI). */
export function loadGames(storage) {
  const read = readResults(storage);
  const own = read.state === 'real';
  return { read, own, games: (own ? gamesFromStored(read.results) : SAMPLE_GAMES).filter((g) => g.moves.length) };
}

export const gameLabel = (game, own) => (own ? `Game ${Number(game.id) + 1}` : game.id);

/** "1-0", "0-1" or "1/2-1/2" as words for the list ("White won"); '' when unknown. */
export function resultWords(result) {
  return { '1-0': 'White won', '0-1': 'Black won', '1/2-1/2': 'Drawn' }[result] || '';
}

/** The player's result in words: "Won", "Lost", "Drawn"; '' when the game has no result or no known side. */
export function outcomeWords(game) {
  if (game.result === '1/2-1/2') return 'Drawn';
  if (game.player !== 'white' && game.player !== 'black') return '';
  const won = (game.result === '1-0') === (game.player === 'white');
  return game.result === '1-0' || game.result === '0-1' ? (won ? 'Won' : 'Lost') : '';
}

/** The side the player had (white when the game does not say). */
export const sideOf = (game) => (game.player === 'black' ? 'black' : 'white');

/** The position after the last move of a game, as a FEN. */
export function finalFen(moves) {
  let board = Position.fromFen('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1');
  for (const uci of moves) board = board.pushed(moveFromUci(uci));
  return board.fen();
}

/**
 * What one row of the game list shows. ``accuracy`` is the accuracy of both sides once the game has been
 * reviewed ({white, black}, numbers), else null. Games come newest first, so the list keeps their order.
 * Returns {id, opponent, rating, outcome, tone, date, accuracy}; tone is 'won', 'lost', 'drawn' or '';
 * accuracy is {you, opp} (the player's first) or null.
 */
export function listRow(game, accuracy = null) {
  const side = sideOf(game);
  const other = side === 'white' ? 'black' : 'white';
  const opp = game[other];
  const outcome = outcomeWords(game);
  const you = accuracy?.[side];
  const them = accuracy?.[other];
  return {
    id: game.id,
    opponent: opp.name,
    rating: opp.rating || null,
    outcome,
    tone: outcome.toLowerCase() || '',
    date: game.date || '',
    accuracy: Number.isFinite(you) ? { you, opp: Number.isFinite(them) ? them : null } : null,
  };
}

/** Where a game sits in the list: {index, total, prev, next} with the neighbouring games (or null at the ends). */
export function neighbours(games, id) {
  const index = games.findIndex((g) => g.id === id);
  if (index < 0) return null;
  return { index, total: games.length, prev: games[index - 1] || null, next: games[index + 1] || null };
}

/** The address of a review: `search` is the current query string, whose look settings (theme, board, motion) are kept. */
export function reviewHref(id, search = '', ply = 0) {
  const from = new URLSearchParams(search);
  const q = new URLSearchParams(id === null ? {} : { game: id });
  if (ply > 0) q.set('ply', String(ply));
  for (const k of ['theme', 'board', 'motion']) if (from.get(k)) q.set(k, from.get(k));
  return q.size ? `?${q}` : 'review.html';
}
