// The one set of gap names (GF-12, #366): every group, every cause and every phase, with the words the player reads.
//
// js/gaps/diagnose.js names one cause for a costly move and the group it belongs to (CAUSES). This file has the
// words for both, once: the start page, the report, "mistakes by type", the Middlegame page, the plan and the
// puzzles all read them from here, and causes.js applies them to the stored results. A page never names or
// sorts a mistake by rules of its own.
//
//   GROUPS   what a gap is: the report ranks these. ``short`` is the name everywhere.
//   TYPES    what happened on the board: the cards of "Your mistakes by type". ``name`` is the name everywhere.
//   PHASES   when it happened. Never a cause: a hung piece on move 7 is a hung piece.
//
// The words claim only what diagnose() proves. No DOM, and nothing is imported: the start page reads this too.

/** The puzzle page's own themes tab: the link when no single theme fits. */
export const THEMES_TAB = 'tab=themes';

/** The group of the moves nothing was proven about. It is counted and shown, never ranked and never a plan step. */
export const UNNAMED = 'other';

/** The groups that can be a gap, in the order that breaks ties. ``unit`` says what the games are counted out of (copy.js, UNITS). */
export const GROUPS = {
  hung_piece: {
    short: 'Loose pieces',
    name: 'Pieces left to be taken, yours or theirs',
    unit: 'games',
    headline: 'Pieces left to be taken, yours or theirs, cost you the most.',
    fix: 'Before each move, look at every capture: first theirs, then yours.',
    means: 'Something could be taken at a profit: a piece of yours that you left there, or one of theirs that you passed over.',
    blurb: 'A piece left where it could be taken, or a capture that wins something passed over.',
  },
  missed_tactic: {
    short: 'Missed tactics',
    name: 'Forks, pins and mates that went unseen',
    unit: 'games',
    headline: 'Tactics you did not see cost you the most.',
    fix: 'Before each move, look at every check, capture and double attack, yours and theirs.',
    means: 'One forcing line won material or gave mate: you did not play yours, or your move allowed theirs.',
    blurb: 'A fork, pin or mate that was there and went unplayed, or that your move allowed.',
  },
  king_safety: {
    short: 'King safety',
    name: 'A king left open to attack',
    unit: 'games',
    headline: 'An open king costs you the most.',
    fix: 'Before each move, count the checks the other side will have next.',
    means: 'The move allowed a mate, made a check on your king possible, or gave up castling.',
    blurb: 'Moves that allowed a mate, opened your king to a check or gave up castling.',
  },
  threw_away_win: {
    short: 'Wins let slip',
    name: 'Winning positions that slipped away',
    unit: 'wins',
    headline: 'Winning positions that slip away cost you the most.',
    fix: 'When you are clearly ahead, look for the simple, quiet move first.',
    means: 'A quiet or simple move kept the advantage, and the move played gave much of it back.',
    blurb: 'A winning position where a quiet or simple move was missed.',
  },
  bad_trade: {
    short: 'Trades and captures',
    name: 'Trades and captures that went wrong',
    unit: 'games',
    headline: 'Trades and captures that go wrong cost you the most.',
    fix: 'Before you capture, count what comes off the board on both sides, to the last piece.',
    means: 'An exchange lost material, a swap was not one the engine wants, the wrong piece took, or a good trade was left undone.',
    blurb: 'An exchange that lost material, or a good trade left undone.',
  },
  missed_defence: {
    short: 'Missed defences',
    name: 'Threats that were not answered',
    unit: 'games',
    headline: 'Threats you did not answer cost you the most.',
    fix: 'Ask what the last move threatens before you go on with your own plan.',
    means: 'A piece was under attack, or a strong reply was coming, and one move would have dealt with it.',
    blurb: 'A threat that one move would have dealt with.',
  },
  piece_activity: {
    short: 'Badly placed pieces',
    name: 'Pieces with nowhere good to go',
    unit: 'games',
    headline: 'Pieces with nowhere good to go cost you the most.',
    fix: 'Before you move a piece, count the safe squares it will have next.',
    means: 'A piece went to a square where it reaches little, or was left without a safe square and lost.',
    blurb: 'A piece on a passive square, or one left without a safe square.',
  },
  pawn_play: {
    short: 'Pawn mistakes',
    name: 'Pawns lost, weakened or not pushed',
    unit: 'games',
    headline: 'Pawn mistakes cost you the most.',
    fix: 'Pawns never move back: check what each one guards before you push it or leave it.',
    means: 'A pawn was lost, gave up a square it guarded, or a passed pawn was not pushed or not stopped.',
    blurb: 'A pawn lost, a square given up, or a passed pawn not pushed or not stopped.',
  },
  time_trouble: {
    short: 'Time trouble',
    name: 'Moves made with the clock nearly gone',
    unit: 'games',
    headline: 'Moves made with the clock nearly gone cost you the most.',
    fix: 'Spend less time on the early moves, so you still have some for the critical ones.',
    means: 'Less than a tenth of your time was left, and the board shows no other reason for the move.',
    blurb: 'Costly moves on a low clock, with no other reason on the board.',
  },
};

