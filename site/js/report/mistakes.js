// Mistakes grouped by type (#326). No DOM, so Node can test it.
//
// classifyMistake(record) puts ONE type on one flagged move, using the engine's lines
// and the board facts of site/js/gaps (read, not changed). A type is claimed only when the
// board proves it; when it does not, the move is "other". The order of the checks is the
// order below: the more specific the claim, the earlier it is made.
//
//   mates        the better line mates (missed_mate), or the reply line mates the player
//                (allowed_mate; back_rank when a rook or queen mates along the home rank)
//   tactics      the better move is a fork / pin / skewer / discovered attack that wins
//                material (missed_*), or the reply is one that wins material (allowed_*)
//   hanging      a piece is left where it is taken for nothing (gaps/themes.js, hanging_piece)
//   endings      traded into a lost ending / missed a win in an ending (see isEnding)
//   opening      before move 13, nothing more specific proven
//
// The records are the stored ones (snake_case, see site/js/report/sample.js).

import { Position, moveFromUci, parseSquare, square, squareFile, squareRank, KING, PAWN, KNIGHT, BISHOP, ROOK, QUEEN, WHITE } from '../gaps/board.js';
import { Line, moveFacts } from '../gaps/facts.js';
import { evalsOf, tagMove } from '../gaps/themes.js';
import { parsePgn } from '../gaps/pgn.js';

/** An opening mistake is one played before this move number. */
export const OPENING_MOVES = 12;
/** An ending: each side has at most this much besides pawns and the king (knight and bishop 3, rook 5, queen 9). */
export const ENDING_PIECES = 10;
/** Expected scores of the player (0 to 1): "winning", "still clearly better", "lost", "was not lost". */
export const WON = 0.8;
export const STILL_WINNING = 0.6;
export const LOST = 0.25;
export const WAS_FINE = 0.4;

const VALUE = [0, 0, 3, 3, 5, 9, 0];

/** The puzzle page's own themes tab: the link when no single theme fits (or a theme has no puzzles yet). */
export const THEMES_TAB = 'tab=themes';

/**
 * The types, in the order cards break ties. ``theme`` is the Lichess puzzle theme id for "Themed puzzles"
 * (null: none fits); ``endgames`` and ``repair`` say which other pages fit the type.
 */
export const TYPES = {
  hanging_piece: {
    name: 'Pieces left hanging', theme: 'hangingPiece',
    explain: 'A piece was left where it can be taken for nothing. Before you move, check what each of your pieces is defended by.',
  },
  missed_fork: {
    name: 'Missed forks', theme: 'fork',
    explain: 'One move attacks two things at once and the other side can only save one. The fork was on the board and was not played.',
  },
  missed_pin: {
    name: 'Missed pins', theme: THEMES_TAB,
    explain: 'A piece cannot move without exposing something worth more behind it. The pin was there, and the move played did not use it.',
  },
  missed_skewer: {
    name: 'Missed skewers', theme: 'skewer',
    explain: 'An attack on a valuable piece that has to move, so the piece behind it falls. The skewer was available and not played.',
  },
  missed_discovered: {
    name: 'Missed discovered attacks', theme: 'discoveredAttack',
    explain: 'Moving one piece uncovers an attack from the piece behind it, so two things are hit at once. That move was there.',
  },
  allowed_fork: {
    name: 'Walked into forks', theme: 'fork',
    explain: 'The move let the other side attack two of your pieces with one move. Ask where their knights, queen and pawns could land.',
  },
  allowed_pin: {
    name: 'Walked into pins', theme: THEMES_TAB,
    explain: 'The move left a piece lined up with something worth more behind it, and the other side pinned it and won material.',
  },
  allowed_skewer: {
    name: 'Walked into skewers', theme: 'skewer',
    explain: 'The move put a valuable piece on a line where it must step aside and the piece behind it is lost.',
  },
  allowed_discovered: {
    name: 'Walked into discovered attacks', theme: 'discoveredAttack',
    explain: 'The other side moved one piece and uncovered an attack from another, winning material. Watch the lines behind their moving pieces.',
  },
  missed_mate: {
    name: 'Missed mates', theme: THEMES_TAB,
    explain: 'A forcing line ended in checkmate and the move played did not start it. Before each move, look at every check.',
  },
  allowed_mate: {
    name: 'Allowed mates', theme: THEMES_TAB,
    explain: 'The move let the other side force checkmate. Count their checks and the squares around your king before you commit.',
  },
  back_rank: {
    name: 'Back-rank mates', theme: 'backRankMate',
    explain: 'The king had no square to step to on its own back rank, and a rook or queen gave mate along it. Give the king a flight square early.',
  },
  lost_ending: {
    name: 'Trades into a lost ending', theme: THEMES_TAB, endgames: true,
    explain: 'A trade left an ending with few pieces that the engine scores as lost. Check what the ending looks like before you simplify.',
  },
  missed_ending_win: {
    name: 'Missed wins in the ending', theme: THEMES_TAB, endgames: true,
    explain: 'A winning ending slipped away with one move. Endings are won by king activity, passed pawns and the right trades.',
  },
  opening: {
    name: 'Opening mistakes', theme: null, repair: true,
    explain: 'A move in the first twelve cost a large part of the position. Fixing a line once pays back in every game that reaches it.',
  },
  other: {
    name: 'Other mistakes', theme: null,
    explain: 'Moves that cost a lot where the board does not show one clear pattern, so none is claimed. Still worth finding the move on.',
  },
};

