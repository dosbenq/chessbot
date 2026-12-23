// The site moved from its first address to its own domain (#389). A browser keeps what a site saved under the
// address it was saved at, so nothing a player had comes along by itself. This brings it over:
//
//   1. The old address redirects every page to the new one with ?from=old-address (vercel.json), all but move.html.
//   2. On the new address the header calls offerMove(): it takes the note out of the page's address, remembers it
//      (FLAG_KEY), and shows a card until the player brings the data over or says no. That answer is remembered, so an
//      old bookmark does not ask again. ?from=old-data, the link on move.html, asks in any case.
//   3. "Bring it over" opens move.html at the old address in a small window. That page (sendToOpener) hands a backup,
//      the same text as the backup file, to the window that opened it. The browser delivers it to NEW_ORIGIN only.
//   4. The card says what came, and that it replaces what is here, if anything is. Then it is a normal restore.
//
// Nothing passes through a server. When the domain is ever given up, take out the redirects and move.html first:
// whoever has the domain next would be sent the visitors and, if they press the button, their data.

import { makeBackup, parseBackup, readEverything, describe, restoreEverything } from './backup.js';

export const OLD_ORIGIN = 'https://gapfinder-murex.vercel.app';
export const NEW_ORIGIN = 'https://gapfinderchess.com';
/** 'open' while the offer stands, 'answered' after. Not under one of backup.js's prefixes, so it is not in a backup and a restore leaves it alone. */
export const FLAG_KEY = 'gapfinder-old-address';
/** ?from= : sent on by the redirect, or asked for on move.html. */
const NOTES = ['old-address', 'old-data'];
const KIND = 'gapfinder-move';
/** How long the small window may take to answer before the card says so (ms). */
const PATIENCE = 30_000;

const flag = {
  get() { try { return localStorage.getItem(FLAG_KEY); } catch { return null; } },
  set(value) { try { localStorage.setItem(FLAG_KEY, value); } catch { /* the card then shows on this page only */ } },
};

/** The page's address without the note, or null when it has none. Everything else in it stays as it was. */
export function withoutNote(href) {
  const u = new URL(href);
  if (!NOTES.includes(u.searchParams.get('from'))) return null;
  const rest = u.search.slice(1).split('&').filter((p) => !NOTES.includes(p.replace(/^from=/, ''))).join('&');
  return u.pathname + (rest ? `?${rest}` : '') + u.hash;
}

/** Is there an offer to make to this visitor? Tidies the page's address on the way. */
export function offerStands() {
  const clean = withoutNote(location.href);
  if (clean !== null) {
    const asked = new URLSearchParams(location.search).get('from') === 'old-data';
    history.replaceState(history.state, '', clean);
    if (flag.get() === 'answered' && !asked) return false;
    flag.set('open');
    return true;
  }
  return flag.get() === 'open';
}

/** What the old address sends: {kind, text} with text null when nothing is saved there, or {kind, failed: true}. */
export async function packed(read = readEverything) {
  try {
    const made = makeBackup(await read());
    return { kind: KIND, text: made.count ? made.text : null };
  } catch { return { kind: KIND, failed: true }; }
}

/** On move.html, at the old address: hand the data to the page that opened this window. False when none did. */
export async function sendToOpener(win = window, to = NEW_ORIGIN) {
  if (!win.opener) return false;
  win.opener.postMessage(await packed(), to);
  return true;
}

/**
 * Open the old address and wait for its answer: {backup} | {empty} | {failed} | {blocked} | {closed}.
 * Call it straight from a click, or the browser refuses the window.
 */
export function fetchOld({ win = window, from = OLD_ORIGIN, patience = PATIENCE } = {}) {
  const popup = win.open(`${from}/move.html`, 'gapfinder-move', 'popup,width=460,height=420');
  if (!popup) return Promise.resolve({ blocked: true });
  return new Promise((resolve) => {
    let look;
    let late;
    const end = (answer) => {
      win.removeEventListener('message', hear);
      clearInterval(look);
      clearTimeout(late);
      try { popup.close(); } catch { /* gone already */ }
      resolve(answer);
    };
    const hear = (e) => {
      if (e.origin !== from || e.source !== popup || e.data?.kind !== KIND) return;
      if (e.data.failed) { end({ failed: true }); return; }
      if (e.data.text === null) { end({ empty: true }); return; }
      const got = parseBackup(e.data.text);
      end(got.ok ? { backup: got } : { failed: true });
    };
    win.addEventListener('message', hear);
    look = setInterval(() => { if (popup.closed) end({ closed: true }); }, 400);
    late = setTimeout(end, patience, { failed: true });
  });
}