/** The words for the moves without a proven cause. */
export const NO_CAUSE = {
  short: 'No clear cause',
  name: 'Costly moves the board does not explain',
  blurb: 'Moves that cost a lot where the board does not show one clear reason.',
};

/** The group table with the unnamed one: for a name, not for a ranking. */
export const groupInfo = (id) => (id === UNNAMED ? NO_CAUSE : GROUPS[id] ?? null);

/**
 * The causes. ``theme`` is the Lichess puzzle theme that trains it (null: none does; a mate and an ending get theirs
 * from the position, see mistakes.js); ``endgames`` adds the endgame lessons.
 */
const CAUSE_WORDS = {
  hung_piece: ['Pieces left hanging', 'hangingPiece', 'A piece was left where it can be taken at a profit. Before you move, check what each of your pieces is defended by.'],
  missed_capture: ['Missed captures', 'hangingPiece', 'A capture won material and was not played. Look at every capture you have before you look at anything else.'],
  missed_mate: ['Missed mates', THEMES_TAB, 'A forcing line ended in checkmate and the move played did not start it. Before each move, look at every check.'],
  missed_fork: ['Missed forks', 'fork', 'One move attacks two things at once and the other side can only save one. The fork was on the board and was not played.'],
  missed_pin: ['Missed pins', 'pin', 'A piece cannot move without exposing something worth more behind it. The pin was there, and the move played did not use it.'],
  missed_skewer: ['Missed skewers', 'skewer', 'An attack on a valuable piece that has to move, so the piece behind it falls. The skewer was available and not played.'],
  missed_discovered: ['Missed discovered attacks', 'discoveredAttack', 'Moving one piece uncovers an attack from the piece behind it, so two things are hit at once. That move was there.'],
  missed_trap: ['Missed piece traps', 'trappedPiece', 'One of their pieces could be left without a safe square and won. Look for pieces that are short of squares.'],
  missed_combination: ['Missed combinations', THEMES_TAB, 'A line won material without one pattern that has a name. Follow checks and captures one move further.'],
  allowed_fork: ['Walked into forks', 'fork', 'The move let the other side attack two of your pieces with one move. Ask where their knights, queen and pawns could land.'],
  allowed_pin: ['Walked into pins', 'pin', 'The move left a piece lined up with something worth more behind it, and the other side pinned it and won material.'],
  allowed_skewer: ['Walked into skewers', 'skewer', 'The move put a valuable piece on a line where it must step aside and the piece behind it is lost.'],
  allowed_discovered: ['Walked into discovered attacks', 'discoveredAttack', 'The other side moved one piece and uncovered an attack from another, winning material. Watch the lines behind their moving pieces.'],
  allowed_combination: ['Walked into combinations', THEMES_TAB, 'The move allowed a line that wins material, without one pattern that has a name. Follow their checks and captures one move further.'],
  allowed_mate: ['Allowed mates', THEMES_TAB, 'The move let the other side force checkmate. Count their checks and the squares around your king before you commit.'],
  back_rank_mate: ['Back-rank mates', 'backRankMate', 'The king had no square to step to on its own back rank, and a rook or queen gave mate along it. Give the king a flight square early.'],
  exposed_king: ['Exposed king', 'exposedKing', 'A pawn in front of the king moved, or the king stepped out, and that made a check possible which was not there before.'],
  lost_castling: ['Castling given up', null, 'The king moved and lost the right to castle, while the better line castled or kept the right. Castle first, then start something.'],
  missed_defence: ['Attacked pieces not saved', 'defensiveMove', 'A piece was already under attack and the move did not save it, though one move would have. Ask what the last move threatens.'],
  missed_prevention: ['Replies not prevented', 'defensiveMove', 'A strong reply was already possible, and a quiet move would have stopped it. Look for the move they want to play next.'],
  bad_trade: ['Bad trades', null, 'The exchange cost material, or swapped pieces when the better move kept them on. Count it to the last capture before you start.'],
  unsound_sacrifice: ['Unsound sacrifices', null, 'A piece was given up for a pawn and the line does not win it back. Name what you get in return before you give something up.'],
  wrong_capture: ['Wrong piece took', null, 'The square was right and the piece was not: another piece should have taken. When two pieces can capture, compare both.'],
  missed_trade: ['Missed trades', null, 'The better move traded off a piece that then played the reply. Ask which of their pieces is about to do something.'],
  lost_ending: ['Trades into lost endings', THEMES_TAB, 'A trade left an ending with few pieces that the engine scores as lost. Check what the ending looks like before you simplify.', true],
  trapped_piece: ['Trapped pieces', 'trappedPiece', 'A piece was left without a safe square, was attacked and was lost. Keep a way back open for every piece you send forward.'],
  passive_piece: ['Passive pieces', null, 'The right piece went to the wrong square, where it reaches far fewer safe squares. Compare where it could go before you place it.'],
  lost_pawn: ['Pawns lost', null, 'The move let a pawn be won. Count attackers and defenders of your pawns as you do for pieces.'],
  pawn_weakness: ['Weak squares left behind', null, 'A pawn move gave up a square for good, and one of their pieces settled on it. Check what a pawn guards before you push it.'],
  allowed_promotion: ['Allowed promotions', 'advancedPawn', 'The move let a pawn become a new piece. Stop a passed pawn early, and count the moves it needs.'],
  missed_promotion: ['Missed promotions', 'promotion', 'The better line ended in a promotion and the move did not start it. Count the moves to the last rank first.'],
  missed_passed_pawn: ['Passed pawns not pushed', 'advancedPawn', 'The better move pushed a passed pawn close to promotion. When a pawn is past all of theirs, look at pushing it first.'],
  missed_quiet_win: ['Missed quiet wins', 'quietMove', 'A quiet move, with no capture and no check, kept or won a clear advantage. When nothing forcing works, ask which quiet move does.'],
  missed_ending_win: ['Missed ending wins', THEMES_TAB, 'A winning ending slipped away with one move. Endings are won by king activity, passed pawns and the right trades.', true],
  low_clock: ['Low on time', null, 'The move was played with less than a tenth of the time left, and the board shows no other reason. Keep some time for the critical moves.'],
  other: [NO_CAUSE.short, null, 'Moves that cost a lot where the board does not show one clear pattern, so none is claimed. Still worth finding the move on.'],
};

