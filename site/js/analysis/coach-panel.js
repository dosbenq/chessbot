// The coach card of the analysis board (#310): the avatar and speech bubble of the lessons page
// (../lessons/coach.js, used as it is), the chips that jump between the coach's steps, and Back and Next.
// It holds no chess knowledge: it shows the steps explain.js built and tells the page what was chosen.

import { createAvatar, pieces, sentences } from '../lessons/coach.js';
import { evalText } from './depth.js';

const el = (tag, cls, ...kids) => {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  for (const k of kids) node.append(k);
  return node;
};

/** A text with its moves set apart (so "3.Bc4" reads as one word), a sentence at a time. */
function say(text, startAt = 0) {
  const frag = document.createDocumentFragment();
  const parts = sentences(text);
  parts.forEach((s, i) => {
    const span = el('span', 'say');
    span.style.setProperty('--i', String(startAt + i));
    for (const piece of pieces(s)) span.append(piece.san ? el('span', 'san', piece.text) : document.createTextNode(piece.text));
    frag.append(span, i < parts.length - 1 ? ' ' : '');
  });
  return frag;
}

/** The plain text of a step, for the screen reader. */
export const plainText = (step) => `${step.title}. ${step.paras.map((p) => `${p.label ? `${p.label}: ` : ''}${p.text}`).join(' ')}`;

/**
 * createCoachPanel(root, {onSelect, onPlay, onMode, onHide})
 *   root      the #coach section
 *   onSelect(step)   the step on show changed (by Back, Next, a chip or new steps)
 *   onPlay(uci)      "Play it" on a step that is a move
 *   onMode(mode)     'explain' or 'opening'
 *   onHide(hidden)
 */
export function createCoachPanel(root, { onSelect, onPlay, onMode, onHide }) {
  const $ = (s) => root.querySelector(s);
  const avatar = createAvatar();
  $('#coach-face').append(avatar);
  const model = { steps: [], index: 0, mode: 'explain', hidden: false, note: null, busy: false, speak: false };

  const current = () => model.steps[model.index] ?? null;

  function renderBubble() {
    const bubble = $('#coach-bubble');
    const step = current();
    bubble.classList.toggle('is-busy', model.busy);
    if (!step) {
      bubble.replaceChildren(el('p', 'coach-note', model.note ?? 'Thinking.'));
      avatar.dataset.mood = 'talk';
      return;
    }
    const kids = [];
    const head = el('h3', 'coach-title', el('span', 'san', step.title));
    if (step.score) head.append(el('span', 'coach-score t-mono', evalText(step.score)));
    kids.push(head);
    let n = 0;
    for (const para of step.paras) {
      const p = el('p', `coach-para${para.mono ? ' coach-para--line' : ''}${para.label ? ` coach-para--${para.label.toLowerCase().replace(/\W+/g, '-')}` : ''}`);
      if (para.label) p.append(el('b', 'coach-lead', para.label));
      if (para.mono) p.append(el('span', 't-mono', para.text));
      else if (para.items) {
        for (const item of para.items) { p.append(el('span', 'coach-item', say(item, n))); n += sentences(item).length; }
      } else { p.append(say(para.text, n)); n += sentences(para.text).length; }
      kids.push(p);
    }
    if (model.note) kids.push(el('p', 'coach-note', model.note));
    bubble.replaceChildren(...kids);
    bubble.classList.remove('is-speaking');
    if (model.speak) { void bubble.offsetWidth; bubble.classList.add('is-speaking'); model.speak = false; } // the sentences fade in when the person moved the coach, not when a deeper search rewrote them
    avatar.dataset.mood = step.mood ?? 'talk';
  }

  function renderChips() {
    const box = $('#coach-chips');
    box.replaceChildren(...model.steps.map((s, i) => {
      const b = el('button', 'chip');
      b.type = 'button';
      b.dataset.index = String(i);
      b.append(el('span', 'chip-name', s.kind === 'overview' ? (s.title.length > 14 ? 'Overview' : s.title) : s.san));
      if (s.kind !== 'overview' && s.score) b.append(el('span', 'chip-eval t-mono', evalText(s.score)));
      if (i === model.index) b.setAttribute('aria-current', 'step');
      b.title = s.kind === 'overview' ? 'The position' : s.title;
      return b;
    }));
    box.hidden = model.steps.length < 2;
  }

  function renderFoot() {
    const step = current();
    $('#coach-back').disabled = model.index <= 0;
    $('#coach-next').disabled = model.index >= model.steps.length - 1;
    $('#coach-count').textContent = model.steps.length > 1 ? `${model.index + 1} / ${model.steps.length}` : '';
    const play = $('#coach-play');
    play.hidden = !step?.uci;
    if (step?.uci) { play.textContent = `Play ${step.san}`; play.dataset.uci = step.uci; }
  }

  function render() {
    renderBubble();
    renderChips();
    renderFoot();
    root.dataset.open = String(!model.hidden);
    $('#coach-body').hidden = model.hidden;
    const hide = $('#coach-hide');
    hide.textContent = model.hidden ? 'Show' : 'Hide';
    hide.setAttribute('aria-expanded', String(!model.hidden));
    for (const [id, mode] of [['#coach-explain', 'explain'], ['#coach-opening', 'opening']]) $(id).setAttribute('aria-pressed', String(model.mode === mode));
    $('#coach-pick').hidden = model.mode !== 'opening';
  }

  function select(index, { silent = false } = {}) {
    model.index = Math.max(0, Math.min(model.steps.length - 1, index));
    if (!silent) model.speak = true;
    render();
    if (!silent) { $('#coach-announce').textContent = current() ? plainText(current()) : ''; onSelect(current()); }
  }

  $('#coach-back').addEventListener('click', () => select(model.index - 1));
  $('#coach-next').addEventListener('click', () => select(model.index + 1));
  $('#coach-chips').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-index]');
    if (b) select(Number(b.dataset.index));
  });
  $('#coach-play').addEventListener('click', (e) => onPlay(e.currentTarget.dataset.uci));
  $('#coach-explain').addEventListener('click', () => onMode('explain'));
  $('#coach-opening').addEventListener('click', () => onMode('opening'));
  $('#coach-hide').addEventListener('click', () => { model.hidden = !model.hidden; render(); onHide(model.hidden); });

  return {
    get mode() { return model.mode; },
    get hidden() { return model.hidden; },
    get step() { return current(); },
    get steps() { return model.steps; },
    setMode(mode) { model.mode = mode; render(); },
    setHidden(hidden) { model.hidden = hidden; render(); },
    /** Show these steps; stay on the step with `key` when it is still there, else go to the first. */
    setSteps(steps, { key = null, note = null, busy = false } = {}) {
      const was = current()?.key;
      model.steps = steps;
      const wanted = key ?? was;
      const at = steps.findIndex((s) => s.key === wanted);
      model.index = at >= 0 ? at : 0;
      model.note = note;
      model.busy = busy;
      render();
      onSelect(current());
    },
    /** Only a message: no steps yet. */
    say(note, { busy = false } = {}) {
      model.steps = [];
      model.index = 0;
      model.note = note;
      model.busy = busy;
      render();
      onSelect(null);
    },
    /** Change the note under the steps without rebuilding them. */
    setNote(note) { model.note = note; renderBubble(); },
    select,
    root,
  };
}
