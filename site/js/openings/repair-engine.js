// What the engine says about a repair position and about any position the player explores (#324).
// Searches use node limits only, so the same position gives the same answer on every machine.
// ``engine`` is anything with analyse({fen, nodes, multipv}) -> {bestmove, score, mate, pv, lines?}
// (Stockfish, see ../engine/stockfish.js); without ``lines`` it gives the one line it has.

import { explainMove, NODES } from './lines.js';
import { acceptableMoves, isAsGood, ACCEPT_CP } from './repair.js';
import { whiteScore, terminalScore } from '../puzzles/evalbar.js';
import { spellLine } from '../replay/session.js';
import { Chess } from '../../vendor/chess.js/chess.js';

/** Nodes per search while the player moves around the board. */
export const EXPLORE_NODES = 80000;
/** Lines shown beside the board. */
export const LINES = 3;
/** Plies of each line shown. */
export const LINE_SHOWN = 6;

/**
 * The top ``multipv`` lines of ``fen``: {lines: [{uci, pv, score, mate, white}], white} where ``score``/``mate``
 * are for the side to move and ``white`` is the same from White's side ({cp, mate}). ``lines`` is empty and
 * ``over`` set for a finished game.
 */
export async function lookAt(engine, fen, { nodes = EXPLORE_NODES, multipv = LINES } = {}) {
  const over = terminalScore(fen);
  if (over) return { lines: [], over, white: over.winner ? { cp: null, mate: null, winner: over.winner } : over };
  const r = await engine.analyse({ fen, nodes, multipv });
  const raw = r.lines && r.lines.length ? r.lines : (r.bestmove ? [{ pv: r.pv && r.pv.length ? r.pv : [r.bestmove], score: r.score, mate: r.mate }] : []);
  const lines = raw.map((l) => ({
    uci: l.pv[0], pv: l.pv, score: l.score ?? null, mate: l.mate ?? null, white: whiteScore({ score: l.score, mate: l.mate ?? null }, fen),
  }));
  return { lines, over: null, white: lines.length ? lines[0].white : { cp: 0, mate: null } };
}

/** A score for the side to move as "+0.9", "-1.2", "mate in 3" or "mated in 2" (the player's own side). */
export function povText(cp, mate) {
  if (mate !== null && mate !== undefined) return mate > 0 ? `mate in ${mate}` : `mated in ${Math.abs(mate)}`;
  const t = Math.round(cp / 10);
  if (t === 0) return '0.0';
  return `${t > 0 ? '+' : '\u2212'}${(Math.abs(t) / 10).toFixed(1)}`;
}

const share = (x) => `${Math.round(Number(x) * 100)}%`;
/** The gap finder's wording about "expected score" as plain words for the repair screens: chances, in percent. */
export function plainReason(text) {
  if (!text) return text;
  return String(text)
    .replace(/cost (\d+(?:\.\d+)?) of the expected score/g, (_, x) => `cost you about ${share(x)} of your winning chances`)
    .replace(/took the expected score from (\d+(?:\.\d+)?)( \(winning\))? to (\d+(?:\.\d+)?)/g, (_, a, w, b) => `took your winning chances from ${share(a)} to ${share(b)}`)
    .replace(/expected score/g, 'winning chances');
}

/**
 * What ``uci`` is worth to the side that plays it from ``fen``: {cp, mate} for ``color``, from a one-move-deeper search
 * (the position after the move, negated).
 */
export async function scoreMove(engine, fen, uci, color, nodes = NODES) {
  const c = new Chess(fen);
  c.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
  const after = await lookAt(engine, c.fen(), { nodes, multipv: 1 });
  // After the move it is the other side's turn: negate for the player.
  if (after.over) return { cp: after.over.winner ? (after.over.winner === color ? 100000 : -100000) : 0, mate: null };
  const l = after.lines[0];
  return { cp: l.score === null ? null : -l.score, mate: l.mate === null ? null : -l.mate };
}

/**
 * Is ``uci`` a sound answer at a repair position? It is when the analysis already accepts it, or when it scores within
 * ACCEPT_CP of the best move (a move outside the top lines is searched on its own). The usual (bad) move never counts
 * unless it is the best. {ok, also, bestSan?}: ``also`` is set for a sound move that is not the engine's first choice.
 */
export async function judgeMove(engine, spot, a, uci, { nodes = NODES } = {}) {
  if (a.accept.some((u) => u === uci || (u.length >= 4 && uci.length >= 4 && u.slice(0, 4) === uci.slice(0, 4)))) return { ok: true, also: uci.slice(0, 4) !== (a.best || '').slice(0, 4) };
  if (!engine || a.state !== 'ready' || uci.slice(0, 4) === spot.played.slice(0, 4)) return { ok: false, also: false };
  const mine = { score: a.bestScore.cp, mate: a.bestScore.mate };
  const s = await scoreMove(engine, spot.fen, uci, spot.color, nodes);
  const ok = isAsGood(mine, { score: s.cp, mate: s.mate }, ACCEPT_CP);
  return { ok, also: ok, score: s };
}

/**
 * The engine's view of a repair position: the best move and line, the player's usual move scored, the reason it costs
 * (from the checked facts of ../gaps, as on the report), and the moves that count as right.
 * {state: 'ready', best, line, lines, reason, weak, same, drop, bestScore, playedScore ({cp, mate}, for the player), accept}.
 */
export async function analyseSpot(engine, spot, { nodes = NODES } = {}) {
  const top = await lookAt(engine, spot.fen, { nodes, multipv: LINES });
  if (!top.lines.length) return null;
  const best = top.lines[0];
  const hit = top.lines.find((l) => l.uci === spot.played);
  const playedScore = hit ? { cp: hit.score, mate: hit.mate } : await scoreMove(engine, spot.fen, spot.played, spot.color, nodes);
  const same = best.uci === spot.played;
  let why = null;
  if (!same) {
    why = await explainMove(engine, { fen: spot.fen, played: spot.played, san: spot.playedSan, ply: spot.ply, moveNumber: spot.moveNumber }, { nodes });
  }
  const agrees = Boolean(why && why.best === best.uci);
  return {
    state: 'ready',
    best: best.uci,
    // The line and the reason begin with the multipv best move: when the reason's own search chose another, show the multipv line.
    line: agrees && why.line && why.line.length ? why.line : best.pv.slice(0, LINE_SHOWN),
    lines: top.lines,
    reason: agrees ? plainReason(why.reason) : null,
    weak: Boolean(why && why.weak),
    same,
    drop: why ? why.drop : 0,
    bestScore: { cp: best.score, mate: best.mate },
    playedScore,
    accept: acceptableMoves(top.lines, { played: spot.played, tolerance: ACCEPT_CP }),
  };
}

/** A line as numbered moves from ``fen``: [{label: "12.Nf3" | "Nf3" | "12...Nc6", san, fen}] (up to ``limit`` plies). */
export function lineLabels(fen, pv, limit = LINE_SHOWN) {
  const steps = spellLine(fen, pv.slice(0, limit));
  const f = fen.split(' ');
  let n = Number(f[5]) || 1;
  let white = f[1] !== 'b';
  return steps.map((s, i) => {
    const label = white ? `${n}.${s.san}` : (i === 0 ? `${n}...${s.san}` : s.san);
    if (!white) n += 1;
    white = !white;
    return { ...s, label };
  });
}
