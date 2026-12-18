// The rows of the game list (#307). node --test site/js/review/test/games.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { listRow, outcomeWords } from '../games.js';

const g = (over) => ({ id: '0', white: { name: 'me', rating: 1500 }, black: { name: 'them', rating: 1620 }, player: 'white', date: '3 December 2026', result: '1-0', moves: ['e2e4'], ...over });

test('the result is from the player\'s side', () => {
  assert.equal(outcomeWords(g({})), 'Won');
  assert.equal(outcomeWords(g({ result: '0-1' })), 'Lost');
  assert.equal(outcomeWords(g({ player: 'black', result: '0-1' })), 'Won');
  assert.equal(outcomeWords(g({ player: 'black' })), 'Lost');
  assert.equal(outcomeWords(g({ result: '1/2-1/2' })), 'Drawn');
  assert.equal(outcomeWords(g({ result: null })), '');
});

test('a row names the opponent, not the player', () => {
  assert.deepEqual(listRow(g({})), { id: '0', opponent: 'them', rating: 1620, outcome: 'Won', tone: 'won', date: '3 December 2026', accuracy: null });
  assert.equal(listRow(g({ player: 'black' })).opponent, 'me');
});

test('accuracy shows only once the game was reviewed', () => {
  assert.equal(listRow(g({}), 87.25).accuracy, 87.25);
  assert.equal(listRow(g({}), null).accuracy, null);
  assert.equal(listRow(g({}), undefined).accuracy, null);
});
