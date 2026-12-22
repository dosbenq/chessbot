// Pure logic for the "play it out" page (#215, story CB-22). No DOM, no engine:
// everything here is a function of its arguments, so node can test it.
//
// Scores are centipawns. "Mine" means from the player's side. The engine reports
// centipawns from the side to move (or moves to mate); toMine() converts.

import { Chess } from '../../vendor/chess.js/chess.js';

/** Positions the bot searches per move, by the player's rating. A FIRST GUESS: not
 *  measured against anything, so the page never shows it as a rating. Each row is
 *  [rating below which it applies, nodes]. The nodes are the compiled core's budgets
 *  for levels 3 to 8 of the bot ladder (docs/web2.md), spread over rating bands. */
export const NODE_TABLE = [
  [800, 100],
  [1000, 300],
  [1200, 600],
  [1400, 1500],
  [1600, 3000],
  [1800, 8000],
  [2000, 15000],
  [2200, 60000],
  [Infinity, 250000],
];
export const DEFAULT_RATING = 1500;
export const MIN_NODES = 50;
export const MAX_NODES = 2000000;
/** Nodes for the two scores in the end note (the same for both, so they compare). */
export const SCORE_NODES = 100000;
/** After this many of the player's moves the page offers the note. */
export const DEFAULT_MOVES = 15;
/** Scores beyond this are clamped, so a forced mate is not "worth" 99,000. */
export const SCORE_CAP = 1000;

export function nodesForRating(rating) {
  const r = Number.isFinite(rating) ? rating : DEFAULT_RATING;
  for (const [below, nodes] of NODE_TABLE) if (r < below) return nodes;
  return NODE_TABLE.at(-1)[1];
}

/** Engine answer -> centipawns from the side to move, clamped. A mate is the cap. */
export function scoreOf(result) {
  if (result.mate != null) return result.mate > 0 ? SCORE_CAP : -SCORE_CAP;
  return Math.max(-SCORE_CAP, Math.min(SCORE_CAP, result.score));
}

/** Convert from the side to move to the player's side. */
export function toMine(cp, sideToMove, mySide) {
  return sideToMove === mySide ? cp : -cp;
}

// -------------------------------------------------------------- the goals

/** What the player is asked to do. `before` is only the default for the wording. */
export const GOALS = {
  keep: {
    card: 'You were better here; keep the advantage.',
    short: 'Keep the advantage',
  },
  convert: {
    card: 'You were winning here; turn it into a win.',
    short: 'Win the game',
  },
  hold: {
    card: 'You were worse here; hold on and make it difficult.',
    short: 'Hold the position',
  },
  try: {
    card: 'This is the position before your mistake. Find the better move, then play on.',
    short: 'Find the better move',
  },
};

export function goalFor(name) {
  return Object.hasOwn(GOALS, name) ? name : 'keep';
}

// -------------------------------------------------------------- your own position

/** A FEN with all six fields (stored records may leave off the move counters). */
const fullFen = (fen) => {
  const f = String(fen).trim().split(/\s+/);
  return [...f, ...['0', '1'].slice(f.length - 4)].join(' ');
};

/** The player's costliest stored mistake (results as read by ../plan/stored.js), as the position
 *  before it: {fen, side, note}, or null when no stored position can be played. */
export function ownMistake(results) {
  const playable = (results?.report.positions ?? [])
    .map((p) => ({ ...p, fen: fullFen(p.record.fen) }))
    .filter((p) => FEN_RE.test(p.fen) && legalFen(p.fen) && sideToMoveOf(p.fen) === p.record.color)
    .sort((a, b) => b.record.drop - a.record.drop || a.game.index - b.game.index || a.record.ply - b.record.ply);
  if (!playable.length) return null;
  const { fen, record, game } = playable[0];
  const headers = results.games.find((g) => g.index === game.index)?.headers ?? {};
  const name = record.color === 'white' ? headers.Black : headers.White;
  const against = name && name !== '?' ? ` against ${name}` : '';
  return { fen, side: record.color, note: `From your game${against}, move ${record.move_number}: you played ${record.san}.` };
}

// -------------------------------------------------------------- the query

const FEN_RE = /^[1-8pnbrqkPNBRQK/]+ [wb] (-|[KQkq]+) (-|[a-h][36]) \d+ \d+$/;
export const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
/** Shown when the link carries no position: the Italian Game, White to move. */
export const SAMPLE_FEN = 'r1bq1rk1/pppp1ppp/2n2n2/2b1p3/2B1P3/2NP1N2/PPP2PPP/R1BQK2R w KQ - 0 6';

/** True when chess.js accepts the position (kings, pawns, side not to move not in check). */
export function legalFen(fen) {
  try {
    const c = new Chess(fen);
    // chess.js does not reject a position where the side NOT to move is in check.
    const mover = c.turn();
    const other = mover === 'w' ? 'b' : 'w';
    for (const row of c.board()) {
      for (const p of row) {
        if (p && p.type === 'k' && p.color === other && c.isAttacked(p.square, mover)) return false;
      }
    }
    return true;
  } catch { return false; }
}

