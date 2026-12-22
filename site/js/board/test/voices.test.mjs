// The computed sounds (#372): there, short, never clipped, silent at both ends, and told apart by their shape.
import test from 'node:test';
import assert from 'node:assert/strict';
import { VOICES, render } from '../voices.js';

const RATE = 44100;
const rms = (a, from, to) => {
  const s = a.subarray(Math.round(from * RATE), Math.round(to * RATE));
  return Math.sqrt(s.reduce((n, v) => n + v * v, 0) / s.length);
};
/** The level of one frequency in a stretch of samples (Goertzel's sum, written out). */
const level = (a, freq, from, to) => {
  let re = 0, im = 0;
  const [i0, i1] = [Math.round(from * RATE), Math.round(to * RATE)];
  for (let i = i0; i < i1; i++) { const w = (2 * Math.PI * freq * i) / RATE; re += a[i] * Math.cos(w); im += a[i] * Math.sin(w); }
  return Math.hypot(re, im) / (i1 - i0);
};

for (const [name, voice] of Object.entries(VOICES)) {
  test(`${name}: at its own level, starts at once, ends in silence`, () => {
    const a = render(name, RATE);
    const peak = a.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
    assert.ok(Math.abs(peak - voice.peak) < 1e-3, `peak ${peak}`);
    assert.ok(a.every(Number.isFinite));
    assert.ok(Math.abs(a[0]) < 0.01 && a[a.length - 1] === 0, 'no click at either end');
    assert.ok(rms(a, 0, 0.03) > 0.01, 'heard within 30 ms');
  });
}

test('the same name gives the same samples', () => {
  assert.deepEqual(render('capture', 8000), render('capture', 8000));
});

test('right rises, wrong falls and is lower', () => {
  const right = render('right', RATE), wrong = render('wrong', RATE);
  assert.ok(level(right, 659.3, 0, 0.08) > 3 * level(right, 880, 0, 0.08));
  assert.ok(level(right, 880, 0.15, 0.4) > 2 * level(right, 659.3, 0.15, 0.4));
  assert.ok(level(wrong, 233.1, 0, 0.1) > level(wrong, 174.6, 0, 0.1));
  assert.ok(level(wrong, 174.6, 0.2, 0.4) > 3 * level(wrong, 233.1, 0.2, 0.4));
});

test('a move is over quickly, so moves in a row do not run together', () => {
  const a = render('move', RATE);
  assert.ok(rms(a, 0.12, 0.2) < 0.02 * rms(a, 0, 0.03));
});
