// A small memory of earlier reports, so a new one can be compared with the last (#357).
//
// localStorage key gapfinder.history.v1, beside the full results and far smaller:
//   {version: 1, players: {"<site>:<name>": {current, past: [newest first]}}}
// ``current`` summarises the report now shown (or last shown) for that player, ``past`` the ones
// it replaced. A summary is
//   {savedAt, games, from, to, rating, nodes, newest, partial, gaps: {type: {measured, games, cost}},
//    filter?, timeClass?}
// ``filter`` and ``timeClass`` are those of report.player (#367); older summaries have neither. Two
// reports read with another choice, or whose levels are from another time control, are not compared:
// the difference would be the time control's as much as the player's.
// ``current`` also has ``rows``, one [id, day, flags] per game, so the games that are new since the
// last report can be counted on their own; the newest of ``past`` has only the ``ids``. ``partial``
// says that some ids are missing (the stored games had been slimmed to fit).
//
// saveResults (results.js) calls plan() before it overwrites the old report and write() afterwards,
// so the report itself always has first call on the space. Nothing here ever throws: storage that
// is full, blocked or damaged only means there is no comparison.
//
// No DOM, so Node can test it.

import { GAPS } from '../report/copy.js';
import { costOf } from '../report/data.js';

export const HISTORY_KEY = 'gapfinder.history.v1';
const KEEP_REPORTS = 6; // per player
const KEEP_PLAYERS = 4;
const RESULTS_KEY = 'gapfinder.results.v1'; // as results.js, which imports this module

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

/** What one game showed, as bits. These are stored: never renumber them. */
const BITS = { hung_piece: 1, missed_tactic: 2, king_safety: 4, threw_away_win: 8, opening_trouble: 16, time_trouble: 32 };
const WON = 64; // the player was winning at some point
const CLOCK = 128; // the game has clock times

/** The flags of a game: the gap types seen in it, whether it was ever winning, whether it has clocks. */
export const flagsOf = (types, { won = false, clock = false } = {}) => [...types].reduce((f, t) => f | (BITS[t] || 0), 0) | (won ? WON : 0) | (clock ? CLOCK : 0);
export const showed = (flags, type) => (flags & BITS[type]) !== 0;
/** Whether ``type`` could be measured on a game with these flags (as buildResults counts it). */
export const measurable = (flags, type) => (type === 'threw_away_win' ? (flags & (WON | BITS.threw_away_win)) !== 0 : type === 'time_trouble' ? (flags & CLOCK) !== 0 : true);

// cyrb53, a 53-bit string hash: short ids, and a clash among a few hundred games is out of reach.
function hash(text) {
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 2654435761);
    b = Math.imul(b ^ c, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
}

const GAME_LINK = /^https?:\/\/(?:www\.)?(?:chess\.com\/\S*?\d{5,}|lichess\.org\/[A-Za-z0-9]{8})/;

/** The same game has the same id in every import: its link when it has one, else its players, date and moves. */
export function gameId(game) {
  const h = game.headers || {};
  const link = GAME_LINK.exec(h.Link || '');
  if (link) return hash(link[0]);
  const moves = String(game.pgn || '')
    .replace(/^\s*\[[^\n]*\]\s*$/gm, '') // tags
    .replace(/\{[^}]*\}/g, ' ') // comments and clocks
    .replace(/\d+\.+|\$\d+|[!?]+/g, ' ')
    .replace(/\s+/g, ' ').trim();
  return hash([h.White, h.Black, h.Date, h.Result, moves].join('|'));
}

/** "2026.12.20" as 20261220; 0 when the date is missing or partial. */
export const dayOf = (tag) => (/^\d{4}\.\d{2}\.\d{2}$/.test(tag || '') ? Number(tag.replace(/\./g, '')) : 0);

/** One stored row of a game: [id, day, flags]. */
export const rowOf = (game, flags) => [gameId(game), dayOf(game.headers?.Date), flags];

// What the analysis knows about each game but the stored report does not keep (it holds at most 12
// positions per gap). buildResults and mergeResults leave it here for the save that follows, so the
// shape of the stored results stays as it was.
const NOTES = new WeakMap();
/** ``base`` is the savedAt of the report these games were added to, or null for a new report. */
export const note = (results, rows, base = null) => { NOTES.set(results, { rows, base }); return results; };
export const noted = (results) => NOTES.get(results) || null;

/**
 * The rows worked out from stored results alone, or null when they do not hold enough: every count
 * must come out as the report has it.
 */
function rowsFrom({ report, games }) {
  if (games.length !== report.games.analysed) return null;
  const rows = games.map((g) => {
    const types = report.positions.filter((p) => p.game.index === g.index).map((p) => p.gap.label);
    const records = g.records || [];
    return rowOf(g, flagsOf(types, { won: records.some((r) => r.expected_before >= 0.85), clock: records.some((r) => r.clock !== null && r.initial_clock) }));
  });
  const agrees = Object.entries(report.gaps).filter(([t]) => BITS[t]).every(([t, g]) => g.games === rows.filter((r) => showed(r[2], t)).length
    && g.measured === rows.filter((r) => measurable(r[2], t)).length);
  return agrees ? rows : null;
}

