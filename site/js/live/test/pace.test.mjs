import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planGame, MOVE_MS, HOLD_MS, REPLY_MS, END_MS, LEAD, TAIL } from '../pace.js';

const game = (n, flags = []) => Array.from({ length: n }, (_, i) => (flags.includes(i) ? { severity: 'mistake' } : {}));
const shown = (steps) => steps.filter((s) => s.wait > 0).map((s) => s.i);

test('an empty game plans nothing', () => {
  assert.deepEqual(planGame([]), []);
});

test('starts a few moves before the first flagged moment; the opening is fed at once', () => {
  const steps = planGame(game(40, [20]));
  assert.deepEqual(steps.slice(0, 17).map((s) => s.wait), Array(17).fill(0));
  assert.equal(shown(steps)[0], 20 - LEAD);
  assert.equal(shown(steps).at(-1), 20 + TAIL);
});

test('about a move a second, and a flagged moment is held longer', () => {
  const steps = planGame(game(40, [20]));
  const beat = (i) => { const s = steps.find((x) => x.i === i); return s.reply + s.wait; };
  assert.equal(beat(19), MOVE_MS); // the opponent's reply and the move share the second
  assert.equal(beat(20), HOLD_MS);
  assert.equal(steps.find((s) => s.i === 19).reply, REPLY_MS);
  assert.equal(steps[0].reply, 0); // context moves are fed at once, no reply beat
  assert.ok(END_MS >= 1800 && END_MS <= 2500);
  assert.ok(HOLD_MS >= 2000 && HOLD_MS <= 3000);
});

test('a game with no flagged moment is shown from its middle, briefly', () => {
  const steps = planGame(game(40));
  const s = shown(steps);
  assert.equal(s[0], 20 - LEAD);
  assert.ok(s.length <= 8);
  assert.equal(steps.at(-1).i, s.at(-1)); // nothing after the shown part is fed
});

test('a flag near the start or the end stays inside the game', () => {
  assert.equal(shown(planGame(game(10, [0])))[0], 0);
  assert.equal(planGame(game(10, [9])).at(-1).i, 9);
});

test('a long quiet stretch between two flagged moments is skipped, a short one is played', () => {
  const long = planGame(game(60, [10, 40]));
  assert.ok(shown(long).length < 16);
  assert.equal(long.length, 40 + TAIL + 1); // every record up to the end of the show is fed, in order
  assert.deepEqual(long.map((s) => s.i), [...long.keys()]);
  const short = planGame(game(60, [10, 14]));
  assert.deepEqual(shown(short), [7, 8, 9, 10, 11, 12, 13, 14, 15, 16]);
});