const el = (tag, style, text) => {
  const e = document.createElement(tag);
  Object.assign(e.style, style);
  if (text) e.textContent = text;
  return e;
};

/** The card under the header. ``from`` is the old address (the tests use another one). */
export function mountOffer(host, { from = OLD_ORIGIN } = {}) {
  const box = el('section', { maxWidth: 'var(--page-max)', margin: '0 auto', padding: 'var(--space-4) var(--gutter) 0', boxSizing: 'border-box' });
  box.className = 'nav-moved';
  box.setAttribute('aria-labelledby', 'nav-moved-title');
  const card = el('div', { border: 'var(--border-width) solid var(--border)', borderRadius: 'var(--radius-md)', background: 'var(--surface-raised)', padding: 'var(--space-4)' });
  const words = el('div', {});
  words.setAttribute('role', 'status');
  const row = el('div', { display: 'flex', flexWrap: 'wrap', gap: 'var(--space-3)', marginTop: 'var(--space-4)' });
  card.append(words, row);
  box.append(card);

  const button = (label, kind, press) => {
    const b = el('button', {}, label);
    b.type = 'button';
    b.className = `btn ${kind}`;
    b.addEventListener('click', press);
    return b;
  };
  function show(title, lines, buttons, { focus } = {}) {
    const h = el('h2', { margin: '0' }, title);
    h.id = 'nav-moved-title';
    h.className = 't-h3';
    words.replaceChildren(h, ...lines.map((l) => (typeof l === 'string' ? el('p', { margin: 'var(--space-2) 0 0', maxWidth: '68ch', color: 'var(--ink-muted)' }, l) : l)));
    row.replaceChildren(...buttons);
    row.hidden = !buttons.length;
    row.style.display = buttons.length ? 'flex' : 'none';
    focus?.focus({ preventScroll: true });
  }
  const done = () => { flag.set('answered'); box.remove(); };
  const no = (label = 'No thanks') => button(label, '', done);

  function offer(problem) {
    const bring = button(problem ? 'Try again' : 'Bring it over', 'btn--primary', fetchIt);
    show('Gapfinder has a new address', [
      problem ?? 'If you saved a report, plan or settings before, they are still at the old address. A small window opens for a moment to bring them here.',
    ], [bring, no()], { focus: problem && bring });
  }

  async function fetchIt() {
    const answer = fetchOld({ from }); // before anything else, while the click still counts
    show('Bringing your data over', ['Leave the small window open. It closes by itself.'], []);
    const got = await answer;
    if (got.blocked) offer('Your browser stopped the small window. Allow pop-ups for this site, then try again.');
    else if (got.closed) offer('The small window was closed before it was done. Nothing was changed.');
    else if (got.failed) offer('Your data could not be read at the old address. It has not been deleted, and nothing was changed here.');
    else if (got.empty) {
      const ok = no('OK');
      show('Nothing was saved at the old address', ['There is nothing to bring over in this browser.'], [ok], { focus: ok });
    } else ask(got.backup);
  }

  async function ask(backup) {
    let here = null;
    try { here = await readEverything(); } catch { offer('This browser is not letting the site open its storage. Nothing was changed.'); return; }
    const listOf = (keys) => {
      const list = el('ul', { margin: 'var(--space-2) 0 0', paddingLeft: 'var(--space-5)' });
      for (const line of describe(keys)) list.append(el('li', {}, line));
      return list;
    };
    const put = button('Put it here', 'btn--primary', () => apply(backup));
    show('This was saved at the old address', [
      listOf(backup.keys),
      ...(describe(here).length ? ['It replaces what is saved at this address now:', listOf(here)] : []),
      'The page then reloads, which stops an analysis that is running.',
    ], [put, no()], { focus: put });
  }

  async function apply(backup) {
    show('Saving', ['One moment.'], []);
    let session = null;
    try { session = sessionStorage; } catch { /* blocked */ }
    const did = await restoreEverything(backup.keys, undefined, session);
    if (did.ok) { flag.set('answered'); location.reload(); return; }
    offer(did.intact ? 'The browser could not store it, so nothing was changed here.'
      : 'The browser could not store it, and what was saved here may be incomplete. Your data at the old address is untouched.');
  }

  offer();
  host.after(box);
  return box;
}

/** For the header, on every page. Shows nothing unless the visitor was sent on from the old address. */
export function offerMove(host) {
  if (location.origin === OLD_ORIGIN) return;
  if (offerStands()) mountOffer(host);
}