function summarise(results, known = null) {
  const { report, games, savedAt } = results;
  const rows = known || rowsFrom(results);
  const ids = rows ? rows.map((r) => r[0]) : games.map(gameId);
  const gaps = {};
  for (const t of Object.keys(GAPS)) {
    const g = report.gaps[t];
    if (!g) continue;
    const kept = report.positions.filter((p) => p.gap.label === t);
    gaps[t] = { measured: g.measured, games: g.games, cost: kept.length ? Math.round(costOf(kept, 0) * 1e4) / 1e4 : null };
  }
  return {
    savedAt, games: report.games.analysed, from: report.games.from || '', to: report.games.to || '',
    rating: report.player.rating ?? null, nodes: report.engine?.nodes ?? null,
    newest: Math.max(0, ...(rows ? rows.map((r) => r[1]) : games.map((g) => dayOf(g.headers?.Date)))),
    partial: ids.length < report.games.analysed,
    ...(report.player.filter && { filter: report.player.filter }),
    ...(report.player.timeClass && { timeClass: report.player.timeClass }),
    gaps, ...(rows ? { rows } : { ids }),
  };
}

/** Whether two summaries are known to be of different time controls. What a summary does not say is no difference. */
const differ = (a, b) => ['filter', 'timeClass'].some((k) => a[k] && b[k] && a[k] !== b[k]);
const idsOf = (s) => s.ids || (s.rows || []).map((r) => r[0]);
const within = (a, b) => { const have = new Set(idsOf(b)); return idsOf(a).every((id) => have.has(id)); };
const without = (s, ...keys) => Object.fromEntries(Object.entries(s).filter(([k]) => !keys.includes(k)));

/**
 * ``next`` becomes the player's current report. The one it replaces moves to the past, unless that
 * would teach nothing: the same games analysed again, or games that are all in the last one kept.
 */
function push(entry, next) {
  const old = entry?.current;
  const past = entry?.past || [];
  if (!old) return { current: next, past };
  const again = !old.partial && !next.partial && within(old, next) && within(next, old);
  if (again || (past[0] && !old.partial && !differ(old, past[0]) && within(old, past[0]))) return { current: next, past };
  const kept = { ...without(old, 'rows', 'ids'), ids: idsOf(old) };
  return { current: next, past: [kept, ...past.map((p) => without(p, 'ids'))].slice(0, KEEP_REPORTS) };
}

export const playerKey = ({ site, username }) => `${site}:${String(username).trim().toLowerCase()}`;

function usable(s) {
  return isObj(s) && typeof s.savedAt === 'string' && isNum(s.games) && isNum(s.newest) && isObj(s.gaps)
    && Object.values(s.gaps).every((g) => isObj(g) && isNum(g.measured) && isNum(g.games))
    && (s.ids === undefined || (Array.isArray(s.ids) && s.ids.every((x) => typeof x === 'string')))
    && (s.rows === undefined || (Array.isArray(s.rows) && s.rows.every((r) => Array.isArray(r) && typeof r[0] === 'string' && isNum(r[1]) && isNum(r[2]))));
}

/** The players' summaries; whatever cannot be read is left out. */
function read(storage) {
  let data = null;
  try { data = JSON.parse(storage.getItem(HISTORY_KEY)); } catch { /* blocked or damaged: start again */ }
  const players = {};
  if (isObj(data) && data.version === 1 && isObj(data.players)) {
    for (const [key, e] of Object.entries(data.players)) {
      if (!isObj(e) || !usable(e.current)) continue;
      const past = Array.isArray(e.past) ? e.past.filter(usable) : [];
      players[key] = { current: e.current, past: past[0]?.ids ? past : [] };
    }
  }
  return players;
}

/**
 * The history as it will be once ``results`` are saved. Call it while the old report is still
 * stored: a report from before there was a history, or whose summary did not fit, is read from there.
 * @returns {object|null} what to pass to write(), or null when nothing could be worked out
 */
export function plan(results, storage) {
  try {
    const players = read(storage);
    let old = null;
    try { old = JSON.parse(storage.getItem(RESULTS_KEY)); } catch { /* damaged: nothing to keep */ }
    if (old?.version === 1 && typeof old.savedAt === 'string') {
      try {
        const k = playerKey(old.report.player);
        if (players[k]?.current.savedAt !== old.savedAt) {
          const s = summarise(old);
          if (usable(s)) players[k] = push(players[k], s);
        }
      } catch { /* not a report we can read */ }
    }
    const key = playerKey(results.report.player);
    const facts = noted(results);
    const entry = players[key];
    delete players[key];
    let mine;
    if (facts?.base) { // games added to the report on show: it is still the same report
      const before = entry?.current.savedAt === facts.base ? entry.current.rows : null;
      mine = { current: summarise(results, before ? [...before, ...facts.rows] : null), past: entry?.past || [] };
    } else {
      mine = push(entry, summarise(results, facts?.rows));
    }
    const others = Object.entries(players).sort(([, a], [, b]) => (a.current.savedAt < b.current.savedAt ? 1 : -1));
    return { added: !!facts?.base, key, players: Object.fromEntries([[key, mine], ...others].slice(0, KEEP_PLAYERS)) };
  } catch {
    return null;
  }
}

/** Store the planned history; when it does not fit, only what this player's next comparison needs. */
export function write(planned, storage) {
  if (!planned) return false;
  const { key, players } = planned;
  const least = { [key]: { ...players[key], past: players[key].past.slice(0, 1) } };
  for (const p of [players, least]) {
    try {
      storage.setItem(HISTORY_KEY, JSON.stringify({ version: 1, players: p }));
      return true;
    } catch { /* quota or blocked */ }
  }
  return false;
}

/**
 * The report on show and the one before it, or null when there is none to compare with (the first
 * report, one of another time control, or no usable history). ``savedAt`` must be that of the results on show.
 * @returns {{current: object, last: object}|null}
 */
export function lastReport(player, savedAt, storage) {
  try {
    const entry = read(storage === undefined ? globalThis.localStorage : storage)[playerKey(player)];
    if (!entry || !entry.current.rows || entry.current.savedAt !== savedAt || !entry.past.length || differ(entry.current, entry.past[0])) return null;
    return { current: entry.current, last: entry.past[0] };
  } catch {
    return null;
  }
}
