// The rows of the game list (#307). node --test site/js/review/test/games.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { listRow, outcomeWords, mistakesByGame, mistakeWords, finalFen, neighbours, reviewHref } from '../games.js';

const g = (over) => ({ id: '0', white: { name: 'me', rating: 1500 }, black: { name: 'them', rating: 1620 }, player: 'white', date: '3 December 2026', result: '1-0', moves: ['e2e4'], ...over });

test('the result is from the player\'s side', () => {
  assert.equal(outcomeWords(g({})), 'Won');
  assert.equal(outcomeWords(g({ result: '0-1' })), 'Lost');
  assert.equal(outcomeWords(g({ player: 'black', result: '0-1' })), 'Won');
  assert.equal(outcomeWords(g({ player: 'black' })), 'Lost');
  assert.equal(outcomeWords(g({ result: '1/2-1/2' })), 'Draw');
  assert.equal(outcomeWords(g({ result: null })), 'Unfinished');
});

test('a row names the opponent, not the player', () => {
  assert.deepEqual(listRow(g({})), { id: '0', opponent: 'them', rating: 1620, outcome: 'Won', tone: 'won', date: '3 December 2026', accuracy: null });
  assert.equal(listRow(g({ player: 'black' })).opponent, 'me');
});

test('accuracy is for both sides, the player\'s first, and only once the game was reviewed', () => {
  const acc = { white: 87.25, black: 79.1 };
  assert.deepEqual(listRow(g({}), acc).accuracy, { you: 87.25, opp: 79.1 });
  assert.deepEqual(listRow(g({ player: 'black' }), acc).accuracy, { you: 79.1, opp: 87.25 });
  assert.equal(listRow(g({}), null).accuracy, null);
  assert.equal(listRow(g({}), undefined).accuracy, null);
  assert.deepEqual(listRow(g({}), { white: 90, black: null }).accuracy, { you: 90, opp: null });
});

test('the final position is the board after the last move', () => {
  assert.equal(finalFen([]), 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1');
  assert.equal(finalFen(['e2e4', 'e7e5']).split(' ')[0], 'rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR');
});

test('neighbours follow the list order, with nothing before the first or after the last', () => {
  const list = ['a', 'b', 'c'].map((id) => g({ id }));
  assert.deepEqual([neighbours(list, 'a').prev, neighbours(list, 'a').next?.id], [null, 'b']);
  const mid = neighbours(list, 'b');
  assert.deepEqual([mid.index, mid.total, mid.prev.id, mid.next.id], [1, 3, 'a', 'c']);
  assert.equal(neighbours(list, 'c').next, null);
  assert.equal(neighbours(list, 'zzz'), null);
});

test('review addresses name the game and the move, and keep the look settings', () => {
  assert.equal(reviewHref('7'), '?game=7');
  assert.equal(reviewHref('7', '?theme=dark&x=1&board=tide', 14), '?game=7&ply=14&theme=dark&board=tide');
  assert.equal(reviewHref(null, '?theme=dark&game=3'), '?theme=dark');
  assert.equal(reviewHref(null, ''), 'review.html');
});

test('a game that was not reviewed still says what the import found in it', () => {
  const by = mistakesByGame({ games: [{ index: 3, records: [{ severity: 'blunder' }, { severity: 'blunder' }, { severity: 'mistake' }, { severity: null }] }, { index: 4 }] });
  assert.equal(mistakeWords(by.get('3')), '2 blunders, 1 mistake');
  assert.equal(mistakeWords(by.get('4')), 'No big mistakes');
});
