// Node checks for the plan as steps (#288). No browser.
//
//   node --test site/js/plan/test/steps.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sample } from '../../report/results.js';
import { withCauses } from '../../report/causes.js';
import { buildPath, cleanSummary } from '../path.js';
import { planSteps, nextExercise, gapContents } from '../steps.js';
import { opponentOf } from '../names.js';
import { storedResults as raw } from './fixture.mjs';
import { SAMPLE_GAMES } from '../../replay/sample.js';
import { chooseFromQuery, listMoments } from '../../replay/session.js';
import { parseParams } from '../../play/logic.js';

const SAMPLE = sample();
const storedResults = () => withCauses(raw());

const stub = (stage, n) => cleanSummary({
  stage, title: `Your ${stage}`, headline: `Headline for ${stage}.`,
  steps: Array.from({ length: n }, (_, i) => ({ id: `s${i + 1}`, title: `${stage} step ${i + 1}`, why: 'Because.', href: `${stage}.html#s${i + 1}`, minutes: 10, priority: i + 1 })),
}, stage);
const ALL = { openings: stub('openings', 3), middlegame: stub('middlegame', 2), endgames: stub('endgames', 2) };
const path = (summaries = ALL, report = SAMPLE) => buildPath({ report, summaries });

test('one step per gap, then the courses, then the check, numbered from 1', () => {
  const steps = planSteps(path(), new Set());
  assert.deepEqual(steps.map((s) => s.n), [1, 2, 3, 4, 5, 6, 7]);
  assert.deepEqual(steps.map((s) => s.kind), ['gap', 'gap', 'gap', 'course', 'course', 'course', 'check']);
  assert.equal(steps.at(-1).id, 'progress');
  assert.equal(new Set(steps.flatMap((s) => s.items.map((i) => i.id))).size, steps.flatMap((s) => s.items).length, 'item ids are unique');
});

test('a gap step says what to do and counts what it contains', () => {
  const [first] = planSteps(path(), new Set());
  assert.equal(first.id, 'hung_piece');
  assert.equal(first.title, 'See every capture, theirs and yours');
  assert.equal(first.contents, '1 position · 1 puzzle set · 1 game to play');
  assert.deepEqual(first.items.map((i) => i.kind), ['replay', 'puzzles', 'play']);
  assert.equal(first.total, 3);
  assert.equal(first.done, 0);
  assert.equal(first.state, 'todo');
});

test('contents are counted from the sessions, never padded', () => {
  assert.equal(gapContents([{ kind: 'puzzles' }]), '1 puzzle set');
  assert.equal(gapContents([{ kind: 'replay' }, { kind: 'puzzles' }]), '1 position · 1 puzzle set');
});

test('progress comes from the done set: todo, doing, done', () => {
  const p = path();
  const ids = p.stages[0].steps.filter((s) => s.gap === 'hung_piece').map((s) => s.id);
  let steps = planSteps(p, new Set([ids[0]]));
  assert.equal(steps[0].state, 'doing');
  assert.equal(steps[0].done, 1);
  assert.equal(steps[0].items[0].done, true);
  steps = planSteps(p, new Set(ids));
  assert.equal(steps[0].state, 'done');
});

test('course steps carry the summary lessons, and why they come in this order', () => {
  const r = storedResults();
  for (const i of [0, 1, 2]) r.games[i].headers.Result = '0-1';
  const p = buildPath({ report: r.report, results: r, summaries: ALL, gameBase: 1 });
  const steps = planSteps(p, new Set());
  const course = steps.filter((s) => s.kind === 'course');
  assert.equal(course.length, 3);
  const total = course.map((s) => s.because).filter(Boolean);
  assert.ok(total.length >= 1);
  assert.match(total[0], /^\d+ of your 3 lost games turned in the /);
  const o = course.find((s) => s.id === 'openings');
  assert.equal(o.items.length, 3);
  assert.equal(o.contents, '3 lessons');
  assert.equal(o.headline, 'Headline for openings');
  assert.equal(o.items[0].open, 'Open the line');
});

test('a course that is missing is a quiet "coming soon" step the next exercise skips', () => {
  const steps = planSteps(path({ openings: null, middlegame: null, endgames: null }), new Set());
  const soon = steps.filter((s) => s.state === 'soon');
  assert.equal(soon.length, 3);
  assert.equal(soon[0].contents, 'Coming soon');
  const all = steps.flatMap((s) => s.items.map((i) => i.id));
  const next = nextExercise(planSteps(path({ openings: null, middlegame: null, endgames: null }), new Set(all.filter((id) => !id.startsWith('progress')))));
  assert.equal(next.step.id, 'progress');
});

