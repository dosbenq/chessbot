// The import adapter: the one seam between the site shell and whatever fetches
// and analyses a player's games (#191 stage 1, story CB-8).
//
// The shell only ever talks to an object with this shape. For now the only
// implementation is the mock in mock-adapter.js; the real one (chess.com and
// Lichess importers plus the engine in a worker) comes in a later story and
// must keep this contract.
//
//   const adapter = createAdapter(options);
//   const summary = await adapter.run({ site, username, limit, signal }, onEvent);
//
// run() resolves with a Summary when everything is analysed, and rejects with
// an AdapterError otherwise. It must stop promptly when ``signal`` aborts and
// then reject with code 'aborted'; the shell does not wait for that, it shows
// the cancelled state at once.
//
// Events, delivered in this order through onEvent(event):
//   {type: 'checking'}                          looking the user up
//   {type: 'found', profile}                    the user exists
//       profile: {username, site, archives}     archives: months with games (chess.com)
//                                               or null when unknown (Lichess streams)
//   {type: 'fetch', done, total, games}         downloading: ``done`` of ``total`` archive
//                                               requests finished (fractions allowed),
//                                               ``games`` found so far
//   {type: 'fetched', games}                    download finished: the number of games to
//                                               analyse (at most ``limit``)
//   {type: 'analyse', done, total, game}        analysing: ``done`` games of ``total``,
//                                               fractional while a game is under way;
//                                               game: {index, white, black, ply, plies,
//                                               moves} for the game in progress, where
//                                               moves is its moves in SAN so far
//   {type: 'finding', finding}                  a gap was found (any time during analysis)
//       finding: {type, label, game, ply, san}
//   ...then run() resolves.
//
// Before a run, the shell asks for the speed of this device so each analysis depth
// can show a time estimate:
//   const {msPerGame} = await adapter.calibrate({signal});
// It times a small fixed-node search on the visitor's own device and scales it to
// one whole game. It rejects with an AdapterError (code 'unavailable' when it
// cannot measure, 'aborted' on abort); the shell then shows no estimates. The
// shell reads at most ``limit`` games, set by the depth the visitor chose.
//
// An adapter may also offer now(): its own clock in ms, which the shell uses to
// measure the rate of work for the time estimate (the mock runs on simulated
// time). Without it the shell uses performance.now().
//
// ``done`` values never go backwards. Counts are honest: nothing is invented to
// make progress look faster than it is.

/** Gap types, as the classifier (#179 stage 4) names them, with the words we show. */
export const GAP_TYPES = {
  hung_piece: { label: 'Hung pieces', blurb: 'A piece left where it could be taken for free, or a free capture missed.' },
  missed_tactic: { label: 'Missed tactics', blurb: 'A fork, pin or short mate that was there and went unplayed.' },
  king_safety: { label: 'King safety', blurb: 'Moves that opened your king to an attack.' },
  threw_win: { label: 'Wins let slip', blurb: 'A winning position that turned into a draw or a loss.' },
  opening: { label: 'Opening trouble', blurb: 'Points lost in the first moves, before the game got going.' },
  other: { label: 'Other mistakes', blurb: 'Costly moves that fit none of the habits above.' },
  time_trouble: { label: 'Time trouble', blurb: 'Good positions spoiled while the clock ran down.' },
};

// The classifier (site/js/gaps/classify.js) names two of these differently; same words.
GAP_TYPES.threw_away_win = GAP_TYPES.threw_win;
GAP_TYPES.opening_trouble = GAP_TYPES.opening;

export class AdapterError extends Error {
  /**
   * @param {'unknown-user'|'no-games'|'network'|'aborted'} code
   * @param {string} message
   * @param {object} [detail]  e.g. {gamesAnalysed} for partial work
   */
  constructor(code, message, detail = {}) {
    super(message);
    this.name = 'AdapterError';
    this.code = code;
    this.detail = detail;
  }
}

/** True when the URL asks for the made-up data of the mock (design review, screenshots, tests). */
export function wantsMock(search = typeof location === 'undefined' ? '' : location.search) {
  const q = new URLSearchParams(search);
  return ['dev', 'state', 'mock', 'speed', 'device'].some((k) => q.has(k));
}

/**
 * Pick the adapter: the real one (chess.com, Lichess or a PGN, analysed by the
 * engine in this browser) unless ``options.mock`` is set or the URL asks for
 * the mock. ``options`` are passed through to the chosen adapter.
 */
export async function createAdapter(options = {}) {
  if (options.mock ?? wantsMock()) {
    const { MockAdapter } = await import('./mock-adapter.js');
    return new MockAdapter(options);
  }
  const { RealAdapter } = await import('./real-adapter.js');
  return new RealAdapter(options);
}
