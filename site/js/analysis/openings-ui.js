// The "My openings" tab of the analysis board (#341): the openings the player's stored games show, their usual
// line, and the engine's best line beside it, branching where the engine prefers another move. Pip explains
// the branch with the sentences of myopenings.js. The stored results are only read
// (gapfinder.results.v1, ../app/results.js); without them the openings page's sample games stand in, and the
// card says so.

import { loadResults } from '../app/results.js';
import { buildRepertoire, gamesFromStored, usualLine } from '../openings/repertoire.js';
import { sampleGames } from '../openings/sample.js';
import { openingRows, findBranch, makeJudge, branchReasons, bestLineOf, fensOf, USUAL_PLIES, BEST_PLIES } from './myopenings.js';
import { moveLabel } from './explain.js';
import { scriptFrom } from './scripts.js';
import { Position } from '../gaps/board.js';
import { START_FEN } from './helpers.js';

const el = (tag, cls, ...kids) => {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  for (const k of kids) if (k !== null && k !== undefined) node.append(k);
  return node;
};
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** The player's games: the stored ones, or the sample games when there are none. */
export function playerGames(storage = globalThis.localStorage) {
  const stored = loadResults(storage);
  if (stored) {
    const games = gamesFromStored(stored);
    if (games.length) return { games, sample: false, name: stored.report?.player?.name ?? null };
  }
  return { games: sampleGames(), sample: true, name: null };
}

/** How many of `games` reached the position after `ucis[0..ply)`, and how many of them then played `ucis[ply]`. */
export function usualCount(games, ucis, ply) {
  const prefix = ucis.slice(0, ply).join(' ');
  const reached = games.filter((g) => g.ucis.slice(0, ply).join(' ') === prefix && g.ucis.length > ply);
  return { reached: reached.length, played: reached.filter((g) => g.ucis[ply] === ucis[ply]).length };
}

/**
 * mountMyOpenings({coach, coachEngine, load, shown, isActive})
 *   load(ucis, ply, color)  put this line on the board at `ply`, `color` at the bottom
 *   shown()                 {moves, ply} of the game on the board now
 *   isActive()              the tab is open (the coach is only given words then)
 */
