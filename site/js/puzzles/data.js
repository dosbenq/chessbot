// Reading the puzzle data and choosing what to show (#214, story CB-21).
//
// The sets are the groups of the report (../report/names.js), then the costly opening moves (a phase, not a group:
// OPENING_SET) and the moves without a clear cause. Two sources for each:
//   own      positions from the player's flagged moves: the position before
//            the move, the engine's move as the answer. Today these come from
//            the sample in data/puzzles-sample.json (copied from the report's
//            sample data); later from the real analysis.
//   lichess  puzzles from the Lichess puzzle database, built per gap by
//            scripts/build_puzzles.py into data/puzzles/puzzles-<gap>.json.
//            Used by default when present; until the build has been run (or
//            with ?data=sample) the sample file's puzzles are used. The groups that are
//            newer than those files (#366) take the puzzles of their themes (FROM_THEMES).
//
// Nothing here is used by the engine to choose a move.

import { stepsFromLichess, stepsFromOwn } from './solver.js';
import { rankOwn } from './rank.js';
import { isTheme } from './themes.js';
import { GROUPS, OPENING_SET, PHASES, UNNAMED, groupInfo } from '../report/names.js';

/** The sets to practise, in the order of the picker. */
export const GAP_ORDER = [...Object.keys(GROUPS), OPENING_SET, UNNAMED];

/** The words of a set: {short, name}. */
export const setInfo = (gap) => (gap === OPENING_SET ? { short: PHASES.opening.costly, name: 'Moves that cost you a lot in the first twelve' } : groupInfo(gap));

/** The puzzle themes that stand for a group with no puzzle file of its own. The moves without a clear cause have none: nothing says what to train. */
export const FROM_THEMES = {
  bad_trade: ['capturingDefender', 'intermezzo'],
  missed_defence: ['defensiveMove'],
  piece_activity: ['trappedPiece'],
  pawn_play: ['advancedPawn', 'promotion'],
  [UNNAMED]: [],
};

export const DEFAULT_BAND = 1450;
const SAMPLE_URL = new URL('../../data/puzzles-sample.json', import.meta.url);
const THEME_INDEX_URL = new URL('../../data/puzzles/themes.json', import.meta.url);
const THEME_URL = (id) => new URL(`../../data/puzzles/theme-${id}.json`, import.meta.url);
const OPENING_URL = (id) => new URL(`../../data/puzzles/opening-${id}.json`, import.meta.url);
const REAL_URL = (gap) => new URL(`../../data/puzzles/puzzles-${gap}.json`, import.meta.url);

/** Query parameters, checked: anything unknown falls back to a default. */
export function readParams(search) {
  const q = new URLSearchParams(search);
  const gap = GAP_ORDER.includes(q.get('gap')) ? q.get('gap') : 'hung_piece';
  const source = ['own', 'lichess'].includes(q.get('source')) ? q.get('source') : null;
  const band = Number.parseInt(q.get('band'), 10);
  const n = Number.parseInt(q.get('n'), 10);
  // ``theme`` is also the light/dark choice of every page; a Lichess theme id is never one of those two words.
  const theme = isTheme(q.get('theme')) ? q.get('theme') : null;
  // With nothing asked for, the page opens on the puzzles picked for the player.
  const family = theme === 'opening' && /^[a-z0-9-]+$/.test(q.get('family') || '') ? q.get('family') : null;
  const gaps = q.get('tab') === 'gaps' || q.has('gap') || q.has('source');
  return {
    theme,
    ...(family ? { family } : {}), // one opening family of the opening theme
    tab: theme || q.get('tab') === 'themes' ? 'themes' : gaps ? 'gaps' : 'you',
    gap,
    source,
    band: Number.isFinite(band) && band >= 400 && band <= 3200 ? band : null, // null: from the player's results
    n: Number.isFinite(n) && n >= 1 ? n : 1,
    ...(q.get('again') === '1' ? { again: true } : {}), // the puzzles done before are gone through again
    real: q.get('data') !== 'sample',
  };
}