/** Read the URL parameters. Never throws; says what it ignored in `notes`.
 *  `stored` (readResults() of ../plan/stored.js, or a function giving it) is used only when the
 *  link carries no position: the player's own mistake, else the sample.
 *    fen     the position (spaces as + or %20)
 *    side    white | black: who the player is (default: the side to move)
 *    goal    keep | convert | hold | try
 *    rating  the player's rating: picks the opponent's level (and our engine's budget)
 *    level   the opponent's level: an id from levels.js, or 1 to 8
 *    engine  stockfish (default) | chessbot: our own engine, not offered in the page
 *    nodes   override the node limit (between MIN_NODES and MAX_NODES)
 *    before  the engine's score for the player at the start, in centipawns
 *    moves   how many of the player's moves before the note is offered */
export function parseParams(search, stored = null) {
  const q = new URLSearchParams(search);
  const notes = [];
  let fen = (q.get('fen') || '').trim().replace(/\s+/g, ' ');
  let sample = false;
  let own = null;
  if (!fen) {
    const saved = typeof stored === 'function' ? stored() : stored;
    own = ownMistake(saved?.results);
    if (saved?.state === 'corrupt') notes.push('Your saved results could not be read, so a sample position is shown.');
    fen = own?.fen ?? SAMPLE_FEN;
    sample = !own;
    if (own) notes.push(own.note);
  } else if (!FEN_RE.test(fen) || !legalFen(fen)) {
    notes.push('The link carried a position that could not be read, so a sample position is shown.');
    fen = SAMPLE_FEN;
    sample = true;
  }
  const sideParam = q.get('side');
  const side = sideParam === 'white' || sideParam === 'black' ? sideParam : own?.side ?? sideToMoveOf(fen);
  const rating = int(q.get('rating'));
  let nodes = int(q.get('nodes'));
  if (nodes != null && (nodes < MIN_NODES || nodes > MAX_NODES)) {
    notes.push(`The node limit must be between ${MIN_NODES} and ${MAX_NODES}; the opponent's level was used instead.`);
    nodes = null;
  }
  const before = int(q.get('before'));
  const moves = int(q.get('moves'));
  return {
    fen,
    sample,
    side,
    goal: goalFor(q.get('goal') ?? (own ? 'try' : null)),
    engine: q.get('engine') === 'chessbot' ? 'chessbot' : 'stockfish',
    level: q.get('level'),
    rating: rating != null && rating > 0 && rating < 4000 ? rating : null,
    nodes: nodes ?? nodesForRating(rating != null && rating > 0 ? rating : DEFAULT_RATING),
    nodesFromLink: nodes != null,
    before: before != null ? Math.max(-SCORE_CAP, Math.min(SCORE_CAP, before)) : null,
    moves: moves != null && moves >= 1 && moves <= 200 ? moves : DEFAULT_MOVES,
    notes,
  };
}

function int(v) {
  if (v == null || !/^[+-]?\d+$/.test(v.trim())) return null;
  return Number.parseInt(v, 10);
}

export function sideToMoveOf(fen) {
  return fen.split(' ')[1] === 'b' ? 'black' : 'white';
}

// -------------------------------------------------------------- wording

/** "+1.4", "-0.3", "0.0": pawns, one decimal, a real minus sign. */
export function formatScore(cp) {
  const pawns = Math.round(Math.abs(cp) / 10) / 10;
  if (pawns === 0) return '0.0';
  return `${cp > 0 ? '+' : '\u2212'}${pawns.toFixed(1)}`;
}

/** The standing in words, for the player. */
export function standing(cp) {
  if (cp >= 300) return 'winning';
  if (cp >= 120) return 'clearly better';
  if (cp >= 40) return 'slightly better';
  if (cp > -40) return 'about equal';
  if (cp > -120) return 'slightly worse';
  if (cp > -300) return 'clearly worse';
  return 'losing';
}

/** A change smaller than this is "no real change". */
export const CHANGE = 50;

/** Compare the score for the player before and after.
 *  Returns {verdict: 'gained' | 'kept' | 'lost', delta}. */
export function judge(before, after) {
  const delta = after - before;
  if (delta >= CHANGE) return { verdict: 'gained', delta };
  if (delta <= -CHANGE) return { verdict: 'lost', delta };
  return { verdict: 'kept', delta };
}

/** How a game ended, from chess.js-like facts.
 *  `over`: {kind: 'checkmate' | 'stalemate' | 'repetition' | 'insufficient' | 'fifty' | 'resigned',
 *           winner?: 'white' | 'black'} or null. */
