import test from 'node:test';
import assert from 'node:assert/strict';
import { addStockfishCredit, LICENCE_URL } from '../credit.js';

/** Just enough DOM for the credit line: elements that remember their children, a footer and a marker lookup. */
function fakeDocument({ footer = true } = {}) {
  const el = (tag) => ({ tag, children: [], dataset: {}, append(...xs) { this.children.push(...xs); }, set textContent(v) { this.text = v; } });
  const root = el('footer');
  const doc = {
    createElement: el,
    querySelector(selector) {
      if (selector === 'footer') return footer ? root : null;
      if (selector === '[data-stockfish-credit]') return find(root);
      return null;
    },
    root,
  };
  const find = (node) => node.children.find((c) => typeof c === 'object' && ('stockfishCredit' in c.dataset)) ?? null;
  return doc;
}

test('the credit line names Stockfish, the build and the licence, with links', () => {
  const doc = fakeDocument();
  const p = addStockfishCredit(doc);
  const links = p.children.filter((c) => typeof c === 'object');
  assert.deepEqual(links.map((a) => a.text), ['Stockfish', 'stockfish.js', 'GPL-3.0 licence']);
  assert.equal(links[2].href, LICENCE_URL);
  assert.match(LICENCE_URL, /\/engine-sf\/Copying\.txt$/);
  assert.ok(links.every((a) => /^(https?|file):/.test(a.href)));
  assert.equal(p.className, 't-caption');
});

test('it is added once per page, and not at all without a place for it', () => {
  const doc = fakeDocument();
  assert.ok(addStockfishCredit(doc));
  assert.equal(addStockfishCredit(doc), null);
  assert.equal(doc.root.children.length, 1);
  assert.equal(addStockfishCredit(fakeDocument({ footer: false })), null);
  const other = fakeDocument({ footer: false });
  const card = other.createElement('section');
  assert.ok(addStockfishCredit(other, card));
  assert.equal(card.children.length, 1);
});
