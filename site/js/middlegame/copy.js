// The words of the middlegame page (#242, story CB-31). What each theme means is
// general; what is said about the player's own moves comes from the checks in
// site/js/gaps/themes.js, never from this file.

export const THEMES = {
  optimistic_attack: {
    name: 'Optimistic attacks',
    short: 'Attack that the defence simply meets',
    what: 'You push pieces or pawns toward the enemy king, but the defence holds and the attack wins nothing. The cost is time and position: the pieces you sent forward are now the ones that need help.',
    habit: 'Before an attack, count what the move wins if the defender simply answers it.',
  },
  hanging_piece: {
    name: 'Hanging pieces',
    short: 'A piece left attacked and not defended',
    what: 'After your move a piece is attacked and not adequately defended, and the reply takes it. It is often the move that took away the defender, not the piece that moved.',
    habit: 'After choosing a move, look at what it stops defending and at every piece the opponent can now capture.',
  },
  unsound_sacrifice: {
    name: 'Unsound sacrifices',
    short: 'Material given up with nothing back',
    what: 'You give up material on purpose, by capturing into a defended square or leaving a piece to be taken with a check or an attack, and the engine finds no compensation for it.',
    habit: 'Before a sacrifice, name what you get back: a mate, a forced win of material, or a clear lasting attack.',
  },
  king_safety: {
    name: 'King safety',
    short: 'A move that weakens your own king',
    what: 'The move loosens your own king: a shelter pawn moves, the king walks out, or a line opens toward it, and the reply goes straight for it.',
    habit: 'Before moving a pawn in front of your king, check which checks and captures next to it become possible.',
  },
};

export const SAMPLE_NOTE = 'Sample games: the players, ratings and dates are made up. Every sample game is shown as lost so the page has something to show; the positions and their checked reasons are real output of the analysis.';
