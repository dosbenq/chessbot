// The player's repertoire from their stored games (#241, story CB-30). No DOM, no engine.
//
// A "game" here is the small shape the page works with:
//   {index, color: 'white'|'black', sans: [...], ucis: [...], score: 1 | 0.5 | 0 | null, records: [MoveRecord.public()]}
// fromStored() makes them from the stored results (see ../app/results.js); sample.js makes some too.
//
// The tree has two levels per colour: the opening family ("Sicilian Defense") and the
// variations the player's games reached ("Sicilian Defense: Najdorf Variation"). Every game
// belongs to exactly one family and one variation (the longest named line it followed).

import { parsePgn } from '../gaps/pgn.js';
import { moveUci } from '../gaps/board.js';
import { derived } from '../app/derived.js';
import { defaultNamer, familyOf, variationOf, slug } from './names.js';

/** Plies of a game that are read to name its opening and walk the usual line. */
export const NAMING_PLIES = 24;
/** The first flagged move counts as "in the opening" when it came before this ply (move 15). */
export const TROUBLE_PLY = 28;
/** An unflagged move that lost at least this much expected score is a big drop. */
export const BIG_DROP = 0.10;
/** Fewest scored games for a family to be called "the one that costs you most". */
export const MIN_COSTLY_GAMES = 3;

const RESULT = { '1-0': ['white', 1], '0-1': ['black', 1] };

/** Score for ``color`` from a PGN result tag: 1, 0.5, 0 or null (unfinished or unknown). */
export function scoreOf(result, color) {
  if (result === '1/2-1/2') return 0.5;
  const r = RESULT[result];
  if (!r) return null;
  return r[0] === color ? 1 : 0;
}

/** One stored game as a repertoire game, or null when its PGN gives no moves. */
export function fromStoredGame(stored, limit = NAMING_PLIES) {
  let parsed;
  try { parsed = parsePgn(stored.pgn); } catch { return null; }
  if (!parsed || !parsed.moves.length) return null;
  const first = parsed.moves.slice(0, limit); // each move carries its notation, so no position is built here
  const sans = first.map((node) => node.san);
  const ucis = first.map((node) => moveUci(node.move));
  const result = (stored.headers && stored.headers.Result) || parsed.headers.Result;
  return { index: stored.index, color: stored.color, sans, ucis, score: scoreOf(result, stored.color), records: Array.isArray(stored.records) ? stored.records : [] };
}

export function gamesFromStored(results) {
  // The moves are the slow part and only change with the analysis, so they are kept (see ../app/derived.js);
  // the records are the stored ones and are attached each time.
  const moves = derived('openings.games', results, (r) => r.games.map((g) => {
    const game = fromStoredGame(g);
    return game && { index: game.index, color: game.color, sans: game.sans, ucis: game.ucis, score: game.score };
  }));
  const out = [];
  results.games.forEach((g, i) => {
    if (moves[i]) out.push({ ...moves[i], records: Array.isArray(g.records) ? g.records : [] });
  });
  return out;
}

// ------------------------------------------------------------------ numbers

/** Pawns (one decimal) of an expected score (the inverse of the gap finder's logistic, 400 points per factor ten). */
export function pawnsOf(e) {
  const x = Math.min(0.99, Math.max(0.01, e));
  return Math.round((400 * Math.log10(x / (1 - x))) / 10) / 10;
}

/** W/D/L and the score share of games that have a result. */
export function tally(games) {
  const t = { games: games.length, wins: 0, draws: 0, losses: 0, scored: 0, points: 0 };
  for (const g of games) {
    if (g.score === null) continue;
    t.scored += 1;
    t.points += g.score;
    if (g.score === 1) t.wins += 1; else if (g.score === 0.5) t.draws += 1; else t.losses += 1;
  }
  t.score = t.scored ? t.points / t.scored : null;
  t.cost = t.scored ? t.scored * 0.5 - t.points : 0; // points below an even score
  return t;
}

/**
 * The average evaluation (pawns, from the player's side) when the games left the named line:
 * the expected score after the player's last move inside it, where the stored records have one.
 */
export function leaveEval(games) {
  const values = [];
  for (const g of games) {
    const inside = g.records.filter((r) => r.ply < g.left && Number.isFinite(r.expected_after));
    if (!inside.length) continue;
    inside.sort((a, b) => b.ply - a.ply);
    values.push(inside[0].expected_after);
  }
  if (!values.length) return { pawns: null, expected: null, from: 0 };
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  return { pawns: pawnsOf(mean), expected: mean, from: values.length };
}

// ------------------------------------------------------------------ the tree

const stats = (games) => ({ ...tally(games), eval: leaveEval(games) });