export const TYPE_IDS = Object.keys(TYPES);
export const TACTICS = ['fork', 'pin', 'skewer', 'discovered'];

/** Non-pawn, non-king material of ``color`` on a board. */
export function pieceMaterial(board, color) {
  let sum = 0;
  for (const [, p] of board.pieceMap()) if (p.color === color && p.type !== PAWN && p.type !== KING) sum += VALUE[p.type];
  return sum;
}

/** An ending: both sides have at most ENDING_PIECES in pieces (a rook and a minor piece, or a queen on its own). */
export function isEnding(board) {
  return pieceMaterial(board, true) <= ENDING_PIECES && pieceMaterial(board, false) <= ENDING_PIECES;
}

/** The mate a line ends in for ``mater``: {length: its moves, back: a rook or queen mating along the home rank}, else null. */
function mateIn(line, mater) {
  if (!line.moves.length || !line.end.isCheckmate() || line.end.turn === mater) return null;
  const length = line.boards.slice(0, -1).filter((b) => b.turn === mater).length;
  const lastBoard = line.boards[line.boards.length - 2];
  const last = line.moves[line.moves.length - 1];
  const king = line.end.king(!mater);
  const home = mater === WHITE ? 7 : 0; // the victim's own back rank
  const back = king !== null && squareRank(king) === home
    && [ROOK, QUEEN].includes(lastBoard.pieceTypeAt(last.from)) && squareRank(last.to) === squareRank(king)
    && boxedIn(line.end, king, !mater);
  return { length, back };
}

/** The puzzle theme of a mate in ``length`` moves (Lichess mateIn1..3); the themes tab for a longer one. */
const mateTheme = (length) => (length >= 1 && length <= 3 ? `mateIn${length}` : THEMES_TAB);

/** The endgame theme the pieces on ``board`` fit (pawn, rook, bishop, knight, queen, queen and rook); else the themes tab. */
export function endgameTheme(board) {
  const kinds = new Set();
  for (const [, p] of board.pieceMap()) if (p.type !== PAWN && p.type !== KING) kinds.add(p.type);
  if (!kinds.size) return 'pawnEndgame';
  const only = (...types) => [...kinds].every((k) => types.includes(k));
  if (only(ROOK)) return 'rookEndgame';
  if (only(BISHOP)) return 'bishopEndgame';
  if (only(KNIGHT)) return 'knightEndgame';
  if (only(QUEEN)) return 'queenEndgame';
  if (only(QUEEN, ROOK) && kinds.has(QUEEN) && kinds.has(ROOK)) return 'queenRookEndgame';
  return THEMES_TAB;
}

/**
 * A back-rank mate: the king is on its home rank, a rook or queen gives mate along that rank, and every square in front
 * of the king (the next rank, from the file before it to the file after it) is off the board or held by the king's own pieces.
 */
function boxedIn(end, kingSq, victim) {
  const rank = squareRank(kingSq) + (victim === WHITE ? 1 : -1);
  for (let f = squareFile(kingSq) - 1; f <= squareFile(kingSq) + 1; f += 1) {
    if (f < 0 || f > 7) continue;
    const p = end.pieceAt(square(f, rank));
    if (p === null || p.color !== victim) return false;
  }
  return true;
}

/**
 * A pin is claimed only when it pays: the side that pins takes the pinned piece or the one behind it in the line.
 * (A pin that happens to line up while the line wins something else is not the reason for the gain.)
 */
