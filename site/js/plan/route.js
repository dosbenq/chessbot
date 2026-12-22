// The plan's route, shared by the plan page (which writes it) and handoff.js
// (which reads it from an exercise page). No DOM, so Node can test it.
//
// The route is the plan's exercises in the order to do them, kept in the browser
// so an exercise page can say what comes next without rebuilding the plan:
//   { v: 1, key, items: [{ step, id, title, href, label, done }] }
// `key` is the plan's own progress key (see pathstore.js), where a finished
// exercise is ticked. An id from before #366 is read as today's (pathstore.js). `href` already carries the from=plan parameters.

import { STORAGE_PREFIX } from '../app/config.js';
import { currentId } from './pathstore.js';

export const ROUTE_KEY = `${STORAGE_PREFIX}plan-route`;
const VERSION = 1;
const MAX_ITEMS = 200;

const str = (v) => typeof v === 'string' && v !== '' && v.length < 400;

/** The link to an exercise as the plan gives it: the page's own query, then from=plan&step=&item=, then any #fragment. */
export function withPlan(href, stepId, itemId) {
  const hash = href.indexOf('#');
  const base = hash < 0 ? href : href.slice(0, hash);
  const frag = hash < 0 ? '' : href.slice(hash);
  const q = `from=plan&step=${encodeURIComponent(stepId)}&item=${encodeURIComponent(itemId)}`;
  return `${base}${base.includes('?') ? '&' : '?'}${q}${frag}`;
}

/** What was stored, keeping only what is valid; null when there is nothing usable. */
export function parseRoute(raw) {
  if (typeof raw !== 'string') return null;
  let o;
  try { o = JSON.parse(raw); } catch { return null; }
  if (!o || typeof o !== 'object' || o.v !== VERSION || !str(o.key) || !Array.isArray(o.items)) return null;
  const items = o.items.slice(0, MAX_ITEMS)
    .filter((x) => x && str(x.step) && str(x.id) && str(x.title) && str(x.href))
    .map((x) => ({ step: x.step, id: currentId(x.id), title: x.title, href: x.href, label: typeof x.label === 'string' ? x.label : '', done: x.done === true }));
  return items.length ? { v: VERSION, key: o.key, items } : null;
}

export function readRoute(storage) {
  try { return storage ? parseRoute(storage.getItem(ROUTE_KEY)) : null; } catch { return null; }
}

export function writeRoute(storage, route) {
  try { if (storage) storage.setItem(ROUTE_KEY, JSON.stringify({ v: VERSION, key: route.key, items: route.items })); } catch { /* full or blocked: the exercise page falls back to a link to the plan */ }
}
