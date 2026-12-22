// The Themes tab of the puzzle page (#323): which themes there are, how they are named, and how the
// difficulty follows the player. Pure: no DOM, no storage, no fetch.
//
// The puzzles of a theme come from data/puzzles/theme-<id>.json, built by scripts/build_puzzles.py from the
// Lichess puzzle database (CC0); data/puzzles/themes.json is the index read first. Nothing here is used by the
// engine to choose a move.

/** The groups of the grid, in order. */
export const GROUPS = [
  { id: 'mate', name: 'Checkmates' },
  { id: 'tactic', name: 'Tactics' },
  { id: 'attack', name: 'Attacks and openings' },
  { id: 'pawn', name: 'Pawns' },
  { id: 'endgame', name: 'Endgames' },
];

// Lichess theme id, the name shown, one plain line about what happens on the board (no "in your game").
export const THEMES = [
  ['mateIn1', 'mate', 'Mate in 1', 'One move ends the game.'],
  ['mateIn2', 'mate', 'Mate in 2', 'A forcing move, then mate whatever the reply.'],
  ['mateIn3', 'mate', 'Mate in 3', 'Three moves to mate, every reply covered.'],
  ['mateIn4', 'mate', 'Mate in 4', 'A long forcing line that ends in mate.'],
  ['backRankMate', 'mate', 'Back-rank mate', 'The king is shut in by its own pawns and a rook or queen lands on the back rank.'],
  ['smotheredMate', 'mate', 'Smothered mate', 'A knight mates a king boxed in by its own pieces.'],
  ['anastasiaMate', 'mate', 'Anastasia\u2019s mate', 'A knight and a rook trap the king against the edge and its own pawn.'],
  ['arabianMate', 'mate', 'Arabian mate', 'A knight and a rook mate the king in the corner.'],
  ['hookMate', 'mate', 'Hook mate', 'A rook, a knight and a pawn work together to mate.'],
  ['bodenMate', 'mate', 'Boden\u2019s mate', 'Two bishops cross on the diagonals to mate a king that has castled long.'],
  ['doubleBishopMate', 'mate', 'Double bishop mate', 'Two bishops on neighbouring diagonals mate a king blocked by its own pieces.'],
  ['dovetailMate', 'mate', 'Dovetail mate', 'A queen mates next to the king, whose two free squares are taken by its own pieces.'],
  ['epauletteMate', 'mate', 'Epaulette mate', 'A king is mated between two of its own pieces.'],
  ['operaMate', 'mate', 'Opera mate', 'A rook mates on the back rank, guarded by a bishop.'],
  ['fork', 'tactic', 'Fork', 'One piece attacks two things at once.'],
  ['pin', 'tactic', 'Pin', 'A piece cannot move without exposing something worth more behind it.'],
  ['skewer', 'tactic', 'Skewer', 'The valuable piece in front must move and the one behind falls.'],
  ['discoveredAttack', 'tactic', 'Discovered attack', 'Moving one piece uncovers an attack by another.'],
  ['discoveredCheck', 'tactic', 'Discovered check', 'A piece moves away and uncovers a check from the piece behind it.'],
  ['doubleCheck', 'tactic', 'Double check', 'Two pieces give check at once, so only the king can move.'],
  ['xRayAttack', 'tactic', 'X-ray attack', 'A piece attacks, or defends, through an enemy piece.'],
  ['interference', 'tactic', 'Interference', 'A piece is placed between a defender and what it defends.'],
  ['deflection', 'tactic', 'Deflection', 'A defender is lured away from the job it is doing.'],
  ['attraction', 'tactic', 'Attraction', 'A piece is drawn to a square where it can be hit.'],
  ['clearance', 'tactic', 'Clearance', 'A piece moves off a square or line so another can use it.'],
  ['intermezzo', 'tactic', 'In-between move', 'A forcing move is slipped in before the expected reply.'],
  ['sacrifice', 'tactic', 'Sacrifice', 'Material is given up for something worth more.'],
  ['capturingDefender', 'tactic', 'Remove the defender', 'Take the piece that guards something, then take that.'],
  ['hangingPiece', 'tactic', 'Hanging piece', 'A piece is left without protection.'],
  ['trappedPiece', 'tactic', 'Trapped piece', 'A piece has no safe square to go to.'],
  ['exposedKing', 'tactic', 'Exposed king', 'A king with little cover in front of it.'],
  ['quietMove', 'tactic', 'Quiet move', 'The best move makes no capture and no check.'],
  ['zugzwang', 'tactic', 'Zugzwang', 'Any move the opponent makes makes things worse.'],
  ['defensiveMove', 'tactic', 'Defensive move', 'The one move that holds the position together.'],
  ['kingsideAttack', 'attack', 'Kingside attack', 'An attack on a king that castled short.'],
  ['queensideAttack', 'attack', 'Queenside attack', 'An attack on a king that castled long.'],
  ['attackingF2F7', 'attack', 'Attack on f2 or f7', 'The pawn only the king defends, hit early.'],
  ['opening', 'attack', 'Opening tactics', 'Tactics from the first moves of a game.'],
  ['promotion', 'pawn', 'Promotion', 'A pawn reaches the last rank and becomes a new piece.'],
  ['advancedPawn', 'pawn', 'Advanced pawn', 'A pawn close to promotion decides the position.'],
  ['underPromotion', 'pawn', 'Underpromotion', 'The pawn becomes a knight, a rook or a bishop, because a queen would not do.'],
  ['enPassant', 'pawn', 'En passant', 'The capture that is only there for one move.'],
  ['pawnEndgame', 'endgame', 'Pawn endgame', 'Only kings and pawns are left.'],
  ['rookEndgame', 'endgame', 'Rook endgame', 'Rooks and pawns are left.'],
  ['bishopEndgame', 'endgame', 'Bishop endgame', 'Bishops and pawns are left.'],
  ['knightEndgame', 'endgame', 'Knight endgame', 'Knights and pawns are left.'],
  ['queenEndgame', 'endgame', 'Queen endgame', 'Queens and pawns are left.'],
  ['queenRookEndgame', 'endgame', 'Queen and rook endgame', 'A queen and rooks, with pawns, are left.'],
].map(([id, group, name, blurb]) => ({ id, group, name, blurb }));

