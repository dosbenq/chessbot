// Opening repair (#324): where the player's openings go wrong, from their own analysed games.
// No DOM, no engine. The page (repair-ui.js) draws it, lines.js and repair-engine.js ask the engine.
//
// A repair position is the earliest place in an opening family where the player's move loses
// noticeably (the stored records say so) in more than one game: the position before that move,
// the move the player usually makes there, the engine's better move, and the line of moves that
// leads there from the start (the player's own usual moves, and the opponent's most common replies
// in the player's games), so the drill can walk to it.

import { Chess } from '../../vendor/chess.js/chess.js';
import { NAMING_PLIES, pawnsOf } from './repertoire.js';
import { chanceOf, standing } from '../report/words.js';
import { parseUci, spellLine } from '../replay/session.js';

/** A move that loses at least this much expected score counts, flagged or not. */
export const REPAIR_DROP = 0.08;
/** Fewest games in an opening family for it to be one "the player plays often". */
export const MIN_FAMILY_GAMES = 3;
/** Fewest games that must go wrong at the same position for it to be "repeated". */
export const MIN_REPEATS = 2;
/** Only positions this far into the game (plies played before the move) can be drilled: the stored moves end there. */
export const MAX_PLY = NAMING_PLIES;
/** The most opponent deviations the guided walk shows. */
export const MAX_DEVIATIONS = 3;

/** A position without its move counters, so the same position reached by different move orders is one. */
export const fenKey = (fen) => fen.split(' ').slice(0, 4).join(' ');

const mode = (counts) => {
  let best = null;
  for (const [k, n] of counts) if (best === null || n > best[1]) best = [k, n];
  return best ? best[0] : null;
};
const tick = (map, key) => map.set(key, (map.get(key) || 0) + 1);
const sanOf = (fen, uci) => spellLine(fen, [uci])[0]?.san || uci;

/** Does a stored record mark a move that cost the player something in the opening? */
export function isLeak(record, drop = REPAIR_DROP) {
  if (!record || !record.fen || !record.move || !record.best || record.move === record.best) return false;
  return Boolean(record.severity) || record.drop >= drop;
}

/**
 * The moves, from the start, that lead to a position the given games all reached: at each ply the move
 * most of the remaining games made. Ties go to the first seen. Returns UCI moves, ``ply`` long.
 */
export function pathTo(games, ply) {
  let pool = games.filter((g) => g.ucis.length >= ply);
  const path = [];
  while (path.length < ply && pool.length) {
    const counts = new Map();
    for (const g of pool) tick(counts, g.ucis[path.length]);
    const move = mode(counts);
    path.push(move);
    pool = pool.filter((g) => g.ucis[path.length - 1] === move);
  }
  return path;
}

/** The spot of one opening family, or null when no game of it has a repeated (or, failing that, any) leak. */
function spotOf(family, { drop, minRepeats }) {
  const by = new Map(); // position key -> {ply, games: Set, played: Map, best: Map, records: []}
  for (const g of family.games_list) {
    for (const r of g.records) {
      if (r.color !== family.color || r.ply >= MAX_PLY || !isLeak(r, drop)) continue;
      if (g.ucis.length < r.ply || (g.ucis[r.ply] && g.ucis[r.ply] !== r.move)) continue; // the stored moves must agree with the record
      const key = fenKey(r.fen);
      if (!by.has(key)) by.set(key, { key, ply: r.ply, games: new Map(), played: new Map(), best: new Map(), records: [] });
      const e = by.get(key);
      e.games.set(g.index, g);
      tick(e.played, r.move);
      tick(e.best, r.best);
      e.records.push(r);
    }
  }
  const all = [...by.values()];
  if (!all.length) return null;
  const order = (a, b) => a.ply - b.ply || b.games.size - a.games.size || Math.max(...b.records.map((r) => r.drop)) - Math.max(...a.records.map((r) => r.drop));
  const repeated = all.filter((e) => e.games.size >= minRepeats).sort(order);
  const pick = repeated[0] || all.sort(order)[0];
  return { entry: pick, repeated: Boolean(repeated[0]) };
}

