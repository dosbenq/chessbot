// The opponent's levels on the play page (#300). Pure: no DOM, no engine, so node can test it.
//
// The bot is Stockfish. A level is a name, a rough strength, Stockfish's own strength options
// and a node limit per move. Never a time limit: the same position and level give the same
// limits on any machine (Stockfish's weaker levels also choose among near-best moves at random,
// as its Skill Level is meant to).
//
// The rough strengths are approximate and are NOT chess.com, Lichess or FIDE ratings: Stockfish
// calibrates UCI_Elo against its own test games, and the node limit makes a level a little weaker
// again. The page says so wherever it shows a number.

/** Level 1 to 3 use Skill Level (UCI_Elo cannot go below 1320); 4 to 7 use UCI_LimitStrength + UCI_Elo;
 *  the last is full strength. `nodes` is the search limit for one move. */
export const LEVELS = [
  { id: 'beginner', name: 'Beginner', rough: 600, skill: 0, nodes: 10 },
  { id: 'casual', name: 'Casual', rough: 900, skill: 3, nodes: 30 },
  { id: 'improver', name: 'Improver', rough: 1200, skill: 6, nodes: 100 },
  { id: 'club', name: 'Club', rough: 1500, elo: 1500, nodes: 3000 },
  { id: 'strong-club', name: 'Strong club', rough: 1800, elo: 1800, nodes: 8000 },
  { id: 'expert', name: 'Expert', rough: 2100, elo: 2100, nodes: 20000 },
  { id: 'master', name: 'Master', rough: 2500, elo: 2500, nodes: 50000 },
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

/** "about 1,500". */
export function roughLabel(level) {
  return `about ${level.rough.toLocaleString('en-US')}`;
}

/** One line for the picker: "Club, about 1,500". */
export function levelLabel(level) {
  return `${level.name}, ${roughLabel(level)}`;
}
