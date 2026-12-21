// Words for the training plan (#216, story CB-19).
//
// Wording rules, as in the gap report (site/js/report/copy.js):
//   * never promise a rating: practice is never "worth" points, and nothing here
//     says "fix this and you will reach" anything;
//   * plain counts, "in N of 100 games", never a forecast;
//   * the three exercise types keep the names the practice pages use.

import { GAPS, UNITS } from '../report/copy.js';

export const PLAN_DAYS = 14;

/** The three exercise types, easiest first. ``level`` orders them. */
export const KINDS = {
  replay: {
    level: 1,
    name: 'Replay and find the move',
    short: 'Replay',
    page: 'replay.html',
    minutes: 5,
    how: 'Step into one of your own games and find the move you missed. Nothing is timed.',
  },
  puzzles: {
    level: 2,
    name: 'Puzzles',
    short: 'Puzzles',
    page: 'puzzles.html',
    minutes: 8,
    how: 'A short set of positions built around this one gap, from other games.',
  },
  play: {
    level: 3,
    name: 'Play it out',
    short: 'Play',
    page: 'play.html',
    minutes: 10,
    how: 'Start from a position in your own game and play on against the engine.',
  },
};

export const GOALS = {
  win: { label: 'Win it', verb: 'turn it into a win' },
  keep: { label: 'Keep the balance', verb: 'keep the balance' },
  draw: { label: 'Hold the draw', verb: 'hold the draw' },
};

/** What the puzzles are about, per gap type (the gap's own name stays the report's). */
export const FOCUS = {
  hung_piece: 'Check what each piece can be taken by before you move.',
  missed_tactic: 'Look for checks, captures and double attacks first, for both sides.',
  king_safety: 'Ask what a move does to the squares around your king.',
  threw_away_win: 'When you are winning, trade down and take the safe move.',
  opening_trouble: 'Develop, castle, and do not move a piece twice without a reason.',
  time_trouble: 'Choose a plan quickly and keep it simple.',
};

export const RESCAN = {
  title: 'Re-scan when the path is done',
  lead: (when) => `${when}, import your games again. This is how you will see whether a gap got smaller.`,
  steps: [
    'We read your newest games and count the gaps the same way, with the same engine and the same rules.',
    'Each gap is shown next to the figure it had in this report, counted per 100 games (for a won-position gap, per 100 games in which you were winning).',
    'A lower figure is a smaller gap. A figure from fewer than 30 games is an early signal, not a result.',
  ],
  caution: 'Practice helps, but how many rating points it is worth cannot be known in advance, and games vary a lot from one fortnight to the next. We will tell you what changed, nothing more.',
};

/**
 * The three courses as the path names them. A lost game counts towards the
 * phase of its single biggest drop in expected score: the opening up to a
 * move number, the endgame at or below a number of pieces other than kings and
 * pawns, the middlegame otherwise.
 */
export const PHASES = {
  openings: { title: 'Openings', short: 'Openings', untilMove: 10 },
  middlegame: { title: 'Middlegame', short: 'Middlegame' },
  endgames: { title: 'Endgames', short: 'Endgames', maxPieces: 6 },
};

export const PHASE_NOTE = 'A lost game counts towards the phase of its biggest single drop in expected score: the opening up to move 10, the endgame with six or fewer pieces besides kings and pawns, the middlegame between.';

/** What to do about each gap, as the step's title. Imperative, about the board, never about a game. */
export const ACTIONS = {
  hung_piece: 'Stop leaving pieces undefended',
  missed_tactic: 'Spot the forks, pins and short mates',
  king_safety: 'Keep your king safe',
  threw_away_win: 'Convert the positions you are winning',
  opening_trouble: 'Get through the first twelve moves intact',
  time_trouble: 'Choose quickly when the clock is low',
};

/** An exercise's lesson when its move has no fact to name it by (names.js). */
export const LESSONS = {
  hung_piece: 'Keep your pieces safe',
  missed_tactic: 'Find the tactic',
  king_safety: 'Keep your king safe',
  threw_away_win: 'Hold on to your win',
  opening_trouble: 'Get through the opening',
  time_trouble: 'Choose well on low time',
  other: 'Find a better move',
};

/** The lesson of a "play it out" exercise, by its goal. */
export const GOAL_LESSONS = { win: 'Play for the win', keep: 'Hold the balance', draw: 'Hold the draw' };

/** The course steps' titles. */
export const COURSE_ACTIONS = {
  openings: 'Learn the openings that cost you points',
  middlegame: 'Work on what loses you middlegames',
  endgames: 'Practise the endgames',
  progress: 'Check your progress',
};

/** What the one button says, by the kind of exercise it opens. */
export const OPEN_LABEL = {
  replay: 'Find the move',
  puzzles: 'Start the puzzles',
  play: 'Play it out',
  openings: 'Open the line',
  middlegame: 'Open the lesson',
  endgames: 'Open the lesson',
  progress: 'Open',
};
