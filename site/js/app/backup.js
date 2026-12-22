// Back up and restore what the site keeps in this browser (#362, story GF-8).
//
// A backup is one JSON file:
//   { "app": "gapfinder", "kind": "backup", "version": 1, "savedAt": ISO, "keys": { name: text } }
// ``keys`` holds every entry of localStorage and of the site's database (store.js) whose name starts with one of
// OWNED_PREFIXES, as the exact text stored, so a key added later under one of these prefixes is backed up with no change
// here, and the file does not say in which of the two a thing was. A new prefix must be added to the list. sessionStorage only holds results worked out from
// the stored analysis (derived.js), so it is not backed up, and is emptied after a restore. CAUSES_KEY
// holds the same kind of thing: it is left out of the file, refused in one, and removed by a restore.
//
// The file is untrusted: parseBackup checks all of it (../settings/check.js) before anything is
// touched, and restore is all or nothing. Nothing here sends anything anywhere. No DOM, so Node can test it.

import { DERIVED_PREFIX } from './derived.js';
import { browser, isMoved, CAUSES_KEY, RESULTS_KEY, ShutError } from './store.js';
import { entryIsSafe } from '../settings/check.js';

export const OWNED_PREFIXES = ['gf-', 'gapfinder.', 'analysis.', 'bd-', 'lv-', 'sg-'];
export const VERSION = 1;
export { CAUSES_KEY, RESULTS_KEY };
/** Room for 200 games, each with its review: about 20 MB. Anything larger is not read at all. */
export const MAX_BYTES = 100 * 1024 * 1024;
const MAX_KEYS = 5000;

export const isOwned = (name) => typeof name === 'string' && OWNED_PREFIXES.some((p) => name.startsWith(p));

/** Every entry of ``storage`` (or of a Map) that is the site's, as a Map. Throws when storage cannot be read. */
export function readAll(storage) {
  if (storage instanceof Map) return new Map([...storage].filter(([k]) => isOwned(k)).sort(([a], [b]) => (a < b ? -1 : 1)));
  const names = [];
  for (let i = 0; i < storage.length; i += 1) names.push(storage.key(i));
  return new Map(names.filter(isOwned).sort().map((k) => [k, storage.getItem(k)]));
}

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const parse = (text) => { try { return JSON.parse(text); } catch { return undefined; } };

/** The stored analysis in the shape loadResults accepts, or null. */
function analysisOf(text) {
  const r = parse(text);
  return r && r.version === 1 && isObject(r.report) && isObject(r.report.player) && Array.isArray(r.games) ? r : null;
}

const day = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** Leaves out what parseBackup would refuse, so that one damaged entry does not spoil the whole file. */
function usable(all) {
  return new Map([...all].filter(([k, v]) => k !== CAUSES_KEY && entryIsSafe(k, v) && (k !== RESULTS_KEY || analysisOf(v))));
}

/** Everything the site keeps in this browser, wherever it is, as a Map. Rejects when it cannot all be read. */
export const readEverything = async (store = browser) => readAll(await store.all());

/** {name, text, count, skipped} for the file to download; count 0 means there is nothing to back up. */
export function makeBackup(storage, now = new Date()) {
  const stored = readAll(storage);
  stored.delete(CAUSES_KEY); // worked out again from the analysis
  const all = usable(stored);
  const file = { app: 'gapfinder', kind: 'backup', version: VERSION, savedAt: now.toISOString(), keys: Object.fromEntries(all) };
  return { name: `gapfinder-backup-${day(now)}.json`, text: JSON.stringify(file), count: all.size, skipped: stored.size - all.size };
}

const NOT_OURS = 'That file is not a Gapfinder backup.';
const DAMAGED = 'That backup is damaged, so it was not used.';
export const TOO_LARGE = 'That file is too large to be a Gapfinder backup.';

/** Check a whole file: {ok: true, savedAt, keys: Map} or {ok: false, error: one line}. Writes nothing. */
export function parseBackup(text) {
  const no = (error) => ({ ok: false, error });
  if (typeof text !== 'string') return no(NOT_OURS);
  if (text.length > MAX_BYTES) return no(TOO_LARGE);
  const file = parse(text.replace(/^\uFEFF/, ''));
  if (file === undefined) return no(/"app"\s*:\s*"gapfinder"/.test(text.slice(0, 200)) ? DAMAGED : NOT_OURS);
  if (!isObject(file) || file.app !== 'gapfinder' || file.kind !== 'backup') return no(NOT_OURS);
  if (Number.isInteger(file.version) && file.version > VERSION) return no('That backup is from a newer Gapfinder. Reload this page and try again.');
  if (file.version !== VERSION || !isObject(file.keys)) return no(DAMAGED);
  const entries = Object.entries(file.keys);
  if (!entries.length || entries.length > MAX_KEYS) return no(DAMAGED);
  if (!entries.every(([k, v]) => isOwned(k) && typeof v === 'string')) return no(DAMAGED);
  const keys = new Map(entries);
  if (usable(keys).size !== keys.size) return no(DAMAGED);
  const savedAt = typeof file.savedAt === 'string' && Number.isFinite(Date.parse(file.savedAt)) ? file.savedAt : null;
  return { ok: true, savedAt, keys };
}

