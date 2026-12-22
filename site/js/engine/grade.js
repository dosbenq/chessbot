// One rule for grading a move, shared by every page that grades one (#347): the game review (its moves,
// side lines and Retry), find-the-move, the puzzles' free play and the coach's word after a move.
//
// The rule: a move is compared like with like against the best move, inside ONE search of the position
// before it. When the move is one of that search's lines, its score is read from there; otherwise a second
// search of the same position, at the same depth, looks at just the best move and the move played
// (`searchmoves`), and the two are compared inside it. Never the score of one search against the score of
// another search of the position after the move (a different depth and side to move), which is how the
// engine's own suggestion used to come out as an inaccuracy. So:
//   * the engine's first choice in the grading search is "best", always;
//   * a move within NOISE of it (expected points) is never worse than "excellent";
//   * a move the site suggested is graded by the search that suggested it (a page offers its searches
//     to the grader, which grades from the deepest one it knows).
//
// Depth, not node counts: GRADE_DEPTH at least, adaptive up to MAX_DEPTH like chess.com. A search goes on
// past GRADE_DEPTH when the verdict is close to a class boundary, when the move was the engine's first
// choice a little shallower but is not now, or when it is one of two best moves that are too close to
// tell apart; it stops at GRADE_DEPTH when the position is clear (a mate is found, or the gap is large).
// Each step is a finished iteration of one search (StockfishEngine's `until`), so the answer is exactly
// that of a search to that depth: deterministic, never limited by time.
//
// Classes are those of score.js (LOSS_CLASSES): best, excellent, good, inaccuracy, mistake, blunder.

import { expectedPoints, classifyLoss, LOSS_CLASSES } from './score.js';
import { Position, moveFromUci } from '../gaps/board.js';

/** Every grade is searched to at least this depth. */
export const GRADE_DEPTH = 18;
/** ...and, when the verdict is not clear there, up to this one (two plies at a time, like 20 and 22). */
export const MAX_DEPTH = 22;
/** Lines of the grading search: the best move and its closest rival. */
export const GRADE_MULTIPV = 2;
/** A move this close to the best (expected points) is a tie within the engine's noise: never below "excellent". */
export const NOISE = LOSS_CLASSES[0].max;
/** A loss within this share of a class boundary (20%: 0.016 to 0.024 around 0.02, 0.08 to 0.12 around 0.10) is searched deeper. */
export const MARGIN = 0.2;
/** Two best moves this close (expected points) cannot be told apart at one depth: one more is asked. */
export const CLOSE = 0.005;
/** Two best moves too close to tell apart are looked at to this depth, no deeper: the class (best or excellent) hardly depends on it. */
export const CLOSE_DEPTH = 20;
/**
 * A move this much worse than the best (expected points; a page accepts up to 0.05) at two finished depths in a row
 * from FAR_DEPTH on will not turn out to be a good one: a page may say "not that one" before the grade is finished
 * (#385). In 104 close calls from the sample games 45 moves passed this mark, and the finished grade agreed each time.
 */
export const FAR_OFF = 0.15;
export const FAR_DEPTH = 12;
/** Depth of a first look (#416): there in a fraction of a second, right most of the time, and replaced by the grade. */
export const LOOK_DEPTH = 12;
/** "Was the engine's first choice a little shallower": at one of this many depths before the last. */
export const RECENT = 4;

/** The class boundaries, in expected points: excellent | good | inaccuracy | mistake | blunder. */
export const BOUNDARIES = Object.freeze(LOSS_CLASSES.map((c) => c.max).filter(Number.isFinite));

const has = (x) => x !== null && x !== undefined;
const ep = (line) => expectedPoints(line);

/** What playing `line` instead of `best` costs, in expected points, from one search (both from the mover's side). */
export const lossBetween = (best, line) => Math.max(0, ep(best) - ep(line));

/** The line of a search that starts with `uci`, or null. */
export const lineOf = (lines, uci) => (lines || []).find((l) => l?.pv?.[0] === uci) ?? null;

/** Is this loss within MARGIN of a class boundary? (No loss is near none.) */
export const nearBoundary = (loss) => loss > 1e-9 && BOUNDARIES.some((b) => Math.abs(loss - b) < MARGIN * b);

const evalOf = (l) => ({ score: has(l.mate) ? null : (l.score ?? 0), mate: has(l.mate) ? l.mate : null });

