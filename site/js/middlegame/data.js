// What the middlegame page and its summary read (#242, story CB-31). No DOM.
//
// buildMiddlegame(results) takes the parsed stored results (see ../plan/stored.js) or null
// for the sample, and returns the player's lost games with their decisive mistake, and the
// causes ranked by the games they cost. The causes are the groups of the report
// (../report/causes.js), over the same moves, so a group has the same games and moves here as
// there; only the order is this page's own. Moves without a proven cause are in no group.

import { gapOf } from '../report/causes.js';
import { GROUPS, UNNAMED } from '../report/names.js';
import { SAMPLE_GAMES } from '../replay/sample.js';

const GROUP_IDS = Object.keys(GROUPS);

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

/** Normalise stored results or the sample into games: {id, label, color, lost, records, flagged: [{record, gap}]}. */
function gamesOf(results) {
  if (!results) {
    return SAMPLE_GAMES.map((g) => ({
      id: g.id, label: g.id.replace('sample-', 'Sample game '), color: g.player, lost: true,
      opponent: g.player === 'white' ? g.black.name : g.white.name,
      flagged: g.moments.map(({ record }) => ({ record, gap: gapOf(record) })), records: g.moments.map((m) => m.record),
    }));
  }
  const byGame = new Map();
  for (const p of results.report.positions) {
    if (!byGame.has(p.game.index)) byGame.set(p.game.index, []);
    byGame.get(p.game.index).push(p);
  }
  return results.games.map((g) => {
    const h = g.headers || {};
    const flagged = byGame.get(g.index) || [];
    const all = Array.isArray(g.records) && g.records.length ? g.records : flagged.map((p) => p.record);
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
 * with at least one move. Each theme: {id, lostGames, games, moves, examples}; ``id`` is a group of names.js.
 * A game's ``decisive`` is {record, clear, gap}: gap is null when the move was not flagged or has no proven cause.
 */
export function buildMiddlegame(results) {
  const games = gamesOf(results).map((g) => {
    const d = g.lost ? decisiveMistake(g.records) : null;
    const gap = d && g.flagged.find((p) => p.record.ply === d.record.ply)?.gap;
    return { ...g, decisive: d && { ...d, gap: gap && gap.label !== UNNAMED ? gap : null } };
  });
  const themes = GROUP_IDS.map((id, order) => {
    const examples = games.flatMap((g) => g.flagged.filter((p) => p.gap.label === id).map(({ record, gap }) => ({
      gameId: g.id, label: g.label, record, gap, decisive: g.decisive?.record.ply === record.ply, replay: replayHref(g.id, record.ply), play: playHref(record.fen),
    })));
    examples.sort((a, b) => (b.decisive - a.decisive) || (b.record.drop - a.record.drop) || (a.record.ply - b.record.ply));
    return { id, lostGames: examples.filter((e) => e.decisive).length, games: new Set(examples.map((e) => e.gameId)).size, moves: examples.length, examples, order };
  }).filter((t) => t.moves > 0)
    .sort((a, b) => (b.lostGames - a.lostGames) || (b.games - a.games) || (b.moves - a.moves) || (a.order - b.order));
  return { sample: !results, games, lost: games.filter((g) => g.lost), themes };
}
