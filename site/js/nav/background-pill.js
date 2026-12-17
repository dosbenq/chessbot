// The small status pill for background analysis (CB-34, #245), shown in the shared header.
// attachPill(slot) starts the runner (js/app/background.js) and keeps the pill in step with it.
// Hidden when there is nothing to say. The text lives in describe() of background.js.

import { describe } from '../app/background.js';

const PAUSE = '<path d="M7 5v10M13 5v10"/>';
const PLAY = '<path d="M7 4.5v11l8-5.5Z"/>';
const CLOSE = '<path d="M5.5 5.5l9 9M14.5 5.5l-9 9"/>';
const SVG = 'http://www.w3.org/2000/svg';

function svg(inner) {
  const s = document.createElementNS(SVG, 'svg');
  s.setAttribute('viewBox', '0 0 20 20');
  s.setAttribute('aria-hidden', 'true');
  s.setAttribute('fill', 'none');
  s.setAttribute('stroke', 'currentColor');
  s.setAttribute('stroke-width', '1.5');
  s.setAttribute('stroke-linecap', 'round');
  s.setAttribute('stroke-linejoin', 'round');
  s.innerHTML = inner;
  return s;
}

/** The pill's element; empty and hidden until attachPill gives it a runner. */
export function createPill() {
  const el = document.createElement('div');
  el.className = 'bg-pill';
  el.hidden = true;
  const text = document.createElement('span');
  text.className = 'bg-text';
  const short = document.createElement('span');
  short.className = 'bg-short';
  short.setAttribute('aria-hidden', 'true');
  const track = document.createElement('span');
  track.className = 'bg-track';
  track.setAttribute('aria-hidden', 'true');
  const fill = document.createElement('span');
  fill.className = 'bg-fill';
  track.append(fill);
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'bg-btn';
  // Announced politely, and only when the phase changes: counting up is not read out game by game.
  const live = document.createElement('span');
  live.className = 'bg-live';
  live.setAttribute('role', 'status');
  el.append(text, short, track, button, live);
  return { el, text, short, fill, button, live };
}

/** Start background analysis for this page and wire the pill. Returns the runner, or null when it cannot start. */
export async function attachPill(pill, { passive = false, options = {} } = {}) {
  let mod;
  try { mod = await import('../app/background.js'); } catch { return null; }
  const runner = mod.createBackground({ passive, ...options });
  let phase = '';
  let action = null;
  runner.subscribe((s) => {
    const d = describe(s);
    pill.el.hidden = !d.visible;
    pill.el.dataset.phase = s.phase;
    pill.el.title = s.phase === 'error' ? s.note : '';
    pill.text.textContent = d.text;
    pill.short.textContent = d.short;
    pill.fill.style.width = d.progress === null ? '0%' : `${Math.round(d.progress * 100)}%`;
    pill.el.classList.toggle('has-progress', d.progress !== null);
    pill.button.hidden = !(d.toggle || d.dismiss);
    action = d.toggle || (d.dismiss ? 'dismiss' : null);
    pill.button.replaceChildren(svg(action === 'resume' ? PLAY : action === 'dismiss' ? CLOSE : PAUSE));
    pill.button.setAttribute('aria-label', action === 'resume' ? 'Resume background analysis' : action === 'dismiss' ? 'Dismiss' : 'Pause background analysis');
    if (s.phase !== phase) { phase = s.phase; pill.live.textContent = d.text; }
  });
  pill.button.addEventListener('click', () => {
    if (action === 'pause') runner.pause();
    else if (action === 'resume') runner.resume();
    else if (action === 'dismiss') runner.dismiss();
  });
  runner.start();
  return runner;
}
