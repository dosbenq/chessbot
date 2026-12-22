// The logic of a replay session (#213, story CB-20). No DOM and no engine, so
// Node can test it.
//
// A session walks the flagged moments of one game. At each one the player is
// asked to find a better move. They may ask for hints, in three steps (which
// piece, which square to look at, then the arrow). An answer is accepted when
// the judge says so: with the engine, any move within 0.05 expected points of
// the best (analysis.js); without it, only the move the analysis recorded.
//
//   const s = createSession({ game, gap, judge });
//   s.current                     the moment being asked about
//   s.hint()                      the next hint (or null when all three are used)
//   await s.submit('e2e4')        {verdict, accepted, ...}: judges a move
//   s.giveUp()                    reveal the answer; counts as missed
//   s.next()                      go to the next moment that is still open, or finish
//   s.last                        nothing is open after this moment
//   s.summary()                   {found, hinted, missed, total, items}

import { Chess } from '../../vendor/chess.js/chess.js';

export const PIECE_NAMES = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };

/** Split a UCI move: {from, to, promotion}. */
export function parseUci(uci) {
  return { from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci.length > 4 ? uci[4] : undefined };
}

/** Every position of a game, played out: [{fen, uci, san, from, to}], entry k is the position after k moves (entry 0 has no move). */
export function playOut(game) {
  const chess = new Chess();
  const steps = [{ fen: chess.fen(), uci: null, san: null, from: null, to: null }];
  for (const uci of game.moves) {
    const m = chess.move(parseUci(uci));
    if (!m) throw new Error(`illegal move ${uci} in game ${game.id}`);
    steps.push({ fen: chess.fen(), uci, san: m.san, from: m.from, to: m.to });
  }
  return steps;
}

/** A line of UCI moves from ``fen`` as [{uci, san, fen, from, to}]. Stops at the first move that is not legal. */
export function spellLine(fen, line) {
  const chess = new Chess(fen);
  const out = [];
  for (const uci of line) {
    let m = null;
    try { m = chess.move(parseUci(uci)); } catch { m = null; }
    if (!m) break;
    out.push({ uci, san: m.san, fen: chess.fen(), from: m.from, to: m.to, color: m.color });
  }
  return out;
}

/** The mistake type of a moment by ``classify`` (``classifyMistake`` of js/report/mistakes.js), or null if it cannot say. */
function typeOf(m, classify) {
  try { return classify(m.record)?.type ?? null; } catch { return null; }
}

/**
 * The moments of a game, in order, optionally only those of one gap type and, with
 * ``filter = {type, classify}``, only those whose ``classify(record).type`` is ``type`` (#325, from #326).
 */
export function listMoments(game, gap = null, filter = null) {
  return game.moments
    .map((m, i) => ({ ...m, ply: m.record.ply, order: i }))
    .filter((m) => !gap || m.gap.label === gap)
    .filter((m) => !filter?.type || !filter.classify || typeOf(m, filter.classify) === filter.type)
    .sort((a, b) => a.ply - b.ply)
    .map((m, i) => ({ ...m, index: i }));
}

/** The three hints for a moment's recorded best move. Level 1 names the piece, 2 the square, 3 draws the arrow. */
export function hintFor(record, level) {
  const { from, to } = parseUci(record.best);
  const chess = new Chess(record.fen);
  const piece = chess.get(from);
  const name = piece ? PIECE_NAMES[piece.type] : 'piece';
  if (level === 1) {
    return { level, kind: 'piece', text: `Look at your ${name} on ${from}.`, marks: [{ square: from, color: 'amber' }] };
  }
  if (level === 2) {
    return { level, kind: 'square', text: `A better move ends on ${to}.`, marks: [{ square: from, color: 'amber' }, { square: to, color: 'amber' }] };
  }
  return { level: 3, kind: 'arrow', text: `The ${name} goes from ${from} to ${to}.`, marks: [{ from, to, color: 'amber' }] };
}

/**
 * The judge used when there is no engine: only the move the analysis recorded.
 * A judge is ``async (moment, uci) => {accepted, best: boolean, note?}``.
 */
export async function recordedJudge(moment, uci) {
  const ok = uci === moment.record.best;
  return { accepted: ok, best: ok, engine: false };
}

/** Does this move (UCI, from the moment's position) legally exist? */
export function isLegal(fen, uci) {
  const chess = new Chess(fen);
  try { return !!chess.move(parseUci(uci)); } catch { return false; }
}

