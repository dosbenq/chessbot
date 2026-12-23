// The coach card of the practice pages (#332, with Pip since #341): Pip (character.js), a "Guide me" button
// (key G) that goes one level deeper on each press (what to think about, a plan, the move), and a short word
// after each move with a "Why?" that can be turned off. What a level says comes one sentence at a time
// ("Next"), each drawn on the board as it is said; "Why?" goes one level deeper and "Show me" plays the move
// at level 3. The player can ask about a piece by clicking it (pieceinfo.js), and fold the card to Pip's face.
// It holds no chess knowledge: the words come from guide.js, comment.js and pieceinfo.js, the numbers from
// the page's engine through engine.js.
//
//   const coach = createCoach(el, {
//     engine: () => coachEngine | null,              // engine.js; null while there is none
//     context: () => ({ fen, showEval, line, score, allowed, solving }) | null,   // the position the guidance is about;
//                                                    // `line` (and its `score`, White's side) when the answer is known;
//                                                    // `solving` (default: a line is given) keeps levels 1-2 from giving it away
//     setMarks: (marks) => {},                       // draw the coach's arrows and rings
//     onPlay: (steps, k) => {},                      // play the level-3 line up to its k-th move (optional)
//     onLevel: (level, step) => {},                  // a level was shown (a puzzle counts level 3 as "shown")
//     scores: true,                                  // false: the word after a move gives reasons only, no evaluation (find the move)
//     takeBack: () => {},  canTakeBack: () => bool,  // "Take back and try again" after a mistake (optional)
//   });
// A page with an element marked `data-coach-dock` gets a phone's copy of the button there; without one the
// copy floats over the page's corner.
//
//   coach.guide()                 one level deeper (a new position starts at level 1)
//   coach.reset(fen?)             the position changed: the guidance goes, the marks with it
//   coach.comment({ fen, uci })   the word after a move (does nothing when comments are off)
//   coach.clearComment()
//   coach.setEnabled(bool)        the button can be pressed (not while the engine moves, say)

import { pieces, sentences } from '../lessons/coach.js';
import { createCharacter } from './character.js';
import { marksFor, focusSquare, squareSpot } from './pointing.js';
import { pieceFacts, listenForPiece } from './pieceinfo.js';
import { stepAt, LEVELS } from './guide.js';
import { moveComment } from './comment.js';
import { Position, moveFromUci } from '../gaps/board.js';

const COMMENTS_KEY = 'gf-coach-comments';
const FOLD_KEY = 'gf-coach-folded';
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

const ICON = {
  help: '<circle cx="12" cy="12" r="10"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><path d="M12 17h.01"/>',
  next: '<path d="m9 18 6-6-6-6"/>',
  play: '<polygon points="6 3 20 12 6 21 6 3"/>',
};
/** A Lucide icon (ISC licence), inline. */
function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', 'gc-i');
  svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML = ICON[name];
  return svg;
}
const button = (cls, ...kids) => { const b = el('button', cls, ...kids); b.type = 'button'; return b; };
const readFolded = () => { try { return localStorage.getItem(FOLD_KEY) === '1'; } catch { return false; } };

const readComments = () => { try { return localStorage.getItem(COMMENTS_KEY) !== 'off'; } catch { return true; } };
const saveComments = (on) => { try { localStorage.setItem(COMMENTS_KEY, on ? 'on' : 'off'); } catch { /* private mode */ } };

