// Latency measurement. Two numbers matter (issue #155):
//   drop   : from the player's drop (the pointer event's timestamp) to the
//            animation frame that draws the moved piece;
//   answer : from the moment the engine's move reaches the page (the event
//            stream message) to the frame that draws it. "server" adds the
//            time from the server building that state to the same frame.
//   dropWork / answerWork: the same, but stopped as soon as the page has
//            updated the board (see workDone), without waiting for a frame.
// A frame is counted when its requestAnimationFrame callback runs, just before
// the browser paints the changes made for it.

const LIMIT = 200;
const samples = { drop: [], answer: [], server: [], dropWork: [], answerWork: [] };
const listeners = new Set();

function record(kind, ms) {
  const list = samples[kind];
  list.push(ms);
  if (list.length > LIMIT) list.shift();
  for (const fn of listeners) fn();
}

/** Measure from ``start`` (a performance.now() time) to the next frame. */
export function untilFrame(kind, start, serverMadeAt = null) {
  requestAnimationFrame(() => {
    // performance.now(), not the callback's argument: that is the frame's start
    // time, which can be earlier than work done for this very frame.
    const now = performance.now();
    record(kind, Math.max(0, now - start));
    if (serverMadeAt) record('server', Math.max(0, performance.timeOrigin + now - serverMadeAt));
  });
}

/**
 * The page's own work, measured at once: from ``start`` to now, after forcing
 * the browser to compute styles for the change. It does not wait for a frame,
 * so it is meaningful even when the page is in the background and frames are
 * throttled; the frame figure adds at most one frame interval to it.
 */
export function workDone(kind, start, element) {
  if (element) element.getBoundingClientRect(); // style and layout for the new position
  record(kind, Math.max(0, performance.now() - start));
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

// For checking by hand from the browser console.
window.chessbotPerf = { summary, samples };
