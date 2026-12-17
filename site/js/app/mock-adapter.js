// A mock import adapter (#191 stage 1, story CB-8). It follows the contract in
// adapter.js and simulates reading and analysing a player's last 100 games with
// realistic timings, so every state of the shell can be built and tested before
// the real importers and the in-browser engine are wired in.
//
// Nothing here touches the network. Every game, opponent and finding is made
// up, deterministically, from a seed.
//
// Options
//   scenario  'ok' (default)   100 games, findings along the way
//             'unknown'        the user does not exist
//             'empty'          the user exists but has no games
//             'network'        the third download fails
//   speed     time multiplier (default 1: about 3 s to download, 90 s to analyse)
//   device    'ok' (default)   calibrate() answers after a moment
//             'slow'           the same, on a device three times slower
//             'fail'           calibrate() rejects (the estimates are then left out)
//   msPerGame how long one game takes on the made-up device (default 1000; the
//             analysis below really does take about this long a game at speed 1)
//   pause     {phase: 'calibrate'|'checking'|'fetch'|'analyse', at: number} stop advancing
//             there and wait (until aborted); ``at`` is requests done for
//             'fetch' and games done for 'analyse'. For screenshots and tests.
//   seed      changes the made-up games (default 7)

import { AdapterError, GAP_TYPES } from './adapter.js';

/** Common opening lines, used only so the mock has real-looking moves to show. */
const LINES = [
  'e4 e5 Nf3 Nc6 Bc4 Bc5 c3 Nf6 d4 exd4 cxd4 Bb4+ Bd2 Bxd2+ Nbxd2 d5',
  'e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3 a6 Be3 e5 Nb3 Be6 f3 Be7',
  'd4 d5 c4 e6 Nc3 Nf6 Bg5 Be7 e3 O-O Nf3 Nbd7 Rc1 c6 Bd3 dxc4',
  'd4 d5 Bf4 Nf6 e3 e6 Nf3 c5 c3 Nc6 Nbd2 Bd6 Bg3 O-O Bd3 b6',
  'e4 c6 d4 d5 Nc3 dxe4 Nxe4 Bf5 Ng3 Bg6 h4 h6 Nf3 Nd7 h5 Bh7',
  'e4 e6 d4 d5 Nc3 Nf6 e5 Nfd7 f4 c5 Nf3 Nc6 Be3 cxd4 Nxd4 Bc5',
  'e4 e5 Nf3 Nc6 Bb5 a6 Ba4 Nf6 O-O Be7 Re1 b5 Bb3 d6 c3 O-O',
  'd4 Nf6 c4 g6 Nc3 Bg7 e4 d6 Nf3 O-O Be2 e5 O-O Nc6 d5 Ne7',
].map((l) => l.split(' '));

/** How often each gap type turns up in the made-up games (weights). */
const GAP_WEIGHTS = [
  ['hung_piece', 9],
  ['missed_tactic', 7],
  ['opening', 4],
  ['time_trouble', 4],
  ['king_safety', 3],
  ['threw_win', 2],
];

/** Games per monthly archive, newest month first (enough for the deepest preset). */
const MONTHS = [18, 23, 9, 27, 14, 31, 20, 26, 19, 24, 17, 22];

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pickWeighted(rand, pairs) {
  const total = pairs.reduce((s, [, w]) => s + w, 0);
  let r = rand() * total;
  for (const [k, w] of pairs) {
    if ((r -= w) < 0) return k;
  }
  return pairs[pairs.length - 1][0];
}

export class MockAdapter {
  constructor({ scenario = 'ok', speed = 1, pause = null, seed = 7, device = 'ok', msPerGame = 1000 } = {}) {
    this.device = device;
    this.msPerGame = msPerGame;
    this.scenario = scenario;
    this.speed = Math.max(0.01, Number(speed) || 1);
    this.pause = pause;
    this.seed = seed;
    this.clock = 0;
  }

  /** The adapter's clock in ms: simulated time, so estimates stay true at any speed. */
  now() { return this.clock; }

