// Pip, the coach (#341): an original character drawn here as inline SVG, a small white pawn with a face,
// an orange scarf and one arm it points at the board with. No copied art.
//
//   const pip = createCharacter({ label: 'Your coach' });
//   host.append(pip.el);
//   pip.setMood('pleased');          // neutral | thinking | pleased | concerned | surprised
//   pip.talk(text);                  // the mouth moves for about as long as the sentence takes to read
//   pip.point(target | null);        // the arm and eyes point at an element's centre, or at the point a
//                                    // function gives ({x, y}: a square of the board, squareSpot), or rest
//   pip.destroy();
//
// Idle life is CSS only (coach.css): a blink every few seconds and a slow small head tilt, both off under
// reduced motion, where the mouth does not move either. The drawing reads its colours from custom
// properties, so it follows the light and dark themes.

const SVG = 'http://www.w3.org/2000/svg';

export const MOODS = Object.freeze(['neutral', 'thinking', 'pleased', 'concerned', 'surprised']);

/** The older coach's moods (../lessons/coach.js) as Pip's: a step can carry either. */
const ALIAS = { talk: 'neutral', ask: 'thinking', warn: 'concerned', cheer: 'pleased' };
export const moodOf = (mood) => (MOODS.includes(mood) ? mood : ALIAS[mood] ?? 'neutral');

/** How long the mouth moves for a sentence: about 14 characters a second, between 0.6 and 2.8 seconds. */
export const talkMs = (text) => Math.max(600, Math.min(2800, Math.round(String(text ?? '').length * 70)));

/** The shoulder, in the drawing's units: the arm turns about it. */
export const SHOULDER = Object.freeze({ x: 37, y: 88 });
/** The arm's rest angle and the angles it may point within (degrees, 0 is straight left, positive turns it up). */
export const REST = -42;
const MIN_ANGLE = -110;
const MAX_ANGLE = 110;

/**
 * The arm's angle to point from the shoulder (sx, sy) at (tx, ty), screen pixels: 0 points left, positive
 * turns it up, negative down. Clamped to what the arm can reach; a target to the right is pointed at over the head.
 */
export function armAngle(sx, sy, tx, ty) {
  const dx = tx - sx;
  const dy = ty - sy;
  if (Math.hypot(dx, dy) < 1) return REST;
  // rotate(a) turns the arm's own direction (-1, 0) to (-cos a, -sin a) on screen (y down).
  const a = (Math.atan2(-dy, -dx) * 180) / Math.PI;
  return Math.round(Math.max(MIN_ANGLE, Math.min(MAX_ANGLE, a))) + 0; // + 0: never -0
}

