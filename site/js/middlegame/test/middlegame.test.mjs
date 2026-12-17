// The middlegame data and summary (#242): decisive mistakes, ranking, the summary contract.
import test from 'node:test';
import assert from 'node:assert/strict';
import { GOALS } from '../../play/logic.js';
import { decisiveMistake, buildMiddlegame, replayHref, playHref } from '../data.js';
import { courseSummary } from '../summary.js';
import { storedResults } from '../../plan/test/fixture.mjs';

const r = (ply, before, after, extra = {}) => ({ ply, expected_before: before, expected_after: after, drop: before - after, ...extra });

test('decisive mistake: the move after which the score never came back', () => {
  const recs = [r(10, 0.5, 0.48), r(20, 0.55, 0.2), r(30, 0.4, 0.5), r(40, 0.45, 0.1), r(50, 0.12, 0.05)];
  // 0.2 at ply 20 recovered to 0.5 later, so the decisive move is ply 40.
  assert.equal(decisiveMistake(recs).record.ply, 40);
  assert.equal(decisiveMistake(recs).clear, true);
});

test('decisive mistake: a gradual fall picks the biggest drop since the player was last fine', () => {
  const recs = [r(10, 0.6, 0.55), r(20, 0.56, 0.4), r(30, 0.4, 0.3), r(40, 0.3, 0.2)];
  assert.equal(decisiveMistake(recs).record.ply, 20);
});

test('decisive mistake: no clear point falls back to the largest drop; no records gives null', () => {
  const d = decisiveMistake([r(10, 0.5, 0.45), r(20, 0.5, 0.38)]);
  assert.equal(d.record.ply, 20);
  assert.equal(d.clear, false);
  assert.equal(decisiveMistake([]), null);
});

test('sample data: every game has a decisive mistake, themes are ranked with examples', () => {
  const d = buildMiddlegame(null);
  assert.equal(d.sample, true);
  assert.equal(d.lost.length, 4);
  for (const g of d.lost) assert.ok(g.decisive && g.decisive.record.san);
  assert.ok(d.themes.length >= 1);
  for (let i = 1; i < d.themes.length; i += 1) assert.ok(d.themes[i - 1].lostGames >= d.themes[i].lostGames);
  for (const t of d.themes) {
    assert.ok(t.examples.length === t.moves && t.moves > 0);
    assert.match(t.examples[0].replay, /^replay\.html\?game=sample-\d&ply=\d+$/);
    assert.match(t.examples[0].play, /^play\.html\?fen=.+&goal=try$/);
  }
});

test('stored results: only lost games have a decisive mistake', () => {
  const res = storedResults();
  res.games.forEach((g, i) => { g.headers.Result = i < 2 ? (g.color === 'white' ? '0-1' : '1-0') : (g.color === 'white' ? '1-0' : '0-1'); });
  const d = buildMiddlegame(res);
  assert.equal(d.sample, false);
  assert.equal(d.lost.length, 2);
  assert.deepEqual(d.lost.map((g) => g.id), ['0', '1']);
  assert.ok(d.lost.every((g) => g.decisive));
  assert.ok(d.games.filter((g) => !g.lost).every((g) => g.decisive === null));
});

test('links', () => {
  assert.equal(replayHref('3', 12), 'replay.html?game=3&ply=12');
  const goal = new URL(playHref('8/8/8/8/8/8/8/K6k w - - 0 1'), 'http://x/').searchParams.get('goal');
  assert.ok(Object.keys(GOALS).includes(goal), `play.html knows the goal ${goal}`);
  assert.equal(goal, 'try');
});

test('summary follows the contract for sample data and for stored results', () => {
  const res = storedResults();
  res.games.forEach((g) => { g.headers.Result = g.color === 'white' ? '0-1' : '1-0'; });
  for (const input of [null, res]) {
    const s = courseSummary(input);
    assert.equal(s.stage, 'middlegame');
    assert.equal(typeof s.title, 'string');
    assert.equal(typeof s.headline, 'string');
    assert.ok(s.steps.length >= 1);
    s.steps.forEach((st, i) => {
      for (const k of ['id', 'title', 'why', 'href']) assert.equal(typeof st[k], 'string');
      assert.ok(Number.isInteger(st.minutes) && st.minutes > 0);
      assert.equal(st.priority, i + 1);
      assert.match(st.href, /^middlegame\.html#theme-/);
    });
  }
  assert.match(courseSummary(null).headline, /sample/i);
  for (const input of [null, res]) assert.match(courseSummary(input).headline, /^[A-Z]/);
  assert.doesNotMatch(courseSummary(res).headline, /sample/i);
});

test('summary copes with no lost games and with unusable input', () => {
  const res = storedResults();
  res.games.forEach((g) => { g.headers.Result = g.color === 'white' ? '1-0' : '0-1'; });
  const s = courseSummary(res);
  assert.equal(s.stage, 'middlegame');
  assert.ok(s.steps.every((st) => /moves? in/.test(st.why)));
  assert.equal(courseSummary({}).stage, 'middlegame');
  assert.equal(courseSummary(undefined).steps.length, courseSummary(null).steps.length);
});
