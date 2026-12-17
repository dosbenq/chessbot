// Endgame mistakes from the player's own games, matched to lessons (#243, story CB-32). No DOM.
//
// Source: the stored results (js/app/results.js): the flagged moves of every stored game
// (`games[].records` with a severity, which may be slimmed to those) and the report's positions.
// A position counts as an endgame when little material is left. Whether a lesson applies is read
// off the board and nothing else: which pieces are there, whether a pawn is passed, how far a pawn
// has come. When none of the rules fits, the position is listed as general endgame practice.

const FILES = 'abcdefgh';
const VALUE = { p: 1, n: 3, b: 3, r: 5, q: 9 };
/** Both sides together, queens, rooks and minor pieces: above this it is not an ending yet. */
export const ENDGAME_PIECE_VALUE = 20;

/** Pieces of a FEN: [{type, color: 'w'|'b', file 0..7, rank 0..7 (0 = rank 1)}]; null when it cannot be read. */
export function readPieces(fen) {
  if (typeof fen !== 'string') return null;
  const rows = fen.split(' ')[0].split('/');
  if (rows.length !== 8) return null;
  const out = [];
  for (let i = 0; i < 8; i++) {
    let file = 0;
    for (const ch of rows[i]) {
      if (/[1-8]/.test(ch)) { file += Number(ch); continue; }
      const type = ch.toLowerCase();
      if (!'pnbrqk'.includes(type) || file > 7) return null;
      out.push({ type, color: ch === type ? 'b' : 'w', file, rank: 7 - i });
      file += 1;
    }
    if (file !== 8) return null;
  }
  return out;
}

const rel = (p) => (p.color === 'w' ? p.rank + 1 : 8 - p.rank); // 1..8 from the pawn's own side

/** A pawn is passed when no enemy pawn stands ahead of it on its file or the files next to it. */
export function isPassed(pawn, pieces) {
  return !pieces.some((q) => q.type === 'p' && q.color !== pawn.color && Math.abs(q.file - pawn.file) <= 1
    && (pawn.color === 'w' ? q.rank > pawn.rank : q.rank < pawn.rank));
}

function tally(pieces, color) {
  const t = { p: 0, n: 0, b: 0, r: 0, q: 0, value: 0 };
  for (const p of pieces) if (p.color === color && p.type !== 'k') { t[p.type] += 1; if (p.type !== 'p') t.value += VALUE[p.type]; }
  return t;
}

const noun = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
function words(t) {
  const parts = [];
  for (const [k, one] of [['q', 'queen'], ['r', 'rook'], ['b', 'bishop'], ['n', 'knight']]) {
    if (t[k]) parts.push(t[k] === 1 ? `a ${one}` : noun(t[k], one));
  }
  if (t.p) parts.push(noun(t.p, 'pawn'));
  return parts.length ? parts.join(' and ') : 'a bare king';
}

/**
 * Is this an ending, and which lesson fits it? {endgame, lesson: id|null, what}.
 * `what` says what is on the board, in words, for the list.
 */