/** A grade: everything a page shows about a graded move. */
function gradeObject({ uci, cls, loss, depth, quick, bestLine, line, how }) {
  return {
    uci,
    class: cls,
    loss,
    depth,
    quick: !!quick,
    how,
    best: bestLine.pv[0],
    bestLine: bestLine.pv.slice(),
    bestEval: evalOf(bestLine),
    line: line.pv.slice(),
    eval: evalOf(line),
  };
}

/**
 * The grade of `uci` from the lines of one search, or null when the move is not among them.
 * Scores are from the side to move in the searched position (the mover).
 */
export function gradeFromLines(lines, uci, { depth = lines?.[0]?.depth ?? 0, quick = false } = {}) {
  const top = lines?.[0];
  const line = lineOf(lines, uci);
  if (!top || !line) return null;
  const loss = line === top ? 0 : lossBetween(top, line);
  return gradeObject({ uci, cls: line === top ? 'best' : classifyLoss(loss), loss, depth, quick, bestLine: top, line, how: 'lines' });
}

/**
 * The grade of `uci` from a search of just the best move and it (`searchmoves best uci`), or null when that
 * search does not hold both. The best move is the first line of the full search, so `uci` is not "best"
 * here, but a tie (or better: a restricted search can see a little more) is "excellent".
 */
export function gradeFromPair(lines, best, uci, { depth = lines?.[0]?.depth ?? 0, quick = false } = {}) {
  const b = lineOf(lines, best);
  const line = lineOf(lines, uci);
  if (!b || !line || best === uci) return null;
  const loss = lossBetween(b, line);
  return gradeObject({ uci, cls: classifyLoss(loss), loss, depth, quick, bestLine: b, line, how: 'pair' });
}

/**
 * Is the grading search deep enough for `uci`? `view` is a finished iteration: {depth, lines, tops}.
 * Without a move, GRADE_DEPTH is enough. Pure: the same view gives the same answer.
 */
export function settled({ depth, lines, tops = [] }, uci = null, { minDepth = GRADE_DEPTH, maxDepth = MAX_DEPTH } = {}) {
  if (depth < minDepth) return false;
  if (depth >= maxDepth) return true;
  const top = lines?.[0];
  if (!top || has(top.mate)) return true; // nothing to choose, or a mate is found
  if (!uci) return true;
  const topMove = top.pv?.[0];
  // the move was the engine's first choice a little shallower, and is not now: look deeper before saying so
  if (topMove !== uci && tops.some((t) => t.depth < depth && t.depth >= depth - RECENT && t.move === uci)) return false;
  const i = lines.findIndex((l) => l?.pv?.[0] === uci);
  if (i < 0) return true; // not one of the best lines: the pair search decides how deep
  const loss = i === 0 ? 0 : lossBetween(top, lines[i]);
  if (nearBoundary(loss)) return false;
  // the move is one of the two best, and they are too close to tell which is first: one more step (best or
  // excellent, both fine, so no further than CLOSE_DEPTH)
  if (i <= 1 && lines.length > 1 && lossBetween(top, lines[1]) < CLOSE) return depth >= Math.min(CLOSE_DEPTH, maxDepth);
  return true;
}

/** The same for the pair search (best move and the move played): deep enough when the loss is clear of every boundary. */
export function settledPair({ depth, lines }, best, uci, { minDepth = GRADE_DEPTH, maxDepth = MAX_DEPTH } = {}) {
  if (depth < minDepth) return false;
  if (depth >= maxDepth) return true;
  const b = lineOf(lines, best);
  const line = lineOf(lines, uci);
  if (!b || !line || has(b.mate) || has(line.mate)) return true;
  return !nearBoundary(lossBetween(b, line));
}

/** Positions are the same for a search when the board, the side to move, castling and en passant are. */
const keyOf = (fen) => fen.split(' ').slice(0, 4).join(' ');

/**
 * A grader over one engine: `analyse(req)` is StockfishEngine.analyse or anything that takes the same
 * requests ({fen, depth | nodes, multipv, searchmoves, until, priority, signal}).
 *
 *   const g = createGrader((req) => engine.analyse(req));
 *   const r = await g.root(fen);            // the grading search of a position (what the page suggests)
 *   const grade = await g.grade(fen, uci);  // {class, loss, depth, best, line, eval, ...}
 *   g.offer(fen, result);                   // a search the page already ran (deeper lines, say)
 *
 * @param {object} [o]
 * @param {number} [o.multipv]  lines of the grading search
 * @param {object} [o.limit]    {depth, maxDepth?} (adaptive from depth up to maxDepth) or {nodes} (one quick search, no deepening:
 *                              its grades are marked `quick`)
 * @param {number} [o.maxDepth]
 * @param {number} [o.keep]     positions remembered
 */
