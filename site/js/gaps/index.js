// The gap analysis in the browser (#207, story CB-15): PGN games and a username in, per-game
// records and gaps out, in the JSON shape of the Python (MoveRecord.public(), Gap.public()).
//
//   import { analyseGames, EngineAnalyzer } from './js/gaps/index.js';
//   const out = await analyseGames({ games, username, engine, nodes: 60000 });
//
// `games` is the importer's output: PGN strings, or objects with a `pgn` string (the shape of
// chess.com's archive games). `engine` is any object with analyse({fen, nodes}) -> Promise<
// {bestmove, score, mate}> (ChessbotEngine of core/wasm/engine-worker.js). Nothing here reads
// a clock or the network.

import { analyseGame, playerColor, EngineAnalyzer } from './analyse.js';
import { classifyGame, GAP_TYPES } from './classify.js';
import { CAUSES, PARENTS, diagnose } from './diagnose.js';
import { parsePgn } from './pgn.js';
import { moveUci } from './board.js';

export { CAUSES, EngineAnalyzer, GAP_TYPES, PARENTS, analyseGame, classifyGame, diagnose, parsePgn };

/**
 * analyseGames({games, username, engine, nodes, lineNodes, onGame, signal})
 * Returns {username, engine, nodes, games, positions}:
 *   games      one entry per game the player played in: {index, headers, color, result, engine,
 *              moves: [MoveRecord.public()], gaps: [{record, gap}], scores: the unrounded
 *              expected scores and drop of each move}  (index: place in `games`)
 *   positions  every flagged move in the report's shape: {game: {index}, previous, record, gap},
 *              `previous` being the UCI of the move before it (null at the start)
 * `onGame({done, total})` is called after each game; `signal` is an AbortSignal.
 */
export async function analyseGames({ games, username, engine, nodes, lineNodes = null, onGame = null, signal = null, analyzer = null }) {
  const run = analyzer ?? new EngineAnalyzer(engine, nodes);
  const out = { username, engine: run.description, nodes: run.nodes, games: [], positions: [] };
  const list = [...games];
  for (let index = 0; index < list.length; index += 1) {
    if (signal?.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
    const entry = list[index];
    const game = parsePgn(typeof entry === 'string' ? entry : entry?.pgn);
    const color = playerColor(game, username);
    if (color !== null) {
      const analysis = await analyseGame(game, color, run, lineNodes);
      const gaps = classifyGame(analysis).map(([record, gap]) => ({ record: record.public(), gap: gap.public() }));
      out.games.push({
        index, headers: analysis.headers, color: color ? 'white' : 'black', result: analysis.result,
        engine: analysis.engine, moves: analysis.moves.map((m) => m.public()), gaps,
        scores: analysis.moves.map((m) => ({ expected_before: m.expectedBefore, expected_after: m.expectedAfter, drop: m.drop })),
      });
      for (const g of gaps) {
        const ply = g.record.ply;
        out.positions.push({ game: { index }, previous: ply > 0 ? moveUci(game.moves[ply - 1].move) : null, record: g.record, gap: g.gap });
      }
    }
    if (onGame) onGame({ done: index + 1, total: list.length });
  }
  return out;
}