/**
 * ``moments`` are the moments to ask about (already prepared by the page: the critical ones, with the
 * engine's best move); by default every flagged moment of the game.
 */
export function createSession({ game, gap = null, judge = recordedJudge, moments: given = null } = {}) {
  const moments = given ? given.map((m, i) => ({ ...m, index: i })) : listMoments(game, gap);
  const steps = playOut(game);
  const state = {
    index: 0,
    phase: moments.length ? 'ask' : 'done', // 'ask', 'review' or 'done'
    hints: 0,
    tries: 0,
    outcomes: [], // one per moment, filled as they are answered
  };

  const api = {
    game,
    moments,
    steps,
    get phase() { return state.phase; },
    get index() { return state.index; },
    get current() { return moments[state.index] || null; },
    get hintLevel() { return state.hints; },
    get tries() { return state.tries; },
    get outcomes() { return state.outcomes.slice(); },
    get finished() { return state.phase === 'done'; },
    /** The next moment with no answer yet, or -1. After a jump back, the ones answered before are not asked again. */
    get following() { return moments.findIndex((_, i) => i > state.index && !state.outcomes[i]); },
    get last() { return api.following < 0; },

    /** Reveal the next hint; null when all three have been shown or the moment is answered. */
    hint() {
      if (state.phase !== 'ask' || state.hints >= 3) return null;
      state.hints += 1;
      return hintFor(api.current.record, state.hints);
    },

    /** The hints shown so far, in order. */
    shownHints() {
      return Array.from({ length: state.hints }, (_, i) => hintFor(api.current.record, i + 1));
    },

    /**
     * Judge a move. Verdicts: 'illegal', 'played' (the move made in the game, when it is not good),
     * 'worse', or, when accepted, 'best' (the best move) or 'equal' (another good move).
     */
    async submit(uci) {
      if (state.phase !== 'ask') return { verdict: 'closed', accepted: false };
      const moment = api.current;
      const { record } = moment;
      if (!isLegal(record.fen, uci)) return { verdict: 'illegal', accepted: false };
      let result;
      try {
        result = await judge(moment, uci);
      } catch {
        result = await recordedJudge(moment, uci); // a broken engine must not stop the session
        result.engine = false;
      }
      if (state.phase !== 'ask' || api.current !== moment) return { verdict: 'closed', accepted: false };
      if (!result.accepted) {
        state.tries += 1;
        return { verdict: uci === record.move ? 'played' : 'worse', accepted: false, tries: state.tries, engine: !!result.engine, loss: result.loss };
      }
      const verdict = uci === record.best ? 'best' : 'equal';
      state.outcomes[state.index] = { outcome: state.hints === 0 ? 'found' : 'hinted', hints: state.hints, tries: state.tries, answer: uci };
      state.phase = 'review';
      return { verdict, accepted: true, outcome: state.outcomes[state.index].outcome, engine: !!result.engine, loss: result.loss };
    },

    /** Show the answer without finding it. */
    giveUp() {
      if (state.phase !== 'ask') return null;
      state.outcomes[state.index] = { outcome: 'missed', hints: state.hints, tries: state.tries, answer: null };
      state.phase = 'review';
      return state.outcomes[state.index];
    },

    /** Leave the review: on to the next moment, or the end. Returns the new phase. */
    next() {
      if (state.phase !== 'review') return state.phase;
      const to = api.following;
      if (to < 0) {
        state.phase = 'done';
      } else {
        state.index = to;
        state.hints = 0;
        state.tries = 0;
        state.phase = 'ask';
      }
      return state.phase;
    },

    /** Go straight to moment ``i`` (the earlier ones stay open, not answered) and ask it anew. */
    jump(i) {
      if (!moments.length) return;
      state.index = Math.max(0, Math.min(moments.length - 1, i));
      delete state.outcomes[state.index];
      state.hints = 0;
      state.tries = 0;
      state.phase = 'ask';
    },

    /** Start the same moments again. */
    restart() {
      state.index = 0;
      state.hints = 0;
      state.tries = 0;
      state.outcomes = [];
      state.phase = moments.length ? 'ask' : 'done';
    },

    summary() {
      const items = moments.map((moment, i) => ({ moment, ...(state.outcomes[i] || { outcome: 'open', hints: 0, tries: 0, answer: null }) }));
      const count = (o) => items.filter((it) => it.outcome === o).length;
      return { found: count('found'), hinted: count('hinted'), missed: count('missed'), total: moments.length, items };
    },
  };
  return api;
}

