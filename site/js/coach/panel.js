// The coach card of the practice pages (#332): the lessons page's coach (../lessons/coach.js, used as it is),
// a "Guide me" button (key G) that goes one level deeper on each press (what to think about, a plan, the
// move), and a short word after each move with a "Why?" that can be turned off. It holds no chess knowledge:
// the words come from guide.js and comment.js, the numbers from the page's engine through engine.js.
//
//   const coach = createCoach(el, {
//     engine: () => coachEngine | null,              // engine.js; null while there is none
//     context: () => ({ fen, showEval, line, score, allowed, solving }) | null,   // the position the guidance is about;
//                                                    // `line` (and its `score`, White's side) when the answer is known;
//                                                    // `solving` (default: a line is given) keeps levels 1-2 from giving it away
//     setMarks: (marks) => {},                       // draw the coach's arrows and rings
//     onPlay: (steps, k) => {},                      // play the level-3 line up to its k-th move (optional)
//     onLevel: (level, step) => {},                  // a level was shown (a puzzle counts level 3 as "shown")
//     takeBack: () => {},  canTakeBack: () => bool,  // "Take back and try again" after a mistake (optional)
//   });
//   coach.guide()                 one level deeper (a new position starts at level 1)
//   coach.reset(fen?)             the position changed: the guidance goes, the marks with it
//   coach.comment({ fen, uci })   the word after a move (does nothing when comments are off)
//   coach.clearComment()
//   coach.setEnabled(bool)        the button can be pressed (not while the engine moves, say)

import { createAvatar, pieces, sentences } from '../lessons/coach.js';
import { stepAt, LEVELS } from './guide.js';
import { moveComment } from './comment.js';
import { Position, moveFromUci } from '../gaps/board.js';

const COMMENTS_KEY = 'gf-coach-comments';
const LEVEL_NAMES = { think: 'Think', plan: 'Plan', move: 'Move' };
const BUTTON = ['Guide me', 'Show a plan', 'Show the move', 'All shown'];
const GRADE_LABEL = { best: 'Best', good: 'Good', inaccuracy: 'Inaccuracy', mistake: 'Mistake', blunder: 'Blunder' };

const el = (tag, cls, ...kids) => {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  for (const k of kids) if (k !== null && k !== undefined) node.append(k);
  return node;
};

/** A sentence with its moves and squares set apart (so "3...Nc6" reads as one word). */
function say(text) {
  const frag = document.createDocumentFragment();
  sentences(text).forEach((s, i, all) => {
    for (const p of pieces(s)) frag.append(p.san ? el('span', 'san', p.text) : document.createTextNode(p.text));
    if (i < all.length - 1) frag.append(' ');
  });
  return frag;
}

const readComments = () => { try { return localStorage.getItem(COMMENTS_KEY) !== 'off'; } catch { return true; } };
const saveComments = (on) => { try { localStorage.setItem(COMMENTS_KEY, on ? 'on' : 'off'); } catch { /* private mode */ } };

