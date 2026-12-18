// The lesson model (#290, story CB-25): turns a lesson's data into the positions a player walks
// through, and checks that data. No DOM, so node tests can run it.
//
// A lesson is {id, title, side, steps: [...]}. A step is
//   {moves: ['e4', 'e5'],   // SAN played, in order, to arrive at the step
//    say: '...',            // what the coach says
//    marks: [...],          // arrows and rings drawn on the position shown (see marks.js)
//    previews: [{label, moves: ['d6'], say, marks}],  // optional: a side line the player may look at
//                           // and then leave ("back to the lesson"); played from the position after the step
//    ask: {                 // optional: the player makes a move
//      answers: [{san, say, alt?}],   // the first is the lesson's move; `alt` ones are also fine
//      nudge, nudges: {san: text},    // for any other move (a text per move overrides)
//      marks: [...]                   // drawn once the player has answered
//    }}
// The first answer is played into the lesson's line, so the next step goes on from it.

import { Chess } from '../../vendor/chess.js/chess.js';

const FILES = 'abcdefgh';
const coords = (sq) => ({ x: FILES.indexOf(sq[0]), y: Number(sq[1]) - 1 });

/** "1. e4 e5 2. Nf3" from SAN moves that start with White's move number ``first`` (White to move at the start). */
export function formatLine(sans, { first = 1, black = false } = {}) {
  const out = [];
  let n = first;
  let isBlack = black;
  sans.forEach((san, i) => {
    if (!isBlack) out.push(`${n}.`);
    else if (i === 0) out.push(`${n}...`);
    out.push(san);
    if (isBlack) n += 1;
    isBlack = !isBlack;
  });
  return out.join(' ');
}

/**
 * Walk a lesson. Returns {id, side, sans, steps: [{index, moves, before, after, line, arrived, lineAfter, answers, turn}]}
 * (``arrived`` is the SAN played so far on arrival, ``line`` the same as text) where ``before`` is the position on arrival (the player's question is asked here) and ``after`` is the
 * position once the lesson's own answer has been played (the same as ``before`` without a question).
 * Positions are {fen, last: [from, to] | null}. Throws, naming the step, on an illegal move.
 */
export function compile(lesson) {
  const chess = new Chess(lesson.start);
  const sans = [];
  const steps = lesson.steps.map((s, index) => {
    const where = `${lesson.id}, step ${index + 1}`;
    let last = null;
    const moves = (s.moves || []).map((san) => {
      let m;
      try { m = chess.move(san); } catch { throw new Error(`illegal move ${san} (${where})`); }
      sans.push(m.san);
      last = [m.from, m.to];
      return { san: m.san, from: m.from, to: m.to, promotion: m.promotion, color: m.color };
    });
    const before = { fen: chess.fen(), last };
    const arrived = sans.slice();
    const line = formatLine(arrived);
    let after = before;
    let answers = null;
    if (s.ask) {
      const probe = new Chess(before.fen);
      answers = s.ask.answers.map((a) => {
        let m;
        try { m = probe.move(a.san); } catch { throw new Error(`illegal answer ${a.san} (${where})`); }
        probe.undo();
        return { ...a, san: m.san, from: m.from, to: m.to, promotion: m.promotion };
      });
      const m = chess.move(answers[0].san);
      sans.push(m.san);
      after = { fen: chess.fen(), last: [m.from, m.to] };
    }
    const previews = (s.previews || []).map((pv, k) => {
      const side = new Chess(after.fen);
      let lastMove = after.last;
      const played = (pv.moves || []).map((san) => {
        let m;
        try { m = side.move(san); } catch { throw new Error(`illegal preview move ${san} (${where}, preview ${k + 1})`); }
        lastMove = [m.from, m.to];
        return { san: m.san, from: m.from, to: m.to, promotion: m.promotion };
      });
      return { index: k, label: pv.label, moves: played, from: after, at: { fen: side.fen(), last: lastMove } };
    });
    return { index, moves, before, after, line, arrived, lineAfter: formatLine(sans), answers, previews, turn: new Chess(before.fen).turn() };
  });
  return { id: lesson.id, side: lesson.side, sans, steps };
}

/** The whole line of a lesson as numbered SAN ("1. e4 e5 2. Nf3 ..."), for tests and for the page's title text. */
export const lineOf = (lesson) => formatLine(compile(lesson).sans);

// ------------------------------------------------------------------ checking marks

/** True when a piece of this kind could go from ``from`` to ``to`` on an empty board (castling counts for a king). */
export function reaches(piece, from, to) {
  const a = coords(from);
  const b = coords(to);
  const dx = Math.abs(b.x - a.x);
  const dy = b.y - a.y;
  const ady = Math.abs(dy);
  if (!dx && !ady) return false;
  switch (piece.type) {
    case 'n': return (dx === 1 && ady === 2) || (dx === 2 && ady === 1);
    case 'b': return dx === ady;
    case 'r': return dx === 0 || ady === 0;
    case 'q': return dx === ady || dx === 0 || ady === 0;
    case 'k': return Math.max(dx, ady) === 1 || (ady === 0 && dx === 2);
    case 'p': {
      const forward = piece.color === 'w' ? dy : -dy;
      return (dx === 0 && (forward === 1 || forward === 2)) || (dx === 1 && forward === 1);
    }
    default: return false;
  }
}

