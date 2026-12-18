// What the coach does when the position changes or the engine says more (#310). It joins the pieces:
// the engine's lines (from the page's own search, or a second search for opening replies), the checked
// facts, the opening table, and the panel that shows the steps. The page gives it `ctx()`, the current
// position and result, and the panel; everything it says is built in explain.js.

import { Position, moveFromUci } from '../gaps/board.js';
import { bookReplies, openingOf, uciOf } from './book.js';
import { explainSteps, openingStep, overStep, replyStep, evaluateMoves } from './explain.js';

/** Nodes for each reply the coach checks in "prepare an opening": about depth 15, a second or so each. */
export const OPENING_NODES = 300000;
/** How many of theory's replies the coach goes through (the most used first). */
export const MAX_REPLIES = 5;

/** What opening theory says of each move: {uci: {name, eco, rows}} for the moves it knows after `sans`. */
export function bookInfo(sans, fen, moves) {
  const table = new Map(bookReplies(sans).map((r) => [r.san, r]));
  const out = {};
  for (const m of moves) {
    const r = table.get(m.san);
    if (r) out[m.uci] = { name: r.name, eco: r.eco, rows: r.rows };
  }
  return out;
}

/** Theory's next moves from `sans`, as playable replies: [{san, uci, name, eco, rows}], at most `limit`. */
export function repliesAfter(fen, sans, limit = MAX_REPLIES) {
  const out = [];
  for (const r of bookReplies(sans)) {
    const uci = uciOf(fen, r.san);
    if (uci) out.push({ ...r, uci });
    if (out.length >= limit) break;
  }
  return out;
}

/**
 * createCoachFlow({panel, ctx, coachEngine})
 *   ctx()          {fen, sans (SAN from the start position, or null when the game does not start there), best (the page's latest 'best' update or null), engine ('ready' | ...)}
 *   coachEngine()  a promise of a second engine (searches the opening replies while the page deepens), or a rejection
 */
const WAITING = {
  ready: 'Looking at the position.',
  loading: 'Waiting for the engine to start.',
  absent: 'The coach needs the engine to look at a position, and it is not here. The notice under \u201cEngine\u201d says how to get it.',
  error: 'The coach needs the engine to look at a position, and it did not start.',
};