const MARKUP = `
  <ellipse class="ch-ground" cx="60" cy="114" rx="30" ry="3.5"/>
  <g class="ch-body">
    <path class="ch-fill ch-line" d="M28 113c-3 0-5-2.4-4.4-5.3 1.4-6.6 7-10.6 14.4-12.2h44c7.4 1.6 13 5.6 14.4 12.2.6 2.9-1.4 5.3-4.4 5.3Z"/>
    <path class="ch-fill ch-line" d="M45 80c-.4 7-3 11.6-7.2 15.5h44.4C78 91.6 75.4 87 75 80Z"/>
    <path class="ch-shade" d="M71 82.5c.8 5.4 2.6 9.2 5.8 12.4h-5.6c-2.4-3.4-3.6-7.2-4-12.4Z"/>
    <path class="ch-shade" d="M85 99.5c3.4 1.6 5.6 4 6.2 7.6.3 1.6-.8 2.9-2.4 2.9h-5.4c1.3-3.6 1.8-7 1.6-10.5Z"/>
  </g>
  <g class="ch-arm-r"><path class="ch-limb-o" d="M82.6 88.4q5.6 1.6 7.4 6.6"/><path class="ch-limb" d="M82.6 88.4q5.6 1.6 7.4 6.6"/></g>
  <g class="ch-head">
    <path class="ch-fill ch-line" d="M60 15c15.5 0 28 12 28 27.4 0 12-7.6 22-18.4 25.8v3.8H50.4v-3.8C39.6 64.4 32 54.4 32 42.4 32 27 44.5 15 60 15Z"/>
    <path class="ch-shade" d="M77 25c5.6 4.6 8.8 10.6 8.8 17.4 0 9.8-6 18.2-15 21.6l-1.2-2.4c7.6-3.8 12-10.8 12-19.2 0-6.6-1.8-12-4.6-17.4Z"/>
    <path class="ch-tuft" d="M58 15.4c-1.6-4.6.6-8.6 5.4-9.4-2 2.4-2.2 4.8-1 7.2 1.8-1.6 4.2-2 6.4-1.2-3 1-4.6 2.6-5.4 4.4Z"/>
    <g class="ch-cheeks"><ellipse cx="43.5" cy="51" rx="4.6" ry="2.8"/><ellipse cx="76.5" cy="51" rx="4.6" ry="2.8"/></g>
    <g class="ch-look">
      <g class="ch-eyes">
        <g class="e-open"><ellipse cx="50" cy="41" rx="3.6" ry="4.6"/><ellipse cx="70" cy="41" rx="3.6" ry="4.6"/>
          <circle class="ch-glint" cx="51.3" cy="39.2" r="1.25"/><circle class="ch-glint" cx="71.3" cy="39.2" r="1.25"/></g>
        <g class="e-wide"><ellipse cx="50" cy="40.5" rx="4.4" ry="5.6"/><ellipse cx="70" cy="40.5" rx="4.4" ry="5.6"/>
          <circle class="ch-glint" cx="51.6" cy="38.4" r="1.5"/><circle class="ch-glint" cx="71.6" cy="38.4" r="1.5"/></g>
        <path class="e-happy ch-stroke" d="M46 42.5q4-5 8 0M66 42.5q4-5 8 0"/>
      </g>
    </g>
    <g class="ch-brows ch-stroke">
      <path class="b-neutral" d="M46 32.5q4-2 8-.6M66 31.9q4-1.4 8 .6"/>
      <path class="b-thinking" d="M46 33.4q4-1 8 .2M66 30.2q4-2.6 8-.4"/>
      <path class="b-pleased" d="M46 32q4-2.6 8-.8M66 31.2q4-1.8 8 .8"/>
      <path class="b-concerned" d="M46 33.6q4-.6 8-3M66 30.6q4 2.4 8 3"/>
      <path class="b-surprised" d="M46 29.4q4-2.6 8-.8M66 28.6q4-1.8 8 .8"/>
    </g>
    <g class="ch-mouth">
      <path class="m-neutral ch-stroke" d="M54.5 52.5q5.5 4 11 0"/>
      <path class="m-thinking ch-stroke" d="M56 54q4 .8 8-1.2"/>
      <path class="m-pleased ch-mouth-fill ch-stroke" d="M52.6 51.4q7.4 1.4 14.8 0-1.2 7-7.4 7t-7.4-7Z"/>
      <path class="m-concerned ch-stroke" d="M54.6 55.4q5.4-3.4 10.8 0"/>
      <ellipse class="m-surprised ch-mouth-fill ch-stroke" cx="60" cy="54.6" rx="3" ry="3.6"/>
      <ellipse class="m-talk ch-mouth-fill ch-stroke" cx="60" cy="54" rx="4.2" ry="3.2"/>
    </g>
    <path class="ch-scarf" d="M47.6 68.6c8.2 3.6 16.6 3.6 24.8 0 1.6-.7 3.4.4 3.4 2.2v3.4c0 1.2-.8 2.3-2 2.7-9.2 3.2-18.4 3.2-27.6 0-1.2-.4-2-1.5-2-2.7v-3.4c0-1.8 1.8-2.9 3.4-2.2Z"/>
    <path class="ch-scarf ch-scarf-tail" d="M66 75.6l3.6 10.8c.4 1.2-.4 2.4-1.6 2.6l-3.4.4c-1.2.1-2.2-.7-2.4-1.9l-1.2-10.4Z"/>
  </g>
  <g class="ch-arm">
    <path class="ch-limb-o" d="M37 88H15"/><path class="ch-limb" d="M38 88H15"/>
    <circle class="ch-hand ch-fill ch-line" cx="12.6" cy="88" r="4.8"/>
  </g>`;

