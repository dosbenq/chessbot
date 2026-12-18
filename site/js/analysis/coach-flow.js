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

  const cancel = () => { token += 1; control?.abort(); control = null; };

  /** The position changed: forget the old steps and begin the new walk. */
  function positionChanged() {
    cancel();
    if (panel.mode === 'opening') runOpening();
    else panel.say(WAITING[ctx().engine] ?? WAITING.absent, { busy: ['ready', 'loading'].includes(ctx().engine) });
  }

  /** The page's search reached another step. */
  function bestUpdated() {
    const c = ctx();
    if (panel.mode === 'explain') explain(c);
    else if (opening.fallback) openingFallback(c);
  }

  function modeChanged() {
    cancel();
    opening.fallback = false;
    if (panel.mode === 'opening') runOpening(); else { const c = ctx(); if (c.best) explain(c); else panel.say(WAITING[c.engine] ?? WAITING.absent, { busy: ['ready', 'loading'].includes(c.engine) }); }
  }

  const note = (best) => (best.final ? null : `Still looking deeper: depth ${best.depth} so far, and the numbers may change.`);

  function explain(c) {
    const best = c.best;
    if (!best || best.fen !== c.fen) { panel.say('Looking at the position.', { busy: true }); return; }
    if (best.over) { panel.setSteps([overStep(c.fen)]); return; }
    const moves = best.moves;
    const book = c.sans ? bookInfo(c.sans, c.fen, moves) : {};
    panel.setSteps(explainSteps({ fen: c.fen, moves, depth: best.depth, book }), { note: note(best), busy: !best.final });
  }

  // ---- prepare an opening
  const opening = { fallback: false };

  /** No named move here: the engine's own choices, in the same shape. */
  function openingFallback(c) {
    const best = c.best;
    if (!best || best.fen !== c.fen) return;
    if (best.over) { panel.setSteps([overStep(c.fen)]); return; }
    const o = c.sans ? openingOf(c.sans) : null;
    const steps = explainSteps({ fen: c.fen, moves: best.moves, depth: best.depth });
    steps[0] = openingStep({ fen: c.fen, opening: o, replies: [], best: best.moves[0]?.uci });
    panel.setSteps(steps, { note: note(best), busy: !best.final });
  }

  async function runOpening() {
    const c = ctx();
    const mine = ++token;
    opening.fallback = false;
    if (!c.sans) {
      panel.say('Preparing an opening works from the starting position, so the coach can name the lines. Press \u201cStart position\u201d, then choose an opening or play its moves.');
      return;
    }
    const board = Position.fromFen(c.fen);
    if (board.isGameOver()) { panel.setSteps([overStep(c.fen)]); return; }
    const replies = repliesAfter(c.fen, c.sans);
    const named = openingOf(c.sans);
    if (!replies.length) {
      opening.fallback = true;
      if (c.best && c.best.fen === c.fen) openingFallback(c);
      else panel.setSteps([openingStep({ fen: c.fen, opening: named, replies: [], best: null })], { busy: true, note: 'Asking the engine for its choices.' });
      return;
    }
    panel.setSteps([openingStep({ fen: c.fen, opening: named, replies, best: null })], { busy: true, note: 'Checking the replies with the engine.' });
    control = new AbortController();
    const { signal } = control;
    try {
      const engine = await coachEngine();
      const ucis = replies.map((r) => r.uci);
      const done = (n, total) => { if (mine === token) panel.setNote?.(`Checked ${n} of ${total + 1} moves with the engine.`); };
      const moves = await evaluateMoves(engine, c.fen, ucis, { nodes: OPENING_NODES, signal, onEach: done });
      // The engine's own choice joins the list when theory does not name it.
      const own = await engine.analyse({ fen: c.fen, nodes: OPENING_NODES, multipv: 1, signal });
      const pick = own.bestmove && own.bestmove !== '0000' ? own.bestmove : null;
      if (pick && !ucis.includes(pick) && Position.fromFen(c.fen).isLegal(moveFromUci(pick))) {
        moves.push(...await evaluateMoves(engine, c.fen, [pick], { nodes: OPENING_NODES, signal }));
      }
      if (mine !== token) return;
      const best = moves.reduce((b, m) => (m.value > b.value ? m : b), moves[0]);
      const info = Object.fromEntries(replies.map((r) => [r.uci, { name: r.name, eco: r.eco, rows: r.rows }]));
      const steps = [openingStep({ fen: c.fen, opening: named, replies, best: best.uci })];
      moves.forEach((move, rank) => steps.push(replyStep({ board, move, best, info: info[move.uci] ?? null, rank, mode: 'book' })));
      panel.setSteps(steps);
    } catch (error) {
      if (error?.name === 'AbortError' || mine !== token) return;
      if (error?.code === 'no-engine') panel.setSteps([openingStep({ fen: c.fen, opening: named, replies, best: null })], { note: 'The engine is not here, so the coach can only name the lines.' });
      else panel.setSteps([openingStep({ fen: c.fen, opening: named, replies, best: null })], { note: `The engine stopped (${error?.message ?? error}).` });
    }
  }

  return { positionChanged, bestUpdated, modeChanged, cancel, runOpening };
}