test('the next exercise is the first one not done, with its board', () => {
  const p = path();
  const first = nextExercise(planSteps(p, new Set()));
  assert.equal(first.step.id, 'hung_piece');
  assert.equal(first.item.kind, 'replay');
  assert.equal(first.label, 'Find the move');
  assert.match(first.fen, /^[\w/]+ [wb] /);
  assert.equal(first.orientation, first.item.position.color);
  assert.equal(first.item.title, `${first.item.lesson}, ${first.item.game}`);
  assert.equal(first.why, 'Look at every capture on the board before you move, theirs and yours.');
  assert.match(first.item.href, /^replay\.html\?gap=hung_piece&game=\d+&ply=\d+$/);

  const second = nextExercise(planSteps(p, new Set([first.item.id])));
  assert.notEqual(second.item.id, first.item.id);
  assert.equal(second.step.id, 'hung_piece');
});

test('puzzles have no board; everything done gives null', () => {
  const p = path();
  const gap = p.stages[0].steps.filter((s) => s.gap === 'hung_piece');
  const next = nextExercise(planSteps(p, new Set(gap.filter((s) => s.kind === 'replay').map((s) => s.id))));
  assert.equal(next.item.kind, 'puzzles');
  assert.equal(next.fen, null);
  assert.equal(next.label, 'Start the puzzles');
  assert.equal(nextExercise(planSteps(p, new Set(p.steps.map((s) => s.id)))), null);
});

test('no wording depends on remembering a game', () => {
  const steps = planSteps(path(), new Set());
  const words = JSON.stringify(steps.map((s) => [s.title, s.contents, s.focus, s.items.map((i) => [i.title, i.detail])]));
  assert.doesNotMatch(words, /this game|your game\b|that game|you played/i);
});

test('with the sample report the board is the position the replay link opens, not the report record', () => {
  const p = path();
  const steps = planSteps(p, new Set(), { sampleGames: SAMPLE_GAMES });
  const replays = steps.flatMap((s) => s.items).filter((i) => i.kind === 'replay');
  assert.ok(replays.length >= 3);
  for (const it of replays) {
    // The sample set has no game with this gap: the link opens the report's own position on the play page, and the board shows it.
    if (it.id.startsWith('gaps:bad_trade')) {
      const { fen, goal } = parseParams(it.href.slice(it.href.indexOf('?')));
      assert.deepEqual([fen, goal], [it.position.fen, 'try']);
      assert.match(it.title, /^Get the trade right, in game \d+$/);
      continue;
    }
    const c = chooseFromQuery(SAMPLE_GAMES, it.href.slice(it.href.indexOf('?')));
    const m = listMoments(c.game, c.gap)[c.start];
    assert.equal(it.position.fen, m.record.fen, it.href);
    // The link names the game and ply the replay page really opens (#314), so finishing it can be matched.
    const q = new URLSearchParams(it.href.slice(it.href.indexOf('?')));
    assert.equal(Number(q.get('ply')), it.position.ply, it.href);
    assert.equal(q.get('game'), String(it.position.game), it.href);
    assert.equal(m.record.ply, it.position.ply, it.href);
    assert.equal(it.position.color, m.record.color);
    assert.match(it.game, new RegExp(`against ${opponentOf(c.game)}$`));
    assert.equal(it.detail, '');
  }
  const first = nextExercise(steps);
  assert.equal(first.fen, replays[0].position.fen);
});

test('an unrated player still gets their own steps', () => {
  const r = storedResults();
  Object.assign(r.report.player, { band: null, nextBand: null }); r.report.norms = {};
  const steps = planSteps(buildPath({ report: r.report, results: r, summaries: ALL, gameBase: 1 }), new Set());
  assert.equal(steps[0].kind, 'gap');
  assert.ok(steps[0].items.some((i) => i.position && i.position.fen));
});

test('two replays of one gap never carry the same name', () => {
  const steps = planSteps(path(), new Set());
  const titles = steps[0].items.filter((i) => i.kind === 'replay').map((i) => i.title);
  assert.equal(new Set(titles).size, titles.length);
});
