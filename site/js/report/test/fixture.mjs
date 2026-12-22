// A stored-results fixture in the contract's shape (issue #230), for browser tests and screenshots: 64 games whose
// flagged moves are checked examples of their cause (records.mjs). Not shipped to the page.

import { SAMPLE } from '../sample.js';
import { recordOf } from './records.mjs';

export const KEY = 'gapfinder.results.v1';

const GAMES = 64;
/** For each cause: the first game it shows up in, in how many games, what it cost, and its place in the game. */
const SHOWN = [
  ['missed_capture', 0, 27, 0.35, 30], // Loose pieces
  ['allowed_fork', 20, 19, 0.33, 40], // Missed tactics
  ['missed_quiet_win', 51, 13, 0.32, 50], // Wins let slip
  ['exposed_king', 30, 9, 0.2, 60], // King safety
  ['other', 10, 50, 0.25, 20],
];
const WINNING = 25; // games in which the player was winning at some point: too few for more than an early signal

export function fixture() {
  const games = Array.from({ length: GAMES }, (_, index) => ({
    index, headers: { White: 'knight_errant', Black: 'opponent', Result: '1-0', Date: '2026.12.01', Link: '' }, color: 'white', pgn: '1. e4 e5 *',
    records: [
      { ...recordOf('other'), ply: 10, color: 'white', severity: null, drop: 0, expected_before: index >= GAMES - WINNING ? 0.9 : 0.5, clock: 300, initial_clock: 600 },
      ...SHOWN.filter(([, from, n]) => index >= from && index < from + n).map(([cause, , , drop, ply]) => recordOf(cause, { drop, ply })),
    ],
  }));
  return {
    version: 1,
    savedAt: '2026-12-17T03:00:00Z',
    report: {
      player: { username: 'knight_errant', site: 'lichess', rating: 1710, band: 1700, nextBand: 1900 },
      games: { analysed: GAMES, from: '2 October', to: '15 December 2026' },
      engine: SAMPLE.engine,
      gaps: {}, // counted on reading
      norms: SAMPLE.norms, // as the import stores them, still keyed 1450/1600
      normsSample: true,
      positions: [],
    },
    games,
  };
}
