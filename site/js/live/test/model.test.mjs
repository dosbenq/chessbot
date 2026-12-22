// Node checks for the pure parts of the live view (#211). No browser.
//
//   node --test site/js/live/test/model.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  expected, centipawns, recordScore, recordScoreBefore, barShare, scoreLabel, scoreSpeech, labelSide,
  graphPoints, nearestPoint, gapName, dropPoints, moveLabel, BAR_LIMIT,
} from '../model.js';
import { GAMES, buildRecords } from '../sample.js';

const close = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} is not ${b}`);

test('the logistic matches the engine side and inverts', () => {
  close(expected(0), 0.5);
  close(expected(400), 10 / 11);
  close(centipawns(expected(173)), 173, 1e-6);
});

test('a record without cp or mate is read from the mover\'s expected score, both colours', () => {
  const w = recordScore({ color: 'white', expected_after: 0.75 });
  close(w.white, 0.75);
  const b = recordScore({ color: 'black', expected_after: 0.75 });
  close(b.white, 0.25);
  assert.ok(b.cp < 0, 'Black ahead means a negative White score');
  close(b.cp, -centipawns(0.75), 1e-6);
  close(recordScoreBefore({ color: 'black', expected_before: 0.4 }).white, 0.6);
});

test('exactly 0 or 1 is a winning position, not a number of pawns or a result', () => {
  const s = recordScore({ color: 'black', expected_after: 0 });
  assert.equal(s.decided, true);
  assert.equal(s.white, 1);
  assert.equal(scoreLabel(s), '+M');
  assert.equal(barShare(s), 1);
});

test('a public()-only record with expected_after 1.0 is a winning position, never a result', () => {
  const s = recordScore({ color: 'white', expected_after: 1.0 });
  assert.equal(scoreLabel(s), '+M');
  assert.equal(scoreSpeech(s), 'White has a winning position');
  const b = recordScore({ color: 'black', expected_after: 1.0 });
  assert.equal(scoreLabel(b), '\u2212M');
  assert.equal(scoreSpeech(b), 'Black has a winning position');
  for (const t of [scoreLabel(s), scoreSpeech(s), scoreLabel(b), scoreSpeech(b)]) {
    assert.ok(!/1\u20130|0\u20131|has won/.test(t), t);
  }
});

test('engine cp and mate win over the expected score', () => {
  assert.equal(recordScore({ color: 'white', expected_after: 0.5, cp: 120 }).cp, 120);
  const m = recordScore({ color: 'white', expected_after: 0.5, mate: -2 });
  assert.equal(m.mate, -2);
  assert.equal(m.white, 0);
});

test('bar share: monotonic, centred on even, ordinary scores never fill the bar, mate does', () => {
  close(barShare({ white: 0.5, cp: 0, mate: null, decided: false }), 0.5);
  let prev = -1;
  for (let cp = -2000; cp <= 2000; cp += 50) {
    const v = barShare(recordScore({ color: 'white', cp }));
    assert.ok(v >= prev, 'monotonic');
    assert.ok(v >= BAR_LIMIT && v <= 1 - BAR_LIMIT, 'inside the limits');
    prev = v;
  }
  assert.equal(barShare(recordScore({ color: 'white', mate: 3 })), 1);
  assert.equal(barShare(recordScore({ color: 'white', mate: -1 })), 0);
  assert.ok(barShare(recordScore({ color: 'white', cp: 3000 })) < 1, '+30 is not mate');
  // symmetric: Black's advantage mirrors White's
  close(barShare(recordScore({ color: 'white', cp: -250 })), 1 - barShare(recordScore({ color: 'white', cp: 250 })));
});

test('labels: sign, one decimal, mate, a true minus', () => {
  const l = (r) => scoreLabel(recordScore({ color: 'white', ...r }));
  assert.equal(l({ cp: 143 }), '+1.4');
  assert.equal(l({ cp: -60 }), '\u22120.6');
  assert.equal(l({ cp: 3 }), '0.0');
  assert.equal(l({ cp: -4 }), '0.0');
  assert.equal(l({ cp: 1234 }), '+12');
  assert.equal(l({ mate: 3 }), 'M3');
  assert.equal(l({ mate: -2 }), '\u2212M2');
});

test('speech and label side', () => {
  const s = recordScore({ color: 'white', cp: -250 });
  assert.equal(scoreSpeech(s), 'Black is better by 2.5 pawns');
  assert.equal(labelSide(s), 'black');
  assert.equal(scoreSpeech(recordScore({ color: 'white', mate: 1 })), 'White mates in 1');
  const say = (cp) => scoreSpeech(recordScore({ color: 'white', cp }));
  for (const cp of [0, 2, -10, 30, -30]) assert.equal(say(cp), 'Level', `${cp}`);
  assert.equal(say(31), 'White is better by 0.3 pawns');
  assert.equal(say(-40), 'Black is better by 0.4 pawns');
});

test('graph points: scaled by ply, White at the top, path data', () => {
  const g = graphPoints([{ ply: 1, white: 0.5 }, { ply: 21, white: 1 }, { ply: 41, white: 0 }], 200, 80, { minSpan: 40 });
  assert.equal(g.mid, 40);
  assert.deepEqual(g.points.map((p) => p.y), [40, 0, 80]);
  // the game is longer than minSpan: the axis grows with it, nothing overflows
  assert.equal(g.points[2].x, 200);
  assert.ok(g.points[0].x < g.points[1].x);
  const long = graphPoints([{ ply: 80, white: 0.5 }], 200, 80);
  assert.equal(long.points[0].x, 200);
  assert.ok(g.line.startsWith('M4.88 40 L'));
  assert.ok(g.area.endsWith('Z'));
  assert.deepEqual(graphPoints([], 200, 80).points, []);
  assert.equal(graphPoints([], 200, 80).line, '');
});

test('graph padding keeps the line inside the box', () => {
  const g = graphPoints([{ ply: 0, white: 1 }, { ply: 40, white: 0 }], 100, 50, { pad: 4 });
  assert.equal(g.points[0].x, 4);
  assert.equal(g.points[0].y, 4);
  assert.equal(g.points[1].x, 96);
  assert.equal(g.points[1].y, 46);
});

test('nearest point', () => {
  const p = [{ x: 0 }, { x: 10 }, { x: 30 }];
  assert.equal(nearestPoint(p, 12), 1);
  assert.equal(nearestPoint(p, 100), 2);
  assert.equal(nearestPoint([], 1), -1);
});

test('names and move labels', () => {
  assert.equal(gapName('hung_piece'), 'Hung piece');
  assert.equal(gapName('brand_new'), 'Brand new');
  assert.equal(gapName(null), '');
  assert.equal(dropPoints(0.1766), 18);
  assert.equal(moveLabel({ move_number: 17, color: 'white', san: 'Rxf5' }), '17. Rxf5');
  assert.equal(moveLabel({ move_number: 17, color: 'black', san: 'Rxf5' }), '17... Rxf5');
});

test('the sample games are legal and shaped like MoveRecord.public()', () => {
  for (const game of GAMES) {
    const records = buildRecords(game);
    assert.ok(records.length >= 3);
    for (const r of records) {
      for (const k of ['ply', 'move_number', 'color', 'fen', 'move', 'san', 'best', 'expected_before', 'expected_after', 'drop', 'severity']) {
        assert.ok(k in r, `${game.id}: ${k}`);
      }
      assert.equal(r.color, game.color);
      assert.ok(r.drop >= 0);
    }
  }
  assert.ok(GAMES.some((g) => g.color === 'black'), 'one game is played from Black');
  assert.ok(GAMES.some((g) => buildRecords(g).some((r) => r.mate)), 'one game has a mate score');
});
