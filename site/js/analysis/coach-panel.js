// The coach card of the analysis board (#310, redrawn for #341): Pip (../coach/character.js) and a speech
// bubble that says one short sentence at a time, drawing on the board what each sentence is about.
// "Next" goes to the next sentence (and then to the next topic), "Why?" says one level more, "Show me"
// plays the idea on the board. The chips jump between topics: the position, each engine move, a piece the
// player asked about. The card folds to Pip's face. It holds no chess knowledge: the scripts come from
// scripts.js, built from explain.js, myopenings.js and pieceinfo.js.
//
// It keeps the panel API coach-flow.js drives (say, setSteps, setNote, mode, step) and adds:
//   speak(scripts, {key, lead})  topics given as scripts directly       marks  {fen, list} to draw now
//   setLead(script | null)       a topic kept in front of the steps (the verdict on a move in prep)

import { createCharacter } from '../coach/character.js';
import { focusSquare } from '../coach/pointing.js';
import { pieces } from '../lessons/coach.js';
import { scriptOf } from './scripts.js';
import { evalText } from './depth.js';

const el = (tag, cls, ...kids) => {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  for (const k of kids) if (k !== null && k !== undefined) node.append(k);
  return node;
};

/** A sentence with its moves and squares set apart (so "3.Bc4" reads as one word). */
function words(text) {
  const frag = document.createDocumentFragment();
  for (const p of pieces(text)) frag.append(p.san ? el('span', 'san', p.text) : document.createTextNode(p.text));
  return frag;
}

const MOOD_OF_TONE = { good: 'pleased', bad: 'concerned' };

/**
 * createCoachPanel(root, {onSelect, onShow, onHide, onAsk, pointAt})
 *   onSelect()        what the coach points at changed: the page redraws the marks (panel.marks)
 *   onShow(script)    "Show me": play script.show from script.fen on the board
 *   onHide(hidden)    folded to the face, or opened
 *   onAsk(on)         the "ask about a piece" button was pressed (the page listens for the piece)
 *   ids               what the ids inside the card begin with, when a page has two cards ("coach": #coach-face)
 *   pointAt(square)   what Pip points at for a square ("e4", or null): an element or a function giving a point
 */
