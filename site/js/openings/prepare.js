// "Walk me through it" on the repair view (#324): the repaired line and the likeliest deviations, walked one step at a time with the
// coach of the Lessons page. The steps come from repair.js (prepareSteps); this is the board, the coach and the buttons.

import { createAvatar, pieces, sentences, moodFor } from '../lessons/coach.js';

const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

/** A sentence-by-sentence version of ``text`` with the moves set apart (the coach speaks a sentence at a time). */
export function speech(text) {
  return sentences(text).map((s, i) => `<span class="say" style="--i:${i}">${pieces(s).map((p) => (p.san ? `<span class="san">${esc(p.text)}</span>` : esc(p.text))).join('')}</span>`).join(' ');
}

/**
 * @param {object} o
 * @param {Board} o.board
 * @param {object} o.marks
 * @param {HTMLElement} o.host
 * @param {() => boolean} o.reduced
 * @param {(act: string, step: object) => void} o.onAct   'drill' or 'explore' (with the step) or 'done'
 */
export function createPrepare({ board, marks, host, reduced, onAct }) {
  let steps = [];
  let i = 0;
  let on = false;
  let avatar = null;

  function show(k, { animate = true } = {}) {
    i = Math.max(0, Math.min(steps.length - 1, k));
    const s = steps[i];
    marks.clear({ fade: false });
    board.setPosition(s.fen, { animate: animate && !reduced(), lastMove: s.lastMove });
    if (s.arrows.length) marks.set(s.arrows);
    draw();
  }

  function draw() {
    const s = steps[i];
    const last = i === steps.length - 1;
    if (!avatar) avatar = createAvatar();
    avatar.dataset.mood = moodFor({ asking: s.mood === 'ask', answered: s.mood === 'cheer', marks: s.mood === 'warn' ? [{ color: 'red' }] : [] });
    host.innerHTML = `<h3 class="op-h3">Step <span class="t-mono">${i + 1} of ${steps.length}</span></h3>
      <div class="rp-talk"><div class="rp-avatar" id="rp-avatar"></div><div class="rp-bubble" data-kind="${esc(s.kind)}" aria-live="polite">${speech(s.say)}</div></div>
      <div class="rp-dots" role="group" aria-label="Steps">${steps.map((_, k) => `<button type="button" class="rp-dot${k === i ? ' is-on' : ''}${k < i ? ' is-done' : ''}" data-p="go" data-i="${k}" aria-label="Step ${k + 1}" aria-current="${k === i ? 'step' : 'false'}"></button>`).join('')}</div>
      <div class="op-actions">
        <button type="button" class="btn" data-p="back" ${i === 0 ? 'disabled' : ''}>Back</button>
        ${last ? '<button type="button" class="btn btn--primary" data-p="drill">Drill this position</button>' : '<button type="button" class="btn btn--primary" data-p="next">Next</button>'}
        ${s.explore ? '<button type="button" class="btn btn--ghost" data-p="explore">Try it with the engine</button>' : ''}
        <button type="button" class="btn btn--ghost" data-p="done">Leave</button>
      </div>
      <p class="rp-keys-line t-caption">Keys: <kbd>\u2190</kbd> <kbd>\u2192</kbd> to go back and forward, <kbd>Esc</kbd> to leave.</p>`;
    host.querySelector('#rp-avatar').append(avatar);
  }

  host.addEventListener('click', (e) => {
    const b = e.target.closest('[data-p]');
    if (!b || !on) return;
    const p = b.dataset.p;
    if (p === 'next') show(i + 1);
    else if (p === 'back') show(i - 1);
    else if (p === 'go') show(Number(b.dataset.i));
    else if (p === 'drill' || p === 'done') onAct(p, steps[i]);
    else if (p === 'explore') onAct('explore', steps[i]);
  });

  document.addEventListener('keydown', (e) => {
    if (!on || e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.target.closest?.('input, textarea, select, dialog')) return;
    if (e.key === 'ArrowRight') { e.preventDefault(); show(i + 1); host.querySelector('[data-p=next], [data-p=drill]')?.focus({ preventScroll: true }); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); show(i - 1); }
    else if (e.key === 'Escape') onAct('done', steps[i]);
  });

  return {
    start(list) {
      steps = list;
      on = true;
      host.hidden = false;
      board.setMovableColor('none');
      show(0, { animate: false });
      host.querySelector('[data-p=next]')?.focus({ preventScroll: true });
    },
    stop() { on = false; host.hidden = true; host.replaceChildren(); marks.clear({ fade: false }); },
    get active() { return on; },
    get index() { return i; },
    get size() { return steps.length; },
  };
}
