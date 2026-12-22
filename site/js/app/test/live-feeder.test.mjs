import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LiveFeeder } from '../live-feeder.js';
import { HOLD_MS, MOVE_MS, END_MS, REPLY_MS } from '../../live/pace.js';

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

test('shows the opponent reply as its own beat before the move, within the same second', () => {
  const clk = clock();
  const view = fakeView(clk);
  view.reply = (r) => { view.log.push({ t: clk.now, e: 'reply', i: r.i }); return true; };
  const feeder = new LiveFeeder(view, { timers: clk });
  feeder.push(mkGame(0, 40, [20]));
  clk.advance(0);
  const at = (e, i) => view.log.find((x) => x.e === e && x.i === i).t;
  clk.advance(MOVE_MS * 2);
  assert.equal(at('reply', 17), 0); // the first move worth reading starts with a reply
  assert.equal(at('move', 17), REPLY_MS);
  assert.equal(at('reply', 18), MOVE_MS);
  assert.equal(at('move', 18), MOVE_MS + REPLY_MS);
  assert.ok(!view.log.some((x) => x.e === 'reply' && x.i < 17)); // context moves have no reply beat
});

test('a move with no reply to show keeps the whole beat; the game start says where it begins', () => {
  const clk = clock();
  const view = fakeView(clk);
  view.reply = () => false;
  const starts = [];
  view.startGame = (m) => starts.push(m);
  const feeder = new LiveFeeder(view, { timers: clk });
  const g = mkGame(0, 40, [20]);
  g.records.forEach((r, i) => { r.ply = i + 1; });
  feeder.push(g);
  clk.advance(0);
  clk.advance(MOVE_MS * 3);
  assert.deepEqual(moves(view).slice(-3).map((m) => [m.i, m.t]), [[18, 1000], [19, 2000], [20, 3000]]);
  assert.equal(starts[0].from, 9); // record 17 is ply 18, move 9
  assert.equal(starts[0].skipped, 0);
});

test('reports how many analysed games were skipped when the view jumps ahead', () => {
  const clk = clock();
  const view = fakeView(clk);
  const starts = [];
  view.startGame = (m) => starts.push(m);
  const feeder = new LiveFeeder(view, { timers: clk });
  feeder.push(mkGame(0, 10));
  clk.advance(0);
  feeder.push(mkGame(1, 10));
  feeder.push(mkGame(2, 10));
  feeder.push(mkGame(3, 10));
  clk.advance(60000);
  assert.deepEqual(starts.map((s) => s.skipped), [0, 2]);
});

// ---- marks that arrive after a game was pushed (#356). The view keeps cards the way js/live/live.js does:
// one per marked move, when it is moved or when refresh() finds the mark.
function openSetup() {
  const clk = clock();
  const view = fakeView(clk);
  let fed = [];
  let ended = null;
  const card = (r) => { if (r.severity && !view.cards.includes(r.i)) view.cards.push(r.i); };
  view.cards = [];
  view.startGame = (m) => { fed = []; ended = null; view.cards = []; view.log.push({ t: clk.now, e: 'start', id: m.id }); };
  view.move = (r) => { fed.push(r); card(r); view.log.push({ t: clk.now, e: 'move', i: r.i }); };
  view.refresh = () => { fed.forEach(card); view.log.push({ t: clk.now, e: 'refresh' }); };
  view.finishGame = (s) => { ended = s; view.log.push({ t: clk.now, e: 'finish', flagged: s.flagged, cards: view.cards.length }); };
  return { clk, view, feeder: new LiveFeeder(view, { timers: clk }), get ended() { return ended; } };
}
const mkOpen = (index, n = 30) => ({ ...mkGame(index, n), flagged: null, confirmed: false });
/** What the adapter does when the second look is done: same records, same object. */
const confirm = (game, flags) => {
  for (const i of flags) game.records[i].severity = 'blunder';
  Object.assign(game, { flagged: flags.length, confirmed: true });
  game.onConfirmed();
};
const inOrder = (view, n) => assert.deepEqual(moves(view).map((m) => m.i), Array.from({ length: n }, (_, i) => i), 'each move once, never back');

