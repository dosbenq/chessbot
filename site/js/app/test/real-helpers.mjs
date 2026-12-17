// Shared by the browser test and the screenshot script for the real path (CB-26, #229):
// intercept the two sites' public APIs with fixture games, so the page runs its real
// importers and the real engine without touching the network.

import { readFileSync } from 'node:fs';

export const FIXTURE_PGN = readFileSync(new URL('./fixtures/games.pgn', import.meta.url), 'utf8');
export const FIXTURE_GAMES = FIXTURE_PGN.trim().split(/\n\n(?=\[Event )/);
export const FIXTURE_USER = 'kestrel_fan';

const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };

/**
 * Stub api.chess.com and lichess.org on a browser context.
 * options: games (PGN strings, newest first), user (the one known name), delayMs, status (force a status for the data requests),
 * log (array that receives the requested URLs).
 */
export async function stubNetwork(context, { games = FIXTURE_GAMES, user = FIXTURE_USER, delayMs = 0, status = null, log = [] } = {}) {
  const months = [0, 1, 2].map((k) => games.slice(k * 4, k * 4 + 4));
  const wait = () => (delayMs ? new Promise((r) => setTimeout(r, delayMs)) : null);
  await context.route(/^https:\/\/(api\.chess\.com|lichess\.org)\//, async (route) => {
    const req = route.request();
    const url = req.url();
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
    log.push(url);
    await wait();
    if (status) return route.fulfill({ status, headers: { ...CORS, 'retry-after': '1' }, body: '' });
    const json = (body) => route.fulfill({ status: 200, headers: { ...CORS, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    let m = /api\.chess\.com\/pub\/player\/([^/]+)\/games\/archives$/.exec(url);
    if (m) {
      if (m[1] !== user) return route.fulfill({ status: 404, headers: CORS, body: '{}' });
      return json({ archives: [2, 1, 0].map((k) => `https://api.chess.com/pub/player/${user}/games/2026/${String(12 - k).padStart(2, '0')}`) });
    }
    m = /api\.chess\.com\/pub\/player\/[^/]+\/games\/2026\/(\d\d)$/.exec(url);
    if (m) {
      const k = 12 - Number(m[1]);
      // chess.com lists a month's games oldest first
      return json({ games: [...(months[k] || [])].reverse().map((pgn, i) => ({ pgn, url: `https://www.chess.com/game/live/${k}${i}`, rules: 'chess' })) });
    }
    m = /lichess\.org\/api\/games\/user\/([^/?]+)/.exec(url);
    if (m) {
      if (m[1] !== user) return route.fulfill({ status: 404, headers: CORS, body: 'Not found' });
      return route.fulfill({ status: 200, headers: { ...CORS, 'content-type': 'application/x-chess-pgn' }, body: `${games.join('\n\n\n')}\n\n\n` });
    }
    return route.fulfill({ status: 404, headers: CORS, body: '' });
  });
  return log;
}