/** Index (in the filtered moment list) of the moment whose ply is nearest ``ply``; ties go to the earlier. */
export function nearestMoment(moments, ply) {
  let best = 0;
  moments.forEach((m, i) => {
    if (Math.abs(m.ply - ply) < Math.abs(moments[best].ply - ply)) best = i;
  });
  return best;
}

/**
 * Pick the game and the gap from URL parameters:
 *   game=<id>   one of the sample games, or the report's game number (see below)
 *   gap=<type>  only the moments of this gap type
 *   ply=<n>     start at the moment nearest this ply
 *   moment=<n>  start at the n-th moment (1-based) of the filtered list (ply wins)
 * The plan page links with the report's game number (``game=12&ply=10``), which
 * is not one of our sample ids. For such a link the sample game that has the gap
 * (and, if several do, a moment nearest the ply) is used (#228).
 * With ``own`` (the player's stored games) a game number is an index into those games and
 * never falls back: an unknown one is a problem, not another game (#232).
 *   type=<id>   only the moments of this mistake type (the report's cards link with it, #326). It needs
 *               ``classify``; without one the parameter is ignored. If no moment has the type, the
 *               ``gap`` set is used and ``typeNote`` says so.
 * ``isDone(record)`` says whether a position was practised before: with no game named, the first game that still has
 * one to do is chosen, and only when none has, the first with any.
 * Returns {game, gap, type, filter, typeNote, start, problem}; ``problem`` is a short message or null.
 * ``type`` is the type applied (null when none), ``filter`` is what to hand to ``listMoments``.
 */
export function chooseFromQuery(games, search, { own = false, classify = null, isDone = () => false } = {}) {
  const q = new URLSearchParams(search);
  const gap = q.get('gap') || null;
  const wanted = classify ? q.get('type') || null : null;
  const id0 = q.get('game');
  const named = id0 ? games.filter((g) => g.id === id0) : [];
  const pool = named.length ? named : games;
  const typed = wanted && pool.some((g) => listMoments(g, gap, { type: wanted, classify }).length);
  const type = typed ? wanted : null;
  const typeNote = wanted && !typed ? 'No position of that kind was found, so these are all the flagged positions.' : null;
  const filter = type ? { type, classify } : null;
  const momentsOf = (g, gp) => listMoments(g, gp, filter);
  const id = q.get('game');
  const plyN = parseInt(q.get('ply'), 10);
  const ply = Number.isInteger(plyN) && plyN >= 0 ? plyN : null;
  let game = null;
  let problem = null;
  if (id) {
    game = games.find((g) => g.id === id) || null;
    // A report game number (or any link that carries a ply) is the plan's contract: fall back politely.
    if (!game && own) {
      problem = `There is no game ${/^\d+$/.test(id) ? Number(id) + 1 : id} among the games analysed.`;
    } else if (!game && (/^\d+$/.test(id) || ply !== null)) {
      const gap_ = games.filter((g) => momentsOf(g, gap).length);
      const dist = (g) => {
        const ms = momentsOf(g, gap);
        return ply === null ? 0 : Math.abs(ms[nearestMoment(ms, ply)].ply - ply);
      };
      game = gap_.reduce((b, g) => (!b || dist(g) < dist(b) ? g : b), null);
      if (!game) problem = gap ? 'No sample game has a flagged moment of that kind.' : 'No sample game has flagged moments.';
    } else if (!game) {
      problem = `There is no game called ${id} in this set.`;
    }
  }
  if (!game && !problem) {
    game = games.find((g) => momentsOf(g, gap).some((m) => !isDone(m.record))) || games.find((g) => momentsOf(g, gap).length) || null;
  }
  if (game && !momentsOf(game, gap).length) problem = gap ? `This game has no flagged moment of that kind.` : 'This game has no flagged moments.';
  let start = 0;
  if (game && !problem) {
    const ms = momentsOf(game, gap);
    const n = parseInt(q.get('moment'), 10);
    if (ply !== null) start = nearestMoment(ms, ply);
    else if (Number.isInteger(n) && n >= 1) start = n - 1;
  } else {
    const n = parseInt(q.get('moment'), 10);
    start = Number.isInteger(n) && n >= 1 ? n - 1 : 0;
  }
  return { game: problem ? null : game, gap, type, filter, typeNote, start, ply, jump: ply !== null || Number.isInteger(parseInt(q.get('moment'), 10)), problem };
}
