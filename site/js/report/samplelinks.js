// Replay links on the sample report and the sample plan (#366). No DOM, so Node can test it.
//
// Without stored results the replay page has its own few sample games (../replay/sample.js), and the sample report's positions
// are from others. A link for a gap that is in one of them opens it, as it always did. For the rest the replay page would
// have nothing to show, so the link opens that very position on the play page instead, whose "try" goal asks for the
// better move and lets you play on.

import { chooseFromQuery } from '../replay/session.js';
import { SAMPLE_GAMES } from '../replay/sample.js';
import { classifyMistake } from './mistakes.js';

/** Does the replay page open something for this link when nothing is stored? It chooses in the same way. */
export const opensSample = (href) => !!chooseFromQuery(SAMPLE_GAMES, href.includes('?') ? href.slice(href.indexOf('?')) : '', { classify: classifyMistake }).game;

/** The play page on one position, before the mistake. */
export const tryHref = (record) => `play.html?fen=${encodeURIComponent(record.fen)}&goal=try`;

/** ``href`` when it leads somewhere, else the play page on ``position``. */
export const sampleHref = (href, position) => (opensSample(href) ? href : tryHref(position.record));
