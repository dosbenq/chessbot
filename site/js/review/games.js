// Which games the review page can show (#291): the player's own stored games (see ../replay/stored.js), or the
// sample games when nothing is stored. No DOM.

import { readResults } from '../plan/stored.js';
import { gamesFromStored } from '../replay/stored.js';
import { SAMPLE_GAMES } from '../replay/sample.js';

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

/**
 * What one row of the game list shows. ``accuracy`` is the player's accuracy once the game has been reviewed
 * (a number, or null). Games come newest first, so the list keeps their order.
 * Returns {id, opponent, rating, outcome, tone, date, accuracy}; tone is 'won', 'lost', 'drawn' or ''.
 */
export function listRow(game, accuracy = null) {
  const side = game.player === 'black' ? 'black' : 'white';
  const opp = game[side === 'white' ? 'black' : 'white'];
  const outcome = outcomeWords(game);
  return {
    id: game.id,
    opponent: opp.name,
    rating: opp.rating || null,
    outcome,
    tone: outcome.toLowerCase() || '',
    date: game.date || '',
    accuracy: Number.isFinite(accuracy) ? accuracy : null,
  };
}
