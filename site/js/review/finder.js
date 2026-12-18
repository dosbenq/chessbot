// "Find my brilliant moves" (#319): review every game that has not been reviewed yet, one after another, and
// collect the player's brilliant and great moves from all the reviewed games. No DOM and no engine here: the
// page hands in how to review a game, so the queue logic can be tested on its own.

import { sideOf } from './games.js';

/** The classes the finder collects. */
export const FOUND = ['brilliant', 'great'];

/** The games still to review, in list order. `isReviewed(game)` says whether its evaluations are kept. */
export const pendingGames = (games, isReviewed) => games.filter((g) => !isReviewed(g));

/**
 * The player's brilliant and great moves of one reviewed game (`review` is classifyGame's result).
 * Each: {gameId, ply, san, label, class, uci, fenBefore, side}; `label` is the move with its number ("14. Nxe5").
 */
export function foundMoves(game, review) {
  const side = sideOf(game);
  return review.moves
    .filter((m) => m.color === side && FOUND.includes(m.class))
    .map((m) => ({
      gameId: game.id, ply: m.ply, san: m.san, class: m.class, uci: m.uci, fenBefore: m.fenBefore, side,
      label: `${Math.ceil(m.ply / 2)}${m.ply % 2 ? '.' : '...'} ${m.san}`,
    }));
}

/** Brilliant before great, then the games' list order, then the move order. */
export function sortFound(list, games) {
  const order = new Map(games.map((g, i) => [g.id, i]));
  return [...list].sort((a, b) => FOUND.indexOf(a.class) - FOUND.indexOf(b.class)
    || order.get(a.gameId) - order.get(b.gameId) || a.ply - b.ply);
}

/**
 * runFinder: review the queue one game at a time.
 *   queue                 the games to review (pendingGames)
 *   review(game, signal)  resolves to the game's classifyGame result once it is reviewed and kept
 *   onProgress({index, total, game})   called before each game starts (index counts from 1)
 *   onGame(game, review, found)        called after each game
 *   signal                an AbortSignal: stopping ends the run after at most the game in hand
 * Resolves to {completed, stopped}. A game that cannot be reviewed is skipped and listed in `failed`.
 */
export async function runFinder({ queue, review, onProgress = () => {}, onGame = () => {}, signal }) {
  let completed = 0;
  const failed = [];
  for (let i = 0; i < queue.length; i += 1) {
    if (signal?.aborted) return { completed, stopped: true, failed };
    const game = queue[i];
    onProgress({ index: i + 1, total: queue.length, game });
    let result;
    try {
      result = await review(game, signal);
    } catch (error) {
      if (signal?.aborted || error?.name === 'AbortError') return { completed, stopped: true, failed };
      failed.push({ game, error });
      continue;
    }
    completed += 1;
    onGame(game, result, foundMoves(game, result));
  }
  return { completed, stopped: false, failed };
}
