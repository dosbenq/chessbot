// Fetching a player's recent games in the browser: chess.com, Lichess, and a
// PGN file or pasted text (CB-26, #229).
//
// Each importer takes {username, limit, timeClass, signal, emit, fetch, sleep} and
// resolves with a list of PGN strings, newest first, at most ``limit``. ``timeClass``
// is 'all' (the default), 'bullet', 'blitz' or 'rapid'. ``fetch`` and
// ``sleep`` are injectable so tests can stub the network and the waits. Nothing
// here is sent anywhere except the one request to the site the visitor chose.
//
// Errors are AdapterErrors: 'unknown-user' (404), 'no-games', 'network' (the
// request failed, or the site answered with an error) and 'rate-limit' (HTTP
// 429 twice in a row), and 'aborted' when ``signal`` aborts.

import { AdapterError } from './adapter.js';

const aborted = () => new AdapterError('aborted', 'Stopped.');

/** Wait ``ms``, or reject at once when ``signal`` aborts. */
export function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(aborted());
    const id = setTimeout(() => { signal?.removeEventListener('abort', stop); resolve(); }, ms);
    function stop() { clearTimeout(id); reject(aborted()); }
    signal?.addEventListener('abort', stop, { once: true });
  });
}

const SITE_NAMES = { chesscom: 'chess.com', lichess: 'Lichess' };

/** Seconds to wait after a 429: the site's Retry-After when it is sensible, else a calm default. */
function retryDelay(res) {
  const h = Number(res.headers?.get?.('retry-after'));
  return (Number.isFinite(h) && h > 0 ? Math.min(h, 30) : 5) * 1000;
}

/**
 * One GET. A 429 waits and tries once more; a second one gives up. Returns the
 * Response (any status except 429, which is dealt with here).
 */
async function get(url, { fetch, sleep: wait, signal, site, headers, onWait }) {
  const name = SITE_NAMES[site];
  for (let attempt = 0; ; attempt += 1) {
    let res;
    try {
      res = await fetch(url, { signal, headers });
    } catch (err) {
      if (signal?.aborted || err?.name === 'AbortError') throw aborted();
      throw new AdapterError('network', `We couldn\u2019t reach ${name}. If your browser or network blocks it, upload a PGN file instead.`);
    }
    if (res.status !== 429) return res;
    if (attempt === 0) {
      onWait?.();
      await wait(retryDelay(res), signal);
      continue;
    }
    throw new AdapterError('rate-limit', `${name} is asking us to slow down. Wait a minute and try again.`);
  }
}

function failed(res, site, username) {
  if (res.status === 404) return new AdapterError('unknown-user', `No ${SITE_NAMES[site]} player is called ${username}.`);
  return new AdapterError('network', `${SITE_NAMES[site]} answered with an error (HTTP ${res.status}).`);
}

// ------------------------------------------------------------------ PGN text

/**
 * Splits text holding many games into one string per game as it arrives, so a
 * long download can be used while it is still coming. A game ends where the next
 * one's first tag line begins; the last one ends with the stream.
 */
export class PgnSplitter {
  constructor() { this.tail = ''; this.lines = []; this.inMoves = false; }

  /** Add text; returns the games completed by it. */
  push(chunk) {
    const done = [];
    const parts = (this.tail + chunk).split(/\r?\n/);
    this.tail = parts.pop();
    for (const line of parts) this._line(line, done);
    return done;
  }

  /** The stream ended: returns the last game, if any. */
  end() {
    const done = [];
    if (this.tail !== '') this._line(this.tail, done);
    this.tail = '';
    this._flush(done);
    return done;
  }

  _line(line, done) {
    const t = line.trim();
    if (t.startsWith('[') && this.inMoves) this._flush(done);
    if (t !== '' && !t.startsWith('[')) this.inMoves = true;
    this.lines.push(line);
  }