/**
 * Every opening family worth repairing, as repair positions (see the fields below), the opening that
 * costs the player most first. ``rep`` is buildRepertoire()'s result.
 *
 *   id          the opening family's id (the address of the repair is openings.html?repair=<id>)
 *   key         "<colour>|<position>": what the repetition queue remembers it by
 *   color, openingName, eco, games (in the opening), score (of the player in it), wins, draws, losses
 *   fen, ply, moveNumber, played, playedSan, best, bestSan, count (games that went wrong here), repeated
 *   path        UCI moves from the start to ``fen``
 *   saved       {bestPawns, playedPawns, reason, bestLine}: from the stored analysis, for the player's side
 */
export function findRepairs(rep, { minGames = MIN_FAMILY_GAMES, minRepeats = MIN_REPEATS, drop = REPAIR_DROP } = {}) {
  const out = [];
  for (const color of ['white', 'black']) {
    for (const family of rep[color].families) {
      if (family.games < minGames) continue;
      const found = spotOf(family, { drop, minRepeats });
      if (!found) continue;
      const { entry, repeated } = found;
      const played = mode(entry.played);
      const best = mode(entry.best);
      const rec = entry.records.filter((r) => r.move === played && r.best === best).sort((a, b) => b.drop - a.drop)[0]
        || entry.records.slice().sort((a, b) => b.drop - a.drop)[0];
      const mean = (f) => entry.records.map(f).filter(Number.isFinite);
      const avg = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
      const eb = avg(mean((r) => r.expected_before));
      const ea = avg(mean((r) => r.expected_after));
      const here = [...entry.games.values()];
      out.push({
        id: family.id,
        key: `${color}|${entry.key}`,
        color,
        openingName: family.name,
        eco: family.eco,
        games: family.games,
        scored: family.scored,
        score: family.score,
        wins: family.wins,
        draws: family.draws,
        losses: family.losses,
        cost: family.cost,
        fen: rec.fen,
        ply: entry.ply,
        moveNumber: rec.move_number,
        played,
        playedSan: sanOf(rec.fen, played),
        best,
        bestSan: sanOf(rec.fen, best),
        count: entry.games.size,
        repeated,
        path: pathTo(here, entry.ply),
        saved: {
          bestPawns: eb === null ? null : pawnsOf(eb),
          playedPawns: ea === null ? null : pawnsOf(ea),
          reason: null, // filled from the stored report by the page, which holds the gap records
          bestLine: rec.best_line || [],
        },
      });
    }
  }
  // The opening that costs most first (points below an even score), then the most played.
  return out.sort((a, b) => Number(b.repeated) - Number(a.repeated) || b.cost - a.cost || b.games - a.games || a.openingName.localeCompare(b.openingName));
}

/** The repair for an opening address: the family's id, or the id of one of its variations. */
export function spotFor(spots, id) {
  if (!id) return null;
  return spots.find((s) => s.id === id) || spots.find((s) => id.startsWith(`${s.id}--`)) || null;
}

// ------------------------------------------------------------------ what to accept

/** A move within this many centipawns of the best one is as good (the engine's own numbers at the node limit). */
export const TOLERANCE_CP = 25;

/** A move within this many centipawns of the best one is accepted in the drill: sound opening moves are often within a few tenths. */
export const ACCEPT_CP = 50;

/** A score {score, mate} from the mover's side as one number (mates count as huge, shorter mates more). */
export const scoreNumber = (s) => {
  if (!s) return 0;
  if (s.mate !== null && s.mate !== undefined) return s.mate > 0 ? 100000 - s.mate : -100000 + Math.abs(s.mate);
  return s.score ?? s.cp ?? 0;
};

/** Centipawns ``other`` is worse than ``best`` (both {score|cp, mate} from the same side); 0 when not worse. */
export const loss = (best, other) => Math.max(0, scoreNumber(best) - scoreNumber(other));

/** Is ``other`` as good as ``best`` for the drill: within ``tolerance`` centipawns, and a winning mate stays a winning mate? */
export function isAsGood(best, other, tolerance = ACCEPT_CP) {
  if (best && best.mate !== null && best.mate !== undefined && best.mate > 0) return Boolean(other && other.mate !== null && other.mate !== undefined && other.mate > 0);
  return loss(best, other) <= tolerance;
}

/**
 * The UCI moves that answer a repair position: the engine's best, and any other of its top lines that scores
 * within ``tolerance`` of it (mate for mate), except the move the player usually plays, unless it is the best.
 * ``lines`` are [{uci, score, mate}] from the side to move, best first.
 */
