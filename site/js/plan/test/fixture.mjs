// A stored-results fixture in the shape of the contract in issue #232, derived
// from the sample data (site/js/report/sample.js and site/js/replay/sample.js).
//
// The report's positions are the flagged moments of four sample games, which
// become the stored games (their moves written out as PGN). The records of a
// stored game are the flagged ones only here; the start page stores every one
// of the player's moves, and no reader depends on the rest.
//
// For tests and screenshots only.

import { Chess } from '../../../vendor/chess.js/chess.js';
import { SAMPLE } from '../../report/sample.js';
import { SAMPLE_GAMES } from '../../replay/sample.js';

const DATES = ['2026.12.03', '2026.12.05', '2026.12.08', '2026.12.11'];

function pgnOf(game, headers) {
  const chess = new Chess();
  for (const [k, v] of Object.entries(headers)) chess.setHeader(k, v);
  for (const uci of game.moves) chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
  return chess.pgn();
}

/** The stored results object (what JSON.parse of the stored text gives). */
export function storedResults({ username = 'hana_chess' } = {}) {
  const games = SAMPLE_GAMES.map((g, index) => {
    const headers = {
      Event: 'Live Chess', Site: 'Chess.com', Date: DATES[index], White: g.player === 'white' ? username : g.black.name,
      Black: g.player === 'black' ? username : g.white.name, Result: g.result || '1-0',
      WhiteElo: String(g.white.rating), BlackElo: String(g.black.rating), Link: `https://www.chess.com/game/live/${1000 + index}`,
    };
    return { index, headers: { White: headers.White, Black: headers.Black, Result: headers.Result, Date: headers.Date, Link: headers.Link }, color: g.player, pgn: pgnOf(g, headers), records: g.moments.map((m) => m.record) };
  });
  const positions = [];
  SAMPLE_GAMES.forEach((g, index) => {
    for (const m of g.moments) {
      const ply = m.record.ply;
      positions.push({ game: { index }, previous: ply > 0 ? g.moves[ply - 1] : null, record: m.record, gap: m.gap });
    }
  });
  const { player, engine, norms } = SAMPLE;
  return structuredClone({
    version: 1,
    savedAt: '2026-12-17T03:00:00Z',
    report: {
      player: { ...player, username, site: 'chesscom' },
      games: { analysed: games.length, from: '3 December', to: '11 December 2026' },
      engine,
      gaps: {
        hung_piece: { measured: 4, games: 2 },
        missed_tactic: { measured: 4, games: 1 },
        opening_trouble: { measured: 4, games: 1 },
      },
      norms,
      normsSample: true,
      positions,
    },
    games,
  });
}

export const storedText = (opts) => JSON.stringify(storedResults(opts));