/** Causes whose id in links (``?type=``) is older than diagnose.js. The links stay as they were, so the saved ones still work. */
const LINK_IDS = { hung_piece: 'hanging_piece', back_rank_mate: 'back_rank' };
/** The id of a cause in a link and on a card. */
export const typeId = (cause) => LINK_IDS[cause] ?? cause;

/** The cards of "Your mistakes by type", by link id: {cause, name, theme, explain, endgames}. */
export const TYPES = Object.fromEntries(Object.entries(CAUSE_WORDS).map(([cause, [name, theme, explain, endgames = false]]) => [
  typeId(cause), { cause, name, theme, explain, endgames }]));

/** When a mistake happened (diagnose.js says which): the names, and the page that trains that part of the game. */
export const PHASES = {
  opening: { short: 'Opening', costly: 'Costly opening moves', where: 'up to move 12' },
  middlegame: { short: 'Middlegame', costly: 'Costly middlegame moves', where: 'after move 12' },
  ending: { short: 'Ending', costly: 'Costly moves in endings', where: 'with few pieces left' },
};

/**
 * "Opening trouble" was a gap of its own before #366. It is the opening phase now, whatever the cause, and keeps its old
 * id where a page still offers it as a set to practise: ``puzzles.html?gap=opening_trouble``.
 */
export const OPENING_SET = 'opening_trouble';

/** The themes of the Middlegame page before #366 that live on under a group. (The fourth, "Optimistic attacks", has no group.) */
export const OLD_THEMES = { hanging_piece: 'hung_piece', unsound_sacrifice: 'bad_trade' };
