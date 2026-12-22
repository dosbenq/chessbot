// How a game ended (#408). node --test site/js/gamelist/test/result.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resultOfPgn, resultFromTermination, outcomeFor } from '../result.js';
import { filtersFor, cardHtml } from '../cards.js';

const pgn = (tags, moves) => `${Object.entries(tags).map(([k, v]) => `[${k} "${v}"]`).join('\n')}\n\n${moves}`;
const NAMES = { White: 'Hana', Black: 'rook_ie' };

test('the Result tag is taken first, then the result after the moves', () => {
  assert.equal(resultOfPgn(pgn({ ...NAMES, Result: '0-1' }, '1. e4 0-1')), '0-1');
  assert.equal(resultOfPgn(pgn({ ...NAMES, Result: '*' }, '1. e4 e5 1/2-1/2')), '1/2-1/2');
  assert.equal(resultOfPgn(pgn(NAMES, '1. e4 e5 1-0')), '1-0');
});

test('a finished game without a result is read from the Termination tag', () => {
  assert.equal(resultOfPgn(pgn({ ...NAMES, Result: '*', Termination: 'hana won by resignation' }, '1. e4 *')), '1-0');
  assert.equal(resultFromTermination({ ...NAMES, Termination: 'rook_ie won on time' }), '0-1');
  assert.equal(resultFromTermination({ ...NAMES, Termination: 'Game drawn by agreement' }), '1/2-1/2');
  assert.equal(resultFromTermination({ ...NAMES, Termination: 'Normal' }), null);
  assert.equal(resultFromTermination({ White: 'a', Black: 'a', Termination: 'a won on time' }), null, 'the same name twice says nothing');
});

test('...or from the final position, for either side', () => {
  assert.equal(resultOfPgn(pgn({ ...NAMES, Result: '*' }, '1. f3 e5 2. g4 Qh4# *')), '0-1');
  assert.equal(resultOfPgn(pgn({ ...NAMES, Result: '*' }, '1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6 4. Qxf7# *')), '1-0');
  const stale = '1. e3 a5 2. Qh5 Ra6 3. Qxa5 h5 4. h4 Rah6 5. Qxc7 f6 6. Qxd7+ Kf7 7. Qxb7 Qd3 8. Qxb8 Qh7 9. Qxc8 Kg6 10. Qe6 *';
  assert.equal(resultOfPgn(pgn({ ...NAMES, Result: '*' }, stale)), '1/2-1/2');
});

test('nothing is guessed: a game that says it nowhere is unfinished', () => {
  assert.equal(resultOfPgn(pgn({ ...NAMES, Result: '*' }, '1. e4 e5 *')), null);
  assert.equal(outcomeFor(null, 'white'), 'unknown');
  assert.equal(outcomeFor('1-0', null), 'unknown');
  assert.equal(outcomeFor('1-0', 'black'), 'lost');
  assert.equal(outcomeFor('1/2-1/2', 'black'), 'drawn');
});

test('every card says how the game ended, and names are escaped', () => {
  const words = ['won', 'lost', 'drawn', 'unknown'].map((outcome) => /gcard-result[^>]*>([^<]+)</.exec(cardHtml({ key: 1, opponent: 'x', outcome }))[1]);
  assert.deepEqual(words, ['Won', 'Lost', 'Draw', 'Unfinished']);
  assert.ok(!cardHtml({ key: 1, opponent: '<img src=x>', outcome: 'won' }).includes('<img'));
});

test('filters show only the results there are, and none when there is one kind', () => {
  const of = (...o) => o.map((outcome) => ({ outcome }));
  assert.deepEqual(filtersFor(of('won', 'lost', 'won')).map((f) => `${f.id} ${f.count}`), ['all 3', 'won 2', 'lost 1']);
  assert.deepEqual(filtersFor(of('won', 'won')), []);
});
