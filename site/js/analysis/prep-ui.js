// The prep card (#341), on the Prepare view of the openings page (#369): try moves from any opening position.
// After each move Pip says what it was worth (the practice coach's verdict, ../coach/comment.js, from the engine's
// numbers and checked facts), the card shows the likely replies (the engine's top three, and what the player's own
// opponents played there), and the line can be saved (prep.js, its own localStorage key) and drilled: played from
// the start, the other side's moves made from the saved line.

import { createCoachEngine } from '../coach/engine.js';
import { moveComment } from '../coach/comment.js';
import { Position, moveFromUci } from '../gaps/board.js';
import { evalText } from './depth.js';
import { whiteScore } from '../puzzles/evalbar.js';
import { families, playSans } from './book.js';
import { START_FEN } from './helpers.js';
import { scriptFrom } from './scripts.js';
import { positionIndex, opponentReplies } from './myopenings.js';
import { loadLines, saveLine, removeLine, drillCheck, playersTurn } from './prep.js';

const el = (tag, cls, ...kids) => {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  for (const k of kids) if (k !== null && k !== undefined) node.append(k);
  return node;
};
const GRADE = { best: 'Best', good: 'Good', inaccuracy: 'Inaccuracy', mistake: 'Mistake', blunder: 'Blunder' };
const TONE = { best: 'good', good: 'good', inaccuracy: 'neutral', mistake: 'bad', blunder: 'bad' };
const MOOD = { best: 'pleased', good: 'pleased', inaccuracy: 'thinking', mistake: 'concerned', blunder: 'surprised' };

/**
 * mountPrep({coach, coachEngine, games, mine, load, shown, play, orientation, setMovable, isActive})
 *   games          the player's games (repertoire.js), for their opponents' replies
 *   mine           the player's own openings, most played first: [{id, name, color, ucis}], offered before the rest
 *   load(ucis, ply, color)   put a line on the board          shown()  {moves, ply, fens}
 *   play(uci)      play a move on the board (animated)        orientation()  'white' | 'black'
 *   setMovable(color)        who may move ('both' when no drill runs)
 */