export function createCoachPanel(root, { onSelect = () => {}, onShow = () => {}, onHide = () => {}, onAsk = () => {}, pointAt = () => null, ids = 'coach' }) {
  const $ = (s) => root.querySelector(s.replace('#coach-', `#${ids}-`));
  const pip = createCharacter();
  $('#coach-face').append(pip.el);
  const model = { topics: [], lead: null, index: 0, at: 0, deep: false, mode: 'explain', hidden: false, note: null, busy: false, asking: false, fresh: false };

  const topics = () => (model.lead ? [model.lead, ...model.topics] : model.topics);
  const current = () => topics()[model.index] ?? null;
  const said = () => {
    const t = current();
    if (!t) return [];
    return model.deep ? [...t.lines, ...t.deeper] : t.lines;
  };
  const sentence = () => said()[model.at] ?? null;

  function renderBubble() {
    const t = current();
    const bubble = $('#coach-bubble');
    bubble.classList.toggle('is-busy', model.busy);
    const title = $('#coach-title');
    const lines = $('#coach-lines');
    if (!t) {
      title.replaceChildren(el('span', 'coach-topic', model.asking ? 'Ask about a piece' : 'Coach'));
      lines.replaceChildren(el('p', 'coach-say is-now', words(model.asking ? 'Click a piece on the board and I\u2019ll tell you what it does.' : (model.note ?? 'Thinking.'))));
      pip.setMood(model.asking ? 'thinking' : model.busy ? 'thinking' : 'neutral');
      $('#coach-note').hidden = true;
      return;
    }
    title.replaceChildren(...[el('span', 'coach-topic', words(t.title)), t.score ? el('span', 'coach-score', evalText(t.score)) : null].filter(Boolean));
    const list = said();
    lines.replaceChildren(...list.slice(0, model.at + 1).map((s, i) => {
      const p = el('p', `coach-say tone-${s.tone}${i === model.at ? ' is-now' : ' is-past'}${i === model.at && model.fresh ? ' is-new' : ''}`, words(s.text));
      return p;
    }));
    const now = sentence();
    pip.setMood(now ? MOOD_OF_TONE[now.tone] ?? t.mood : t.mood);
    const note = $('#coach-note');
    const onLead = model.lead && model.index === 0; // the note is about the steps, not the verdict in front of them
    note.hidden = !model.note || onLead;
    note.textContent = onLead ? '' : model.note ?? '';
  }

  function renderChips() {
    const box = $('#coach-chips');
    const all = topics();
    box.replaceChildren(...all.map((t, i) => {
      const b = el('button', 'chip', el('span', 'chip-name', t.chip ?? t.title), t.chipScore ? el('span', 'chip-eval', t.chipScore) : null);
      b.type = 'button';
      b.dataset.index = String(i);
      b.title = t.title;
      if (i === model.index) b.setAttribute('aria-current', 'step');
      return b;
    }));
    box.hidden = all.length < 2;
  }

  function renderFoot() {
    const t = current();
    const list = said();
    const lastSentence = model.at >= list.length - 1;
    const lastTopic = model.index >= topics().length - 1;
    const next = $('#coach-next');
    next.disabled = !t || (lastSentence && lastTopic);
    next.querySelector('span').textContent = t && lastSentence && !lastTopic ? `Next: ${topics()[model.index + 1].chip ?? 'more'}` : 'Next';
    $('#coach-why').hidden = !t || model.deep || !t.deeper.length;
    $('#coach-show').hidden = !t?.show?.length;
    $('#coach-count').textContent = t && list.length > 1 ? `${model.at + 1}/${list.length}` : '';
  }

  function render() {
    root.dataset.open = String(!model.hidden);
    $('#coach-body').hidden = model.hidden;
    const face = $('#coach-face');
    face.setAttribute('aria-expanded', String(!model.hidden));
    face.setAttribute('aria-label', model.hidden ? 'Open the coach' : 'Fold the coach');
    face.dataset.tip = model.hidden ? 'Open the coach' : 'Fold the coach';
    $('#coach-ask').setAttribute('aria-pressed', String(model.asking));
    renderBubble();
    renderChips();
    renderFoot();
    model.fresh = false;
  }

  /** The sentence on show changed: Pip says it, points at the board when it draws something, and the page redraws. */
  function spoke() {
    const s = sentence();
    if (s) {
      pip.talk(s.text);
      // Pip points at the square the sentence is about (where its first arrow lands, or its ring).
      pip.point(s.marks?.length ? pointAt(focusSquare(s.marks)) : null);
      $('#coach-announce').textContent = s.text;
    } else pip.point(null);
    onSelect();
  }

  function goTo(index, at = 0, { deep = false, speak = true } = {}) {
    model.index = Math.max(0, Math.min(topics().length - 1, index));
    model.at = at;
    model.deep = deep;
    model.fresh = speak;
    render();
    if (speak) spoke(); else onSelect();
  }

  $('#coach-next').addEventListener('click', () => {
    if (model.at < said().length - 1) { model.at += 1; model.fresh = true; render(); spoke(); return; }
    if (model.index < topics().length - 1) goTo(model.index + 1);
  });
  $('#coach-why').addEventListener('click', () => {
    const t = current();
    if (!t?.deeper.length) return;
    model.deep = true;
    model.at = t.lines.length;
    model.fresh = true;
    render();
    spoke();
  });
  $('#coach-show').addEventListener('click', () => { const t = current(); if (t?.show) onShow(t); });
  $('#coach-chips').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-index]');
    if (b) goTo(Number(b.dataset.index));
  });
  $('#coach-face').addEventListener('click', () => { model.hidden = !model.hidden; if (model.hidden) setAsking(false); render(); onHide(model.hidden); });
  $('#coach-ask').addEventListener('click', () => { setAsking(!model.asking); onAsk(model.asking); });

  function setAsking(on) {
    if (model.asking === on) return;
    model.asking = on;
    if (on) { model.lead = null; model.topics = []; model.index = 0; model.at = 0; model.note = null; model.busy = false; }
    render();
    if (on) spoke();
  }

  /** Show `steps` (explain.js steps or scripts); stay on the topic with `key` when it is still there. */
  function setTopics(list, { key = null, note = null, busy = false } = {}) {
    if (model.asking) return;
    const was = current();
    model.topics = list.map((s) => (s.lines ? s : scriptOf(s)));
    model.note = note;
    model.busy = busy;
    const wanted = key ?? was?.key;
    const i = topics().findIndex((t) => t.key === wanted && t.kind === (was?.kind ?? t.kind));
    if (i >= 0 && was && topics()[i].key === was.key && !key) {
      // The same topic rewritten by a deeper search: keep the place, say nothing new.
      const max = (model.deep ? topics()[i].lines.length + topics()[i].deeper.length : topics()[i].lines.length) - 1;
      model.index = i;
      model.at = Math.min(model.at, Math.max(0, max));
      render();
      onSelect();
      return;
    }
    goTo(i >= 0 ? i : 0);
  }

  return {
    get mode() { return model.mode; },
    get hidden() { return model.hidden; },
    get asking() { return model.asking; },
    /** The topic on show, in the shape coach-flow.js reads ({key, kind}). */
    get step() { return current(); },
    get steps() { return topics(); },
    /** What to draw now: the marks of the sentence on show, for the position `fen` they are about. */
    get marks() { const t = current(); return t ? { fen: t.fen, list: sentence()?.marks ?? [] } : { fen: null, list: [] }; },
    setMode(mode) { model.mode = mode; render(); },
    setHidden(hidden) { model.hidden = hidden; render(); },
    setAsking,
    setSteps: setTopics,
    speak: setTopics,
    setLead(script) { model.lead = script; if (script) goTo(0); else { model.index = 0; render(); onSelect(); } },
    say(note, { busy = false } = {}) {
      if (model.asking) return;
      model.topics = [];
      model.index = 0;
      model.at = 0;
      model.note = note;
      model.busy = busy;
      if (model.lead) { render(); onSelect(); return; }
      render();
      pip.point(null);
      onSelect();
    },
    setNote(note) { model.note = note; renderBubble(); },
    /** A piece was asked about: its script goes on show at once. */
    answer(script) { model.asking = false; model.lead = null; model.topics = [script]; model.note = null; model.busy = false; goTo(0); },
    setMood(mood) { pip.setMood(mood); },
    pip,
    root,
  };
}
