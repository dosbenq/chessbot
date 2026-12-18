// A stored-results fixture in the contract's shape (issue #230), derived from
// the sample, for browser tests and screenshots. Not shipped to the page.

import { SAMPLE } from '../sample.js';

export const KEY = 'gapfinder.results.v1';

export function fixture() {
  const report = structuredClone(SAMPLE);
  delete report.sample;
  delete report.sampleNote;
  report.normsSample = true;
  report.player = { username: 'knight_errant', site: 'lichess', rating: 1710, band: 1700, nextBand: 1900 };
  report.norms = { 1700: SAMPLE.norms[1450], 1900: SAMPLE.norms[1600] }; // as the import stores them, for the plan page
  report.games = { analysed: 64, from: '2 October', to: '15 December 2026' };
  report.gaps = {
    hung_piece: { measured: 64, games: 27 },
    missed_tactic: { measured: 64, games: 19 },
    king_safety: { measured: 64, games: 9 },
    threw_away_win: { measured: 33, games: 13 },
    opening_trouble: { measured: 64, games: 10 },
    time_trouble: { measured: 64, games: 4 },
  };
  const games = [...new Set(report.positions.map((p) => p.game.index))].map((index) => ({
    index, headers: { White: 'knight_errant', Black: 'opponent', Result: '1-0', Date: '2026.12.01', Link: '' },
    color: 'white', pgn: '1. e4 e5 *', records: [],
  }));
  return { version: 1, savedAt: '2026-12-17T03:00:00Z', report, games };
}
