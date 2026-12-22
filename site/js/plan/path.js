// The learning path (#244, story CB-33). No DOM, so Node can test it.
//
// Five stages in a fixed frame: 1 Fix the leaks (the gap sessions from
// build.js), 2 Openings, 3 Middlegame, 4 Endgames (steps from the three course
// summaries) and 5 Check your progress. Stage 1 is always first and stage 5
// always last; stages 2 to 4 go in the order of where the player's lost games
// turned. A course whose summary is missing is a stage marked "coming soon",
// never an error.
//
// Every number here is counted from the stored games (a result, a flagged
// move, a position) and nothing is predicted.

import { buildPlan } from './build.js';
import { KINDS, PHASES } from './copy.js';
import { derived } from '../app/derived.js';

export const COURSES = ['openings', 'middlegame', 'endgames'];

export const DEFAULT_PACE = { perWeek: 5, minutes: 25 };
export const PACE_LIMITS = { perWeek: [3, 7], minutes: [15, 40] };

const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));

/** A pace from anything: whole numbers inside the limits, else the default. */
export function normalizePace(p) {
  const pick = (v, key) => {
    const [lo, hi] = PACE_LIMITS[key];
    return Number.isFinite(+v) && v !== null && v !== '' ? clamp(Math.round(+v), lo, hi) : DEFAULT_PACE[key];
  };
  return { perWeek: pick(p?.perWeek, 'perWeek'), minutes: pick(p?.minutes, 'minutes') };
}

// ---------------------------------------------------------------- summaries

/** One summary step, or null when it cannot be shown (needs an id, a title and a page). */
function cleanStep(s) {
  if (!s || typeof s !== 'object') return null;
  const str = (v) => typeof v === 'string' && v.trim() !== '';
  if (!str(s.id) || !str(s.title) || !str(s.href)) return null;
  const minutes = Number.isFinite(+s.minutes) && +s.minutes > 0 ? clamp(Math.round(+s.minutes), 1, 60) : 10;
  const priority = Number.isFinite(+s.priority) ? +s.priority : 99;
  return { id: s.id, title: s.title, why: typeof s.why === 'string' ? s.why : '', href: s.href, minutes, priority, doneKey: str(s.doneKey) ? s.doneKey : null, done: s.done === true };
}

/** A course summary as the path uses it, or null when it is not one. */
export function cleanSummary(sum, course) {
  if (!sum || typeof sum !== 'object' || !Array.isArray(sum.steps)) return null;
  const seen = new Set();
  const steps = [];
  for (const raw of sum.steps) {
    const s = cleanStep(raw);
    if (s && !seen.has(s.id)) { seen.add(s.id); steps.push(s); }
  }
  if (!steps.length) return null;
  return {
    stage: course,
    title: typeof sum.title === 'string' && sum.title ? sum.title : PHASES[course].title,
    headline: typeof sum.headline === 'string' ? sum.headline : '',
    steps,
  };
}

/**
 * Load the three course summaries. ``importers`` maps a course to a function
 * returning the module (a dynamic import); a missing module, a module without
 * courseSummary or one that throws gives null for that course.
 * @returns {Promise<{openings, middlegame, endgames}>} each a cleaned summary or null
 */
export async function loadSummaries(results, importers) {
  const out = {};
  await Promise.all(COURSES.map(async (c) => {
    try {
      const mod = await importers[c]();
      if (typeof mod?.courseSummary !== 'function') { out[c] = null; return; }
      // Openings and middlegame are functions of the results alone, so they are kept
      // for the visit (see ../app/derived.js). Endgames also reads the lesson
      // progress in localStorage, which the cache key does not cover: always compute.
      out[c] = c === 'endgames'
        ? cleanSummary(mod.courseSummary(results), c)
        : derived(`plan.summary.${c}`, results, (r) => cleanSummary(mod.courseSummary(r), c));
    } catch {
      out[c] = null;
    }
  }));
  return out;
}

