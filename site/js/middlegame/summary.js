// The middlegame stage of the learning path (#242, story CB-31). Pure: no DOM, no storage.

import { buildMiddlegame } from './data.js';
import { THEMES } from './copy.js';

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/**
 * results: the parsed stored results, or null for sample data.
 * Returns {stage, title, headline, steps: [{id, title, why, href, minutes, priority}]}.
 */
export function courseSummary(results) {
  let data;
  try { data = buildMiddlegame(results ?? null); } catch { data = buildMiddlegame(null); results = null; }
  const sample = data.sample;
  const steps = data.themes.map((t, i) => {
    const costs = t.lostGames > 0
      ? `${plural(t.lostGames, 'lost game', 'lost games')} ended on this`
      : `${plural(t.moves, 'move', 'moves')} in ${plural(t.games, 'game', 'games')}`;
    return {
      id: `middlegame-${t.id}`,
      title: THEMES[t.id].name,
      why: `${sample ? 'In the sample games: ' : ''}${costs}. ${THEMES[t.id].short}.`,
      href: `middlegame.html#theme-${t.id}`,
      minutes: Math.min(15, 4 + 3 * Math.min(t.examples.length, 3)),
      priority: i + 1,
    };
  });
  let headline;
  if (!steps.length) {
    headline = sample ? 'Sample games: no middlegame theme found' : 'No middlegame theme found in your analysed games';
  } else {
    const top = data.themes[0];
    const name = THEMES[top.id].name.toLowerCase();
    const lead = sample ? 'In the sample games, ' : '';
    const cap = (text) => text.charAt(0).toUpperCase() + text.slice(1);
    headline = top.lostGames > 0
      ? cap(`${lead}${name} ended ${top.lostGames} of ${plural(data.lost.length, 'lost game', 'lost games')}`)
      : cap(`${lead}${name} cost you the most, ${plural(top.moves, 'move', 'moves')} in ${plural(top.games, 'game', 'games')}`);
  }
  return { stage: 'middlegame', title: 'What loses you games', headline, steps };
}