/** The squares strictly between two squares on one rank, file or diagonal (none for a knight's jump). */
export function between(from, to) {
  const a = coords(from);
  const b = coords(to);
  const sx = Math.sign(b.x - a.x);
  const sy = Math.sign(b.y - a.y);
  const straight = a.x === b.x || a.y === b.y || Math.abs(b.x - a.x) === Math.abs(b.y - a.y);
  if (!straight) return [];
  const out = [];
  for (let x = a.x + sx, y = a.y + sy; x !== b.x || y !== b.y; x += sx, y += sy) out.push(`${FILES[x]}${y + 1}`);
  return out;
}

const isSquare = (s) => typeof s === 'string' && /^[a-h][1-8]$/.test(s);

/**
 * What is wrong with ``marks`` on the position ``fen``: a list of sentences (empty when all is well).
 * Every arrow must start on a piece of the side it describes and be a line that piece could move along;
 * a ring on a square holding a piece must hold one of its side. A bishop, rook, queen (or a pawn going two squares)
 * may not draw an arrow across another piece unless the mark says ``through: true``.
 */
export function markProblems(fen, marks = []) {
  const chess = new Chess(fen);
  const bad = [];
  for (const m of marks) {
    const label = m.square ? `ring ${m.square}` : `arrow ${m.from}-${m.to}`;
    if (!['green', 'red', 'blue'].includes(m.color)) bad.push(`${label}: colour ${m.color} is not green, red or blue`);
    if (m.side !== 'w' && m.side !== 'b') bad.push(`${label}: no side`);
    if (m.square) {
      if (!isSquare(m.square)) { bad.push(`${label}: not a square`); continue; }
      const p = chess.get(m.square);
      if (p && p.color !== m.side) bad.push(`${label}: holds a piece of the other side`);
      continue;
    }
    if (!isSquare(m.from) || !isSquare(m.to) || m.from === m.to) { bad.push(`${label}: not two squares`); continue; }
    const p = chess.get(m.from);
    if (!p) bad.push(`${label}: no piece on ${m.from}`);
    else if (p.color !== m.side) bad.push(`${label}: the piece on ${m.from} is not ${m.side === 'w' ? 'White' : 'Black'}'s`);
    else if (!reaches(p, m.from, m.to)) bad.push(`${label}: a ${p.type} cannot go that way`);
    else if (p.type !== 'n' && !m.through) {
      const blocker = between(m.from, m.to).find((sq) => chess.get(sq));
      if (blocker) bad.push(`${label}: the arrow crosses the piece on ${blocker}`);
    }
  }
  return bad;
}

/** Everything that is wrong with a lesson's data, as sentences. Empty means it is sound. */
export function lessonProblems(lesson) {
  const bad = [];
  let c;
  try { c = compile(lesson); } catch (e) { return [e.message]; }
  lesson.steps.forEach((s, i) => {
    const where = `${lesson.id}, step ${i + 1}`;
    const cs = c.steps[i];
    if (!s.say || typeof s.say !== 'string') bad.push(`${where}: no text`);
    for (const p of markProblems(cs.before.fen, s.marks)) bad.push(`${where}: ${p}`);
    if (s.ask) {
      if (!s.ask.answers?.length) bad.push(`${where}: a question with no answers`);
      if (!s.ask.nudge) bad.push(`${where}: no nudge`);
      if (s.ask.answers?.some((a) => !a.say)) bad.push(`${where}: an answer with no text`);
      if (s.ask.answers?.[0]?.alt) bad.push(`${where}: the first answer is the lesson's own move`);
      for (const p of markProblems(cs.after.fen, s.ask.marks)) bad.push(`${where}, after the answer: ${p}`);
      s.ask.answers?.forEach((a, j) => {
        if (!a.marks) return;
        // An answer's own marks are drawn on the position after that answer.
        try {
          const probe = new Chess(cs.before.fen);
          probe.move(a.san);
          for (const p of markProblems(probe.fen(), a.marks)) bad.push(`${where}, answer ${j + 1}: ${p}`);
        } catch { /* an illegal answer is reported by compile */ }
      });
      // The player's side is the side to move: a question is always about their own move.
      if (cs.turn !== (lesson.side === 'white' ? 'w' : 'b')) bad.push(`${where}: the question is not for ${lesson.side}`);
    }
    // A side line shown on the board: legal moves (compile checked them) and marks that fit the position it ends on.
    (s.previews || []).forEach((pv, k) => {
      const w = `${where}, preview ${k + 1}`;
      if (!pv.label) bad.push(`${w}: no label`);
      if (!pv.say || typeof pv.say !== 'string') bad.push(`${w}: no text`);
      if (!pv.moves?.length) bad.push(`${w}: no moves`);
      if (!pv.marks?.length) bad.push(`${w}: nothing drawn`);
      if (s.ask) bad.push(`${w}: a side line on a question step`);
      for (const p of markProblems(cs.previews[k].at.fen, pv.marks)) bad.push(`${w}: ${p}`);
    });
  });
  return bad;
}

/** The query string of an address without ``step=`` ("?a=1&step=3" gives "?a=1"; "?step=3" gives ""). */
export function withoutStep(search) {
  return search.replace(/([?&])step=\d+&?/, '$1').replace(/[?&]$/, '');
}