export function mountMyOpenings({ coach, coachEngine, load, shown, isActive }) {
  const $ = (s) => document.querySelector(s);
  const data = playerGames();
  const rep = buildRepertoire(data.games);
  const S = { color: 'white', row: null, usual: [], best: [], branch: null, token: 0, control: null, script: null, column: 'usual' };

  $('#mine-source').textContent = data.sample
    ? 'Sample games: analyse your own games on the home page to see yours here.'
    : `From your ${plural(data.games.length, 'analysed game')}.`;

  function renderList() {
    const rows = openingRows(rep, S.color);
    const list = $('#mine-list');
    if (!rows.length) { list.replaceChildren(el('li', 'empty', `No games with ${S.color === 'white' ? 'White' : 'Black'} yet.`)); return; }
    list.replaceChildren(...rows.map((r) => {
      const b = el('button', `op-row${r.level ? ' is-sub' : ''}`,
        el('span', 'op-name', r.name),
        el('span', 'op-games', plural(r.games, 'game')),
        el('span', `op-score${r.score === null ? ' is-none' : r.score >= 55 ? ' is-good' : r.score <= 45 ? ' is-bad' : ''}`, r.score === null ? '\u2013' : `${r.score}%`));
      b.type = 'button';
      b.dataset.id = r.id;
      b.title = r.sub ? `${r.sub}: ${r.name}` : r.name;
      if (S.row?.id === r.id) b.setAttribute('aria-current', 'true');
      return el('li', null, b);
    }));
  }

  for (const b of document.querySelectorAll('#mine-color button')) {
    b.addEventListener('click', () => {
      S.color = b.dataset.color;
      for (const x of document.querySelectorAll('#mine-color button')) x.setAttribute('aria-pressed', String(x === b));
      renderList();
    });
  }
  $('#mine-list').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-id]');
    if (!b) return;
    const row = openingRows(rep, S.color).find((r) => r.id === b.dataset.id);
    if (row) pick(row);
  });

  /** The two lines, move by move: the usual line on the left, the best line on the right, the branch marked. */
  function renderCompare() {
    const box = $('#compare-lines');
    const usualSans = fensOf(S.usual).sans;
    const bestSans = fensOf(S.best).sans;
    const at = S.branch?.ply ?? null;
    const column = (title, sans, kind) => {
      const moves = el('ol', 'cmp-moves');
      const now = shown();
      const line = kind === 'usual' ? S.usual : S.best;
      sans.forEach((san, i) => {
        const label = i % 2 === 0 ? `${i / 2 + 1}.` : '';
        const b = el('button', 'cmp-mv', label ? el('span', 'cmp-n', label) : null, san);
        b.type = 'button';
        b.dataset.line = kind;
        b.dataset.ply = String(i + 1);
        if (at !== null && i === at) b.classList.add(kind === 'usual' ? 'is-yours' : 'is-best');
        if (at !== null && i < at) b.classList.add('is-shared');
        const same = now.moves.length >= i + 1 && now.moves.slice(0, i + 1).join(' ') === line.slice(0, i + 1).join(' ');
        if (same && now.ply === i + 1 && S.column === kind) b.setAttribute('aria-current', 'step');
        moves.append(el('li', i % 2 === 0 ? 'w' : 'b', b));
      });
      return el('div', `cmp-col cmp-col--${kind}`, el('h3', 'cmp-h', el('i', 'cmp-dot', ''), title), moves);
    };
    box.replaceChildren(column('Your usual line', usualSans, 'usual'), column('Best line', bestSans, 'best'));
  }

  $('#compare-lines').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-ply]');
    if (!b) return;
    S.column = b.dataset.line;
    load(S.column === 'usual' ? S.usual : S.best, Number(b.dataset.ply), S.color);
  });

  async function pick(row) {
    S.token += 1;
    const mine = S.token;
    S.control?.abort();
    S.control = new AbortController();
    S.row = row;
    S.usual = usualLine(row.list, USUAL_PLIES);
    S.best = S.usual.slice();
    S.branch = null;
    S.column = 'usual';
    renderList();
    $('#compare').hidden = false;
    if (!S.usual.length) {
      $('#compare-lines').replaceChildren(el('p', 'empty', 'These games share no first moves to compare.'));
      return;
    }
    renderCompare();
    load(S.usual, S.usual.length, S.color);
    const status = $('#compare-status');
    status.textContent = 'Checking with the engine';
    status.classList.add('is-busy');
    S.script = null;
    if (isActive()) coach.say(`Let me check your usual line in the ${row.name} against the engine.`, { busy: true });
    let engine;
    try { engine = await coachEngine(); } catch {
      if (mine !== S.token) return;
      status.textContent = 'Needs the engine';
      status.classList.remove('is-busy');
      if (isActive()) coach.say('I need the engine to compare the lines, and it is not here. Your usual line is on the left.');
      return;
    }
    const judge = makeJudge(engine, { signal: S.control.signal });
    let done = 0;
    const counting = (fen, uci) => { done += 1; status.textContent = `Checking your move ${done}`; return judge(fen, uci); };
    let branch;
    try {
      branch = await findBranch({ ucis: S.usual, color: S.color, judge: counting, isStale: () => mine !== S.token });
    } catch (error) {
      if (mine !== S.token || error?.name === 'AbortError') return;
      status.textContent = 'The engine stopped';
      status.classList.remove('is-busy');
      return;
    }
    if (!branch || mine !== S.token) return;
    status.classList.remove('is-busy');
    S.branch = branch;
    if (branch.ply === null) {
      // The engine agrees with every move: the best line goes on from the end of the usual one.
      const end = fensOf(S.usual).fens.at(-1);
      let more = [];
      try {
        const r = await engine.analyse({ fen: end, nodes: 150000, multipv: 1, signal: S.control.signal });
        more = (r.pv ?? []).slice(0, BEST_PLIES);
      } catch { /* the usual line alone */ }
      if (mine !== S.token) return;
      S.best = [...S.usual, ...more];
      status.textContent = 'No clear improvement';
    } else {
      S.best = bestLineOf(S.usual, branch);
      status.textContent = `They part at move ${Math.floor(branch.ply / 2) + 1}`;
    }
    renderCompare();
    S.script = scriptOfBranch(row, branch);
    if (branch.ply !== null) load(S.usual, branch.ply, S.color);
    if (isActive()) coach.speak([S.script]);
  }

  /** What Pip says about the opening: where the lines part and why, or that the usual line holds up. */
  function scriptOfBranch(row, branch) {
    if (branch.ply === null) {
      const fen = fensOf(S.usual).fens.at(-1);
      return scriptFrom({
        key: `mine-${row.id}`, kind: 'mine', title: row.name, chip: row.name, fen, mood: 'pleased',
        items: [
          { text: `Your usual line in the ${row.name} holds up: for each of your ${plural(branch.checked, 'move')} in it the engine finds nothing clearly better.`, tone: 'good', marks: [] },
          { text: 'The best line on the right goes on with the engine\u2019s moves from where your games split up.', marks: [] },
        ],
      });
    }
    const board = Position.fromFen(branch.fen);
    const count = usualCount(row.list, S.usual, branch.ply);
    const played = moveLabel(board, branch.played.san);
    const lead = {
      text: `In your games you played ${played} here ${count.played === count.reached ? `every time (${plural(count.reached, 'game')})` : `in ${count.played} of ${plural(count.reached, 'game')}`}.`,
      marks: [{ from: branch.played.uci.slice(0, 2), to: branch.played.uci.slice(2, 4), color: 'blue' }],
    };
    const reasons = branchReasons(branch);
    return scriptFrom({
      key: `mine-${row.id}`, kind: 'mine', title: `Move ${board.fullmoveNumber}: ${branch.played.san} or ${branch.best.san}`, chip: row.name,
      fen: branch.fen, mood: 'thinking', items: [lead, ...reasons], show: branch.best.pv.slice(0, BEST_PLIES),
    });
  }

  renderList();

  return {
    /** The tab was opened: Pip says what it last found, or how to start. */
    activated() {
      if (S.script) coach.speak([S.script]);
      else coach.speak([scriptFrom({
        key: 'mine-start', kind: 'mine', title: 'My openings', fen: START_FEN, mood: 'neutral',
        items: [{ text: `Pick one of your openings${data.sample ? ' (these are sample games)' : ''} and I\u2019ll put your usual line beside the engine\u2019s best line.`, marks: [] }],
      })]);
    },
    /** The board moved: the line view marks where the board is. */
    refresh() { if (S.row && S.usual.length) renderCompare(); },
    cancel() { S.token += 1; S.control?.abort(); },
  };
}