function pinPays(fact, line, side) {
  const squares = [parseSquare(fact.data.pinned), parseSquare(fact.data.behind)];
  return line.moves.some((m, i) => line.boards[i].turn === side && squares.includes(m.to));
}

const sameMove = (a, b) => a.from === b.from && a.to === b.to && a.promotion === b.promotion;
const aOf = (kind) => (kind === 'discovered' ? 'a discovered attack' : `a ${kind}`);
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const fixed2 = (n) => Number(n).toFixed(2);

/**
 * The type of one flagged move: {type, reason, theme} (``theme``: the Lichess puzzle theme to practise,
 * null when none fits). Never throws: a record that cannot be read is "other".
 * @param {object} record  a stored record: fen, move, best_line, reply_line, expected_before/after, drop, move_number
 */
export function classifyMistake(record) {
  try {
    return classify(record);
  } catch {
    return { type: 'other', reason: 'The position could not be read.', theme: null };
  }
}

function classify(record) {
  const board = Position.fromFen(record.fen);
  const move = moveFromUci(record.move);
  if (!board.isLegal(move)) return { type: 'other', reason: 'The move is not legal in this position.', theme: null };
  const mover = board.turn;
  const after = board.pushed(move);
  const [before, afterEval] = evalsOf(record, mover === WHITE);
  const better = Line.fromUcis(board, record.best_line);
  const reply = Line.fromUcis(after, record.reply_line);
  const [played, betterFacts] = moveFacts(board, move, before, afterEval, record.best_line, record.reply_line);
  const differs = better.moves.length > 0 && !sameMove(better.moves[0], move);
  const san = board.san(move);

  // Mates: the better line mates, or the reply line mates the player.
  const missed = differs ? mateIn(better, mover) : null;
  if (missed) {
    return {
      type: 'missed_mate', theme: mateTheme(missed.length),
      reason: `${san} missed mate in ${missed.length}: ${better.numbered()}.`,
    };
  }
  const allowed = mateIn(reply, !mover);
  if (allowed) {
    return {
      type: allowed.back ? 'back_rank' : 'allowed_mate', theme: allowed.back ? 'backRankMate' : mateTheme(allowed.length),
      reason: `${san} allowed ${allowed.back ? 'a back-rank mate' : 'mate'}: ${reply.numbered()}.`,
    };
  }

  // Tactics, only with the material they win checked on the board (the facts of gaps/facts.js).
  const wins = betterFacts.find((f) => f.kind === 'wins_material');
  if (differs && wins) {
    const kind = TACTICS.find((k) => betterFacts.some((f) => f.kind === k && (k !== 'pin' || pinPays(f, better, mover))));
    if (kind) {
      return { type: `missed_${kind}`, theme: TYPES[`missed_${kind}`].theme, reason: `${san} missed ${aOf(kind)}: ${better.numbered()} wins ${plural(wins.data.gain, 'pawn')} of material.` };
    }
  }
  const lost = played.find((f) => f.kind === 'loses_material');
  if (lost) {
    const kind = TACTICS.find((k) => played.some((f) => f.kind === k && (k !== 'pin' || pinPays(f, reply, !mover))));
    if (kind) {
      const by = played.find((f) => f.kind === kind).data.by;
      return { type: `allowed_${kind}`, theme: TYPES[`allowed_${kind}`].theme, reason: `${san} allowed ${aOf(kind)}: ${by} (${reply.numbered()}) wins ${plural(lost.data.loss, 'pawn')} of material.` };
    }
  }

  // A piece left hanging (the checked reason of gaps/themes.js).
  const hang = tagMove(record).find((t) => t.theme === 'hanging_piece');
  if (hang) return { type: 'hanging_piece', theme: 'hangingPiece', reason: hang.reason };

  // Endings, from the material on the board and the expected scores.
  if (isEnding(board) && record.expected_before >= WON && record.expected_after <= STILL_WINNING) {
    return {
      type: 'missed_ending_win', theme: endgameTheme(board),
      reason: `${san} was played in an ending with few pieces left and took the expected score from ${fixed2(record.expected_before)} to ${fixed2(record.expected_after)}.`,
    };
  }
  if (!isEnding(board) && reply.moves.length && isEnding(reply.boards[1]) && record.expected_before >= WAS_FINE && record.expected_after <= LOST
    && board.isCapture(move) && after.isCapture(reply.moves[0])) {
    return {
      type: 'lost_ending', theme: endgameTheme(reply.boards[1]),
      reason: `${san} and the reply ${reply.sans[0]} trade into an ending with few pieces left, and the expected score fell from ${fixed2(record.expected_before)} to ${fixed2(record.expected_after)}.`,
    };
  }

  if (record.move_number <= OPENING_MOVES) {
    return { type: 'opening', theme: null, reason: `${san} on move ${record.move_number} cost ${Math.round(record.drop * 100)} points of the expected score.` };
  }
  return { type: 'other', theme: null, reason: `${san} cost ${Math.round(record.drop * 100)} points of the expected score; no pattern was proven.` };
}