export function createCoachFlow({ panel, ctx, coachEngine }) {
  let token = 0;
  let control = null;
  const back = new Map();  // fen -> the reply the person left the coach's walk for with "Play X": the walk resumes there on Back
  let resume = null;       // the reply to stop at when this position's steps first arrive
  let seen = { fen: null, byUci: new Map() }; // every reply of this position the page has shown, so one that drops out of the top three can stay on show

  const cancel = () => { token += 1; control?.abort(); control = null; opening.searching = false; };

  /** "Play X" was pressed on the reply `uci` of the position on the board. */
  function remember(uci) { back.set(ctx().fen, uci); }

  /** The position changed: forget the old steps and begin the new walk. */
  function positionChanged() {
    cancel();
    const c = ctx();
    resume = back.get(c.fen) ?? null;
    if (seen.fen !== c.fen) seen = { fen: c.fen, byUci: new Map() };
    if (panel.mode === 'opening') runOpening();
    else panel.say(WAITING[c.engine] ?? WAITING.absent, { busy: ['ready', 'loading'].includes(c.engine) });
  }

  /** The page's search reached another step. */
  function bestUpdated() {
    const c = ctx();
    if (panel.mode === 'explain') explain(c);
    else if (opening.fallback) openingFallback(c);
    else openingSync();
  }

  function modeChanged() {
    cancel();
    opening.fallback = false;
    if (panel.mode === 'opening') runOpening(); else { const c = ctx(); if (c.best) explain(c); else panel.say(WAITING[c.engine] ?? WAITING.absent, { busy: ['ready', 'loading'].includes(c.engine) }); }
  }

  const note = (best) => (best.final ? null : `Still looking deeper: depth ${best.depth} so far, and the numbers may change.`);

  /** The step to stand on: the reply the person came back from, when it is there and the coach has not moved on yet. */
  function wantedKey(steps) {
    if (!resume || !(panel.step === null || panel.step.kind === 'overview')) return {};
    if (!steps.some((s) => s.key === resume)) return {};
    const key = resume;
    resume = null;
    return { key };
  }

  function explain(c) {
    const best = c.best;
    if (!best || best.fen !== c.fen) { panel.say('Looking at the position.', { busy: true }); return; }
    if (best.over) { panel.setSteps([overStep(c.fen)]); return; }
    if (seen.fen !== c.fen) seen = { fen: c.fen, byUci: new Map() };
    const moves = best.moves;
    for (const m of moves) seen.byUci.set(m.uci, m);
    const book = c.sans ? bookInfo(c.sans, c.fen, moves) : {};
    const steps = explainSteps({ fen: c.fen, moves, depth: best.depth, book });
    // A reply being read stays on show when a deeper search drops it out of the top three, with a note.
    const shown = panel.step;
    if (shown && shown.kind === 'reply' && !moves.some((m) => m.uci === shown.key) && seen.byUci.has(shown.key) && moves.length) {
      const top = moves.reduce((b, m) => (m.value > b.value ? m : b), moves[0]);
      const old = seen.byUci.get(shown.key);
      steps.push(replyStep({ board: Position.fromFen(c.fen), move: old, best: top, info: book[old.uci] ?? null, rank: moves.length, staleDepth: old.depth ?? null }));
    }
    panel.setSteps(steps, { ...wantedKey(steps), note: note(best), busy: !best.final });
  }

  // ---- prepare an opening
  const opening = { fallback: false, fen: null, replies: [], named: null, searched: new Map(), searching: false };

  /** No named move here: the engine's own choices, in the same shape. */
  function openingFallback(c) {
    const best = c.best;
    if (!best || best.fen !== c.fen) return;
    if (best.over) { panel.setSteps([overStep(c.fen)]); return; }
    const o = c.sans ? openingOf(c.sans) : null;
    const steps = explainSteps({ fen: c.fen, moves: best.moves, depth: best.depth });
    steps[0] = openingStep({ fen: c.fen, opening: o, replies: [], best: best.moves[0]?.uci });
    panel.setSteps(steps, { ...wantedKey(steps), note: note(best), busy: !best.final });
  }

  function runOpening() {
    const c = ctx();
    ++token;
    opening.fallback = false;
    opening.searching = false;
    opening.searched = new Map();
    opening.fen = c.fen;
    if (!c.sans) {
      panel.say('Preparing an opening works from the starting position, so the coach can name the lines. Press \u201cStart position\u201d, then choose an opening or play its moves.');
      return;
    }
    const board = Position.fromFen(c.fen);
    if (board.isGameOver()) { panel.setSteps([overStep(c.fen)]); return; }
    opening.replies = repliesAfter(c.fen, c.sans);
    opening.named = openingOf(c.sans);
    if (!opening.replies.length) {
      opening.fallback = true;
      if (c.best && c.best.fen === c.fen) openingFallback(c);
      else panel.setSteps([openingStep({ fen: c.fen, opening: opening.named, replies: [], best: null })], { busy: true, note: 'Asking the engine for its choices.' });
      return;
    }
    openingSync();
  }

  /**
   * The replies of theory with the engine's numbers. The numbers come from the page's own lines (the Engine card),
   * so the two never disagree, and they follow the page as it deepens. Only a theory move that is not among the
   * page's lines is searched here, once, by a second engine; the page's best move is always the one called best.
   */
  async function openingSync() {
    const c = ctx();
    if (opening.fen !== c.fen || opening.fallback || !opening.replies.length) return;
    const { replies, named } = opening;
    const page = c.best && c.best.fen === c.fen && !c.best.over ? c.best : null;
    if (!page || !page.moves.length) {
      panel.setSteps([openingStep({ fen: c.fen, opening: named, replies, best: null })], { busy: true, note: 'Waiting for the engine to look at the position.' });
      return;
    }
    const pageBy = new Map(page.moves.map((m) => [m.uci, m]));
    const missing = replies.filter((r) => !pageBy.has(r.uci) && !opening.searched.has(r.uci));
    const board = Position.fromFen(c.fen);
    if (missing.length) {
      if (opening.searching) return;
      opening.searching = true;
      const mine = token;
      control = new AbortController();
      const { signal } = control;
      panel.setSteps([openingStep({ fen: c.fen, opening: named, replies, best: page.moves[0].uci })], { busy: true, note: 'Checking the replies with the engine.' });
      try {
        const engine = await coachEngine();
        const done = (n, total) => { if (mine === token) panel.setNote?.(`Checked ${n} of ${total} moves with the engine.`); };
        const found = await evaluateMoves(engine, c.fen, missing.map((r) => r.uci), { nodes: OPENING_NODES, signal, onEach: done });
        if (mine !== token) return;
        for (const m of found) opening.searched.set(m.uci, m);
        opening.searching = false;
      } catch (error) {
        opening.searching = false;
        if (error?.name === 'AbortError' || mine !== token) return;
        const why = error?.code === 'no-engine' ? 'The engine is not here, so the coach can only name the lines.' : `The engine stopped (${error?.message ?? error}).`;
        panel.setSteps([openingStep({ fen: c.fen, opening: named, replies, best: null })], { note: why });
        return;
      }
      openingSync();
      return;
    }
    const moves = replies.map((r) => pageBy.get(r.uci) ?? opening.searched.get(r.uci));
    const best = page.moves[0];
    if (!moves.includes(best)) moves.push(best); // the engine's own choice joins the list when theory does not name it
    const info = Object.fromEntries(replies.map((r) => [r.uci, { name: r.name, eco: r.eco, rows: r.rows }]));
    const steps = [openingStep({ fen: c.fen, opening: named, replies, best: best.uci })];
    moves.forEach((move, rank) => steps.push(replyStep({ board, move, best, info: info[move.uci] ?? null, rank, mode: 'book' })));
    panel.setSteps(steps, { ...wantedKey(steps), note: note(page), busy: !page.final });
  }

  return { positionChanged, bestUpdated, modeChanged, cancel, runOpening, remember };
}
