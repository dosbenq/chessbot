// Mistakes grouped by type (#326; on the shared causes since #366). No DOM, so Node can test it.
//
// The type of a flagged move is its cause in js/gaps/diagnose.js, under the id and the name of names.js. This module
// adds what only the cards need: which puzzles train a type, the groups with their numbers, and the links.
//
// The records are the stored ones (snake_case, see site/js/report/sample.js).

import { Position, moveFromUci, PAWN, KNIGHT, BISHOP, ROOK, QUEEN, KING } from '../gaps/board.js';
import { parsePgn } from '../gaps/pgn.js';
import { causeOf } from './causes.js';
import { PHASES, THEMES_TAB, TYPES, UNNAMED, typeId } from './names.js';

export { THEMES_TAB, TYPES };
export const TYPE_IDS = Object.keys(TYPES);

/** The puzzle theme of a mate in ``length`` moves (Lichess mateIn1..4); the themes tab for a longer one. */
const mateTheme = (length) => (length >= 1 && length <= 4 ? `mateIn${length}` : THEMES_TAB);

/** The endgame theme the pieces on ``board`` fit (pawn, rook, bishop, knight, queen, queen and rook); else the themes tab. */
export function endgameTheme(board) {
  const kinds = new Set();
  for (const [, p] of board.pieceMap()) if (p.type !== PAWN && p.type !== KING) kinds.add(p.type);
  if (!kinds.size) return 'pawnEndgame';
  const only = (...types) => [...kinds].every((k) => types.includes(k));
  if (only(ROOK)) return 'rookEndgame';
  if (only(BISHOP)) return 'bishopEndgame';
  if (only(KNIGHT)) return 'knightEndgame';
  if (only(QUEEN)) return 'queenEndgame';
  if (only(QUEEN, ROOK) && kinds.has(QUEEN) && kinds.has(ROOK)) return 'queenRookEndgame';
  return THEMES_TAB;
}

/** The puzzle theme that trains one cause on this position: a mate by its length, an ending by its pieces, else the type's own. */
function themeOf({ cause, facts }, record) {
  if (cause === 'missed_mate' || cause === 'allowed_mate') return mateTheme(facts.mate);
  if (cause === 'missed_ending_win') return endgameTheme(Position.fromFen(record.fen));
  if (cause === 'lost_ending') {
    return endgameTheme(Position.fromFen(record.fen).pushed(moveFromUci(record.move)).pushed(moveFromUci(record.reply_line[0])));
  }
  return TYPES[typeId(cause)].theme;
}

/**
 * The type of one flagged move: {type, reason, theme} (``theme``: the Lichess puzzle theme to practise, null when none
 * fits). Never throws: a record that cannot be read is "other". The replay page finds the positions of ``?type=`` with it.
 * @param {object} record  a stored record: fen, move, best_line, reply_line, expected_before/after, drop, move_number
 */
export function classifyMistake(record) {
  return mistakeOf({ record });
}

/** The same for a position of the report, whose cause is known already (causes.js). */
export function mistakeOf({ record, gap }) {
  const d = gap?.cause ? gap : causeOf(record);
  return { type: typeId(d.cause), reason: d.reason, theme: themeOf(d, record) };
}

/** The points a move cost: the drop in expected score, times 100, rounded. */
export const pointsOf = (record) => Math.round(record.drop * 100);

/**
 * Group flagged positions ({game, record, gap, previous}) by type:
 * [{type, count, points, positions, typical, theme}], the type that cost most points first ("other" always last).
 * ``typical`` is the position whose cost is nearest the type's median (the earlier on a tie), so the thumbnail shows an
 * ordinary case, not the worst. ``theme`` is the puzzle theme most of the type's positions agree on.
 */
export function groupMistakes(positions) {
  const groups = new Map();
  for (const p of positions) {
    const mistake = mistakeOf(p);
    if (!groups.has(mistake.type)) groups.set(mistake.type, []);
    groups.get(mistake.type).push({ ...p, mistake });
  }
  const rows = [...groups].map(([type, list]) => {
    const costs = list.map((p) => p.record.drop).sort((a, b) => a - b);
    const median = costs[Math.floor((costs.length - 1) / 2)];
    const typical = [...list].sort((a, b) => Math.abs(a.record.drop - median) - Math.abs(b.record.drop - median) || a.record.ply - b.record.ply)[0];
    const themes = new Map();
    for (const p of list) if (p.mistake.theme) themes.set(p.mistake.theme, (themes.get(p.mistake.theme) || 0) + 1);
    const theme = [...themes].sort((a, b) => b[1] - a[1])[0]?.[0] ?? TYPES[type].theme;
    return { type, count: list.length, points: list.reduce((s, p) => s + pointsOf(p.record), 0), positions: list, typical, theme };
  });
  return rows.sort((a, b) => (a.type === 'other') - (b.type === 'other') || b.points - a.points || b.count - a.count
    || TYPE_IDS.indexOf(a.type) - TYPE_IDS.indexOf(b.type));
}

/**
 * When the mistakes happened: [{phase, name, count, action: {label, href}}] for the three phases, in the order of a game.
 * ``repair`` is an opening id (openingRepairId) or null.
 */
export function groupPhases(positions, { repair = null } = {}) {
  const actions = {
    opening: { label: 'Opening repair', href: repair ? `openings.html?repair=${encodeURIComponent(repair)}` : 'openings.html' },
    middlegame: { label: 'Middlegame', href: 'middlegame.html' },
    ending: { label: 'Endgames', href: 'endgames.html' },
  };
  return Object.entries(PHASES).map(([phase, { short }]) => ({
    phase, name: short, count: positions.filter((p) => p.gap.phase === phase).length, action: actions[phase],
  }));
}

/**
 * The opening to repair (``openings.html?repair=<id>``): the family the player's costly opening moves most
 * often come from, as "<colour>-<family slug>" (the ids of js/openings/repertoire.js). ``namer`` is {lookup(sans) -> {name}|null};
 * ``games`` are the stored games ({index, color, pgn}); ``slug`` and ``familyOf`` are those of js/openings/names.js.
 * Null when no game of a mistake is known or named.
 */
export function openingRepairId(positions, games, namer, { slug, familyOf }, plies = 24) {
  const byIndex = new Map(games.map((g) => [g.index, g]));
  const counts = new Map();
  for (const p of positions) {
    const g = byIndex.get(p.game.index);
    if (!g) continue;
    let sans;
    try { sans = parsePgn(g.pgn).moves.slice(0, plies).map((n) => n.san); } catch { continue; }
    const hit = namer.lookup(sans);
    if (!hit) continue;
    const id = `${g.color}-${slug(familyOf(hit.name))}`;
    counts.set(id, (counts.get(id) || 0) + 1);
  }
  return [...counts].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0]?.[0] ?? null;
}

/**
 * The actions of a card, each fitting the type: your positions (always; replay.html reads ``gap`` and ``type``), themed
 * puzzles, endgames.
 */
export function actionsFor(row) {
  const t = TYPES[row.type];
  const gap = encodeURIComponent(row.typical.gap.label);
  const out = [{ id: 'positions', label: 'Your positions', href: row.type === UNNAMED ? 'replay.html' : `replay.html?type=${row.type}&gap=${gap}` }];
  if (row.theme) out.push({ id: 'puzzles', label: 'Themed puzzles', href: row.theme === THEMES_TAB ? `puzzles.html?${THEMES_TAB}` : `puzzles.html?theme=${encodeURIComponent(row.theme)}` });
  if (t.endgames) out.push({ id: 'endgames', label: 'Endgames', href: 'endgames.html' });
  return out;
}
