// The opponent's levels on the play page (#300). Pure: no DOM, no engine, so node can test it.
//
// The bot is Stockfish. A level is a name, a rough strength, Stockfish's own strength options
// and a node limit per move. Never a time limit: the same position and level give the same
// limits on any machine (Stockfish's weaker levels also choose among near-best moves at random,
// as its Skill Level is meant to).
//
// Strengths are NOT shown as numbers: the ladder was measured only against itself (self-play, each
// level against the one below, see the pull request for #300), which proves the order and nothing
// about chess.com, Lichess or FIDE ratings. The page calls the levels "approximate". `rough` is a
// guess used only to turn a link's `rating=` into the nearest level; it is never displayed.

/** Every limited level uses Stockfish's Skill Level (UCI_Elo turns into a Skill Level of about 1 at
 *  1500 and is weaker than Skill 6, so it cannot be mixed with Skill Level in one ladder), and
 *  Skill Level and nodes rise together. `nodes` is the search limit for one move. `pause` is a
 *  display-only delay in ms before a reply shows, so a very fast level does not look instant; it is
 *  never sent to the engine. */
export const LEVELS = [
  { id: 'beginner', name: 'Beginner', rough: 600, skill: 0, nodes: 10, pause: 400 },
  { id: 'casual', name: 'Casual', rough: 900, skill: 3, nodes: 30, pause: 250 },
  { id: 'improver', name: 'Improver', rough: 1200, skill: 7, nodes: 200 },
  { id: 'club', name: 'Club', rough: 1500, skill: 10, nodes: 700 },
  { id: 'strong-club', name: 'Strong club', rough: 1800, skill: 13, nodes: 1500 },
  { id: 'expert', name: 'Expert', rough: 2100, skill: 17, nodes: 5000 },
  { id: 'master', name: 'Master', rough: 2500, skill: 20, nodes: 20000 },
  { id: 'maximum', name: 'Full strength', rough: 2900, nodes: 100000, full: true },
];

export const DEFAULT_LEVEL = 'club';
/** Stockfish's own range for UCI_Elo. */
export const ELO_MIN = 1320;
export const ELO_MAX = 3190;
const SKILL_MAX = 20;

export const levelById = (id) => LEVELS.find((l) => l.id === id) || null;

/** The level whose rough strength is nearest to a rating (a link may carry the player's rating). */
export function levelForRating(rating) {
  if (!Number.isFinite(rating) || rating <= 0) return null;
  return LEVELS.reduce((best, l) => (Math.abs(l.rough - rating) < Math.abs(best.rough - rating) ? l : best));
}

/** Which level to start on: the link's `level` (an id or 1 to 8), else its `rating`, else the one
 *  the player picked last time, else the default. Always returns a level. */
export function resolveLevel({ level, rating, stored } = {}) {
  const fromText = (t) => {
    if (t == null) return null;
    const s = String(t).trim().toLowerCase();
    if (/^\d+$/.test(s)) return LEVELS[Number(s) - 1] || null;
    return levelById(s);
  };
  return fromText(level) || levelForRating(rating) || fromText(stored) || levelById(DEFAULT_LEVEL);
}

/** The Stockfish options that make a level, as [name, value] pairs. Every pair is always set, so a
 *  change of level leaves nothing behind from the one before. */
export function levelOptions(level) {
  if (level.full) return [['UCI_LimitStrength', false], ['Skill Level', SKILL_MAX]];
  if (level.elo != null) {
    if (!(level.elo >= ELO_MIN && level.elo <= ELO_MAX)) throw new RangeError(`UCI_Elo must be ${ELO_MIN} to ${ELO_MAX}`);
    return [['Skill Level', SKILL_MAX], ['UCI_LimitStrength', true], ['UCI_Elo', level.elo]];
  }
  return [['UCI_LimitStrength', false], ['Skill Level', level.skill]];
}

/** Full strength, for scoring positions: the opponent's level never touches the page's own scores. */
export const FULL_STRENGTH = levelOptions(LEVELS.at(-1));

/** [name, value] pairs -> UCI `setoption` commands. */
export function optionCommands(options) {
  return options.map(([name, value]) => `setoption name ${name} value ${value}`);
}

/** One line for the picker: the level's number and name, "4. Club". No rating is claimed. */
export function levelLabel(level) {
  return `${LEVELS.indexOf(level) + 1}. ${level.name}`;
}