  _flush(done) {
    const text = this.lines.join('\n').trim();
    this.lines = [];
    this.inMoves = false;
    if (/\[\s*\w+\s+"/.test(text) || /\d\./.test(text)) done.push(text);
  }
}

/** Split a whole PGN text into games. */
export function splitPgn(text) {
  const s = new PgnSplitter();
  return [...s.push(String(text ?? '').replace(/^\uFEFF/, '')), ...s.end()];
}

const tagOf = (pgn, tag) => new RegExp(`^\\[${tag}\\s+"([^"]*)"\\]`, 'm').exec(pgn)?.[1] ?? '';

// ------------------------------------------------------------------ time controls

/** The choices before an import. 'all' also covers the slower games (chess.com daily, Lichess classical). */
export const TIME_CHOICES = ['all', 'bullet', 'blitz', 'rapid'];

/**
 * With a time control chosen, the most monthly archives read for chess.com (the months with games,
 * newest first): a rarely played control must not walk through years of history.
 */
export const FILTER_MONTHS = 24;

/**
 * The time control of a game from its PGN tags, by the rule of the site it was played on, or null
 * when the tags do not say. ``site`` is 'chesscom' or 'lichess'; anything else reads the Site tag.
 * Both sites estimate a game as base + 40 x increment seconds.
 *   chess.com: under 180 bullet, under 600 blitz, else rapid; "1/86400" (moves per seconds) is daily.
 *   Lichess:   up to 29 ultraBullet, to 179 bullet, to 479 blitz, to 1499 rapid, else classical;
 *              "-" (no clock) is correspondence, which we call daily.
 */
export function timeClassOf(headers, site) {
  let from = site;
  if (from !== 'chesscom' && from !== 'lichess') {
    const tag = String(headers?.Site || '');
    from = /lichess\.org/i.test(tag) ? 'lichess' : /chess\.com/i.test(tag) ? 'chesscom' : null;
  }
  const control = String(headers?.TimeControl || '').trim();
  if (!from || !control) return null;
  if (from === 'chesscom' && /^1\/\d+$/.test(control)) return 'daily';
  if (from === 'lichess' && control === '-') return 'daily';
  const m = /^(\d+)(?:\+(\d+))?$/.exec(control);
  if (!m) return null;
  const seconds = Number(m[1]) + 40 * Number(m[2] || 0);
  if (from === 'chesscom') return seconds < 180 ? 'bullet' : seconds < 600 ? 'blitz' : 'rapid';
  if (seconds <= 29) return 'ultraBullet';
  return seconds <= 179 ? 'bullet' : seconds <= 479 ? 'blitz' : seconds <= 1499 ? 'rapid' : 'classical';
}

const filtered = (timeClass) => timeClass !== 'all' && TIME_CHOICES.includes(timeClass);

// ------------------------------------------------------------------ chess.com

/**
 * The public API: the list of monthly archives, then the months newest first,
 * one request at a time, until ``limit`` standard games are in hand. With a time
 * control, only games of that ``time_class`` count, and at most FILTER_MONTHS
 * months are read (``months``); the last 'fetch' event says ``capped`` when that stopped it. During
 * such a read a 'fetch' event before each request says which ``month`` of ``months`` it is.
 */
export async function importChessCom({ username, limit, timeClass = 'all', months: cap = FILTER_MONTHS, signal, emit, fetch, sleep: wait = sleep }) {
  const ctx = { fetch, sleep: wait, signal, site: 'chesscom' };
  const name = encodeURIComponent(username.toLowerCase());
  emit({ type: 'checking' });
  const res = await get(`https://api.chess.com/pub/player/${name}/games/archives`, ctx);
  if (!res.ok) throw failed(res, 'chesscom', username);
  let archives;
  try {
    archives = (await res.json()).archives;
  } catch { throw new AdapterError('network', 'chess.com sent something we could not read.'); }
  if (!Array.isArray(archives)) throw new AdapterError('network', 'chess.com sent something we could not read.');
  archives = [...archives].reverse(); // newest month first
  emit({ type: 'found', profile: { username, site: 'chesscom', archives: archives.length } });
  if (!archives.length) throw new AdapterError('no-games', `${username} has no finished games on chess.com yet.`);

  const games = [];
  const only = filtered(timeClass) ? timeClass : null;
  const months = only ? Math.min(archives.length, cap) : archives.length;
  let total = Math.min(months, Math.max(1, Math.ceil(limit / 25)));
  emit({ type: 'fetch', done: 0, total, games: 0 });
  for (let i = 0; i < months && games.length < limit; i += 1) {
    if (only) emit({ type: 'fetch', done: i, total, games: games.length, month: i + 1, months });
    const r = await get(archives[i], { ...ctx, onWait: () => emit({ type: 'fetch', done: i, total, games: games.length, waiting: true }) });
    if (!r.ok) throw failed(r, 'chesscom', username);
    let month;
    try { month = (await r.json()).games || []; } catch { throw new AdapterError('network', 'chess.com sent something we could not read.'); }
    const fresh = [];
    for (const g of [...month].reverse()) { // newest game first
      if (games.length + fresh.length >= limit) break;
      if (g?.pgn && (g.rules || 'chess') === 'chess' && (!only || g.time_class === only)) fresh.push(g.pgn);
    }
    games.push(...fresh);
    // The first guess at the number of requests; widened (never narrowed) while months hold fewer games.
    const last = games.length >= limit || i + 1 === months;
    total = last ? i + 1 : Math.max(total, i + 2);
    const capped = games.length < limit && i + 1 === months && months < archives.length;
    emit({ type: 'fetch', done: i + 1, total, games: games.length, fresh, ...(capped && { capped }) });
  }
  if (!games.length) {
    throw new AdapterError('no-games', !only ? `${username} has no finished games on chess.com yet.`
      : months < archives.length ? `We found no ${only} games in the last ${months} months ${username} played on chess.com. We did not look further back.`
        : `${username} has no finished ${only} games on chess.com.`);
  }
  return games;
}

// ------------------------------------------------------------------ Lichess

/**
 * One request: the newest ``limit`` games as a stream of PGN, used as it arrives. When the stream
 * breaks, the games that arrived whole are kept and a last 'fetch' event says ``interrupted``.
 */
export async function importLichess({ username, limit, timeClass = 'all', signal, emit, fetch, sleep: wait = sleep }) {
  const ctx = { fetch, sleep: wait, signal, site: 'lichess', headers: { Accept: 'application/x-chess-pgn' } };
  emit({ type: 'checking' });
  const url = `https://lichess.org/api/games/user/${encodeURIComponent(username)}?max=${limit}&pgnInJson=false&clocks=true&opening=false&perfType=${filtered(timeClass) ? timeClass : 'bullet,blitz,rapid,classical'}`;
  const res = await get(url, ctx);
  if (!res.ok) throw failed(res, 'lichess', username);
  emit({ type: 'found', profile: { username, site: 'lichess', archives: null } });
  emit({ type: 'fetch', done: 0, total: limit, games: 0 });
  const games = [];
  const splitter = new PgnSplitter();
  const take = (list) => {
    const fresh = list.slice(0, Math.max(0, limit - games.length));
    if (!fresh.length) return;
    games.push(...fresh);
    emit({ type: 'fetch', done: games.length, total: limit, games: games.length, fresh });
  };
  let cut = false;
  try {
    if (res.body?.getReader) {
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        take(splitter.push(decoder.decode(value, { stream: true })));
      }
      take(splitter.push(decoder.decode()));
    } else {
      take(splitter.push(await res.text()));
    }
  } catch (err) {
    if (signal?.aborted || err?.name === 'AbortError') throw aborted();
    cut = games.length < limit;
  }
  // After a break the last game may be half there: it counts only if its moves reach a result.
  take(splitter.end().filter((g) => !cut || /(?:1-0|0-1|1\/2-1\/2|\*)$/.test(g)));
  if (cut) {
    if (!games.length) throw new AdapterError('network', 'The connection to Lichess dropped while downloading your games.');
    emit({ type: 'fetch', done: games.length, total: limit, games: games.length, interrupted: true });
  }
  if (!games.length) {
    throw new AdapterError('no-games', filtered(timeClass) ? `${username} has no finished ${timeClass} games on Lichess.` : `${username} has no finished games on Lichess yet.`);
  }
  return games;
}

// ------------------------------------------------------------------ PGN file or paste

/** Games from text. ``limit`` newest by their Date tag (file order breaks ties and covers missing dates). */
export function importPgnText({ text, limit, emit }) {
  emit({ type: 'checking' });
  const all = splitPgn(text);
  emit({ type: 'found', profile: { username: '', site: 'pgn', archives: null } });
  if (!all.length) throw new AdapterError('no-games', 'We found no games in that text. A PGN has tag lines like [White "name"] followed by the moves.');
  const dated = all.map((pgn, i) => ({ pgn, i, date: tagOf(pgn, 'Date').replace(/\?/g, '0') }));
  dated.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : a.i - b.i));
  const games = dated.slice(0, limit).map((d) => d.pgn);
  emit({ type: 'fetch', done: 1, total: 1, games: games.length, fresh: games });
  return games;
}

/** The name that plays in most of the games: who "you" is when no username was given. */
export function mostCommonPlayer(games) {
  const count = new Map();
  for (const g of games) {
    for (const tag of ['White', 'Black']) {
      const n = tagOf(g, tag).trim();
      if (n && n !== '?') count.set(n, (count.get(n) || 0) + 1);
    }
  }
  let best = '';
  let top = 0;
  for (const [n, c] of count) if (c > top) { best = n; top = c; }
  return best;
}