export function createCoach(root, opts) {
  const o = { engine: () => null, context: () => null, setMarks: () => {}, onPlay: null, onLevel: null, takeBack: null, canTakeBack: () => true, scores: true, ...opts };
  const dock = document.querySelector('[data-coach-dock]');
  const state = { fen: null, level: 0, seq: 0, cseq: 0, enabled: true, comments: readComments(), steps: [], hadMarks: false, busy: false, at: 0, piece: null, asking: null, folded: readFolded() };

  root.classList.add('gc');
  root.setAttribute('aria-label', 'Coach');
  const pip = createCharacter();
  const avatar = pip.el;
  const face = button('gc-face', avatar);
  face.setAttribute('aria-controls', `${root.id || 'coach'}-more`);
  const name = el('p', 'gc-name', 'Pip');
  const sub = el('p', 'gc-sub t-caption', 'Ask whenever you like.');
  const askPiece = button('btn btn--ghost gc-askp', icon('help'));
  askPiece.setAttribute('aria-label', 'Ask about a piece');
  askPiece.setAttribute('aria-pressed', 'false');
  askPiece.dataset.tip = 'Ask about a piece';
  const ask = el('button', 'btn btn--primary gc-ask');
  ask.type = 'button';
  ask.setAttribute('aria-keyshortcuts', 'G');
  const askText = el('span', null, BUTTON[0]);
  ask.append(askText, el('kbd', 'gc-kbd', 'G'));
  const head = el('div', 'gc-head', face, el('div', 'gc-who', name, sub), askPiece, ask);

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

  // On a phone the card can sit below the fold. While its button is not on the screen, a copy of it shows
  // (narrow screens only, coach.css): in the page's `dock`, where it covers nothing, else floating at the
  // bottom corner. Pressing it guides and brings the coach's words into view.
  const fab = el('button', dock ? 'btn gc-fab is-docked' : 'btn btn--primary gc-fab');
  fab.type = 'button';
  if (!dock) {
    fab.setAttribute('aria-hidden', 'true'); // the card's own button is the one in the reading order
    fab.tabIndex = -1;
  }
  const more = el('div', 'gc-more', ladder, talk, cmt, toggleLabel);
  more.id = `${root.id || 'coach'}-more`;
  root.replaceChildren(head, more);
  (dock ?? root).append(fab);
  if (typeof IntersectionObserver === 'function') {
    // A docked copy keeps its place and stands in until the card's button is wholly on the screen.
    // The margin counts everything above the screen as seen, so a jump from below the card to the top of the page
    // is noticed as well: without it the button goes from above the screen to below it and nothing is reported.
    const whole = dock ? 1 : 0;
    new IntersectionObserver(([e]) => {
      const seen = e.isIntersecting && e.intersectionRatio >= whole * 0.99;
      (dock ? fab : root).classList.toggle('is-below', !seen && e.boundingClientRect.top > 0);
    }, { threshold: [0, whole], rootMargin: '1000000px 0px 0px 0px' }).observe(ask);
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

  /** The board Pip points at: the page's first board. */
  const boardEl = () => document.querySelector('.cb-board');

  /** What a sentence draws: its own marks, or what it names on the board. */
  const itemMarks = (it) => (it.marks?.length ? it.marks : marksFor(state.fen, it.text, { line: state.steps.at(-1)?.line ?? [] }));

  /** The newest level's sentence on show changed: draw it, and Pip says it and points when there is something to see. */
  function spoke() {
    const step = state.steps.at(-1);
    const it = step?.items[state.at];
    if (!it) return;
    const list = itemMarks(it);
    marks(list);
    pip.talk(it.text);
    pip.point(list.length ? (squareSpot(boardEl(), focusSquare(list)) ?? boardEl()) : null);
  }

  function renderStep(step, current) {
    const block = el('section', `gc-step gc-step--${LEVELS[step.level - 1]}`);
    block.append(el('h3', 'gc-step-t', step.title));
    const list = el('ul', 'gc-items');
    step.items.forEach((it, i) => {
      if (current && i > state.at) return;
      const li = el('li', `gc-item${current && i === state.at ? ' is-now' : ''}`, say(it.text));
      if (current && i === state.at && state.fresh) li.classList.add('is-new');
      list.append(li);
    });
    block.append(list);
    if (current) {
      const actions = el('div', 'gc-actions');
      const more = state.at < step.items.length - 1;
      if (step.level < 3 && !more) {
        const why = button('btn btn--sm gc-deeper', 'Why?');
        why.setAttribute('aria-keyshortcuts', 'G');
        why.disabled = !state.enabled || state.busy;
        why.addEventListener('click', guide);
        actions.append(why);
      }
      if (step.items.length > 1) actions.append(el('span', 'gc-count', `${state.at + 1}/${step.items.length}`));
      if (more) {
        const next = button('btn btn--sm btn--primary gc-next', el('span', null, 'Next'), icon('next'));
        next.addEventListener('click', () => { state.at += 1; state.fresh = true; paintTalk(); spoke(); });
        actions.append(next);
      }
      if (actions.childNodes.length) block.append(actions);
    }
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
      const play = button('btn gc-play', icon('play'), 'Show me');
      play.setAttribute('aria-label', 'Show me: play the move');
      play.addEventListener('click', () => o.onPlay(step.line, 0));
      block.append(play);
    }
    return block;
  }

  function paintTalk(loading = false) {
    talk.hidden = !state.steps.length && !loading && !state.piece && !state.asking;
    const blocks = state.steps.map((s, i) => {
      const last = i === state.steps.length - 1;
      const b = renderStep(s, last && !state.piece && !state.asking);
      if (!last || state.piece || state.asking) b.classList.add('is-past');
      return b;
    });
    if (loading) blocks.push(el('p', 'gc-wait', el('span', 'gc-spin'), el('span', null, 'Looking at the position.')));
    if (state.asking) blocks.push(el('p', 'gc-piece is-asking', say('Click a piece on the board, and I\u2019ll tell you what it does.')));
    if (state.piece) blocks.push(renderPiece());
    talk.replaceChildren(...blocks);
    state.fresh = false;
  }

  // ---- "what about this knight?": a click on a piece, answered from board facts
  function renderPiece() {
    const p = state.piece;
    const block = el('section', 'gc-piece');
    block.append(el('h3', 'gc-step-t', p.title));
    const list = el('ul', 'gc-items');
    p.sentences.forEach((s, i) => { if (i <= p.at) list.append(el('li', `gc-item${i === p.at ? ' is-now' : ''}`, say(s.text))); });
    block.append(list);
    const actions = el('div', 'gc-actions');
    actions.append(el('span', 'gc-count', `${p.at + 1}/${p.sentences.length}`));
    if (p.at < p.sentences.length - 1) {
      const next = button('btn btn--sm btn--primary gc-next', el('span', null, 'Next'), icon('next'));
      next.addEventListener('click', () => { p.at += 1; paintTalk(); pieceSpoke(); });
      actions.append(next);
    }
    const done = button('btn btn--sm btn--ghost gc-done', 'Done');
    done.addEventListener('click', () => { state.piece = null; paintTalk(); marks(state.steps.length ? itemMarks(state.steps.at(-1).items[state.at]) : []); pip.point(null); });
    actions.append(done);
    block.append(actions);
    return block;
  }
  function pieceSpoke() {
    const s = state.piece.sentences[state.piece.at];
    marks(s.marks);
    pip.talk(s.text);
    pip.point(squareSpot(boardEl(), focusSquare(s.marks)) ?? boardEl());
  }
  function setAsking(on) {
    state.asking?.();
    state.asking = null;
    askPiece.setAttribute('aria-pressed', String(on));
    if (on) {
      state.piece = null;
      pip.setMood('thinking');
      state.asking = listenForPiece((square) => {
        setAsking(false);
        const ctx = o.context();
        const facts = ctx && pieceFacts(ctx.fen, square);
        if (!facts) return;
        state.piece = { ...facts, at: 0 };
        paintTalk();
        pieceSpoke();
      }, () => { setAsking(false); paintTalk(); });
    }
    paintTalk();
  }
  askPiece.addEventListener('click', () => setAsking(!state.asking));

  function setFolded(on) {
    state.folded = on;
    root.classList.toggle('is-folded', on);
    more.hidden = on;
    face.setAttribute('aria-expanded', String(!on));
    face.setAttribute('aria-label', on ? 'Open the coach' : 'Fold the coach');
    face.dataset.tip = on ? 'Open the coach' : 'Fold the coach';
    try { localStorage.setItem(FOLD_KEY, on ? '1' : '0'); } catch { /* not kept */ }
    if (on) setAsking(false);
  }
  face.addEventListener('click', () => setFolded(!state.folded));

  async function guide() {
    const ctx = o.context();
    if (!ctx || !state.enabled || ctx.allowed === false || state.busy) return;
    if (ctx.fen !== state.fen) { state.fen = ctx.fen; state.level = 0; state.steps = []; }
    if (state.level >= 3) return;
    const level = state.level + 1;
    const seq = ++state.seq;
    state.busy = true;
    pip.setMood('thinking');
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
    state.at = 0;
    state.fresh = true;
    state.piece = null;
    if (state.folded) setFolded(false);
    pip.setMood(step.mood);
    sub.textContent = level === 3 ? 'Show me plays the move.' : 'Why? goes one level deeper.';
    paintLadder();
    paintTalk();
    spoke();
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
    state.at = 0;
    state.piece = null;
    pip.setMood('neutral');
    pip.point(null);
    sub.textContent = 'Ask whenever you like.';
    paintLadder();
    paintTalk();
    marks([]);
  }

  /** The position of a guidance being worked out: its searches go on whatever the comment does. */
  const guiding = () => (state.busy && state.fen ? [state.fen] : []);

  function clearComment() {
    state.cseq += 1;
    o.engine()?.keepTo?.(guiding());
    cmt.hidden = true;
    cmt.replaceChildren();
  }

  let said = ''; // the comment on show, so the grade that agrees with the first look changes nothing
  function paintComment(c, { first = false } = {}) {
    const key = JSON.stringify([state.cseq, c.grade, c.text, c.why]);
    if (!cmt.hidden && cmt.dataset.grade !== 'wait' && key === said) { delete cmt.dataset.first; return; }
    said = key;
    const open = !!cmt.querySelector('.gc-why:not([hidden])'); // "Why?" stays open when the grade corrects the words
    if (first) cmt.dataset.first = ''; else delete cmt.dataset.first;
    const chip = el('span', `gc-grade gc-grade--${c.grade}`, GRADE_LABEL[c.grade]);
    const text = el('p', 'gc-cmt-text', say(c.text));
    const row = el('div', 'gc-cmt-row', chip, text);
    const kids = [row];
    const actions = el('div', 'gc-cmt-actions');
    let whyList = null;
    if (c.why.length) {
      whyList = el('ul', 'gc-why');
      whyList.hidden = !open;
      whyList.id = `gc-why-${state.cseq}`;
      for (const w of c.why) whyList.append(el('li', null, say(w)));
      const why = el('button', 'btn btn--ghost gc-why-btn', open ? 'Hide' : 'Why?');
      why.type = 'button';
      why.setAttribute('aria-expanded', String(open));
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
    if (!state.steps.length) { pip.setMood(c.mood); pip.talk(c.text); }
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
    ce.keepTo?.([fen, after, ...guiding()]);
    let c = null;
    try {
      // the grade is the shared rule's (../engine/grade.js): the move against the best one inside one search
      let settled = false;
      const grading = ce.grade ? ce.grade(fen, uci).catch(() => null) : Promise.resolve(null);
      // a first look is said at once and corrected by the grade (#416)
      ce.look?.(fen, uci).then((first) => {
        const f = first && !settled && seq === state.cseq ? moveComment({ fen, uci, before: null, graded: first, scores: o.scores }) : null;
        if (f) paintComment(f, { first: true });
      }).catch(() => {});
      const graded = await grading;
      // the views of both positions are only needed when there is no grade to go by
      const [before, afterView] = graded ? [null, null] : await Promise.all([ce.view(fen), ce.view(after)]);
      settled = true;
      c = moveComment({ fen, uci, before, after: afterView, graded, scores: o.scores });
    } catch { c = null; }
    if (seq !== state.cseq) return null;
    if (!c) { clearComment(); return null; }
    paintComment(c);
    return c;
  }

  ask.addEventListener('click', guide);
  fab.addEventListener('click', async () => {
    const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches || document.documentElement.dataset.motion === 'reduce';
    // From a dock under the board, scroll no further than it takes, so the board stays in sight.
    const show = () => root.scrollIntoView({ block: dock ? 'nearest' : 'start', behavior: reduce ? 'auto' : 'smooth' });
    const p = guide();
    show();
    await p;
    if (dock) show(); // the card has grown with the words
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
  setFolded(state.folded);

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
