// The openings stage for the learning path (#241, story CB-30). Pure: no DOM, no engine.
//
// courseSummary(results) -> {stage, title, headline, steps: [{id, title, why, href, minutes, priority}]}
// ``results`` is the parsed stored results, or null for the sample data. Every sentence states only
// what was counted in the games (games, results, the first flagged move), never a claim about chess.

import { buildRepertoire, gamesFromStored, troubleSpot } from './repertoire.js';
import { sampleGames } from './sample.js';

export const PAGE = 'openings.html';
export const MAX_STEPS = 5;
export const MIN_STEPS = 3;

const COLOR = { white: 'White', black: 'Black' };
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function results(o) {
  const parts = [];
  if (o.wins) parts.push(`${o.wins} won`);
  if (o.draws) parts.push(`${o.draws} drawn`);
  if (o.losses) parts.push(`${o.losses} lost`);
  return parts.join(', ');
}

/** The sentence about one opening: how often, how it went, and where its games first went wrong. */
export function whyText(o) {
  let text = `${plural(o.games, 'game')}${o.scored ? ` (${results(o)})` : ''}.`;
  const spot = troubleSpot(o.games_list);
  if (spot) {
    const r = spot.record;
    text += ` ${spot.count === 1 ? 'One game' : `${spot.count} of ${o.games} games`} first went wrong at move ${r.move_number}, ${r.san}.`;
  }
  return text;
}

/** The openings worth studying, most urgent first: the costliest, then the rest by how much they cost, then the most played. */
export function chooseOpenings(rep) {
  const all = ['white', 'black'].flatMap((c) => rep[c].families);
  const costly = all.filter((f) => f.cost > 0).sort((a, b) => b.cost - a.cost || b.games - a.games || a.id.localeCompare(b.id));
  const rest = all.filter((f) => !(f.cost > 0)).sort((a, b) => b.games - a.games || a.id.localeCompare(b.id));
  const picked = costly.slice(0, MAX_STEPS);
  for (const f of rest) if (picked.length < MIN_STEPS) picked.push(f);
  return picked;
}

export function courseSummary(results_) {
  let games;
  let sample = false;
  try { games = results_ ? gamesFromStored(results_) : null; } catch { games = null; }
  if (!games || !games.length) { games = sampleGames(); sample = true; }
  const rep = buildRepertoire(games);
  const picked = chooseOpenings(rep);
  const worst = picked.find((f) => f.costliest) || picked.find((f) => f.cost > 0) || null;
  let headline;
  if (!picked.length) headline = 'No games to read openings from yet';
  else if (worst) headline = `The ${worst.name} as ${COLOR[worst.color]} costs you the most points: ${results(worst)} in ${plural(worst.games, 'game')}`;
  else headline = `Your most played opening is the ${picked[0].name} as ${COLOR[picked[0].color]}, in ${plural(picked[0].games, 'game')}`;
  if (sample) headline = `Sample games: ${headline.charAt(0).toLowerCase()}${headline.slice(1)}`;
  return {
    stage: 'openings',
    title: 'Your openings',
    headline,
    steps: picked.map((f, i) => ({
      id: f.id,
      title: `${f.name} as ${COLOR[f.color]}`,
      why: whyText(f),
      href: `${PAGE}#${f.id}`,
      minutes: troubleSpot(f.games_list) ? 10 : 6,
      priority: i + 1,
    })),
  };
}