// ------------------------------------------------------------ games lost

const isObj = (v) => v !== null && typeof v === 'object';

/** 'win', 'loss', 'draw' or null for one stored game. */
export function resultFor(game) {
  const r = game?.headers?.Result;
  if (r === '1/2-1/2') return 'draw';
  if (r !== '1-0' && r !== '0-1') return null;
  const won = (r === '1-0') === (game.color === 'white');
  return won ? 'win' : 'loss';
}

/** Pieces other than kings and pawns on the board, both sides, from a FEN. */
export function piecesOnBoard(fen) {
  return (String(fen).split(' ')[0].match(/[qrbnQRBN]/g) || []).length;
}

/** The phase of one flagged move: 'openings', 'endgames' or 'middlegame'. */
export function phaseOf(record) {
  if (record.move_number <= PHASES.openings.untilMove) return 'openings';
  if (piecesOnBoard(record.fen) <= PHASES.endgames.maxPieces) return 'endgames';
  return 'middlegame';
}

/**
 * Where the player's lost games turned: for each lost game, the phase of its
 * single biggest drop in expected score. Only games with a flagged move count.
 * @returns {{lost, counted, openings, middlegame, endgames}}
 */
export function lossesByPhase(results) {
  const out = { lost: 0, counted: 0, openings: 0, middlegame: 0, endgames: 0 };
  if (!isObj(results) || !Array.isArray(results.games) || !Array.isArray(results.report?.positions)) return out;
  const worst = new Map();
  for (const p of results.report.positions) {
    const i = p.game.index;
    const cur = worst.get(i);
    if (!cur || p.record.drop > cur.drop || (p.record.drop === cur.drop && p.record.ply < cur.ply)) worst.set(i, p.record);
  }
  for (const g of results.games) {
    if (resultFor(g) !== 'loss') continue;
    out.lost += 1;
    const rec = worst.get(g.index);
    if (!rec) continue;
    out.counted += 1;
    out[phaseOf(rec)] += 1;
  }
  return out;
}

/** The three courses, the one with the most lost games first; ties keep the usual order. */
export function orderCourses(losses) {
  return COURSES.map((c, i) => ({ c, i })).sort((a, b) => (losses[b.c] || 0) - (losses[a.c] || 0) || a.i - b.i).map((x) => x.c);
}

// --------------------------------------------------------------------- path

const CHECK_STEPS = [
  { id: 'reanalyse', title: 'Analyse your newest games', why: 'Import the games you have played since this report. The same engine and the same rules count the gaps again.', href: './', minutes: 10 },
  { id: 'compare', title: 'Compare with this report', why: 'Each gap is shown next to the figure it had here, per 100 games. A figure from few games is an early signal.', href: 'report.html', minutes: 10 },
];

/**
 * @param o.report     the report (stored or sample)
 * @param o.results    the parsed stored results, or null for the sample
 * @param o.summaries  {openings, middlegame, endgames}: cleaned summaries or null
 * @param o.pace       {perWeek, minutes}
 * @param o.gameBase   1 when the report is a stored one (see buildPlan)
 * @returns {{stages, steps, sessions, weeks, losses, pace}}
 *   stages:   [{id, n, title, state: 'ready'|'soon', headline, order, steps, gaps?}] in path order
 *   sessions: [{n, week, slot, stage, steps, minutes}] one chunk of steps each
 *   weeks:    [{week, sessions}]
 */