export function classify(fen) {
  const pieces = readPieces(fen);
  if (!pieces) return { endgame: false, lesson: null, what: '' };
  const w = tally(pieces, 'w');
  const b = tally(pieces, 'b');
  if (w.value + b.value > ENDGAME_PIECE_VALUE) return { endgame: false, lesson: null, what: '' };
  const what = `White has ${words(w)}, Black has ${words(b)}.`;
  const result = (lesson) => ({ endgame: true, lesson, what });
  const pawns = pieces.filter((p) => p.type === 'p');
  const kings = pieces.filter((p) => p.type === 'k');
  const kingDistance = Math.max(Math.abs(kings[0].file - kings[1].file), Math.abs(kings[0].rank - kings[1].rank));
  const only = (t, kinds) => ['q', 'r', 'b', 'n'].every((k) => (kinds.includes(k) ? true : t[k] === 0));
  const piecesOf = (t) => t.q + t.r + t.b + t.n;

  // Kings and pawns only.
  if (w.value + b.value === 0 && pawns.length) {
    if (pawns.length === 1) {
      if (kingDistance <= 2) return result('opposition');
      return result(isPassed(pawns[0], pieces) && kingDistance > 4 ? 'square' : 'key-squares');
    }
    return result(pawns.some((p) => isPassed(p, pieces)) ? 'outside-pawn' : 'opposition');
  }
  // A lone king against king and queen / king and rook.
  for (const [mine, theirs] of [[w, b], [b, w]]) {
    if (theirs.p === 0 && piecesOf(theirs) === 0 && mine.p === 0) {
      if (mine.q === 1 && piecesOf(mine) === 1) return result('queen-mate');
      if (mine.r === 1 && piecesOf(mine) === 1) return result('rook-mate');
    }
  }
  // One rook each (and pawns): rook endings.
  if (w.r === 1 && b.r === 1 && only(w, ['r']) && only(b, ['r'])) {
    if (pawns.some((p) => rel(p) === 7)) return result('lucena');
    if (pawns.length === 1 && rel(pawns[0]) >= 4 && rel(pawns[0]) <= 6) return result('philidor');
    if (pawns.some((p) => isPassed(p, pieces))) return result('rook-behind');
    return result('active-rook');
  }
  // A rook against pawns on a bare wing is "general". A bishop with a rook's pawn against a bare king.
  for (const [mine, theirs] of [[w, b], [b, w]]) {
    const color = mine === w ? 'w' : 'b';
    if (mine.b === 1 && piecesOf(mine) === 1 && mine.p === 1 && theirs.p === 0 && piecesOf(theirs) === 0) {
      const pawn = pawns.find((p) => p.color === color);
      if (pawn && (pawn.file === 0 || pawn.file === 7)) return result('wrong-bishop');
    }
    if (mine.n === 1 && piecesOf(mine) === 1 && mine.p === 0 && piecesOf(theirs) === 0 && theirs.p === 1) return result('knight-pawn');
    if (mine.q === 1 && piecesOf(mine) === 1 && mine.p === 0 && piecesOf(theirs) === 0 && theirs.p >= 1) {
      if (pawns.some((p) => p.color !== color && rel(p) === 7)) return result('queen-v-pawn');
    }
  }
  return result(null);
}

/** The ids of lessons that exist, to drop matches to lessons the course does not have. */
function known(lessonIds, id) { return id && (!lessonIds || lessonIds.includes(id)) ? id : null; }

/** One flagged move as a list item, or null when it is not an endgame position. */
export function itemFrom({ game, record, lessonIds }) {
  if (!record || typeof record.fen !== 'string' || typeof record.best !== 'string' || typeof record.move !== 'string') return null;
  const c = classify(record.fen);
  if (!c.endgame) return null;
  return {
    id: `own-${game.index}-${record.ply}`,
    game: game.index,
    gameNo: game.index + 1,
    ply: record.ply,
    moveNumber: record.move_number,
    color: record.color,
    fen: record.fen,
    best: record.best,
    bestSan: record.best_san || null,
    played: record.move,
    playedSan: record.san || record.move,
    drop: typeof record.drop === 'number' ? record.drop : 0,
    lesson: known(lessonIds, c.lesson),
    what: c.what,
  };
}

/**
 * The endgame mistakes of the stored results, biggest first. Never throws; bad input gives [].
 * `results` is the parsed stored document (or null).
 */
export function ownEndgames(results, { lessonIds = null, limit = 30 } = {}) {
  const items = new Map();
  try {
    for (const g of results?.games || []) {
      for (const record of g.records || []) {
        if (!record.severity) continue;
        const it = itemFrom({ game: { index: g.index }, record, lessonIds });
        if (it) items.set(it.id, it);
      }
    }
    for (const p of results?.report?.positions || []) {
      const it = itemFrom({ game: p.game, record: p.record, lessonIds });
      if (it && !items.has(it.id)) items.set(it.id, it);
    }
  } catch {
    return [];
  }
  return [...items.values()].sort((a, b) => b.drop - a.drop || a.game - b.game || a.ply - b.ply).slice(0, limit);
}

/** Sample items (data/endgames/sample-own.json) in the same shape, for when no games are stored. */
export function sampleItems(sample, lessonIds = null) {
  return (sample?.items || []).map((s, i) => {
    const c = classify(s.fen);
    return {
      id: s.id, game: -1 - i, gameNo: null, ply: s.ply ?? 0, moveNumber: s.moveNumber, color: s.color, fen: s.fen,
      best: s.best, bestSan: s.bestSan || null, played: s.played, playedSan: s.playedSan, drop: 0,
      lesson: known(lessonIds, c.lesson), what: c.what, sample: true,
    };
  });
}

/** The squares of a UCI move, for arrows: {from, to}. */
export function squares(uci) { return { from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] }; }

export { FILES };
