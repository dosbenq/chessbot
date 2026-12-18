// Site-wide constants for the shell (#191 stage 1, story CB-8).

/**
 * The product has no name yet (out of scope for this story). This one neutral
 * placeholder is used everywhere the name appears; change it here only.
 */
export const PRODUCT_NAME = 'Gapfinder';

/** Prefix for everything this site keeps in localStorage. */
export const STORAGE_PREFIX = 'gf-';

/**
 * The sites we import from. Username rules are what each site documents for
 * new accounts, as far as we know; they are only used to give a gentle hint
 * while typing, and the site itself has the last word (an unknown user is
 * reported by the import, not guessed here).
 *   chess.com: 3 to 25 characters, letters, digits, "_" and "-".
 *   Lichess:   2 to 30 characters, letters, digits, "_" and "-", starting and
 *              ending with a letter or digit (older accounts may be longer than
 *              today's 20-character limit at sign-up).
 */
export const SITES = {
  chesscom: {
    id: 'chesscom',
    label: 'chess.com',
    min: 3,
    max: 25,
    edgesAlnum: false,
  },
  lichess: {
    id: 'lichess',
    label: 'Lichess',
    min: 2,
    max: 30,
    edgesAlnum: true,
  },
};

/**
 * Not a site: games from a PGN file or pasted text, for when the browser cannot
 * reach the sites (or the player has games from somewhere else). The "username"
 * is the name as it appears in the games, and may be left empty.
 */
SITES.pgn = {
  id: 'pgn',
  label: 'PGN file',
  min: 0,
  max: 60,
  edgesAlnum: false,
  free: true,
};

export const DEFAULT_SITE = 'chesscom';

/** How many recent games one import reads when no depth is chosen (the depth presets are in depth.js). */
export const GAME_LIMIT = 100;

/** How a developer gets the engine the real analysis runs on: Stockfish, fetched into a git-ignored folder (#285). */
export const BUILD_COMMAND = 'sh scripts/fetch_stockfish.sh';