const size = (v) => (Array.isArray(v) ? v.length : isObject(v) ? Object.keys(v).length : 0);
const many = (n, one, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;

const SETTING = /^(gf-(pieces|board|theme|motion|depth|site|last|play-level|coach-comments|coach-folded)$|analysis\.coach\.hidden$|(bd|lv|sg)-)/;

/**
 * What a set of entries holds, as plain lines (to be shown as text, never as HTML).
 * The counts are read leniently: an entry that cannot be read counts as "other".
 */
export function describe(keys) {
  const lines = [];
  let used = 0;
  let ticks = 0;
  let lessons = 0;
  let endgames = 0;
  let puzzles = 0;
  let puzzleKeys = 0;
  let practised = 0;
  let openings = 0;
  let prep = 0;
  let reviews = 0;
  let settings = 0;
  for (const [k, v] of keys) {
    const data = parse(v);
    if (k === 'gf-plan-route') continue; // the plan page's own list, rebuilt from the report
    used += 1;
    if (k === RESULTS_KEY && analysisOf(v)) {
      const who = typeof data.report.player.username === 'string' ? data.report.player.username.slice(0, 40) : '';
      lines.push(`Your report: ${many(data.games.length, 'game')}${who ? ` for ${who}` : ''}`);
    } else if (k.startsWith('gf-path-')) ticks += size(data?.done);
    else if (k === 'gapfinder.lessons.v1') lessons += size(data?.done);
    else if (k === 'gapfinder.endgames.v1') endgames += size(data?.solved);
    else if (k === 'gf-practised') practised += Array.isArray(data) ? data.filter((x) => typeof x === 'string' && !x.startsWith('~')).length : 0; // "~": nothing was asked there
    else if (k.startsWith('gf-theme-done-')) { puzzles += size(data); puzzleKeys += 1; } else if (k.startsWith('gf-puzzle-') || k.startsWith('gf-theme-')) puzzleKeys += 1;
    else if (k === 'gapfinder.openings.repair.v1') openings += size(data?.items);
    else if (k === 'analysis.prep.v1') prep += size(data?.lines);
    else if (k.startsWith('gapfinder.review.') && !k.startsWith('gapfinder.review.lines.')) reviews += 1;
    else if (SETTING.test(k)) settings += 1;
    else used -= 1;
  }
  if (ticks) lines.push(`${many(ticks, 'plan step')} ticked off`);
  if (practised) lines.push(`Practice: ${many(practised, 'position')} done`);
  else if (puzzles) lines.push(`Puzzle progress: ${many(puzzles, 'theme puzzle')} done`);
  else if (puzzleKeys) lines.push('Puzzle progress');
  if (lessons) lines.push(`${many(lessons, 'lesson')} done`);
  if (endgames) lines.push(`${many(endgames, 'endgame')} solved`);
  if (openings) lines.push(`${many(openings, 'opening position')} in practice`);
  if (prep) lines.push(many(prep, 'saved opening line'));
  if (reviews) lines.push(many(reviews, 'game review'));
  if (settings) lines.push('Your settings');
  const other = keys.size - used - (keys.has('gf-plan-route') ? 1 : 0);
  if (other) lines.push(many(other, lines.length ? 'other saved item' : 'saved item'));
  return lines;
}

/**
 * Replace everything the site has in ``storage`` with ``keys`` (from parseBackup).
 * All or nothing: if any write fails the old entries are put back.
 * Returns {ok: true}, or {ok: false, intact} where intact says the old data is as it was; when it
 * is false (the browser would not take the old data back either) ``old`` holds it as a backup file.
 */
export function restore(keys, storage, session = null) {
  let old;
  try { old = readAll(storage); } catch { return { ok: false, intact: true }; }
  const clear = () => { for (const k of readAll(storage).keys()) storage.removeItem(k); };
  try {
    clear();
    for (const [k, v] of keys) storage.setItem(k, v);
  } catch {
    try {
      clear();
      for (const [k, v] of old) storage.setItem(k, v);
    } catch {
      return { ok: false, intact: false, old: makeBackup(old).text };
    }
    return { ok: false, intact: true };
  }
  forgetDerived(session);
  return { ok: true };
}

function forgetDerived(session) {
  try {
    const stale = [];
    for (let i = 0; i < session.length; i += 1) if (session.key(i)?.startsWith(DERIVED_PREFIX)) stale.push(session.key(i));
    for (const k of stale) session.removeItem(k);
  } catch { /* no session storage: nothing was kept there */ }
}

/**
 * restore() for all of the site's data: the analysis and the reviews go into the database, the rest into localStorage. Still
 * all or nothing. The database's half is one transaction, which also notes the other half, so a page closed in between leaves
 * a restore that the next page completes (store.js). Without a database everything goes to localStorage. When there is data in
 * a database that does not open, nothing is restored: {ok: false, intact: true, shut: true}.
 */
export async function restoreEverything(keys, store = browser, session = null) {
  const big = new Map([...keys].filter(([k]) => isMoved(k)));
  const small = new Map([...keys].filter(([k]) => !isMoved(k)));
  let old;
  let half;
  try {
    old = await readEverything(store);
    half = await store.swap(big, { remove: [...readAll(store.fallback).keys()], set: [...small] });
  } catch (error) { return { ok: false, intact: true, ...(error instanceof ShutError && { shut: true }) }; }
  if (!half) return restore(keys, store.fallback, session);
  const done = restore(small, store.fallback, session);
  if (done.ok) {
    await half.finish();
    return done;
  }
  try {
    await half.undo();
    if (done.intact) return done;
  } catch { /* the database would not take its old half back */ }
  return { ok: false, intact: false, old: makeBackup(old).text };
}