export function mountPrep({ coach, coachEngine, games, mine = [], load, shown, play, orientation, setMovable, isActive }) {
  const $ = (s) => document.querySelector(s);
  const S = { token: 0, ce: null, drill: null, verdict: null, lines: loadLines() };
  const indexFor = { white: null, black: null };
  /** The player's opponents' moves: from the games where the side to move is not the player. */
  const index = (whiteToMove) => {
    const key = whiteToMove ? 'black' : 'white'; // White to move: the player had Black
    if (!indexFor[key]) indexFor[key] = positionIndex(games.filter((g) => g.color === key));
    return indexFor[key];
  };

  async function engine() {
    if (S.ce) return S.ce;
    const e = await coachEngine();
    S.ce = createCoachEngine((req) => e.analyse(req));
    return S.ce;
  }

  // ---- choosing an opening to start from
  const FAMILIES = families();
  const pickFamily = $('#pick-family');
  const pickLine = $('#pick-line');
  const group = (label, options) => { const g = el('optgroup', null, ...options); g.label = label; return g; };
  const option = (value, text) => { const o = el('option', null, text); o.value = value; return o; };
  if (mine.length) {
    const named = (m) => `${m.name} as ${m.color === 'white' ? 'White' : 'Black'}`;
    pickFamily.append(group('Your usual lines', mine.map((m) => option(m.id, named(m)))));
  }
  pickFamily.append(group('Any opening', FAMILIES.map((f, i) => option(String(i), f.family))));

  /** The second list: the lines of the family chosen in the first. Your own opening is one line, so it needs none. */
  function fillLines(family) {
    pickLine.replaceChildren(option('', 'Main line or a variation'));
    pickLine.hidden = !family;
    if (!family) return;
    family.lines.slice().sort((a, b) => a.moves.length - b.moves.length || (a.name < b.name ? -1 : 1))
      .forEach((line) => pickLine.append(option(String(family.lines.indexOf(line)), `${line.variation || family.family} (${line.eco})`)));
  }
  /** Put one of the player's own openings on the board, at the end of the usual line. */
  function loadMine(id) {
    const own = mine.find((m) => m.id === id);
    if (!own) return false;
    pickFamily.value = own.id;
    fillLines(null);
    stopDrill();
    load(own.ucis, own.ucis.length, own.color);
    return true;
  }
  pickFamily.addEventListener('change', () => {
    if (loadMine(pickFamily.value)) return;
    fillLines(pickFamily.value === '' ? null : FAMILIES[Number(pickFamily.value)]);
  });
  pickLine.addEventListener('change', () => {
    const line = FAMILIES[Number(pickFamily.value)]?.lines[Number(pickLine.value)];
    const ucis = line && pickLine.value !== '' && playSans(line.moves);
    if (!ucis) return;
    stopDrill();
    load(ucis, ucis.length, orientation());
  });

  // ---- after each move: the verdict and the replies
  function renderMove(c, before, after) {
    const box = $('#prep-move');
    if (!c) { box.hidden = true; return; }
    box.hidden = false;
    box.replaceChildren(...[
      el('span', 'pm-label', 'Your move'),
      el('span', 'pm-san', c.san),
      el('span', `pm-grade pm-grade--${c.grade}`, GRADE[c.grade]),
      before && after ? el('span', 'pm-eval', `${evalText(before)} \u2192 ${evalText(after)}`) : null,
    ].filter(Boolean));
  }

  function renderReplies(fen, view) {
    const box = $('#prep-replies');
    const board = Position.fromFen(fen);
    if (board.isGameOver()) { box.hidden = true; return; }
    const theirs = opponentReplies(index(board.turn), fen).slice(0, 4);
    const eng = (view?.lines ?? []).slice(0, 3);
    if (!eng.length && !theirs.length) { box.hidden = true; return; }
    box.hidden = false;
    const btn = (uci, kids, title) => { const b = el('button', 'reply', ...kids); b.type = 'button'; b.dataset.uci = uci; b.title = title; return b; };
    const rows = [];
    if (eng.length) {
      rows.push(el('div', 'reply-row', el('span', 'reply-who', 'Engine'), el('div', 'reply-list', ...eng.map((l) => {
        const san = board.san(moveFromUci(l.ucis[0]));
        return btn(l.ucis[0], [el('span', 'reply-san', san), l.score ? el('span', 'reply-ev', evalText(l.score)) : null], `Play ${san}`);
      }))));
    }
    if (theirs.length) {
      rows.push(el('div', 'reply-row', el('span', 'reply-who', 'Your opponents'), el('div', 'reply-list', ...theirs.map((r) => btn(r.uci, [el('span', 'reply-san', r.san), el('span', 'reply-ev', `\u00d7${r.count}`)], `Played ${r.count} time${r.count === 1 ? '' : 's'} against you`)))));
    }
    box.replaceChildren(el('p', 'reply-h', `Likely replies for ${board.turn ? 'White' : 'Black'}`), ...rows);
  }
  $('#prep-replies').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-uci]');
    if (b) play(b.dataset.uci);
  });

  /** The position on the board changed. `moved`: {fen, uci} when it came from a move made on the board. */
  async function positionChanged(moved = null) {
    if (S.drill) return;
    const mine = ++S.token;
    const { fens, ply } = shown();
    const fen = fens[ply];
    $('#prep-saved').textContent = '';
    $('#prep-save').disabled = ply === 0 || shown().start !== START_FEN;
    if (!moved) { S.verdict = null; renderMove(null); coach.setLead(null); }
    const status = $('#prep-status');
    status.textContent = 'Checking';
    status.classList.add('is-busy');
    let ce;
    try { ce = await engine(); } catch {
      if (mine !== S.token) return;
      status.textContent = 'Needs the engine';
      status.classList.remove('is-busy');
      renderReplies(fen, null);
      return;
    }
    try {
      if (moved) {
        // the move is graded by the shared rule (../engine/grade.js, #347): inside one search of the position before
        // it, so the engine's own reply suggestion is "best" when played, never an inaccuracy
        const [before, after, graded] = await Promise.all([ce.view(moved.fen), ce.view(fen), ce.grade(moved.fen, moved.uci)]);
        if (mine !== S.token) return;
        const c = moveComment({ fen: moved.fen, uci: moved.uci, before, after, graded });
        const shownBefore = graded ? whiteScore(graded.bestEval, moved.fen) : before?.lines?.[0]?.score;
        const shownAfter = graded ? whiteScore(graded.eval, moved.fen) : after?.lines?.[0]?.score ?? null;
        renderMove(c, shownBefore, shownAfter);
        renderReplies(fen, after);
        if (c && isActive()) {
          S.verdict = scriptFrom({
            key: `verdict-${moved.uci}-${ply}`, kind: 'verdict', title: `Your move: ${c.san}`, chip: c.san, fen: moved.fen, mood: MOOD[c.grade],
            items: [
              { text: c.text, tone: TONE[c.grade], marks: [{ from: moved.uci.slice(0, 2), to: moved.uci.slice(2, 4), color: c.grade === 'best' || c.grade === 'good' ? 'green' : 'red' }] },
              ...(c.bestUci && c.bestUci !== moved.uci && c.bestSan ? [{ text: `The engine would play ${c.bestSan}.`, tone: 'good', marks: [{ from: c.bestUci.slice(0, 2), to: c.bestUci.slice(2, 4), color: 'green' }] }] : []),
              ...c.why.map((text) => ({ text, deep: true })),
            ],
          });
          coach.setLead(S.verdict);
        }
      } else {
        const view = await ce.view(fen);
        if (mine !== S.token) return;
        renderReplies(fen, view);
      }
    } catch {
      if (mine !== S.token) return;
    }
    status.textContent = '';
    status.classList.remove('is-busy');
  }

  // ---- the repertoire
  function renderLines() {
    const list = $('#rep-list');
    $('#rep-count').textContent = S.lines.length ? `${S.lines.length} saved` : '';
    if (!S.lines.length) { list.replaceChildren(el('li', 'empty', 'Lines you save wait here to be drilled.')); return; }
    list.replaceChildren(...S.lines.map((l) => {
      const drill = el('button', 'btn btn--sm', 'Drill');
      drill.type = 'button';
      drill.dataset.drill = l.id;
      drill.setAttribute('aria-label', `Drill ${l.name} as ${l.color}`);
      const del = el('button', 'btn btn--icon btn--ghost btn--sm', svgX());
      del.type = 'button';
      del.dataset.remove = l.id;
      del.setAttribute('aria-label', `Remove ${l.name}`);
      del.dataset.tip = 'Remove';
      const row = el('li', `rep-row${S.drill?.line.id === l.id ? ' is-drilling' : ''}`, el('i', `rep-side rep-side--${l.color}`, ''), el('span', 'rep-name', l.name), drill, del);
      row.title = `As ${l.color === 'white' ? 'White' : 'Black'}`;
      return row;
    }));
  }
  $('#rep-list').addEventListener('click', (e) => {
    const d = e.target.closest('button[data-drill]');
    if (d) { const line = S.lines.find((l) => l.id === d.dataset.drill); if (line) startDrill(line); return; }
    const r = e.target.closest('button[data-remove]');
    if (r) { if (S.drill?.line.id === r.dataset.remove) stopDrill(); S.lines = removeLine(r.dataset.remove); renderLines(); }
  });
  $('#prep-save').addEventListener('click', () => {
    const { moves, ply, start } = shown();
    if (!ply || start !== START_FEN) return;
    const color = orientation();
    const { line, lines, saved } = saveLine({ ucis: moves.slice(0, ply), color });
    S.lines = lines;
    renderLines();
    $('#prep-saved').textContent = saved ? `Saved as ${color === 'white' ? 'White' : 'Black'}` : 'Could not save here (private browsing?)';
    if (isActive()) coach.speak([scriptFrom({ key: 'saved', kind: 'note', title: 'Saved', fen: shown().fens[ply], mood: 'pleased', items: [{ text: `Saved ${line.name}. Press Drill to practise it from the start.`, marks: [] }] })]);
  });

  // ---- drilling a saved line
  function drillSay(text, { mood = 'neutral', marks = [], tone = 'neutral' } = {}) {
    const { fens, ply } = shown();
    coach.speak([scriptFrom({ key: `drill-${ply}-${text.length}`, kind: 'drill', title: `Drill: ${S.drill.line.name}`, chip: 'Drill', fen: fens[ply], mood, items: [{ text, marks, tone }] })]);
  }
  function renderDrill() {
    const box = $('#drill');
    box.hidden = !S.drill;
    if (!S.drill) return;
    const { line, ply } = S.drill;
    $('#drill-text').textContent = ply >= line.ucis.length ? `Done: ${line.name}` : `Move ${Math.floor(ply / 2) + 1} of ${Math.ceil(line.ucis.length / 2)}`;
  }
  function startDrill(line) {
    S.token += 1;
    coach.setLead(null);
    S.drill = { line, ply: 0, misses: 0, timer: 0 };
    renderMove(null);
    $('#prep-replies').hidden = true;
    load([], 0, line.color);
    setMovable(line.color);
    renderLines();
    renderDrill();
    drillSay(`Play the line as ${line.color === 'white' ? 'White' : 'Black'}. I\u2019ll make the other side\u2019s moves.`, { mood: 'pleased' });
    opponentTurn();
  }
  function opponentTurn() {
    const d = S.drill;
    if (!d || d.ply >= d.line.ucis.length || playersTurn(d.ply, d.line.color)) { renderDrill(); return; }
    clearTimeout(d.timer);
    d.timer = setTimeout(() => {
      if (S.drill !== d) return;
      d.ply += 1;
      play(d.line.ucis[d.ply - 1]);
      renderDrill();
      if (d.ply >= d.line.ucis.length) finish();
    }, 450);
  }
  function finish() {
    const d = S.drill;
    renderDrill();
    drillSay(d.misses ? `Line done, with ${d.misses} slip${d.misses === 1 ? '' : 's'}. Press Again to run it once more.` : 'Line done, every move right. You know this one.', { mood: 'pleased', tone: 'good' });
  }
  /** A move made on the board during a drill. Returns true when the drill took it. */
  function drillMove(uci, fenBefore) {
    const d = S.drill;
    if (!d) return false;
    const result = drillCheck(d.line, d.ply, uci);
    if (result.ok) {
      d.ply += 1;
      if (result.done) { finish(); return true; }
      drillSay('Right.', { mood: 'pleased', tone: 'good' });
      opponentTurn();
      return true;
    }
    d.misses += 1;
    const board = Position.fromFen(fenBefore);
    const san = result.expected ? board.san(moveFromUci(result.expected)) : null;
    const ply = d.ply;
    setTimeout(() => {
      if (S.drill !== d) return;
      load(d.line.ucis.slice(0, ply), ply, d.line.color);
      if (san) drillSay(`Not this one: your line goes ${san} here. Try it.`, { mood: 'concerned', marks: [{ from: result.expected.slice(0, 2), to: result.expected.slice(2, 4), color: 'green' }] });
    }, 500);
    return true;
  }
  function stopDrill() {
    if (!S.drill) return;
    clearTimeout(S.drill.timer);
    S.drill = null;
    setMovable('both');
    renderLines();
    renderDrill();
  }
  $('#drill-stop').addEventListener('click', () => { stopDrill(); positionChanged(); });
  $('#drill-again').addEventListener('click', () => { if (S.drill) startDrill(S.drill.line); });

  function svgX() {
    const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    s.setAttribute('viewBox', '0 0 24 24');
    s.setAttribute('class', 'i');
    s.setAttribute('aria-hidden', 'true');
    s.innerHTML = '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>';
    return s;
  }

  renderLines();
  return {
    positionChanged,
    loadMine,
    drillMove,
    stopDrill,
    get drilling() { return !!S.drill; },
    get verdict() { return S.verdict; },
    cancel() { S.token += 1; },
  };
}