// The broad Lichess ids ``mate`` and ``endgame`` (the report links to them) open a group as one mixed queue.
const GROUP_PAGES = [
  { id: 'mate', group: 'mate', name: 'Checkmates', blurb: 'Mates in one, two and three, and the patterns behind them.' },
  { id: 'endgame', group: 'endgame', name: 'Endgames', blurb: 'Positions with few pieces left, where one precise move decides.' },
];
const BY_ID = new Map([...THEMES, ...GROUP_PAGES].map((t) => [t.id, t]));
/** The group a broad id (``mate``, ``endgame``) stands for, or null for a single theme. */
export const groupOf = (id) => GROUP_PAGES.find((g) => g.id === id)?.group || null;
export const themeInfo = (id) => BY_ID.get(id) || null;
export const isTheme = (id) => BY_ID.has(id);

/**
 * The grid: the groups in order, each with its themes and, from the index (``themes.json``'s ``themes`` list),
 * the number of puzzles and the thumbnail. A theme the index does not list has count 0.
 */
export function gridOf(index) {
  const known = new Map((index || []).map((e) => [e.id, e]));
  return GROUPS.map((g) => ({
    ...g,
    themes: THEMES.filter((t) => t.group === g.id).map((t) => {
      const e = known.get(t.id);
      return { ...t, count: e?.count || 0, thumb: e?.thumb || null, min: e?.min ?? null, max: e?.max ?? null };
    }),
  }));
}

// ----------------------------------------------------------------- level

/** Ratings offered when no rating is stored for the player: a name and the rating the puzzles start near. */
export const LEVELS = [
  { id: 'new', name: 'New to chess', rating: 800 },
  { id: 'casual', name: 'Casual', rating: 1100 },
  { id: 'club', name: 'Club player', rating: 1400 },
  { id: 'strong', name: 'Strong club', rating: 1700 },
  { id: 'expert', name: 'Expert', rating: 2000 },
  { id: 'master', name: 'Master', rating: 2300 },
];

export const levelByRating = (rating) => LEVELS.find((l) => l.rating === rating) || null;

// ----------------------------------------------------------------- adapting

export const THEME_STEP = 50;     // one clean solve moves the target up this far (a streak moves it further)
export const THEME_DOWN = 50;     // a miss moves it down this far; a second one in a row, twice as far
export const THEME_SPAN = 400;    // the target stays within this far above and below the starting rating
export const STREAK_BONUS = 3;    // from this many clean solves in a row the step doubles

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/**
 * After a puzzle: ``solved`` true for clean, false for a miss (a wrong move, a hint or a shown move).
 * ``b`` is a band state (band.js; ``climb`` is the offset of the target from the bottom of the band, here
 * allowed to go below it). A streak of clean solves makes the climb faster; one miss takes a step down at
 * once and a second miss in a row takes another. Returns a new state with ``run`` (clean solves in a row).
 */
export function adaptTheme(b, solved) {
  const run = solved ? (b.run || 0) + 1 : 0;
  if (solved) {
    const step = run >= STREAK_BONUS ? THEME_STEP * 2 : THEME_STEP;
    return { ...b, run, misses: 0, climb: clamp(b.climb + step, -THEME_SPAN, THEME_SPAN) };
  }
  const misses = b.misses + 1;
  return { ...b, run, misses, climb: clamp(b.climb - THEME_DOWN * (misses >= 2 ? 2 : 1), -THEME_SPAN, THEME_SPAN) };
}

export const clampClimb = (n) => clamp(Number(n) || 0, -THEME_SPAN, THEME_SPAN);