async function getJson(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${res.status} ${url.pathname.split('/').pop()}`);
  return res.json();
}

/** The data for the page: the sample file, and the built files when asked for. */
export class PuzzleData {
  /** ``real``: try the built files first. ``mine`` is {gap: [item]} from the player's stored results (see own.js), or null for the ones of the sample file. */
  constructor(sample, real, mine = null) {
    this.sample = sample;
    this.real = real;
    this.mine = mine;
    this.cache = new Map();
  }

  static async load(real, mine = null) {
    return new PuzzleData(await getJson(SAMPLE_URL), real, mine);
  }

  /** The index of the Themes tab ({themes: [{id, count, min, max, thumb}], credit, sample, sampleNote, ...}). */
  themeIndex() { return (this.indexPromise ??= getJson(THEME_INDEX_URL)); }

  /**
   * The puzzles of one theme, read only when the theme is opened ({puzzles, bandWidth}). The theme files are
   * the committed ones; ``data=sample`` does not change them.
   */
  theme(id) { return this.file(THEME_URL(id)); }

  /** The puzzles that came up in one opening family (an id of the index's ``openings``), in the same shape. */
  opening(id) { return this.file(OPENING_URL(id)); }

  /** A file, read once; one that failed is tried again the next time. */
  file(url) {
    if (!this.files) this.files = new Map();
    if (!this.files.has(url.href)) {
      this.files.set(url.href, getJson(url).catch((err) => { this.files.delete(url.href); throw err; }));
    }
    return this.files.get(url.href);
  }

  /** Positions from the player's own games for ``gap`` (maybe none). */
  own(gap) { return (this.mine || this.sample.own)[gap] || []; }

  /**
   * Lichess puzzles for ``gap``: {puzzles, sample, credit, note}. With
   * ``real`` set, the built file is read; a missing file falls back to the
   * sample and says so in ``note``.
   */
  async lichess(gap) {
    if (this.cache.has(gap)) return this.cache.get(gap);
    if (FROM_THEMES[gap]) return this.fromThemes(gap);
    let out = {
      puzzles: this.sample.lichess[gap] || [], sample: true,
      credit: this.sample.credit, note: this.sample.sampleNote, bandWidth: this.sample.bandWidth,
    };
    if (this.real) {
      try {
        const doc = await getJson(REAL_URL(gap));
        out = { puzzles: doc.puzzles, sample: false, credit: doc.credit, note: '', bandWidth: doc.bandWidth };
      } catch {
        // Not built yet: the sample's own note already says these are composed puzzles.
      }
    }
    this.cache.set(gap, out);
    return out;
  }

  /** The same for a group that is trained by themes. A theme file that cannot be read is left out. */
  async fromThemes(gap) {
    const docs = await Promise.all(FROM_THEMES[gap].map((id) => this.theme(id).catch(() => null)));
    const index = docs.some(Boolean) ? await this.themeIndex().catch(() => null) : null;
    const puzzles = new Map(docs.flatMap((d) => d?.puzzles ?? []).map((p) => [p.id, p]));
    const out = { puzzles: [...puzzles.values()], sample: false, credit: index?.credit ?? '', note: '', bandWidth: docs.find(Boolean)?.bandWidth };
    if (docs.every(Boolean)) this.cache.set(gap, out);
    return out;
  }

  /** How many positions the gap has in each source, for the picker. Lichess counts are of the sample or the built file. */
  async counts(gap) {
    const l = await this.lichess(gap);
    return { own: this.own(gap).length, lichess: l.puzzles.length };
  }
}

/**
 * The puzzles to work through, as one shape:
 * {id, kind, fen, steps, rating?, own?}. ``fen`` is the position before the
 * opponent's setup move (Lichess) or before your flagged move (own).
 * Lichess puzzles are ordered by distance from your band, easier first on a tie.
 * Own positions are ranked by difficulty and labelled (rank.js); ``band`` is
 * then the player's rating, which decides whether the harder ones lead.
 */
export function buildQueue(kind, items, band, { keepOrder = false } = {}) {
  if (kind === 'own') {
    return rankOwn(items, band).map((o) => ({ id: o.id, kind, fen: o.fen, steps: stepsFromOwn(o.best), own: o }));
  }
  return items
    .map((p, i) => ({ p, i }))
    .sort(keepOrder ? (a, b) => a.i - b.i : (a, b) => Math.abs(a.p.rating - band) - Math.abs(b.p.rating - band) || a.p.rating - b.p.rating || a.i - b.i)
    .map(({ p }) => ({ id: p.id, kind, fen: p.fen, steps: stepsFromLichess(p.moves), rating: p.rating, themes: p.themes }));
}

/** "1400 to 1599", and how it sits against the player's band. */
export function levelOf(rating, band, width = 200) {
  const lo = Math.floor(rating / width) * width;
  const diff = rating - band;
  const relation = Math.abs(diff) <= 150 ? 'near your band' : diff > 0 ? 'above your band' : 'below your band';
  return { range: `${lo} to ${lo + width - 1}`, relation, tone: Math.abs(diff) <= 150 ? 'accent' : diff > 0 ? 'warning' : 'plain' };
}
