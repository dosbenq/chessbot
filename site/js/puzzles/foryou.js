// "For you": which themes to practise, from where the player's games and puzzles go wrong. Pure: no DOM, no storage,
// no fetch, so Node can test it.
//
// Two kinds of evidence, and nothing else:
//   games    the flagged moves of the report, typed by report/mistakes.js. Each typed move points at the themes that
//            train it (themesFor), and carries what it cost. A move with no proven type ("other") only counts for what
//            the board still shows: that it was an ending, or that the better move was a quiet one, at half its cost.
//            This follows the report's "Your mistakes by type", not the headline gaps, which sort differently.
//   puzzles  the player's own results (log.js): a theme whose level is under their overall level counts for it, and a
//            theme they now solve above their rating counts against it, so it fades as they improve.
//
// With neither, there is nothing to match, and the set is a mix of the common ideas (STARTER) that finds out.

import { classifyMistake, isEnding, endgameTheme, TYPES, THEMES_TAB, pointsOf } from '../report/mistakes.js';
import { Position, moveFromUci } from '../gaps/board.js';
import { themeInfo } from './themes.js';
import { skillsFrom, ENOUGH } from './log.js';

export const SET_SIZE = 10;
/** No theme fills more than this many of a set, however large its share, so the answer is never given by the theme. */
export const MAX_PER_AREA = 4;
export const MAX_AREAS = 5;
/** Below this weight a theme is not worth a place. */
export const MIN_WEIGHT = 0.08;
/** How far the puzzles of a theme start under the player's level in it: a little more than half should be solved clean. */
export const EASE = 100;
/** A theme's level is trusted within this far of the player's rating. */
export const LEVEL_SPAN = 400;
export const STARTER = ['fork', 'hangingPiece', 'mateIn2', 'pin', 'defensiveMove', 'discoveredAttack', 'rookEndgame', 'backRankMate', 'skewer', 'mateIn1'];

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/** The endgame theme for a position whose pieces are mixed: a rook on the board makes it rook play, else the minor piece. */
function mixedEndgame(fen) {
  const pieces = fen.split(' ')[0].toLowerCase();
  if (pieces.includes('q')) return 'queenEndgame';
  if (pieces.includes('r')) return 'rookEndgame';
  return pieces.includes('n') ? 'knightEndgame' : 'bishopEndgame';
}

/** What a move without a proven type still shows on the board, as {theme, type}, or null. */
function plainFacts(record) {
  try {
    const board = Position.fromFen(record.fen);
    if (isEnding(board)) {
      const theme = endgameTheme(board);
      return { type: 'ending', theme: theme === THEMES_TAB ? mixedEndgame(record.fen) : theme };
    }
    const best = moveFromUci(record.best);
    if (!board.isLegal(best) || board.isCapture(best) || board.pushed(best).isCheck() || best.promotion) return null;
    return { type: 'quiet', theme: 'quietMove' };
  } catch {
    return null;
  }
}

/** The names of what plainFacts found, beside the report's own type names. */
const PLAIN_NAMES = { ending: 'Costly moves in endings', quiet: 'Missed quiet moves' };
const nameOf = (type) => PLAIN_NAMES[type] || TYPES[type].name;

/** The themes that train one typed mistake, as [[theme id, share of its cost]]; empty when nothing was proven. */
export function themesFor({ type, theme }, record) {
  const one = theme && theme !== THEMES_TAB ? theme : null;
  switch (type) {
    case 'missed_mate': return [[one || 'mateIn4', 1]];
    case 'allowed_mate': return [['exposedKing', 0.5], ['defensiveMove', 0.5]];
    case 'missed_pin': return [['pin', 1]];
    case 'allowed_pin': return [['pin', 0.7], ['defensiveMove', 0.3]];
    case 'allowed_fork':
    case 'allowed_skewer':
    case 'allowed_discovered': return [[one, 0.7], ['defensiveMove', 0.3]];
    case 'lost_ending':
    case 'missed_ending_win': return [[one || mixedEndgame(record.fen), 1]];
    case 'opening': return [['opening', 1]];
    default: return one ? [[one, 1]] : [];
  }
}

/** What the report's flagged positions say: Map(theme id -> {times, points, types: Map(type -> times), positions}). */
export function gameEvidence(positions) {
  const out = new Map();
  for (const p of positions || []) {
    let { type, theme } = classifyMistake(p.record);
    let links = themesFor({ type, theme }, p.record);
    const plain = type === 'other' ? plainFacts(p.record) : null;
    if (plain) { type = plain.type; links = [[plain.theme, 0.5]]; }
    for (const [id, share] of links) {
      if (!out.has(id)) out.set(id, { times: 0, points: 0, types: new Map(), positions: [] });
      const e = out.get(id);
      e.times += 1;
      e.points += pointsOf(p.record) * share;
      e.types.set(type, (e.types.get(type) || 0) + 1);
      e.positions.push(p);
    }
  }
  return out;
}

