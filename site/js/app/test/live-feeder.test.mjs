import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LiveFeeder } from '../live-feeder.js';
import { HOLD_MS, MOVE_MS, END_MS } from '../../live/pace.js';

// A fake clock: timers run only when the test moves time forward.
function clock() {
  let now = 0;
  let seq = 0;
  const pending = new Map();
  return {
    get now() { return now; },
    setTimeout(fn, ms) { const id = ++seq; pending.set(id, { at: now + ms, fn }); return id; },
    clearTimeout(id) { pending.delete(id); },
    get pending() { return pending.size; },
    advance(ms) {
      const end = now + ms;
      for (;;) {
        const next = [...pending.entries()].sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0];
        if (!next || next[1].at > end) break;
        pending.delete(next[0]);
        now = next[1].at;
        next[1].fn();
      }
      now = end;
    },
  };
}

function fakeView(clk) {
  const log = [];
  return {
    log,
    startGame: (m) => log.push({ t: clk.now, e: 'start', id: m.id }),
    move: (r) => log.push({ t: clk.now, e: 'move', i: r.i }),
    finishGame: () => log.push({ t: clk.now, e: 'finish' }),
    setAnalysed: (n) => log.push({ t: clk.now, e: 'analysed', n }),
  };
}

const mkGame = (index, n = 40, flags = []) => ({
  index, total: 50, white: 'a', black: 'b', color: 'white', result: 'win', flagged: flags.length,
  records: Array.from({ length: n }, (_, i) => ({ i, severity: flags.includes(i) ? 'blunder' : null })),
});
const setup = (opts) => { const clk = clock(); const view = fakeView(clk); return { clk, view, feeder: new LiveFeeder(view, { timers: clk, ...opts }) }; };
const moves = (view) => view.log.filter((x) => x.e === 'move');

test('plays a move a second and holds a flagged moment, on a fake clock', () => {
  const { clk, view, feeder } = setup();
  feeder.push(mkGame(0, 40, [20]));
  clk.advance(0);
  assert.equal(view.log.find((x) => x.e === 'start').id, 1);
  const shown = moves(view).filter((m) => m.t === 0).map((m) => m.i);
  assert.equal(shown.at(-1), 17); // the opening came at once, up to the first move worth reading
  clk.advance(MOVE_MS * 3); // 18, 19, 20 are shown at 1 s steps
  assert.deepEqual(moves(view).slice(-3).map((m) => [m.i, m.t]), [[18, 1000], [19, 2000], [20, 3000]]);
  clk.advance(HOLD_MS - 1);
  assert.equal(moves(view).at(-1).i, 20); // still on the flagged move
  clk.advance(1);
  assert.equal(moves(view).at(-1).i, 21);
});

test('the counter follows the analysis at once, not the board', () => {
  const { clk, view, feeder } = setup();
  for (let i = 0; i < 5; i++) feeder.push(mkGame(i));
  assert.deepEqual(view.log.filter((x) => x.e === 'analysed').map((x) => x.n), [1, 2, 3, 4, 5]);
  assert.equal(clk.now, 0);
});

test('when analysis runs ahead the next game shown is the newest, the others are skipped', () => {
  const { clk, view, feeder } = setup();
  feeder.push(mkGame(0, 20, [10]));
  clk.advance(0);
  for (let i = 1; i <= 6; i++) feeder.push(mkGame(i, 20, [10]));
  clk.advance(60000);
  const started = view.log.filter((x) => x.e === 'start').map((x) => x.id);
  assert.deepEqual(started, [1, 7]);
  assert.equal(feeder.waiting, 0);
});

test('every game is shown when analysis is slower than the board', () => {
  const { clk, view, feeder } = setup();
  feeder.push(mkGame(0, 20, [10]));
  clk.advance(60000);
  feeder.push(mkGame(1, 20, [10]));
  clk.advance(60000);
  assert.deepEqual(view.log.filter((x) => x.e === 'start').map((x) => x.id), [1, 2]);
  assert.equal(view.log.filter((x) => x.e === 'finish').length, 2);
});

test('a finished game stays up for a beat before the next one starts', () => {
  const { clk, view, feeder } = setup();
  feeder.push(mkGame(0, 12, [6]));
  clk.advance(0);
  clk.advance(60000);
  const finish = view.log.find((x) => x.e === 'finish').t;
  feeder.push(mkGame(1, 12, [6])); // arrives while idle: starts at once
  clk.advance(0);
  assert.equal(view.log.filter((x) => x.e === 'start').length, 2);
  const f = setup();
  f.feeder.push(mkGame(0, 12, [6]));
  f.clk.advance(0);
  f.feeder.push(mkGame(1, 12, [6]));
  f.clk.advance(60000);
  const first = f.view.log.find((x) => x.e === 'finish').t;
  const second = f.view.log.filter((x) => x.e === 'start')[1].t;
  assert.equal(second - first, END_MS);
  assert.ok(finish > 0);
});

test('flush ends the show at once and leaves no timer behind', () => {
  const { clk, view, feeder } = setup();
  feeder.push(mkGame(0, 40, [20]));
  feeder.push(mkGame(1, 40, [20]));
  clk.advance(0);
  clk.advance(5000);
  feeder.flush();
  assert.equal(view.log.at(-2).e, 'finish');
  assert.equal(view.log.at(-1).n, 50); // the whole run is analysed
  assert.equal(clk.pending, 0);
  const n = view.log.length;
  clk.advance(120000);
  assert.equal(view.log.length, n);
});

test('stop cancels everything; later games are ignored', () => {
  const { clk, view, feeder } = setup();
  feeder.push(mkGame(0, 40, [20]));
  clk.advance(2000);
  feeder.stop();
  const n = view.log.length;
  feeder.push(mkGame(1));
  clk.advance(120000);
  assert.equal(view.log.length, n);
  assert.equal(clk.pending, 0);
});

test('pushing never blocks and never starts timers beyond one', () => {
  const { clk, feeder } = setup();
  for (let i = 0; i < 200; i++) feeder.push(mkGame(i));
  assert.equal(clk.pending, 1);
});

test('scale 0 shows moves at once', () => {
  const { clk, view, feeder } = setup({ scale: 0 });
  feeder.push(mkGame(0, 40, [20]));
  clk.advance(0);
  assert.equal(view.log.at(-1).e, 'finish');
  assert.equal(clk.now, 0);
});
