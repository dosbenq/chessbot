// Words for the training plan (#216, story CB-19).
//
// Wording rules, as in the gap report (site/js/report/copy.js):
//   * never promise a rating: practice is never "worth" points, and nothing here
//     says "fix this and you will reach" anything;
//   * plain counts, "in N of 100 games", never a forecast;
//   * the three exercise types keep the names the practice pages use.

import { OPENING_SET, PHASES as WHEN } from '../report/names.js';

/** The opening step: it says when the moves were played, never why they were wrong. */
export const OPENING = { short: WHEN.opening.costly, name: `Costly moves ${WHEN.opening.where}, whatever their cause` };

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
  // Only in the opening step (build.js, openingStep).
  repair: {
    level: 0,
    name: 'Repair an opening',
    short: 'Repair',
    page: 'openings.html',
    minutes: 10,
    how: 'Go through the opening where your games went wrong most often, and practise the better moves.',
  },
};

export const GOALS = {
  win: { label: 'Win it', verb: 'turn it into a win' },
  keep: { label: 'Keep the balance', verb: 'keep the balance' },
  draw: { label: 'Hold the draw', verb: 'hold the draw' },
};

/** What the puzzles are about, per gap type (the gap's own name stays the report's). */
export const FOCUS = {
  hung_piece: 'Look at every capture on the board before you move, theirs and yours.',
  missed_tactic: 'Look for checks, captures and double attacks first, for both sides.',
  king_safety: 'Ask what a move does to the squares around your king.',
  threw_away_win: 'When you are winning, look for the simple, quiet move.',
  bad_trade: 'Count an exchange to its last capture before you start it.',
  missed_defence: 'Ask what the other side threatens before you go on.',
  piece_activity: 'Look at the squares each piece can still go to.',
  pawn_play: 'Look at the pawns first: which can run, and which are weak.',
  time_trouble: 'Choose a plan quickly and keep it simple.',
  [OPENING_SET]: 'Develop, castle, and do not move a piece twice without a reason.',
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

/** The three courses as the path names them. Which one a lost game counts towards: lossesByPhase in path.js. */
export const PHASES = {
  openings: { title: 'Openings', short: 'Openings' },
  middlegame: { title: 'Middlegame', short: 'Middlegame' },
  endgames: { title: 'Endgames', short: 'Endgames' },
};

/** What to do about each gap, as the step's title. Imperative, about the board, never about a game. */
export const ACTIONS = {
  hung_piece: 'See every capture, theirs and yours',
  missed_tactic: 'Spot the forks, pins and short mates',
  king_safety: 'Keep your king safe',
  threw_away_win: 'Convert the positions you are winning',
  bad_trade: 'Count every trade before you start it',
  missed_defence: 'Answer the threats first',
  piece_activity: 'Give every piece a good square',
  pawn_play: 'Look after your pawns',
  time_trouble: 'Choose quickly when the clock is low',
  [OPENING_SET]: 'Repair your openings',
};

/** An exercise's lesson when its move has no fact to name it by (names.js). */
export const LESSONS = {
  hung_piece: 'Keep your pieces safe',
  missed_tactic: 'Find the tactic',
  king_safety: 'Keep your king safe',
  threw_away_win: 'Hold on to your win',
  bad_trade: 'Get the trade right',
  missed_defence: 'Deal with the threat',
  piece_activity: 'Find a better square',
  pawn_play: 'Get the pawns right',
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
  repair: 'Open the repair',
  openings: 'Open the line',
  middlegame: 'Open the lesson',
  endgames: 'Open the lesson',
  progress: 'Open',
};