export function createCoach(root, opts) {
  const o = { engine: () => null, context: () => null, setMarks: () => {}, onPlay: null, onLevel: null, takeBack: null, canTakeBack: () => true, ...opts };
  const state = { fen: null, level: 0, seq: 0, cseq: 0, enabled: true, comments: readComments(), steps: [], hadMarks: false, busy: false };

  root.classList.add('gc');
  root.setAttribute('aria-label', 'Coach');
  const avatar = createAvatar();
  const face = el('span', 'gc-face', avatar);
  const name = el('p', 'gc-name', 'Coach');
  const sub = el('p', 'gc-sub t-caption', 'Ask for guidance whenever you like.');
  const ask = el('button', 'btn btn--primary gc-ask');
  ask.type = 'button';
  ask.setAttribute('aria-keyshortcuts', 'G');
  const askText = el('span', null, BUTTON[0]);
  ask.append(askText, el('kbd', 'gc-kbd', 'G'));
  const head = el('div', 'gc-head', face, el('div', 'gc-who', name, sub), ask);

  const ladder = el('ol', 'gc-ladder');
  ladder.setAttribute('aria-label', 'Guidance levels');
  const rungs = LEVELS.map((key, i) => {
    const li = el('li', 'gc-rung', el('span', 'gc-rung-n t-mono', String(i + 1)), el('span', 'gc-rung-t', LEVEL_NAMES[key]));
    ladder.append(li);
    return li;
  });

  const talk = el('div', 'gc-talk');
  talk.setAttribute('aria-live', 'polite');
  talk.hidden = true;

  const cmt = el('div', 'gc-comment');
  cmt.hidden = true;
  cmt.setAttribute('aria-live', 'polite');

  const toggle = el('input');
  toggle.type = 'checkbox';
  toggle.checked = state.comments;
  const toggleLabel = el('label', 'gc-switch', toggle, el('span', null, 'A word after each move'));

  // On a phone the card can sit below the fold. While its button is below the screen, a copy of it floats
  // at the bottom corner (coach.css shows it only on narrow screens); pressing it guides and brings the
  // coach's words into view.
  const fab = el('button', 'btn btn--primary gc-fab');
  fab.type = 'button';
  fab.setAttribute('aria-hidden', 'true'); // the card's own button is the one in the reading order
  fab.tabIndex = -1;
  root.replaceChildren(head, ladder, talk, cmt, toggleLabel, fab);
  if (typeof IntersectionObserver === 'function') {
    new IntersectionObserver(([e]) => {
      root.classList.toggle('is-below', !e.isIntersecting && e.boundingClientRect.top > 0);
    }).observe(ask);
  }

  function paintLadder() {
    rungs.forEach((r, i) => {
      r.classList.toggle('is-done', i < state.level);
      r.classList.toggle('is-next', i === state.level && state.level < 3);
    });
    askText.textContent = state.busy ? 'Thinking' : BUTTON[state.level];
    ask.disabled = !state.enabled || state.busy || state.level >= 3;
    fab.textContent = askText.textContent;
    fab.disabled = ask.disabled;
    ask.classList.toggle('is-busy', state.busy);
    ask.classList.toggle('btn--primary', state.level < 3);
  }

  function marks(list) {
    if (!list.length && !state.hadMarks) return;
    state.hadMarks = list.length > 0;
    o.setMarks(list);
  }

  function renderStep(step) {
    const block = el('section', `gc-step gc-step--${LEVELS[step.level - 1]}`);
    block.append(el('h3', 'gc-step-t', step.title));
    const list = el('ul', 'gc-items');
    for (const it of step.items) list.append(el('li', 'gc-item', say(it.text)));
    block.append(list);
    if (step.level === 3 && step.numbered?.length > 1) {
      const line = el('div', 'gc-line');
      line.setAttribute('role', 'group');
      line.setAttribute('aria-label', 'The line, playable on the board');
      step.numbered.forEach((n, k) => {
        if (o.onPlay) {
          const b = el('button', 'gc-mv', n.label);
          b.type = 'button';
          b.setAttribute('aria-label', `Play the line up to ${n.label}`);
          b.addEventListener('click', () => o.onPlay(step.line, k));
          line.append(b);
        } else line.append(el('span', 'gc-mv is-static', n.label));
      });
      block.append(line);
    }
    if (step.level === 3 && step.line?.length && o.onPlay) {
      const play = el('button', 'btn gc-play', 'Play the move');
      play.type = 'button';
      play.addEventListener('click', () => o.onPlay(step.line, 0));
      block.append(play);
    }
    return block;
  }

  function paintTalk(loading = false) {
    talk.hidden = !state.steps.length && !loading;
    const blocks = state.steps.map((s, i) => {
      const b = renderStep(s);
      if (i < state.steps.length - 1) b.classList.add('is-past');
      return b;
    });
    if (loading) blocks.push(el('p', 'gc-wait', el('span', 'gc-spin'), el('span', null, 'Looking at the position.')));
    talk.replaceChildren(...blocks);
  }

  async function guide() {
    const ctx = o.context();
    if (!ctx || !state.enabled || ctx.allowed === false || state.busy) return;
    if (ctx.fen !== state.fen) { state.fen = ctx.fen; state.level = 0; state.steps = []; }
    if (state.level >= 3) return;
    const level = state.level + 1;
    const seq = ++state.seq;
    state.busy = true;
    paintLadder();
    paintTalk(true);
    let view = null;
    let threat = null;
    const ce = o.engine();
    if (ce) {
      try { [view, threat] = await Promise.all([ce.view(ctx.fen), ce.threat(ctx.fen)]); } catch { view = null; threat = null; }
    }
    if (seq !== state.seq) return;
    state.busy = false;
    if (ctx.line?.length) {
      // A puzzle or a question: its own line is the answer. The engine's score goes with it only when the engine agrees on the move.
      const top = view?.lines?.[0];
      // The other lines are left out: the question has one answer, so "other moves are as good" is not said.
      view = { fen: ctx.fen, depth: view?.depth ?? null, lines: [{ ucis: ctx.line, score: ctx.score ?? (top && top.ucis[0] === ctx.line[0] ? top.score : null) }] };
    }
    // Solving (a puzzle, the question of find the move): levels 1 and 2 must not give the answer away.
    const step = stepAt(level, { fen: ctx.fen, view, threat, showEval: ctx.showEval !== false, solving: ctx.solving ?? !!ctx.line?.length });
    state.level = level;
    state.steps.push(step);
    const mood = step.mood;
    avatar.dataset.mood = mood;
    sub.textContent = level === 3 ? 'Play the move, or step through the line.' : 'Press again to go one level deeper.';
    paintLadder();
    paintTalk();
    marks(step.marks);
    o.onLevel?.(level, step);
  }

  /** The position changed (to `fen`, when known): guidance about another position goes. */
  function reset(fen = null) {
    if (fen !== null && fen === state.fen) return;
    state.seq += 1;
    state.fen = null;
    state.level = 0;
    state.steps = [];
    state.busy = false;
    avatar.dataset.mood = 'talk';
    sub.textContent = 'Ask for guidance whenever you like.';
    paintLadder();
    paintTalk();
    marks([]);
  }

  function clearComment() {
    state.cseq += 1;
    cmt.hidden = true;
    cmt.replaceChildren();
  }

  function paintComment(c) {
    const chip = el('span', `gc-grade gc-grade--${c.grade}`, GRADE_LABEL[c.grade]);
    const text = el('p', 'gc-cmt-text', say(c.text));
    const row = el('div', 'gc-cmt-row', chip, text);
    const kids = [row];
    const actions = el('div', 'gc-cmt-actions');
    let whyList = null;
    if (c.why.length) {
      whyList = el('ul', 'gc-why');
      whyList.hidden = true;
      whyList.id = `gc-why-${state.cseq}`;
      for (const w of c.why) whyList.append(el('li', null, say(w)));
      const why = el('button', 'btn btn--ghost gc-why-btn', 'Why?');
      why.type = 'button';
      why.setAttribute('aria-expanded', 'false');
      why.setAttribute('aria-controls', whyList.id);
      why.addEventListener('click', () => {
        whyList.hidden = !whyList.hidden;
        why.setAttribute('aria-expanded', String(!whyList.hidden));
        why.textContent = whyList.hidden ? 'Why?' : 'Hide';
      });
      actions.append(why);
    }
    if (c.takeBack && o.takeBack && o.canTakeBack()) {
      const tb = el('button', 'btn gc-take', 'Take back and try again');
      tb.type = 'button';
      tb.addEventListener('click', () => { clearComment(); o.takeBack(); });
      actions.append(tb);
    }
    if (actions.childNodes.length) kids.push(actions);
    if (whyList) kids.push(whyList);
    cmt.dataset.grade = c.grade;
    cmt.replaceChildren(...kids);
    cmt.hidden = false;
    if (!state.steps.length) avatar.dataset.mood = c.mood;
  }

  /** The word after a move: `fen` before it, `uci` the move. */
  async function comment({ fen, uci }) {
    if (!state.comments) return null;
    const ce = o.engine();
    if (!ce) return null;
    const seq = ++state.cseq;
    let san = uci;
    let after;
    try {
      const b = Position.fromFen(fen);
      const m = moveFromUci(uci);
      san = b.san(m);
      after = b.pushed(m).fen();
    } catch { return null; }
    cmt.dataset.grade = 'wait';
    cmt.replaceChildren(el('div', 'gc-cmt-row', el('span', 'gc-grade gc-grade--wait', '…'), el('p', 'gc-cmt-text', say(`Looking at ${san}.`))));
    cmt.hidden = false;
    let c = null;
    try {
      const [before, afterView] = await Promise.all([ce.view(fen), ce.view(after)]);
      c = moveComment({ fen, uci, before, after: afterView });
    } catch { c = null; }
    if (seq !== state.cseq) return null;
    if (!c) { clearComment(); return null; }
    paintComment(c);
    return c;
  }

  ask.addEventListener('click', guide);
  fab.addEventListener('click', async () => {
    const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches || document.documentElement.dataset.motion === 'reduce';
    const p = guide();
    root.scrollIntoView({ block: 'start', behavior: reduce ? 'auto' : 'smooth' });
    await p;
  });
  toggle.addEventListener('change', () => {
    state.comments = toggle.checked;
    saveComments(state.comments);
    if (!state.comments) clearComment();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'g' && e.key !== 'G') return;
    if (e.metaKey || e.ctrlKey || e.altKey || e.repeat) return;
    if (e.target.closest?.('input, textarea, select, [contenteditable]')) return;
    if (root.closest('[hidden]') || !root.isConnected) return;
    e.preventDefault();
    guide();
  });
  paintLadder();

  return {
    guide,
    reset,
    comment,
    clearComment,
    setEnabled(on) { state.enabled = !!on; paintLadder(); },
    get level() { return state.level; },
    get comments() { return state.comments; },
    el: root,
  };
}
