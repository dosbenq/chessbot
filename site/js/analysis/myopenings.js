// The player's own games in the Prepare view of the openings page (#341, #369): the positions along a line, and
// what the player's opponents played in a position. Pure: no page, no engine, no storage.

import { Position, moveFromUci } from '../gaps/board.js';
import { START_FEN } from './helpers.js';

/** How far into a game its positions are counted, in plies. */
const INDEX_PLIES = 24;

/** FENs along a line of UCI moves from `start`: fens[i] is the position before ucis[i]. Stops at the first illegal move. */
export function fensOf(ucis, start = START_FEN) {
  let board = Position.fromFen(start);
  const fens = [board.fen()];
  const sans = [];
  for (const uci of ucis) {
    const m = moveFromUci(uci);
    if (!board.isLegal(m)) break;
    sans.push(board.san(m));
    board = board.pushed(m);
    fens.push(board.fen());
  }
  return { fens, sans, length: sans.length };
}

const keyOf = (fen) => fen.split(' ').slice(0, 4).join(' ');

/** An index of the player's games: position (first four FEN fields) -> Map(uci -> count). */
export function positionIndex(games, plies = INDEX_PLIES) {
  const index = new Map();
  for (const g of games) {
    let board = Position.fromFen(START_FEN);
    for (const uci of (g.ucis ?? []).slice(0, plies)) {
      let m;
      try { m = moveFromUci(uci); } catch { break; }
      if (!board.isLegal(m)) break;
      const key = keyOf(board.fen());
      if (!index.has(key)) index.set(key, new Map());
      const counts = index.get(key);
      counts.set(uci, (counts.get(uci) ?? 0) + 1);
      board = board.pushed(m);
    }
  }
  return index;
}

/** The moves played in `fen` in the indexed games, most often first: [{uci, san, count}]. */
export function opponentReplies(index, fen) {
  const counts = index.get(keyOf(fen));
  if (!counts) return [];
  const board = Position.fromFen(fen);
  return [...counts].map(([uci, count]) => ({ uci, san: board.san(moveFromUci(uci)), count }))
    .sort((x, y) => y.count - x.count || (x.san < y.san ? -1 : 1));
}