/** Build {white, black}, each {games, families: [...]} with the most played family first. */
export function buildRepertoire(games, namer = defaultNamer) {
  const out = {};
  for (const color of ['white', 'black']) {
    const mine = games.filter((g) => g.color === color).map((g) => {
      const hit = namer.lookup(g.sans);
      return { ...g, opening: hit, left: hit ? hit.plies : Math.min(g.sans.length, 2) };
    });
    const byFamily = new Map();
    for (const g of mine) {
      const name = g.opening ? familyOf(g.opening.name) : 'Other openings';
      if (!byFamily.has(name)) byFamily.set(name, []);
      byFamily.get(name).push(g);
    }
    const families = [...byFamily].map(([name, list]) => {
      const byVar = new Map();
      for (const g of list) {
        const v = g.opening ? variationOf(g.opening.name) : '';
        if (!byVar.has(v)) byVar.set(v, []);
        byVar.get(v).push(g);
      }
      const id = `${color}-${slug(name)}`;
      const variations = [...byVar].filter(([v]) => v !== '').map(([v, vg]) => ({
        id: `${id}--${slug(v)}`, color, name: v, family: name, eco: vg[0].opening.eco, ...stats(vg), games_list: vg,
      })).sort((a, b) => b.games - a.games || a.name.localeCompare(b.name));
      const ecoCount = new Map();
      for (const g of list) if (g.opening) ecoCount.set(g.opening.eco, (ecoCount.get(g.opening.eco) || 0) + 1);
      const eco = [...ecoCount].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] || '';
      return { id, color, name, eco, ...stats(list), variations, games_list: list, mostPlayed: false, costliest: false };
    }).sort((a, b) => b.games - a.games || a.name.localeCompare(b.name));
    if (families.length) families[0].mostPlayed = true;
    const costly = families.filter((f) => f.scored >= MIN_COSTLY_GAMES && f.cost > 0)
      .sort((a, b) => b.cost - a.cost || b.games - a.games || a.name.localeCompare(b.name))[0];
    if (costly) costly.costliest = true;
    out[color] = { color, games: mine.length, families };
  }
  return out;
}

/** Find a family or variation by its id in a repertoire, or null. */
export function findOpening(rep, id) {
  for (const color of ['white', 'black']) {
    for (const f of rep[color].families) {
      if (f.id === id) return f;
      const v = f.variations.find((x) => x.id === id);
      if (v) return v;
    }
  }
  return null;
}

// ------------------------------------------------------------------ the usual line and the trouble spot

/**
 * The moves the player's games most often follow, as UCI: at each ply the move most of the
 * remaining games made (the first one seen breaks a tie), for as long as at least two games agree
 * (one game is followed to the end of ``cap``).
 */
export function usualLine(games, cap = 12) {
  let pool = games.filter((g) => g.ucis.length);
  const path = [];
  const need = Math.min(2, pool.length);
  while (path.length < cap && pool.length) {
    const counts = new Map();
    for (const g of pool) if (g.ucis.length > path.length) counts.set(g.ucis[path.length], (counts.get(g.ucis[path.length]) || 0) + 1);
    let best = null;
    for (const [uci, n] of counts) if (best === null || n > best[1]) best = [uci, n];
    if (!best || best[1] < need) break;
    path.push(best[0]);
    pool = pool.filter((g) => g.ucis[path.length - 1] === best[0]);
  }
  return path;
}

/** The first record of a game that is in the opening and went wrong: flagged, or a big drop. */
export function firstTrouble(game) {
  const recs = game.records.filter((r) => r.ply < TROUBLE_PLY).sort((a, b) => a.ply - b.ply);
  // An unflagged big drop never counts when the player played the engine's own move (analyseGame unflags those on purpose).
  return recs.find((r) => r.severity) || recs.find((r) => r.drop >= BIG_DROP && r.move !== r.best) || null;
}

/**
 * Where the games of an opening most often go wrong: the position (before the player's move)
 * that most games first went wrong in; ties go to the bigger total drop, then the earlier ply.
 * Returns {record, count, total, drop} (the record is the costliest one at that position), or null.
 */
export function troubleSpot(games) {
  const by = new Map();
  for (const g of games) {
    const r = firstTrouble(g);
    if (!r) continue;
    const key = r.fen.split(' ').slice(0, 4).join(' ');
    const e = by.get(key) || { count: 0, drop: 0, record: r };
    e.count += 1;
    e.drop += r.drop;
    if (r.drop > e.record.drop) e.record = r;
    by.set(key, e);
  }
  const list = [...by.values()].sort((a, b) => b.count - a.count || b.drop - a.drop || a.record.ply - b.record.ply);
  return list.length ? { record: list[0].record, count: list[0].count, total: games.length, drop: list[0].drop } : null;
}