test('marks at any moment: every mistake has one card and the game ends with that count', () => {
  for (const at of [0, 1, 500, 1000, 2000, 5000, 7600, 9000, 20000, 60000]) {
    for (const flags of [[], [3], [5, 14, 27], [13, 29], [0, 1, 2], [28]]) {
      const s = openSetup();
      const game = mkOpen(0);
      s.feeder.push(game);
      s.clk.advance(at);
      assert.equal(s.ended, null, 'the game does not end before its marks are in');
      const before = moves(s.view).length;
      confirm(game, flags);
      assert.equal(moves(s.view).length, before, 'the marks themselves move nothing');
      s.clk.advance(120000);
      assert.deepEqual(s.view.cards, flags, `marks ${flags} at ${at} ms`);
      const ends = s.view.log.filter((x) => x.e === 'finish');
      assert.deepEqual(ends.map((x) => [x.flagged, x.cards]), [[flags.length, flags.length]]);
      inOrder(s.view, moves(s.view).length);
      assert.equal(s.clk.pending, 0);
    }
  }
});

test('marks before playback: played exactly like a game pushed with them', () => {
  const late = openSetup();
  const game = mkOpen(0);
  late.feeder.push(game);
  confirm(game, [5, 14, 27]); // pushed, the first timer has not run
  const early = openSetup();
  early.feeder.push(mkGame(0, 30, [5, 14, 27]));
  late.clk.advance(60000);
  early.clk.advance(60000);
  assert.deepEqual(late.view.log, early.view.log);
});

test('marks during playback: the card for a played move comes at that moment, the ones ahead when they are played', () => {
  const s = openSetup();
  const game = mkOpen(0);
  s.feeder.push(game);
  s.clk.advance(1200); // moves 0 to 13 are on the board
  assert.deepEqual([moves(s.view).at(-1).i, s.view.cards], [13, []]);
  confirm(game, [5, 27]);
  assert.deepEqual(s.view.cards, [5]);
  s.clk.advance(60000);
  assert.deepEqual(s.view.cards, [5, 27]);
  const t = (i) => moves(s.view).find((m) => m.i === i).t;
  assert.equal(t(28) - t(27), HOLD_MS);
});

test('a mark for the move on the board gives it the time of a mistake from then on', () => {
  const s = openSetup();
  const game = mkOpen(0);
  s.feeder.push(game);
  s.clk.advance(1200);
  confirm(game, [13]);
  s.clk.advance(HOLD_MS - 1);
  assert.equal(moves(s.view).at(-1).i, 13);
  s.clk.advance(1);
  assert.equal(moves(s.view).at(-1).i, 14);
});

test('without marks the board goes on a move a second to the last move, then waits without a timer', () => {
  const s = openSetup();
  const game = mkOpen(0);
  s.feeder.push(game);
  s.clk.advance(60000);
  inOrder(s.view, 30);
  assert.deepEqual([s.ended, s.clk.pending], [null, 0]);
  s.feeder.push(mkGame(1));
  s.clk.advance(60000);
  assert.equal(s.view.log.filter((x) => x.e === 'start').length, 1, 'the next game waits too');
  confirm(game, [5]);
  s.clk.advance(0);
  assert.equal(s.ended.flagged, 1);
  s.clk.advance(END_MS);
  assert.equal(s.view.log.at(-1).e, 'move');
  assert.equal(s.view.log.filter((x) => x.e === 'start').length, 2);
});

test('a game whose marks never come (left out after all) ends without a count', () => {
  const s = openSetup();
  const game = mkOpen(0);
  s.feeder.push(game);
  s.clk.advance(60000);
  game.onConfirmed();
  s.clk.advance(0);
  assert.deepEqual([s.ended.flagged, s.view.cards], [null, []]);
});

test('marks after the game was left change nothing: skipped, stopped or flushed', () => {
  const skip = openSetup();
  const [a, b, c] = [mkOpen(0), mkOpen(1), mkOpen(2)];
  skip.feeder.push(a);
  skip.clk.advance(0);
  skip.feeder.push(b); // never shown: c is newer
  skip.feeder.push(c);
  confirm(a, [4]);
  skip.clk.advance(30000);
  confirm(b, [2, 3]);
  assert.deepEqual(skip.view.cards, []);
  confirm(c, [6]);
  skip.clk.advance(30000);
  assert.deepEqual(skip.view.cards, [6]);
  assert.deepEqual(skip.view.log.filter((x) => x.e === 'finish').map((x) => [x.flagged, x.cards]), [[1, 1], [1, 1]]);

  for (const leave of ['stop', 'flush']) {
    const s = openSetup();
    const game = mkOpen(0);
    s.feeder.push(game);
    s.clk.advance(3000);
    s.feeder[leave]();
    const n = s.view.log.length;
    confirm(game, [5, 27]);
    s.clk.advance(60000);
    assert.equal(s.view.log.length, n, leave);
    assert.equal(s.clk.pending, 0);
  }
});