export function buildPath({ report, results = null, summaries = {}, pace = DEFAULT_PACE, gameBase = 0 }) {
  pace = normalizePace(pace);
  const gapPlan = buildPlan(report, { start: '2000-01-01', gameBase });
  const gapSteps = gapPlan.sessions.map((s) => ({
    id: `gaps:${s.id}`, stage: 'gaps', title: s.title, why: s.detail, href: s.href, minutes: s.minutes,
    priority: s.seq, meta: KINDS[s.kind].short, kind: s.kind, gap: s.gap, position: s.position || null, goal: s.goal, doneKey: null,
  }));
  const losses = lossesByPhase(results);
  const order = orderCourses(losses);

  const stages = [{
    id: 'gaps', n: 1, title: 'Fix the leaks', state: gapSteps.length ? 'ready' : 'soon',
    headline: 'The gaps in your report, one short series each.', order: null, steps: gapSteps, gaps: gapPlan.gaps,
  }];
  order.forEach((c, i) => {
    const sum = summaries[c] || null;
    const steps = sum
      ? sum.steps.map((s, idx) => ({ ...s, id: `${c}:${s.id}`, stage: c, meta: PHASES[c].short, idx })).sort((a, b) => a.priority - b.priority || a.idx - b.idx)
      : [];
    stages.push({
      id: c, n: i + 2, title: PHASES[c].title, state: sum ? 'ready' : 'soon',
      headline: sum ? sum.headline : '', order: losses.counted ? { games: losses[c], of: losses.counted, lost: losses.lost } : null, steps,
    });
  });
  stages.push({
    id: 'progress', n: 5, title: 'Check your progress', state: 'ready',
    headline: 'Analyse new games and compare them with this report.', order: null,
    steps: CHECK_STEPS.map((s) => ({ ...s, id: `progress:${s.id}`, stage: 'progress', priority: 1, meta: 'Check', doneKey: null })),
  });

  // Chunk the steps into sessions of about ``pace.minutes``; a session never spans two stages.
  const sessions = [];
  for (const st of stages) {
    let cur = null;
    for (const step of st.steps) {
      if (!cur || (cur.minutes + step.minutes > pace.minutes)) {
        cur = { n: sessions.length + 1, week: 0, slot: 0, stage: st.id, steps: [], minutes: 0 };
        sessions.push(cur);
      }
      cur.steps.push(step);
      cur.minutes += step.minutes;
    }
  }
  const weeks = [];
  sessions.forEach((s, i) => {
    s.week = Math.floor(i / pace.perWeek) + 1;
    s.slot = (i % pace.perWeek) + 1;
    if (!weeks[s.week - 1]) weeks.push({ week: s.week, sessions: [] });
    weeks[s.week - 1].sessions.push(s);
  });
  return { stages, steps: stages.flatMap((s) => s.steps), sessions, weeks, losses, pace };
}

/** True when a step's own page says it is done: the summary set ``done: true``, or ``doneKey`` names a localStorage key with a truthy value. */
export function externallyDone(step, storage) {
  if (step.done === true) return true;
  if (!step.doneKey || !storage) return false;
  try {
    const v = storage.getItem(step.doneKey);
    return v !== null && v !== '' && v !== '0' && v !== 'false' && v !== '[]' && v !== 'null';
  } catch {
    return false;
  }
}

/** Steps counted done: ticked by the player or done on their own page. */
export function doneSet(path, ticked, storage = null) {
  const out = new Set();
  for (const s of path.steps) if (ticked.has(s.id) || externallyDone(s, storage)) out.add(s.id);
  return out;
}

/** The session to do today: the first with a step not done, or null. */
export function todayOf(path, done) {
  return path.sessions.find((s) => s.steps.some((x) => !done.has(x.id))) || null;
}

/** {done, total} for a list of steps. */
export function count(steps, done) {
  return { done: steps.filter((s) => done.has(s.id)).length, total: steps.length };
}

/**
 * Was the path built on older results? ``snapshot`` is {savedAt, games} from
 * the last visit. Returns {games} (how many more games, possibly 0) when the
 * stored results are newer, else null.
 */
export function newerResults(snapshot, results) {
  if (!snapshot || !isObj(results) || typeof results.savedAt !== 'string' || typeof snapshot.savedAt !== 'string') return null;
  if (!(results.savedAt > snapshot.savedAt)) return null;
  return { games: Math.max(0, (results.report?.games?.analysed || 0) - (snapshot.games || 0)) };
}
