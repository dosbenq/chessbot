// Words for the gap report (#201 stage 1, story CB-9).
//
// One entry per gap type of the classifier (chessbot/gaps/classify.py). The
// wording rules from the spec hold everywhere on the page:
//   * compare as "players at 1600 do X; you do Y", in plain counts;
//   * never promise a rating ("fix this and you will reach 1600" is out);
//   * a figure measured on fewer than EARLY_GAMES games is an "early signal".
//
// ``short`` matches the labels the shell shows while games are analysed
// (site/js/app/adapter.js), so a gap keeps its name from one page to the next.

/** Fewer games than this behind a figure, and it is labelled "early signal". */
export const EARLY_GAMES = 30;

export const GAPS = {
  hung_piece: {
    short: 'Hung pieces',
    name: 'Pieces left where they can be taken',
    // "Players at 1600 ... in N of 100 games. You do in M."
    they: 'leave a piece to be taken, or miss a free one,',
    unit: 'games',
    means: 'A piece given away for nothing usually decides the game on its own, whatever else happened in it.',
  },
  missed_tactic: {
    short: 'Missed tactics',
    name: 'Forks, pins and short mates that went unseen',
    they: 'miss a tactic, or walk into one,',
    unit: 'games',
    means: 'In each of these positions one forcing move, a check, a capture or a double attack, won material or mated, either for you or against you.',
  },
  king_safety: {
    short: 'King safety',
    name: 'A king left open to attack',
    they: 'open their own king to an attack that costs them',
    unit: 'games',
    means: 'A pawn in front of the king moved, or the king stepped out, and the attack that followed came through that door.',
  },
  threw_away_win: {
    short: 'Wins let slip',
    name: 'Winning positions that slipped away',
    they: 'let a won position go',
    unit: 'wins',
    means: 'You were clearly winning, and one move gave most of it back without a lost piece or a tactic to explain it.',
  },
  opening_trouble: {
    short: 'Opening trouble',
    name: 'Ground lost in the first twelve moves',
    they: 'lose real ground in the first twelve moves',
    unit: 'games',
    means: 'Points lost before the game has really begun leave you defending for the rest of it.',
  },
  time_trouble: {
    short: 'Time trouble',
    name: 'Moves made with the clock nearly gone',
    they: 'spoil a position with under a tenth of their time left',
    unit: 'games',
    means: 'With seconds left the clock, not the position, makes the choice.',
  },
};

/**
 * How a figure is counted, by unit. ``theirs`` ends the band's half of the
 * sentence, ``yours`` says what the player's count was taken from, ``axis``
 * names the scale.
 */
export const UNITS = {
  games: {
    theirs: 'of 100 games',
    yours: (n, total) => `Showed up in ${n} of your ${total} games`,
    axis: 'games in 100',
  },
  wins: {
    theirs: 'of 100 games in which they were winning',
    yours: (n, total) => `Showed up in ${n} of the ${total} games in which you were winning`,
    axis: 'won positions in 100',
  },
};
