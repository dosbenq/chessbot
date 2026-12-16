// Motion for the board: design tokens read at the moment of use, a cubic-bezier
// evaluator so the board always knows where a moving piece is on screen, and a
// small wrapper around the Web Animations API.
//
// Rules from docs/site/design.md, "Motion":
//  * only transform and opacity animate;
//  * every animation can be interrupted: the next one starts from the current
//    on-screen position, computed here from the running animation's own clock
//    (no style or layout read), never from the old end point;
//  * a duration of 0 ms (reduced motion) means "set the end state now".

const root = document.documentElement;

/** A token's raw value, read now (so a theme or motion change applies at once). */
export function token(name, el = root) {
  return getComputedStyle(el).getPropertyValue(name).trim();
}

/** A duration token in milliseconds ("180ms", "0.18s" or "0"). */
export function durationMs(name, el = root) {
  const v = token(name, el);
  const n = parseFloat(v);
  if (!Number.isFinite(n)) return 0;
  return v.endsWith('ms') ? n : v.endsWith('s') ? n * 1000 : n;
}

/** A unitless geometry token (a fraction of one square), or a px token as a number. */
export function number(name, el = root) {
  const n = parseFloat(token(name, el));
  return Number.isFinite(n) ? n : 0;
}

/** Duration and easing for one job, e.g. motionFor('move') reads --dur-move and --ease-move. */
export function motionFor(job, el = root) {
  const dur = durationMs(`--dur-${job}`, el);
  const easing = token(`--ease-${job}`, el) || token('--ease-standard', el) || 'linear';
  return { dur, easing };
}

// ------------------------------------------------------------- cubic-bezier

const cache = new Map();

/** y(x) for a CSS easing string; supports cubic-bezier(...) and linear. */
export function easingFn(easing) {
  if (cache.has(easing)) return cache.get(easing);
  const m = /cubic-bezier\(([^)]+)\)/.exec(easing);
  let fn = (t) => t;
  if (m) {
    const [x1, y1, x2, y2] = m[1].split(',').map(Number);
    fn = bezier(x1, y1, x2, y2);
  }
  cache.set(easing, fn);
  return fn;
}

function bezier(x1, y1, x2, y2) {
  const cx = 3 * x1, bx = 3 * (x2 - x1) - cx, ax = 1 - cx - bx;
  const cy = 3 * y1, by = 3 * (y2 - y1) - cy, ay = 1 - cy - by;
  const sx = (t) => ((ax * t + bx) * t + cx) * t;
  const sy = (t) => ((ay * t + by) * t + cy) * t;
  const dx = (t) => (3 * ax * t + 2 * bx) * t + cx;
  return (x) => {
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    let t = x;
    for (let i = 0; i < 8; i++) { // Newton's method; falls back to bisection when flat
      const err = sx(t) - x;
      if (Math.abs(err) < 1e-6) return sy(t);
      const d = dx(t);
      if (Math.abs(d) < 1e-6) break;
      t -= err / d;
    }
    let lo = 0, hi = 1;
    t = x;
    for (let i = 0; i < 32; i++) {
      const v = sx(t);
      if (Math.abs(v - x) < 1e-6) break;
      if (v < x) lo = t; else hi = t;
      t = (lo + hi) / 2;
    }
    return sy(t);
  };
}

// --------------------------------------------------------------- positions

/** Transform for a piece-sized element at board position (x, y), in squares. */
export const at = (x, y) => `translate(${+(x * 100).toFixed(3)}%,${+(y * 100).toFixed(3)}%)`;

/**
 * Slide ``el`` from ``from`` to ``to`` (both {x, y} in squares). The element's
 * resting transform is written first, so when the animation ends (or is
 * cancelled) the element is already where it belongs. Any slide already
 * running on the element is replaced; pass its current position as ``from``.
 */
export function slide(el, from, to, { dur, easing }, onDone) {
  stopSlide(el);
  el.style.transform = at(to.x, to.y);
  if (dur <= 0 || (from.x === to.x && from.y === to.y)) {
    if (onDone) onDone();
    return null;
  }
  const anim = el.animate(
    [{ transform: at(from.x, from.y) }, { transform: at(to.x, to.y) }],
    { duration: dur, easing },
  );
  el._slide = { anim, from, to, dur, ease: easingFn(easing) };
  el.classList.add('is-moving');
  anim.onfinish = () => {
    if (el._slide && el._slide.anim === anim) {
      el._slide = null;
      el.classList.remove('is-moving');
    }
    if (onDone) onDone();
  };
  return anim;
}

/** Cancel a running slide; the element shows its resting transform. */
export function stopSlide(el) {
  const s = el._slide;
  if (!s) return;
  el._slide = null;
  s.anim.onfinish = null;
  s.anim.cancel();
  el.classList.remove('is-moving', 'is-returning');
}

/**
 * Where ``el`` is on screen right now, in squares, or ``rest`` when it is not
 * sliding. Computed from the animation's own clock and curve, so nothing is
 * read from the layout.
 */
export function currentPos(el, rest) {
  const s = el._slide;
  if (!s) return rest;
  const t = s.anim.currentTime;
  if (t == null) return s.from;
  const k = s.ease(Math.min(1, Math.max(0, t / s.dur)));
  return { x: s.from.x + (s.to.x - s.from.x) * k, y: s.from.y + (s.to.y - s.from.y) * k };
}

/** Fade ``el`` out, then remove it. ``dur`` 0 removes it now. */
export function fadeOutAndRemove(el, { dur, easing }) {
  el.classList.add('is-leaving');
  if (dur <= 0) { el.remove(); return; }
  const anim = el.animate([{ opacity: 1 }, { opacity: 0 }], { duration: dur, easing, fill: 'forwards' });
  anim.onfinish = () => el.remove();
}

/** Fade ``el`` in from transparent. */
export function fadeIn(el, { dur, easing }) {
  if (dur <= 0) return null;
  return el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: dur, easing });
}
