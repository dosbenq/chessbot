// Stored records whose cause is known, for tests: the checked examples of js/gaps/test/fixtures/diagnose-cases.json.
// Not shipped to the page.

import { readFileSync } from 'node:fs';

const { causes } = JSON.parse(readFileSync(new URL('../../gaps/test/fixtures/diagnose-cases.json', import.meta.url), 'utf8'));

/** The causes there is an example of. */
export const KNOWN = [...new Set(causes.map((c) => c.cause))];

/** A stored record that shows ``cause``, with ``over`` put on top (its place in the game, its cost, a clock). */
export function recordOf(cause, over = {}) {
  const { record } = causes.find((c) => c.cause === cause);
  const color = record.fen.split(' ')[1] === 'w' ? 'white' : 'black';
  return {
    ply: 2 * (record.move_number - 1) + (color === 'black' ? 1 : 0), color, san: record.move, best: record.best_line[0],
    severity: 'mistake', endgame_guard: false, clock: null, initial_clock: null, result: 'loss', ...record, ...over,
  };
}