export function createGrader(analyse, { multipv = GRADE_MULTIPV, limit = { depth: GRADE_DEPTH }, maxDepth = MAX_DEPTH, keep = 400 } = {}) {
  const quick = !has(limit.depth);
  const minDepth = quick ? 0 : limit.depth;
  const top = quick ? null : Math.max(minDepth, limit.maxDepth ?? maxDepth);
  limit = quick ? limit : { depth: limit.depth }; // a node-limited grader sends `limit` as it is
  const known = new Map(); // key -> every search of the position kept (one per depth), deepest first
  const running = new Map(); // key|uci -> promise of a root search
  const grades = new Map(); // key|uci -> promise of a grade
  const looks = new Map(); // key|uci -> {seen: losses of the pair search by depth, tell: functions waiting for "far off"}

  const remember = (map, key, value) => {
    if (map.size >= keep && !map.has(key)) map.delete(map.keys().next().value);
    map.set(key, value);
  };

  const deepest = (key) => known.get(key)?.[0] ?? null;

  /**
   * Keep `result` as a search of `fen` (deep enough to grade by). Two searches can reach the same depth with
   * different lines (node-limited steps of a page: a bigger one finishes more of its last iteration), and a page
   * may have shown either: both are kept, the newer first among equals. The same lines twice are kept once.
   */
  const sig = (r) => r.lines.map((l) => `${l.pv?.[0]}:${l.score}:${l.mate}`).join(' ');
  function offer(fen, result) {
    if (!result?.lines?.length) return;
    const depth = result.lines[0].depth ?? result.depth ?? 0;
    if (!quick && depth < minDepth) return;
    const key = keyOf(fen);
    const list = known.get(key) ?? [];
    if (list.some((r) => r.depth === depth && sig(r) === sig(result))) return;
    remember(known, key, [{ ...result, depth, lines: result.lines }, ...list].sort((a, b) => b.depth - a.depth));
  }

  /**
   * The move graded by a search the page already has, when one of them shows it as the first choice or a tie with it:
   * a suggestion is graded by the search that suggested it, and never searched again (a deeper look could only
   * take back what the page showed). The search where it does best wins, the deeper one between equals.
   */
  function suggested(key, uci) {
    let pick = null;
    for (const r of known.get(key) ?? []) {
      const g = gradeFromLines(r.lines, uci, { depth: r.depth, quick });
      if (g && (g.class === 'best' || g.class === 'excellent') && (!pick || g.loss < pick.loss)) pick = g;
    }
    return pick;
  }

  const run = (req) => Promise.resolve(analyse(req));

  const lookOf = (id) => {
    if (!looks.has(id)) remember(looks, id, { last: null, loss: null, tell: [] });
    return looks.get(id);
  };

  /** A finished iteration of the pair search of `id`: is the move far off by now? */
  function glance(id, { depth, lines }, best, uci) {
    const look = lookOf(id);
    if (look.loss !== null || depth < FAR_DEPTH) return;
    const b = lineOf(lines, best);
    const line = lineOf(lines, uci);
    const loss = b && line ? lossBetween(b, line) : 0;
    if (loss >= FAR_OFF && look.last === depth - 1) {
      look.loss = loss;
      for (const tell of look.tell.splice(0)) tell({ farOff: true, loss });
    }
    look.last = loss >= FAR_OFF ? depth : null;
  }

  /**
   * Resolves to {farOff: true, loss} as soon as the grade of `uci` being worked out shows a clear blunder, and never
   * otherwise: race it against grade(). It starts no search itself.
   */
  function farOff(fen, uci) {
    const look = lookOf(`${keyOf(fen)}|${uci}`);
    if (look.loss !== null) return Promise.resolve({ farOff: true, loss: look.loss });
    return new Promise((resolve) => { look.tell.push(resolve); });
  }

  /** The grading search of `fen`: deep enough for `uci` when one is given. */
  async function root(fen, { uci = null, priority, signal } = {}) {
    const key = keyOf(fen);
    const have = deepest(key);
    if (have && (quick || settled(have, uci, { minDepth, maxDepth: top }) || have.depth >= top)) return have;
    const id = `${key}|${uci ?? ''}`;
    if (!running.has(id)) {
      const req = quick
        ? { fen, ...limit, multipv, priority, signal }
        : { fen, depth: top, multipv, priority, signal, until: (v) => settled(v, uci, { minDepth, maxDepth: top }) };
      const p = run(req).then((r) => { offer(fen, r); return deepest(key) ?? r; });
      running.set(id, p);
      p.finally(() => running.delete(id)).catch(() => {});
    }
    return running.get(id);
  }

  /** Grade `uci` played in `fen`, or null when the position is over or the move is not legal there. */
  function grade(fen, uci, { priority, signal } = {}) {
    const id = `${keyOf(fen)}|${uci}`;
    if (grades.has(id)) return grades.get(id);
    const p = (async () => {
      let board;
      try {
        board = Position.fromFen(fen);
        if (!board.isLegal(moveFromUci(uci))) return null;
      } catch { return null; }
      const shown = suggested(keyOf(fen), uci);
      if (shown) return shown;
      const r = await root(fen, { uci, priority, signal });
      const depth = r.lines?.[0]?.depth ?? r.depth ?? 0;
      const fromLines = gradeFromLines(r.lines, uci, { depth, quick });
      if (fromLines) return fromLines;
      const best = r.lines?.[0]?.pv?.[0];
      if (!best) return null;
      // the move is not one of the best lines: the best move and it, in one search at the same depth
      const pairReq = quick
        ? { fen, ...limit, multipv: 2, searchmoves: [best, uci], priority, signal }
        : { fen, depth: top, multipv: 2, searchmoves: [best, uci], priority, signal, until: (v) => { glance(id, v, best, uci); return v.depth >= depth && settledPair(v, best, uci, { minDepth: depth, maxDepth: top }); } };
      const pair = await run(pairReq);
      const fromPair = gradeFromPair(pair.lines, best, uci, { depth: pair.lines?.[0]?.depth ?? depth, quick });
      if (fromPair) return fromPair;
      // An engine that does not know `searchmoves` answered with its own lines: value the move by a search
      // of the position after it, the only way left. Marked, so a page can tell.
      return afterGrade(board, r.lines[0], uci, depth, { priority, signal });
    })();
    remember(grades, id, p);
    p.catch(() => { if (grades.get(id) === p) grades.delete(id); });
    return p;
  }

  async function afterGrade(board, bestLine, uci, depth, { priority, signal }) {
    const next = board.pushed(moveFromUci(uci));
    let line;
    if (next.isCheckmate()) line = { score: null, mate: 1, pv: [uci] };
    else if (next.isStalemate() || next.isInsufficientMaterial()) line = { score: 0, mate: null, pv: [uci] };
    else {
      const a = await run(quick ? { fen: next.fen(), ...limit, multipv: 1, priority, signal } : { fen: next.fen(), depth: Math.max(1, depth - 1), multipv: 1, priority, signal });
      const m = a.mate;
      line = { score: has(m) ? null : -(a.score ?? 0), mate: has(m) ? (m <= 0 ? -m + 1 : -m) : null, pv: [uci, ...(a.pv || [])] };
    }
    const loss = lossBetween(bestLine, line);
    return { ...gradeObject({ uci, cls: classifyLoss(loss), loss, depth, quick, bestLine, line, how: 'after' }) };
  }

  return { root, grade, farOff, offer, known: (fen) => deepest(keyOf(fen)), quick, multipv };
}

/**
 * A grader for the first look at a move (#416): the same rule at LOOK_DEPTH, no deepening. A page shows its answer at
 * once and puts the grade in its place when that is done; it is never kept as a grade.
 */
export const createLook = (analyse, { multipv = GRADE_MULTIPV } = {}) => createGrader(analyse, { multipv, limit: { depth: LOOK_DEPTH, maxDepth: LOOK_DEPTH } });

/** The part of a grade a page keeps (in its cache, say): small, and enough to show and explain it. */
export function compactGrade(g, plies = 8) {
  if (!g) return null;
  return {
    class: g.class, loss: g.loss, depth: g.depth, quick: g.quick, how: g.how, best: g.best,
    bestLine: g.bestLine.slice(0, plies), bestEval: g.bestEval, line: g.line.slice(0, plies), eval: g.eval,
  };
}

/** "depth 20", or "quick" for a node-limited first look: the words a move's tooltip shows. */
export const depthLabel = (g) => (!g ? '' : g.quick ? 'quick look' : `depth ${g.depth}`);
