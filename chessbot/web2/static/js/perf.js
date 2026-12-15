// Speed measurement, shown under Settings > "Show speed measurements" and in
// the console as chessbotPerf.summary().
//
//   move      : your move, from the input event (the drop, the click on the
//               target square, or the typed move's submit) to the next frame,
//               the one that shows the move; also split by drag, click, typed.
//   thinking  : the opponent's time on the server, from your move reaching the
//               server to its answer (sent by the server with the state).
//   delivery  : from the server building that state to the page receiving it.
//   drawing   : from the page receiving the answer to the next frame.
//   dropped   : frames missed while the last animation ran.
//   lift      : picking up a piece, from the pointer-down event to the next
//               frame (the first that shows the piece lifted under the pointer).
//   dragDropped: frames missed while a piece was held and dragged.
//   evaluation: the server's time for the evaluation bar's last value (its own
//               thread and engine, so it never sits on the move path).
//   Pointer down / up / key press (the browser's own Event Timing API): from the
//               input to the next paint, as the browser measures it. The API only
//               reports events that took 16 ms or longer, so the count n is the
//               number of slow ones; no entries means every input was painted in
//               under a frame (or the browser has no Event Timing).
//   Long frames : long animation frames (or, in browsers without them, long tasks,
//               50 ms or more) seen since the page loaded; worst and count.
// A frame is counted when its requestAnimationFrame callback runs, just before
// the browser paints what was changed for it; performance.now() is read inside
// the callback (its argument is the frame's start, which can be earlier).

const LIMIT = 200;
const samples = {
  move: [], drag: [], click: [], typed: [], thinking: [], delivery: [], drawing: [], dropped: [], evaluation: [],
  lift: [], dragDropped: [], dragFrames: [], evDown: [], evUp: [], evKey: [], longFrames: [],
};
const LIMITS = { evDown: 50, evUp: 50, evKey: 50, longFrames: 50 }; // the last 50 of each
const listeners = new Set();

function record(kind, value) {
  const list = samples[kind];
  list.push(value);
  if (list.length > (LIMITS[kind] || LIMIT)) list.shift();
  for (const fn of listeners) fn();
}

/** Your move: from ``start`` (an event timestamp) to the next frame. ``how`` is drag, click or typed. */
export function moveDrawn(how, start) {
  requestAnimationFrame(() => {
    const ms = Math.max(0, performance.now() - start);
    record('move', ms);
    if (samples[how]) record(how, ms);
  });
}

/** How long the server's engine took for the evaluation bar's last value. */
export function evaluationTook(ms) {
  record('evaluation', ms);
}

/** The opponent's reply, received at ``receivedAt`` (performance.now()). */
export function replyDrawn({ thinkMs, madeAt, receivedAt }) {
  if (thinkMs != null) record('thinking', thinkMs);
  if (madeAt) record('delivery', Math.max(0, performance.timeOrigin + receivedAt - madeAt));
  requestAnimationFrame(() => record('drawing', Math.max(0, performance.now() - receivedAt)));
}

/**
 * Count frames missed during an animation of ``ms`` milliseconds: the frame
 * interval is taken as the median gap seen (so it works at 60, 120 or 144 Hz),
 * and a gap of about two or more intervals counts as the frames it skipped.
 */
let watching = 0;
export function watchFrames(ms) {
  if (ms <= 0) return;
  const id = ++watching;
  const gaps = [];
  let last = performance.now();
  const end = last + ms + 34;
  const tick = () => {
    if (id !== watching) return; // a newer animation took over
    const now = performance.now();
    gaps.push(now - last);
    last = now;
    if (now < end) {
      requestAnimationFrame(tick);
      return;
    }
    const sorted = [...gaps].sort((x, y) => x - y);
    const frame = Math.max(4, sorted[Math.floor(sorted.length / 2)]); // the usual frame interval
    const missed = gaps.reduce((n, g) => n + Math.max(0, Math.round(g / frame) - 1), 0);
    record('dropped', missed);
  };
  requestAnimationFrame(tick);
}

/** Picking up a piece: from the pointer-down event to the next frame, the first that shows it lifted. */
export function liftDrawn(start) {
  requestAnimationFrame(() => record('lift', Math.max(0, performance.now() - start)));
}

/**
 * Count frames missed while a piece is held. Call at pointer-down; the returned
 * function ends the count at pointer-up (``moved``: it was a drag, not a click,
 * and only drags are recorded). Same frame rule as watchFrames.
 */
export function watchDrag() {
  const gaps = [];
  let last = performance.now();
  let on = true;
  const tick = () => {
    if (!on) return;
    const now = performance.now();
    gaps.push(now - last);
    last = now;
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  return (moved) => {
    on = false;
    if (!moved || gaps.length < 5) return;
    const sorted = [...gaps].sort((x, y) => x - y);
    const frame = Math.max(4, sorted[Math.floor(sorted.length / 2)]);
    record('dragDropped', gaps.reduce((n, g) => n + Math.max(0, Math.round(g / frame) - 1), 0));
    record('dragFrames', gaps.length);
  };
}

function stats(list) {
  if (!list.length) return null;
  const sorted = [...list].sort((a, b) => a - b);
  const at = (q) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
  return { n: list.length, median: at(0.5), p90: at(0.9), max: sorted[sorted.length - 1], last: list[list.length - 1] };
}

export function summary() {
  return Object.fromEntries(Object.entries(samples).map(([k, v]) => [k, stats(v)]));
}

export function onUpdate(fn) {
  listeners.add(fn);
}

// The browser's own measures, where they exist.
const KINDS = { pointerdown: 'evDown', pointerup: 'evUp', keydown: 'evKey', keyup: 'evKey' };
function observe(type, options, handle) {
  try {
    if (!(PerformanceObserver.supportedEntryTypes || []).includes(type)) return false;
    new PerformanceObserver((list) => list.getEntries().forEach(handle)).observe({ type, ...options });
    return true;
  } catch {
    return false;
  }
}
observe('event', { durationThreshold: 16 }, (e) => {
  const kind = KINDS[e.name];
  if (kind) record(kind, e.duration); // start of the input to the next paint
});
if (!observe('long-animation-frame', {}, (e) => record('longFrames', e.duration))) {
  observe('longtask', {}, (e) => record('longFrames', e.duration));
}

// For checking by hand from the browser console.
window.chessbotPerf = { summary, samples };
