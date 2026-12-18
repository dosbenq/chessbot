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
