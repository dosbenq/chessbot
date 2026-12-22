// The Practice menu (#369): one button for the biggest gap, by the report's own ranking, and one entry for openings.
//   node --test site/js/nav/test/practice.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { SECTIONS, practiceLead } from '../nav.js';
import { parseResults, practiseHref } from '../../report/results.js';
import { rankByImpact } from '../../report/data.js';
import { GAPS } from '../../report/copy.js';
import { storedResults } from '../../plan/test/fixture.mjs';

const page = (href) => readFileSync(new URL(`../../../${href}`, import.meta.url), 'utf8');
const { children } = SECTIONS.find((s) => s.id === 'practice');

test('without results, or with ones that cannot be read, the button leads to the start page', async () => {
  for (const stored of [null, '', 'not json', '{}']) {
    assert.deepEqual(await practiceLead(stored), { kicker: 'Start here', title: 'Find your biggest gap', href: 'index.html' });
  }
});

test('with results it names the first gap of the report\u2019s ranking and goes where the report goes', async () => {
  const stored = JSON.stringify(storedResults());
  const top = rankByImpact(parseResults(stored).report).find((r) => r.games > 0);
  assert.ok(top, 'the fixture has a gap');
  assert.deepEqual(await practiceLead(stored), { kicker: 'Your biggest gap', title: GAPS[top.type].short, href: practiseHref(top.type) });
});

test('results without any gap claim none', async () => {
  const results = storedResults();
  for (const row of Object.values(results.report.gaps)) row.games = 0;
  results.report.positions = [];
  for (const g of results.games) g.records = [];
  const lead = await practiceLead(JSON.stringify(results));
  assert.equal(lead.kicker, 'No gap stands out yet');
  assert.equal(lead.href, 'index.html');
});

test('openings have one entry, and every entry is a page of the same name', () => {
  assert.equal(children.filter((c) => /opening|lesson|repair|prepar/i.test(c.label)).length, 1);
  for (const c of children) {
    assert.ok(existsSync(new URL(`../../../${c.href}`, import.meta.url)), c.href);
    const title = page(c.href).match(/<title>([^<]*)<\/title>/)[1];
    assert.ok(title.startsWith(c.label), `${c.href} is called "${title}", the menu says "${c.label}"`);
  }
});