/** The point to aim at: an element's centre, or what a function gives ({x, y} in client pixels, or null). */
function targetPoint(target) {
  if (typeof target === 'function') return target() ?? null;
  if (!target.isConnected) return null;
  const r = target.getBoundingClientRect();
  return r.width ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null;
}

/** Where the eyes look (drawing units, at most 2.2 from centre) and how far the head leans (degrees), from the eyes toward (tx, ty). */
export function gazeOf(ex, ey, tx, ty) {
  const dx = tx - ex;
  const dy = ty - ey;
  const d = Math.hypot(dx, dy);
  if (d < 1) return { x: 0, y: 0, lean: 0 };
  const r = (n) => Math.round(n * 10) / 10 + 0;
  return { x: r((dx / d) * 2.2), y: r((dy / d) * 1.8), lean: r(Math.max(-6, Math.min(6, (dx / d) * 6))) };
}

/**
 * Pip as an element: {el, setMood, talk, point, stop, destroy, mood}. `label` is the accessible name;
 * the drawing is one image to assistive technology.
 */
export function createCharacter({ label = 'Pip, your coach' } = {}) {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 120 120');
  svg.setAttribute('class', 'pip');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', label);
  svg.setAttribute('focusable', 'false');
  svg.innerHTML = MARKUP;
  svg.dataset.mood = 'neutral';
  svg.style.setProperty('--arm', `${REST}deg`);

  let talkTimer = 0;
  let target = null;
  let frame = 0;

  const aim = () => {
    frame = 0;
    const spot = target && svg.isConnected ? targetPoint(target) : null;
    if (!spot) { svg.style.setProperty('--arm', `${REST}deg`); svg.dataset.pointing = 'false'; return; }
    const box = svg.getBoundingClientRect();
    if (!box.width) return;
    const sx = box.left + (SHOULDER.x / 120) * box.width;
    const sy = box.top + (SHOULDER.y / 120) * box.height;
    svg.style.setProperty('--arm', `${armAngle(sx, sy, spot.x, spot.y)}deg`);
    svg.dataset.pointing = 'true';
    // The eyes look where the arm points, and the head leans a little that way.
    const gaze = gazeOf(box.left + box.width / 2, box.top + (41 / 120) * box.height, spot.x, spot.y);
    svg.style.setProperty('--look-x', `${gaze.x}px`);
    svg.style.setProperty('--look-y', `${gaze.y}px`);
    svg.style.setProperty('--lean', `${gaze.lean}deg`);
  };
  const reaim = () => { if (target && !frame) frame = requestAnimationFrame(aim); };
  addEventListener('resize', reaim);
  addEventListener('scroll', reaim, { passive: true, capture: true });

  const api = {
    el: svg,
    get mood() { return svg.dataset.mood; },
    setMood(mood) { svg.dataset.mood = moodOf(mood); },
    /** Move the mouth while `text` is read; a new sentence restarts it. */
    talk(text) {
      clearTimeout(talkTimer);
      svg.dataset.talking = 'true';
      // A small hop as each new sentence starts (CSS; none under reduced motion).
      svg.classList.remove('is-hop');
      void svg.getBoundingClientRect();
      svg.classList.add('is-hop');
      talkTimer = setTimeout(() => { svg.dataset.talking = 'false'; }, talkMs(text));
    },
    stop() { clearTimeout(talkTimer); svg.dataset.talking = 'false'; },
    /** Point at `element` (null: rest). Called again when the layout changes. */
    point(element) {
      target = element || null;
      if (!target) { svg.style.setProperty('--arm', `${REST}deg`); for (const p of ['--look-x', '--look-y', '--lean']) svg.style.removeProperty(p); svg.dataset.pointing = 'false'; return; }
      reaim();
    },
    destroy() {
      clearTimeout(talkTimer);
      cancelAnimationFrame(frame);
      removeEventListener('resize', reaim);
      removeEventListener('scroll', reaim, { capture: true });
      svg.remove();
    },
  };
  return api;
}
