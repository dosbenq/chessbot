// Two imports in a row (#357), saved by the site's own code: the localStorage items a browser
// would hold afterwards. The games are bare; the flagged positions are the sample's.

import { SAMPLE } from '../sample.js';
import { buildResults, saveResults } from '../../app/results.js';

const dayTag = (n) => new Date(Date.UTC(2026, 9, 2 + n)).toISOString().slice(0, 10).replace(/-/g, '.');

/** Games `from`..`to`, newest first; `rates` gives, per gap, "one game in N" before and after game 60. */
function report(from, to, savedAt, rating) {
  const all = { hung_piece: [2, 10], missed_tactic: [3, 4], king_safety: [8, 5], threw_away_win: [9, 11], opening_trouble: [5, 6] };
  const has = (type) => SAMPLE.positions.some((p) => p.gap.label === type);
  const rates = Object.fromEntries(Object.entries(all).filter(([type]) => has(type)));
  const games = [];
  for (let n = to; n >= from; n -= 1) {
    const gaps = Object.entries(rates).filter(([, [a, b]]) => (n <= 60 ? n % a === 0 : n % b === 0)).map(([type]) => {
      const options = SAMPLE.positions.filter((p) => p.gap.label === type);
      return options[n % options.length];
    });
    games.push({
      index: games.length, color: 'white', result: 'win', gaps,
      headers: { White: 'knight_errant', Black: 'opponent', Result: '1-0', Date: dayTag(n), WhiteElo: String(rating), Link: `https://lichess.org/${String(n).padStart(8, 'g')}` },
      moves: [{ expected_before: n % 2 ? 0.9 : 0.6, severity: null, clock: null, initial_clock: null }],
    });
  }
  const positions = games.flatMap((g) => g.gaps.map((p) => ({ ...p, game: { index: g.index } })));
  return buildResults({ username: 'knight_errant', site: 'lichess', pgns: games.map(() => '1. e4 e5 *'), analysis: { nodes: 60000, games, positions }, savedAt });
}

/** `only: 1` stops after the first import; `fresh` is how many games were played since. */
export function twoReports({ only = 2, fresh = 40 } = {}) {
  const m = new Map();
  const storage = { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => { m.set(k, v); }, removeItem: (k) => { m.delete(k); } };
  saveResults(report(1, 60, '2026-12-01T12:00:00.000Z', 1650), storage);
  if (only > 1) saveResults(report(41, 60 + fresh, '2026-12-20T12:00:00.000Z', 1710), storage);
  return [...m];
}