  /** Wait ``ms`` of simulated time, or reject at once when ``signal`` aborts. */
  _sleep(ms, signal) {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(aborted());
      const done = () => { signal?.removeEventListener('abort', stop); this.clock += ms; resolve(); };
      // At high speeds many waits are shorter than a timer can be; bank them and
      // wait once the bank is worth a timer, so a fast run really is fast.
      this.debt = (this.debt || 0) + ms / this.speed;
      if (this.debt < 8) { this.clock += ms; resolve(); return; }
      const wait = this.debt;
      this.debt = 0;
      const id = setTimeout(done, wait);
      function stop() { clearTimeout(id); reject(aborted()); }
      signal?.addEventListener('abort', stop, { once: true });
    });
  }

  /** Stop here (until aborted) when the pause option names this point. */
  async _maybePause(phase, at, signal) {
    const p = this.pause;
    if (!p || p.phase !== phase) return;
    if (phase !== 'checking' && phase !== 'calibrate' && at < p.at) return;
    await new Promise((_, reject) => {
      if (signal?.aborted) return reject(aborted());
      signal?.addEventListener('abort', () => reject(aborted()), { once: true });
    });
  }

  /**
   * Time a small search on this (made-up) device and say how long one game takes.
   * The real adapter runs a fixed-node search in the engine worker and scales it;
   * the mock fakes the wait and the answer. Resolves {msPerGame}; rejects with
   * code 'unavailable' when it cannot measure (no engine, say) and 'aborted'.
   */
  async calibrate({ signal } = {}) {
    await this._maybePause('calibrate', 0, signal);
    await this._sleep(900, signal);
    if (this.device === 'fail') throw new AdapterError('unavailable', 'No engine to time.');
    return { msPerGame: this.device === 'slow' ? this.msPerGame * 3 : this.msPerGame };
  }

  async run({ site, username, limit = 100, signal }, onEvent) {
    const emit = (e) => { if (!signal?.aborted) onEvent(e); };
    const rand = mulberry32(this.seed);
    const started = this.clock;

    emit({ type: 'checking' });
    await this._maybePause('checking', 0, signal);
    await this._sleep(650 + rand() * 250, signal);
    if (this.scenario === 'unknown') {
      throw new AdapterError('unknown-user', `No ${site === 'lichess' ? 'Lichess' : 'chess.com'} player is called ${username}.`);
    }

    const months = this.scenario === 'empty' ? [] : MONTHS;
    emit({ type: 'found', profile: { username, site, archives: months.length } });
    if (!months.length) {
      await this._sleep(300, signal);
      throw new AdapterError('no-games', `${username} has no rated games yet.`);
    }

    // Download, newest month first, one request at a time, until ``limit`` games.
    const need = months.reduce((n, g, i) => (n.sum >= limit ? n : { sum: n.sum + g, count: i + 1 }), { sum: 0, count: 0 }).count;
    let games = 0;
    emit({ type: 'fetch', done: 0, total: need, games });
    for (let i = 0; i < need; i++) {
      await this._maybePause('fetch', i, signal);
      await this._sleep(380 + rand() * 520, signal);
      if (this.scenario === 'network' && i === 2) {
        throw new AdapterError('network', 'The connection dropped while downloading your games.', { gamesFound: games });
      }
      games = Math.min(limit, games + months[i]);
      emit({ type: 'fetch', done: i + 1, total: need, games });
    }
    emit({ type: 'fetched', games });

    // Made-up games and the gaps that will be "found" in them.
    const plan = [];
    for (let g = 0; g < games; g++) {
      const plies = 48 + Math.floor(rand() * 70);
      const youAreWhite = rand() < 0.5;
      const findings = [];
      // The second game always yields a finding, so the first one shows up early.
      const n = g === 1 ? 1 : rand() < 0.42 ? 1 + (rand() < 0.25 ? 1 : 0) : 0;
      for (let k = 0; k < n; k++) {
        const type = pickWeighted(rand, GAP_WEIGHTS);
        const early = type === 'opening';
        const late = type === 'time_trouble' || type === 'threw_win';
        const ply = early ? 6 + Math.floor(rand() * 12) : late ? Math.floor(plies * (0.7 + rand() * 0.28)) : 14 + Math.floor(rand() * (plies - 20));
        findings.push({ type, ply });
      }
      findings.sort((a, b) => a.ply - b.ply);
      plan.push({ plies, youAreWhite, line: LINES[g % LINES.length], findings, opponent: `opponent ${1 + Math.floor(rand() * 900)}` });
    }

    // Analyse, one game at a time, reporting every few plies.
    const tally = new Map();
    let moves = 0;
    for (let g = 0; g < games; g++) {
      const { plies, youAreWhite, line, findings, opponent } = plan[g];
      const step = 6;
      let fi = 0;
      for (let ply = 0; ply < plies; ply += step) {
        await this._maybePause('analyse', g + ply / plies, signal);
        await this._sleep(step * (11 + rand() * 4), signal);
        const reached = Math.min(plies, ply + step);
        const game = {
          index: g,
          white: youAreWhite ? username : opponent,
          black: youAreWhite ? opponent : username,
          ply: reached,
          plies,
          moves: line.slice(0, Math.min(line.length, reached)),
        };
        emit({ type: 'analyse', done: g + reached / plies, total: games, game });
        while (fi < findings.length && findings[fi].ply <= reached) {
          const f = findings[fi++];
          const t = tally.get(f.type) || { type: f.type, label: GAP_TYPES[f.type].label, count: 0, games: new Set() };
          t.count += 1;
          t.games.add(g);
          tally.set(f.type, t);
          emit({ type: 'finding', finding: { type: f.type, label: GAP_TYPES[f.type].label, game: g, ply: f.ply, moveNumber: Math.ceil(f.ply / 2) } });
        }
      }
      moves += Math.ceil(plies / 2);
    }

    const findings = [...tally.values()]
      .map((t) => ({ type: t.type, label: t.label, count: t.count, games: t.games.size }))
      .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
    return { site, username, games, moves, findings, elapsedMs: this.clock - started };
  }
}

function aborted() {
  return new AdapterError('aborted', 'Stopped.');
}
