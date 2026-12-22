// The hand-off between the plan and an exercise page (#308).
//
// The plan opens every exercise with ?from=plan&step=<step id>&item=<exercise id>.
// An exercise page (the replay page, the puzzles, the lessons) calls these two
// functions so that finishing one points on to the next, not to a dead end.
//
//   planReturn(params: URLSearchParams) -> { nextHref, label } | null
//     null when the page was not opened from the plan (no from=plan): show nothing.
//     Otherwise the next exercise that is not done yet after this one, in plan
//     order: nextHref is a link that already carries from=plan, and label is the
//     whole text for the button, e.g. "Next: Find the best move for White, move 15".
//     When nothing is left, or the plan's route is not available, it is
//     { nextHref: 'plan.html', label: 'Back to your plan' }.
//
//   markDone(stepId, itemId) -> boolean
//     Ticks that exercise in the plan's progress, so the plan shows it when the
//     player goes back. Call it once, when the exercise is finished. False when
//     the plan does not know that exercise (nothing is written).
//
// Both take an optional last argument, a storage object, for tests; the default
// is the browser's localStorage, and both are safe when it is blocked.

import { browserStorage } from './progress.js';
import { createPathStore, currentId } from './pathstore.js';
import { readRoute, writeRoute } from './route.js';

const BACK = { nextHref: 'plan.html', label: 'Back to your plan' };

export function planReturn(params, storage = browserStorage()) {
  if (!params || params.get('from') !== 'plan') return null;
  const route = readRoute(storage);
  if (!route) return { ...BACK };
  const done = createPathStore(storage, route.key).ticked();
  const open = (x) => !x.done && !done.has(x.id);
  const { items } = route;

  const step = params.get('step');
  const id = currentId(params.get('item'));
  let at = items.findIndex((x) => x.id === id && (!step || x.step === step));
  if (at < 0 && step) {
    // Only the step is known: carry on from its first open exercise, else from its end.
    at = items.findIndex((x) => x.step === step && open(x));
    if (at < 0) at = items.map((x) => x.step).lastIndexOf(step);
  }
  const after = items.slice(at + 1).find(open);
  const before = items.slice(0, Math.max(at, 0)).find(open);
  const next = after || before;
  return next ? { nextHref: next.href, label: `Next: ${next.title}` } : { ...BACK };
}

export function markDone(stepId, itemId, storage = browserStorage()) {
  const route = readRoute(storage);
  const id = currentId(itemId);
  const item = route && route.items.find((x) => x.id === id && x.step === stepId);
  if (!item) return false;
  createPathStore(storage, route.key).setDone([id], true);
  item.done = true;
  writeRoute(storage, route);
  return true;
}