export function acceptableMoves(lines, { played = null, tolerance = TOLERANCE_CP } = {}) {
  if (!lines.length) return [];
  const top = lines[0];
  const ok = (l) => {
    if (l === top) return true;
    if (l.uci === played) return false;
    if (top.mate !== null && top.mate !== undefined) return l.mate !== null && l.mate !== undefined && (top.mate > 0) === (l.mate > 0) && (top.mate > 0);
    if (l.mate !== null && l.mate !== undefined) return l.mate > 0;
    return top.score - l.score <= tolerance;
  };
  return lines.filter(ok).map((l) => l.uci);
}

/** The same move in two spellings of promotion or none. */
export const sameMove = (a, b) => a === b || (a.length >= 4 && b.length >= 4 && a.slice(0, 4) === b.slice(0, 4) && (a.length === 4 || b.length === 4));

// ------------------------------------------------------------------ the drill's walk

/**
 * The drill's walk to the position: the steps from the start, each {uci, san, fen, from, to, color, mine}.
 * The player's moves are theirs to find; the other side's are played for them.
 */
export function walkOf(spot) {
  const mine = spot.color === 'white' ? 'w' : 'b';
  const start = new Chess().fen();
  return spellLine(start, spot.path).map((s) => ({ ...s, mine: s.color === mine }));
}

// ------------------------------------------------------------------ prepare

/**
 * Where the opponent most often left the line, in the player's own games: for every position on the way to the
 * repair (the other side's turn), the other moves that side played in games that had followed the same moves, and
 * what the player then answered. Most often seen first. Each: {ply, fen (before the deviation), uci, san, count,
 * pathSan (the move on the way), answer: {uci, san} | null}.
 */
export function deviations(spot, family, limit = MAX_DEVIATIONS) {
  const mineIsWhite = spot.color === 'white';
  const out = [];
  let fen = new Chess().fen();
  const chess = new Chess();
  for (let i = 0; i < spot.path.length; i += 1) {
    const uci = spot.path[i];
    const opponentTurn = (i % 2 === 0) !== mineIsWhite;
    if (opponentTurn) {
      const same = family.games_list.filter((g) => spot.path.slice(0, i).every((u, k) => g.ucis[k] === u));
      const others = new Map();
      for (const g of same) if (g.ucis[i] && g.ucis[i] !== uci) tick(others, g.ucis[i]);
      for (const [other, n] of others) {
        const after = new Chess(fen);
        let m = null;
        try { m = after.move(parseUci(other)); } catch { m = null; }
        if (!m) continue;
        const answers = new Map();
        for (const g of same) if (g.ucis[i] === other && g.ucis[i + 1]) tick(answers, g.ucis[i + 1]);
        const ans = mode(answers);
        out.push({
          ply: i, fen, uci: other, san: m.san, from: m.from, to: m.to, count: n, pathSan: sanOf(fen, uci),
          after: after.fen(),
          answer: ans ? { uci: ans, san: sanOf(after.fen(), ans) } : null,
        });
      }
    }
    chess.move(parseUci(uci));
    fen = chess.fen();
  }
  return out.sort((a, b) => b.count - a.count || a.ply - b.ply).slice(0, limit);
}

const numbered = (fen, steps) => {
  const f = fen.split(' ');
  let n = Number(f[5]) || 1;
  let white = f[1] !== 'b';
  return steps.map((s, i) => {
    const label = white ? `${n}.${s.san}` : (i === 0 ? `${n}...${s.san}` : s.san);
    if (!white) n += 1;
    white = !white;
    return label;
  }).join(' ');
};

/** The usual moves to the position as text: "1.e4 c5 2.Nf3". */
export const pathText = (spot) => numbered(new Chess().fen(), spellLine(new Chess().fen(), spot.path));

/** 'winning' ... 'losing' for an evaluation in pawns from the player's side; null when there is none. */
const word = (pawns) => (pawns === null || pawns === undefined ? null : standing(chanceOf({ cp: pawns * 100 })));
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * The guided walk of a repair, as steps for the coach to speak:
 * {kind, fen, lastMove: [from, to] | null, arrows: [{from, to, color}], say, mood}.
 * It uses only what is known: the player's games, and the engine's answer when ``analysis`` has one
 * ({best, line: [uci...], reason, bestPawns, playedPawns}, pawns for the player).
 */