export function describeEnd(over, mySide) {
  if (!over) return null;
  const won = over.winner === mySide;
  switch (over.kind) {
    case 'checkmate': return won ? 'Checkmate. You won.' : 'Checkmate. The bot won.';
    case 'resigned': return 'You resigned.';
    case 'stalemate': return 'Stalemate. A draw.';
    case 'repetition': return 'Draw by threefold repetition.';
    case 'insufficient': return 'Draw: neither side has enough material to win.';
    case 'fifty': return 'Draw by the fifty-move rule.';
    default: return 'The game is over.';
  }
}

/** The result of a finished game as a score for the player, when the position says nothing more. */
export function resultScore(over, mySide) {
  if (!over) return null;
  if (over.kind === 'checkmate') return over.winner === mySide ? SCORE_CAP : -SCORE_CAP;
  if (over.kind === 'resigned') return null; // judge it by the engine's score of the position
  return 0;
}

/** The end note: a headline, one sentence, and the two numbers.
 *  `before` and `after` are scores for the player. `over` may be null (checked part-way). */
export function endNote({ goal, before, after, over, mySide, plies }) {
  const { verdict, delta } = judge(before, after);
  const was = standing(before);
  const now = standing(after);
  const ended = describeEnd(over, mySide);
  let headline;
  let body;
  if (goal === 'hold') {
    if (verdict === 'gained') {
      headline = 'You came back.';
      body = `The position was ${was} for you at the start and is now ${now}.`;
    } else if (verdict === 'lost') {
      headline = 'You lost ground.';
      body = `The position was ${was} for you at the start and is now ${now}.`;
    } else {
      headline = 'You held on.';
      body = `The position was ${was} for you at the start and is still ${now}.`;
    }
  } else if (goal === 'try') {
    if (after >= before - CHANGE) {
      headline = verdict === 'gained' ? 'That worked.' : 'You found a good plan.';
      body = verdict === 'gained'
        ? `The position was ${was} for you at the start and is now ${now}.`
        : `The position was ${was} for you at the start and is still ${now}.`;
    } else {
      headline = 'Not quite yet.';
      body = `The position was ${was} for you at the start and is now ${now}.`;
    }
  } else if (verdict === 'gained') {
    headline = 'You pressed your advantage.';
    body = `You were ${was} at the start and are now ${now}.`;
  } else if (verdict === 'kept') {
    headline = 'You kept it.';
    body = `You were ${was} at the start and are still ${now}.`;
  } else {
    headline = 'You let it slip.';
    body = `You were ${was} at the start and are now ${now}.`;
  }
  if (over && over.kind === 'checkmate') {
    headline = over.winner === mySide ? 'You won.' : 'You were mated.';
  } else if (over && over.kind === 'resigned') {
    headline = 'You resigned.';
  } else if (over) {
    headline = 'A draw.';
  }
  return { headline, body, ended, verdict, delta, before, after, plies };
}

// -------------------------------------------------------------- moves

/** "e2e4", "e7e8q" -> {from, to, promotion?}. null if the shape is wrong. */
export function parseUci(uci) {
  const m = /^([a-h][1-8])([a-h][1-8])([qrbn])?$/.exec(uci || '');
  return m ? { from: m[1], to: m[2], promotion: m[3] || undefined } : null;
}

export function toUci(move) {
  return `${move.from}${move.to}${move.promotion || ''}`;
}

/** Classify a chess.js instance after a move into `over` (see describeEnd), or null. */
export function gameOver(chess) {
  if (chess.isCheckmate()) return { kind: 'checkmate', winner: chess.turn() === 'w' ? 'black' : 'white' };
  if (chess.isStalemate()) return { kind: 'stalemate' };
  if (chess.isThreefoldRepetition()) return { kind: 'repetition' };
  if (chess.isInsufficientMaterial()) return { kind: 'insufficient' };
  if (chess.isDraw()) return { kind: 'fifty' };
  return null;
}

/** The player's own moves so far, given all the moves from the start and who moved first. */
export function playerMoves(plies, startTurn, mySide) {
  const first = startTurn === 'white' ? 0 : 1; // index parity of white's moves
  const mine = mySide === 'white' ? 0 : 1;
  let n = 0;
  for (let i = 0; i < plies; i++) if ((i + first) % 2 === mine) n++;
  return n;
}

/** SAN moves -> rows of {n, white, black} for a move list. A game that starts with
 *  Black to move gets a first row with an empty white cell. */
export function pairMoves(sans, startTurn, startNumber = 1) {
  const rows = [];
  let n = startNumber;
  let i = 0;
  if (startTurn === 'black' && sans.length) {
    rows.push({ n, white: null, black: sans[0] });
    i = 1;
    n++;
  }
  for (; i < sans.length; i += 2) {
    rows.push({ n, white: sans[i], black: sans[i + 1] ?? null });
    n++;
  }
  return rows;
}