/** The points a move cost: the drop in expected score, times 100, rounded. */
export const pointsOf = (record) => Math.round(record.drop * 100);

/**
 * Group flagged positions ({game, record, gap, previous}) by type:
 * [{type, count, points, positions, typical, theme}], the type that cost most points first ("other" always last).
 * ``typical`` is the position whose cost is nearest the type's median (the earlier on a tie), so the thumbnail shows an
 * ordinary case, not the worst. ``theme`` is the puzzle theme most of the type's positions agree on.
 */
export function groupMistakes(positions) {
  const groups = new Map();
  for (const p of positions) {
    const mistake = classifyMistake(p.record);
    if (!groups.has(mistake.type)) groups.set(mistake.type, []);
    groups.get(mistake.type).push({ ...p, mistake });
  }
  const rows = [...groups].map(([type, list]) => {
    const costs = list.map((p) => p.record.drop).sort((a, b) => a - b);
    const median = costs[Math.floor((costs.length - 1) / 2)];
    const typical = [...list].sort((a, b) => Math.abs(a.record.drop - median) - Math.abs(b.record.drop - median) || a.record.ply - b.record.ply)[0];
    const themes = new Map();
    for (const p of list) if (p.mistake.theme) themes.set(p.mistake.theme, (themes.get(p.mistake.theme) || 0) + 1);
    const theme = [...themes].sort((a, b) => b[1] - a[1])[0]?.[0] ?? TYPES[type].theme;
    return { type, count: list.length, points: list.reduce((s, p) => s + pointsOf(p.record), 0), positions: list, typical, theme };
  });
  return rows.sort((a, b) => (a.type === 'other') - (b.type === 'other') || b.points - a.points || b.count - a.count
    || TYPE_IDS.indexOf(a.type) - TYPE_IDS.indexOf(b.type));
}

/**
 * The opening to repair (``openings.html?repair=<id>``): the family the player's opening mistakes most often come
 * from, as "<colour>-<family slug>" (the ids of js/openings/repertoire.js). ``namer`` is {lookup(sans) -> {name}|null};
 * ``games`` are the stored games ({index, color, pgn}); ``slug`` and ``familyOf`` are those of js/openings/names.js.
 * Null when no game of a mistake is known or named.
 */
export function openingRepairId(positions, games, namer, { slug, familyOf }, plies = 24) {
  const byIndex = new Map(games.map((g) => [g.index, g]));
  const counts = new Map();
  for (const p of positions) {
    const g = byIndex.get(p.game.index);
    if (!g) continue;
    let sans;
    try { sans = parsePgn(g.pgn).moves.slice(0, plies).map((n) => n.san); } catch { continue; }
    const hit = namer.lookup(sans);
    if (!hit) continue;
    const id = `${g.color}-${slug(familyOf(hit.name))}`;
    counts.set(id, (counts.get(id) || 0) + 1);
  }
  return [...counts].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0]?.[0] ?? null;
}

/**
 * The actions of a card, each fitting the type: your positions (always; replay.html reads ``gap`` today and
 * ``type`` once it supports it), themed puzzles, opening repair, endgames. ``repair`` is an opening id or null.
 */
export function actionsFor(row, { repair = null } = {}) {
  const t = TYPES[row.type];
  const gap = encodeURIComponent(row.typical.gap.label);
  const out = [{ id: 'positions', label: 'Your positions', href: row.type === 'other' ? 'replay.html' : `replay.html?type=${row.type}&gap=${gap}` }];
  if (row.theme) out.push({ id: 'puzzles', label: 'Themed puzzles', href: row.theme === THEMES_TAB ? `puzzles.html?${THEMES_TAB}` : `puzzles.html?theme=${encodeURIComponent(row.theme)}` });
  if (t.repair) out.push({ id: 'repair', label: 'Opening repair', href: repair ? `openings.html?repair=${encodeURIComponent(repair)}` : 'openings.html' });
  if (t.endgames) out.push({ id: 'endgames', label: 'Endgames', href: 'endgames.html' });
  return out;
}
