// The player's own games for the replay page (#232, story CB-28).
//
// Turns the stored results (see ../plan/stored.js) into games in the shape of
// sample.js, so the replay session does not care where a game came from:
//   id (the game's index, as a string), white/black {name, rating}, player,
//   date, result, moves (UCI, from the stored PGN), moments [{record, gap}].
// The moments are the report's flagged positions of that game. No DOM.

import { parsePgn } from '../gaps/pgn.js';
import { moveUci } from '../gaps/board.js';
import { derived } from '../app/derived.js';
import { resultOfParsed } from '../gamelist/result.js';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** "2026.12.03" as "3 December 2026"; anything else as it is ("?" gives an empty string). */
export function niceDate(pgnDate) {
  const m = /^(\d{4})\.(\d{2})\.(\d{2})$/.exec(String(pgnDate || ''));
  if (!m || +m[2] < 1 || +m[2] > 12) return pgnDate && !/\?/.test(pgnDate) ? String(pgnDate) : '';
  return `${+m[3]} ${MONTHS[+m[2] - 1]} ${m[1]}`;
}

const rating = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : null);

/** What a replay game keeps of the game itself (its moves), or null when its PGN gives no moves. */
function baseGame(stored) {
  let parsed;
  try { parsed = parsePgn(stored.pgn); } catch { return null; }
  if (!parsed || !parsed.moves.length) return null;
  // The stored headers are a short list; the ratings and the ending are read from the game's own tags.
  const h = { ...parsed.headers, ...Object.fromEntries(Object.entries(stored.headers || {}).filter(([, v]) => v)) };
  return {
    id: String(stored.index),
    white: { name: h.White || 'White', rating: rating(h.WhiteElo) },
    black: { name: h.Black || 'Black', rating: rating(h.BlackElo) },
    player: stored.color,
    date: niceDate(h.Date),
    link: typeof h.Link === 'string' && /^https:\/\//.test(h.Link) ? h.Link : null,
    result: resultOfParsed({ ...parsed, headers: h }),
    moves: parsed.moves.map((m) => moveUci(m.move)),
  };
}

/** The base game with the report's flagged positions of that game (any game's positions may be given). */
function withMoments(base, stored, positions) {
  const moments = positions
    .filter((p) => p.game.index === stored.index && p.record.ply < base.moves.length)
    .map((p) => ({ record: p.record, gap: p.gap }));
  return { ...base, moments };
}

/**
 * One stored game as a replay game, or null when its PGN gives no moves.
 * ``positions`` are the report's flagged positions (any game; the right ones are picked).
 */
export function replayGame(stored, positions) {
  const base = baseGame(stored);
  return base && withMoments(base, stored, positions);
}

/** All of the player's stored games that can be replayed, in the order they were stored. */
export function gamesFromStored(results) {
  // Reading the moves is the slow part and only changes with the analysis, so it is kept (see ../app/derived.js);
  // the flagged moments are the report's own records and are attached each time.
  const bases = derived('replay.games.2', results, (r) => r.games.map(baseGame));
  const positions = results.report.positions;
  const out = [];
  results.games.forEach((g, i) => {
    const base = bases[i];
    if (base) out.push(withMoments(base, g, positions));
  });
  return out;
}
