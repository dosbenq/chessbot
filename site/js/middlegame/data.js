// What the middlegame page and its summary read (#242, story CB-31). No DOM.
//
// buildMiddlegame(results) takes the parsed stored results (see ../plan/stored.js) or null
// for the sample, and returns the player's lost games with their decisive mistake, and the
// four middlegame themes ranked by the games they cost. Only checked facts: every reason
// comes from tagMove (../gaps/themes.js).

import { tagMove, THEME_IDS, MIN_DROP } from '../gaps/themes.js';
import { SAMPLE_GAMES } from '../replay/sample.js';
import { derived } from '../app/derived.js';

/** Below this expected score (0 to 1) a game is lost for practical purposes. */
export const LOST = 0.35;
/** A player's position this good (or better) before a move counts as "still in the game". */
export const ALIVE = 0.5;

const q = (pairs) => pairs.map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');

export const replayHref = (game, ply) => `replay.html?${q([['game', game], ['ply', ply]])}`;
/** The position before the mistake: the play page's "try" goal (find the better move, then play on). */
export const playHref = (fen) => `play.html?${q([['fen', fen], ['goal', 'try']])}`;

/**
 * The move after which the evaluation never came back, from one player's records.
 * The first move from which every later score stays below LOST; if the fall was gradual, the
 * biggest drop since the player was last clearly in the game. Without such a point (a game
 * lost another way) the biggest drop, with clear: false. Null when there are no records.
 */
export function decisiveMistake(records) {
  const recs = [...records].filter((r) => Number.isFinite(r.expected_after)).sort((a, b) => a.ply - b.ply);
  if (!recs.length) return null;
  let first = -1;
  for (let i = recs.length - 1; i >= 0 && recs[i].expected_after < LOST; i -= 1) first = i;
  const biggest = (from, to) => recs.slice(from, to + 1).reduce((b, r) => (r.drop > b.drop ? r : b));
  if (first < 0) return { record: biggest(0, recs.length - 1), clear: false };
  let start = first;
  while (start > 0 && !(recs[start].expected_before >= ALIVE) && recs[start - 1].expected_after < ALIVE) start -= 1;
  return { record: biggest(start, first), clear: true };
}

const ownResult = (color, result) => {
  if (result === '1-0') return color === 'white' ? 'win' : 'loss';
  if (result === '0-1') return color === 'white' ? 'loss' : 'win';
  if (result === '1/2-1/2') return 'draw';
  return 'unknown';
};

/** Normalise stored results or the sample into games: {id, label, color, lost, records, flagged}. */
function gamesOf(results) {
  if (!results) {
    return SAMPLE_GAMES.map((g) => ({
      id: g.id, label: g.id.replace('sample-', 'Sample game '), color: g.player, lost: true,
      opponent: g.player === 'white' ? g.black.name : g.white.name,
      flagged: g.moments.map((m) => m.record), records: g.moments.map((m) => m.record),
    }));
  }
  const byGame = new Map();
  for (const p of results.report.positions) {
    if (!byGame.has(p.game.index)) byGame.set(p.game.index, []);
    byGame.get(p.game.index).push(p.record);
  }
  return results.games.map((g) => {
    const h = g.headers || {};
    const flagged = byGame.get(g.index) || [];
    const all = Array.isArray(g.records) && g.records.length ? g.records : flagged;
    return {
      id: String(g.index), label: `Game ${g.index + 1}`, color: g.color,
      lost: ownResult(g.color, h.Result) === 'loss',
      opponent: g.color === 'white' ? h.Black || '' : h.White || '',
      flagged, records: all.filter((r) => r.color === g.color),
    };
  });
}

/**
 * The page's data. results: the parsed stored results, or null for the sample.
 * Returns {sample, games, lost, themes}; themes is ranked, most costly first, only those
 * with at least one tagged move. Each theme: {id, lostGames, games, moves, examples}.
 */
export function buildMiddlegame(results) {
  const found = gamesOf(results).map((g) => ({ g, found: g.lost ? decisiveMistake(g.records) : null }));
  // tagMove reads the position of every flagged move, which is the slow part and only changes with
  // the analysis: the tags are kept (see ../app/derived.js) as {game id: {ply: tags}}.
  const table = derived('middlegame.tags', results, () => {
    const out = {};
    for (const { g, found: f } of found) {
      const mine = {};
      for (const record of [...(f ? [f.record] : []), ...g.flagged]) if (!(record.ply in mine)) mine[record.ply] = tagMove(record);
      out[g.id] = mine;
    }
    return out;
  });
  const tagsOf = (g, record) => (table[g.id] && table[g.id][record.ply]) || tagMove(record);
  const games = found.map(({ g, found: f }) => {
    const decisive = f && { ...f, tags: tagsOf(g, f.record) };
    const tagged = g.flagged.map((record) => ({ record, tags: tagsOf(g, record) })).filter((t) => t.tags.length);
    return { ...g, decisive, tagged };
  });
  const themes = THEME_IDS.map((id) => {
    const lostGames = games.filter((g) => g.decisive && g.decisive.tags.some((t) => t.theme === id));
    const examples = [];
    const seen = new Set();
    const add = (g, record, tags, decisive) => {
      const tag = tags.find((t) => t.theme === id);
      const key = `${g.id}:${record.ply}`;
      if (!tag || seen.has(key)) return;
      seen.add(key);
      examples.push({ gameId: g.id, label: g.label, record, tag, decisive, replay: replayHref(g.id, record.ply), play: playHref(record.fen) });
    };
    for (const g of games) if (g.decisive) add(g, g.decisive.record, g.decisive.tags, true);
    for (const g of games) for (const t of g.tagged) add(g, t.record, t.tags, false);
    examples.sort((a, b) => (b.decisive - a.decisive) || (b.record.drop - a.record.drop) || (a.record.ply - b.record.ply));
    const withTheme = new Set(examples.map((e) => e.gameId));
    return { id, lostGames: lostGames.length, games: withTheme.size, moves: examples.length, examples, firstSeen: THEME_IDS.indexOf(id) };
  }).filter((t) => t.moves > 0)
    .sort((a, b) => (b.lostGames - a.lostGames) || (b.games - a.games) || (b.moves - a.moves) || (a.firstSeen - b.firstSeen));
  return { sample: !results, games, lost: games.filter((g) => g.lost), themes, MIN_DROP };
}