/** How far the puzzles say a theme lags (1: far under the player's overall level) or is mastered (-1). 0 with too few. */
export function puzzleSignal(skill, all, base) {
  if (!skill || skill.n < ENOUGH) return 0;
  const trust = skill.n / (skill.n + ENOUGH);
  const lag = (all.level - skill.level) / 150;
  if (lag > 0) return clamp(lag, 0, 1) * trust;
  return -clamp((skill.level - base) / 150, 0, 1) * trust;
}

/**
 * The themes to practise, the most needed first:
 * [{theme, weight, level, games: evidence or null, solved: {n, clean} or null}], at most MAX_AREAS.
 * ``has(theme)`` says whether there are puzzles for it. Empty when there is no evidence (see starterAreas).
 */
export function weakAreas({ positions = [], log = [], base, has = () => true }) {
  const games = gameEvidence(positions);
  const { all, themes: skills } = skillsFrom(log, base);
  const most = Math.max(1, ...[...games.values()].map((e) => e.points));
  const areas = [];
  for (const theme of new Set([...games.keys(), ...skills.keys()])) {
    if (!has(theme) || !themeInfo(theme)) continue;
    const e = games.get(theme) || null;
    const s = skills.get(theme) || null;
    const signal = puzzleSignal(s, all, base);
    // Solving a theme well takes away at most two thirds of what the games say: the games are the test.
    const weight = (e ? e.points / most : 0) * (1 + 0.67 * Math.min(0, signal)) + 0.8 * Math.max(0, signal);
    if (weight < MIN_WEIGHT) continue;
    areas.push({ theme, weight, level: levelFor(s, base), games: e, solved: s && s.n >= ENOUGH ? { n: s.n, clean: s.clean } : null });
  }
  return areas.sort((a, b) => b.weight - a.weight || (a.theme < b.theme ? -1 : 1)).slice(0, MAX_AREAS);
}

/** The rating of puzzle to give in a theme: a little under the player's level in it. */
function levelFor(skill, base) {
  return Math.round(clamp(skill ? skill.level : base, base - LEVEL_SPAN, base + LEVEL_SPAN) - EASE);
}

/** The common ideas, equally weighted, for a player nothing is known about yet. */
export function starterAreas({ log = [], base, has = () => true }) {
  const { themes } = skillsFrom(log, base);
  return STARTER.filter(has).map((theme) => ({ theme, weight: 1, level: levelFor(themes.get(theme), base), games: null, solved: null }));
}

/** How many of ``size`` puzzles each area gets: in proportion to its weight, at least one, at most MAX_PER_AREA. */
export function shares(areas, size = SET_SIZE) {
  const got = areas.map((_, i) => (i < size ? 1 : 0));
  const cap = Math.max(MAX_PER_AREA, Math.ceil(size / Math.max(1, areas.length)));
  for (let left = size - got.reduce((a, b) => a + b, 0); left > 0; left -= 1) {
    let pick = -1;
    areas.forEach((a, i) => {
      if (got[i] < cap && (pick < 0 || a.weight / (got[i] + 1) > areas[pick].weight / (got[pick] + 1))) pick = i;
    });
    if (pick < 0) break;
    got[pick] += 1;
  }
  return got;
}

/**
 * The puzzles of one set: [{puzzle, area}]. ``lists`` are the areas' puzzles, in the order of ``areas``. A puzzle that is
 * in the log is only used again when its theme has nothing new, and never twice in a set. The areas take turns, and within
 * an area the puzzles get harder.
 */
export function pickSet(areas, lists, log = [], size = SET_SIZE) {
  const seen = new Set(log.map((e) => e[0]));
  const used = new Set();
  const counts = shares(areas, size);
  const taken = areas.map((area, i) => {
    const near = (a, b) => Math.abs(a.rating - area.level) - Math.abs(b.rating - area.level) || a.rating - b.rating || (a.id < b.id ? -1 : 1);
    const order = [...lists[i].filter((p) => !seen.has(p.id)).sort(near), ...lists[i].filter((p) => seen.has(p.id)).sort(near)];
    const mine = [];
    for (const p of order) {
      if (mine.length === counts[i]) break;
      if (used.has(p.id)) continue;
      used.add(p.id);
      mine.push(p);
    }
    return mine.sort((a, b) => a.rating - b.rating);
  });
  const out = [];
  for (let round = 0; taken.some((t) => round < t.length); round += 1) {
    taken.forEach((t, i) => { if (round < t.length) out.push({ puzzle: t[round], area: areas[i] }); });
  }
  return out;
}

/** Why an area was picked, from its evidence only: "3 times in your games: walked into forks. 1 of 4 solved here." */
export function reasonFor(area) {
  const parts = [];
  if (area.games) {
    const n = area.games.times;
    const type = [...area.games.types].sort((a, b) => b[1] - a[1])[0][0];
    parts.push(`${nameOf(type)}: ${n === 1 ? 'once' : n === 2 ? 'twice' : `${n} times`} in your games.`);
  }
  if (area.solved) parts.push(`${area.solved.clean} of ${area.solved.n} puzzles solved first try.`);
  return parts.join(' ') || themeInfo(area.theme).blurb;
}
