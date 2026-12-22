// Which games the review page can show (#291): the player's own stored games (see ../replay/stored.js), or the
// sample games when nothing is stored. No DOM.

import { readResults } from '../plan/stored.js';
import { gamesFromStored } from '../replay/stored.js';
import { SAMPLE_GAMES } from '../replay/sample.js';
import { Position, moveFromUci } from '../gaps/board.js';
import { outcomeFor, OUTCOME_WORD } from '../gamelist/result.js';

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

/** The player's result in words: "Won", "Lost", "Draw", or "Unfinished" when the game does not say how it ended. */
export const outcomeWords = (game) => OUTCOME_WORD[outcomeFor(game.result, game.player)];

/**
 * The mistakes the import found in the player's moves, by game: Map(id -> {blunders, mistakes}). They are in the
 * stored results, so a game that was never reviewed still has something to say.
 */
export function mistakesByGame(results) {
  const out = new Map();
  for (const g of results?.games || []) {
    const n = (severity) => (g.records || []).filter((r) => r.severity === severity).length;
    out.set(String(g.index), { blunders: n('blunder'), mistakes: n('mistake') });
  }
  return out;
}

/** "2 blunders, 1 mistake", or "No big mistakes". */
export function mistakeWords({ blunders, mistakes }) {
  const many = (n, one) => (n ? `${n} ${one}${n === 1 ? '' : 's'}` : '');
  return [many(blunders, 'blunder'), many(mistakes, 'mistake')].filter(Boolean).join(', ') || 'No big mistakes';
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
 * Returns {id, opponent, rating, outcome, tone, date, accuracy}; tone is 'won', 'lost', 'drawn' or 'unknown';
 * accuracy is {you, opp} (the player's first) or null.
 */
export function listRow(game, accuracy = null) {
  const side = sideOf(game);
  const other = side === 'white' ? 'black' : 'white';
  const opp = game[other];
  const you = accuracy?.[side];
  const them = accuracy?.[other];
  return {
    id: game.id,
    opponent: opp.name,
    rating: opp.rating || null,
    outcome: outcomeWords(game),
    tone: outcomeFor(game.result, game.player),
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
