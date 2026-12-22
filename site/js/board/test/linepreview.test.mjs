// The small board of an engine line (#419): where it goes, and that pages leave blue to the player.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { placePreview } from '../linepreview.js';

const win = { width: 1000, height: 700 };
const size = { width: 200, height: 200 };

test('the preview goes under the move, above it near the bottom, and never outside the window', () => {
  assert.deepEqual(placePreview({ left: 300, top: 100, bottom: 130 }, size, win), { left: 300, top: 138 });
  assert.deepEqual(placePreview({ left: 300, top: 600, bottom: 630 }, size, win), { left: 300, top: 392 });
  assert.equal(placePreview({ left: 950, top: 100, bottom: 130 }, size, win).left, 792);
  assert.deepEqual(placePreview({ left: -5, top: 60, bottom: 90 }, size, { width: 1000, height: 250 }), { left: 8, top: 8 });
});

test('no page draws a blue mark: blue is the colour of the player\'s own Alt arrows', () => {
  const js = fileURLToPath(new URL('../../', import.meta.url));
  const blue = readdirSync(js, { recursive: true })
    .filter((f) => f.endsWith('.js') && !f.split(sep).includes('test') && !f.startsWith(`board${sep}`))
    .filter((f) => /['"]blue['"]/.test(readFileSync(join(js, f), 'utf8')));
  assert.deepEqual(blue, []);
});