export function prepareSteps(spot, family, analysis = null) {
  const steps = [];
  const last = spot.path.length ? (() => { const p = parseUci(spot.path[spot.path.length - 1]); return [p.from, p.to]; })() : null;
  const name = spot.openingName;
  steps.push({
    kind: 'line', fen: spot.fen, lastMove: last, arrows: [], mood: 'talk',
    say: `This is the ${name}, after ${pathText(spot)}. ${plural(spot.games, 'game')} of yours went into it, and this is the position where they went wrong most often.`,
  });
  const best = analysis && analysis.best ? analysis.best : spot.best;
  const bestSan = analysis && analysis.best ? sanOf(spot.fen, analysis.best) : spot.bestSan;
  const p = parseUci(spot.played);
  const b = parseUci(best);
  const lost = analysis && analysis.playedPawns !== undefined && analysis.playedPawns !== null ? analysis.playedPawns : spot.saved.playedPawns;
  steps.push({
    kind: 'leak', fen: spot.fen, lastMove: last, arrows: [{ from: p.from, to: p.to, color: 'red' }], mood: 'warn',
    say: `Here you usually play ${spot.playedSan}${spot.count > 1 ? `, in ${spot.count} of your games` : ''}.${word(lost) === null ? '' : ` It leaves you ${word(lost)}.`}${analysis && analysis.reason ? ` ${analysis.reason}` : ''}`,
  });
  const gain = analysis && analysis.bestPawns !== undefined && analysis.bestPawns !== null ? analysis.bestPawns : spot.saved.bestPawns;
  // A second look can end on the player's own move, or find next to nothing between the two.
  const same = best === spot.played;
  let outcome = '';
  if (analysis?.weak) outcome = ' There is little between them.';
  else if (word(gain) !== null && word(gain) !== word(lost)) outcome = ` With it you are ${word(gain)}.`;
  else if (word(gain) === 'worse' || word(gain) === 'losing') outcome = ` You are still ${word(gain)}, but it is the better try.`;
  else if (word(gain) !== null) outcome = ` You are still ${word(gain)}, and better placed.`;
  steps.push({
    kind: 'fix', fen: spot.fen, lastMove: last, arrows: [{ from: b.from, to: b.to, color: 'green' }], mood: 'cheer',
    say: same ? `The engine agrees with ${bestSan} on a second look, so keep playing it.` : `Play ${bestSan} instead.${outcome}`,
  });
  const line = analysis && analysis.line && analysis.line[0] === best ? analysis.line : (spot.saved.bestLine[0] === best ? spot.saved.bestLine : [best]);
  const walk = spellLine(spot.fen, line);
  const mine = spot.color === 'white' ? 'w' : 'b';
  walk.slice(1, 5).forEach((s, k) => {
    const next = walk[k + 2];
    const arrow = next ? parseUci(next.uci) : null;
    steps.push({
      kind: 'engine', fen: s.fen, lastMove: [s.from, s.to], arrows: arrow ? [{ from: arrow.from, to: arrow.to, color: 'amber' }] : [], mood: 'talk',
      say: s.color === mine ? `You follow with ${s.san}, the engine's choice.` : `The engine expects ${s.san} here.`,
    });
  });
  for (const d of deviations(spot, family)) {
    const a = d.answer ? parseUci(d.answer.uci) : null;
    steps.push({
      kind: 'deviation', fen: d.after, lastMove: [d.from, d.to], arrows: a ? [{ from: a.from, to: a.to, color: 'amber' }] : [], mood: 'ask',
      say: `If they deviate: in ${plural(d.count, 'of your games')} ${spot.color === 'white' ? 'Black' : 'White'} played ${d.san} here, instead of ${d.pathSan}.${d.answer ? ` You answered ${d.answer.san}.` : ''}`,
      explore: d.after,
    });
  }
  steps.push({
    kind: 'end', fen: spot.fen, lastMove: last, arrows: [{ from: b.from, to: b.to, color: 'green' }], mood: 'cheer',
    say: `That is the repaired line: ${bestSan} at move ${spot.moveNumber}. Drill it a few times and it will come without thinking.`,
  });
  return steps;
}
