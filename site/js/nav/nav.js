// The shared site header (#210, stories CB-16 and CB-17): the product mark and the
// six sections. Plain DOM, no build step. A page adopts it with one line:
//
//   import { mountNav } from '../nav/nav.js';
//   mountNav(document.getElementById('site-header'), { current: 'start', productName: 'Gapfinder' });
//
// The host is an empty <header> (give it class "top"). Anything inside it marked
// data-nav-actions (a page's own tag or control) is kept and placed at the right edge.
// The header always ends with a theme button (#theme-toggle) and the Settings button
// (js/settings/settings.js); a page that already supplies #theme-toggle keeps its own.
// Pair it with css/nav.css and css/settings.css. From 860 px up the sections sit in a row; below that
// they fold into a menu button that opens a panel under the header.

import { browser, RESULTS_KEY, CAUSES_KEY, SHUT } from '../app/store.js';
import { openSettings, applySavedSettings } from '../settings/settings.js';
import { svgElement } from './icons.js';

export const SECTIONS = [
  { id: 'start', label: 'Start', href: 'index.html' },
  { id: 'report', label: 'Report', href: 'report.html' },
  { id: 'plan', label: 'Your plan', href: 'plan.html' },
  // Practice is a small menu of pages (pass `child` to mountNav to mark one). It opens with one button, the
  // player's biggest gap (practiceLead); a page has the same name here as in its own heading.
  {
    id: 'practice',
    label: 'Practice',
    href: 'replay.html',
    children: [
      { id: 'puzzles', label: 'Practice your gaps', note: 'Puzzles picked from your mistakes', href: 'puzzles.html' },
      { id: 'replay', label: 'Find the move', note: 'Replay your own games', href: 'replay.html' },
      { id: 'play', label: 'Play it out', note: 'Take a position and play on', href: 'play.html' },
      { id: 'openings', label: 'Openings', note: 'Your lines, repairs and lessons', href: 'openings.html' },
      { id: 'middlegame', label: 'Middlegame', note: 'What loses you games', href: 'middlegame.html' },
      { id: 'endgames', label: 'Endgames', note: 'The ideas that matter', href: 'endgames.html' },
    ],
  },
  { id: 'review', label: 'Game review', href: 'review.html' },
  { id: 'analysis', label: 'Analysis board', href: 'analysis.html' },
];

/**
 * The button the Practice menu opens with: the player's biggest gap, by the report page's own ranking, going where
 * its "Practise this" goes. Without results it leads to the start page instead. ``stored`` is the saved text.
 * The report's modules load only when there is something to rank, so other pages do not pay for them.
 * @returns {Promise<{kicker: string, title: string, href: string}>}
 */
export async function practiceLead(stored) {
  const none = { kicker: 'Start here', title: 'Find your biggest gap', href: 'index.html' };
  if (!stored) return none;
  const [{ parseResultsSoon, practiseHref }, { rankByImpact }, { GAPS }] = await Promise.all([
    import('../report/results.js'), import('../report/data.js'), import('../report/copy.js')]);
  const got = await parseResultsSoon(stored);
  if (got.error) return none;
  const top = rankByImpact(got.report).find((row) => row.games > 0);
  if (!top) return { kicker: 'No gap stands out yet', title: 'Analyse more games', href: 'index.html' };
  return { kicker: 'Your biggest gap', title: GAPS[top.type].short, href: practiseHref(top.type) };
}

/** The lead button's element and its ``refresh``: called whenever the menu is about to open, it reads the results again only when they changed. */
function leadButton() {
  const a = document.createElement('a');
  a.className = 'nav-lead';
  a.href = 'report.html'; // until the ranking is in
  const kicker = document.createElement('span');
  kicker.className = 'nav-lead-kicker';
  kicker.textContent = 'Your biggest gap';
  const title = document.createElement('span');
  title.className = 'nav-lead-title';
  title.textContent = '\u00a0'; // keeps its line, so nothing moves when the name arrives
  a.append(kicker, title, svgElement('arrow-right', { size: 20 }));
  let last; // the text the button shows
  async function refresh() {
    let stored = null;
    try {
      await browser.load(RESULTS_KEY, CAUSES_KEY);
      stored = browser.getItem(RESULTS_KEY);
    } catch { /* blocked: as without results */ }
    if (stored === null && browser.unread) { // not the same as no results: the report page says what is the matter
      kicker.textContent = 'Could not be opened just now';
      title.textContent = 'Your report';
      a.href = 'report.html';
      return;
    }
    if (stored === last) return;
    last = stored;
    let lead;
    try { lead = await practiceLead(stored); } catch { last = undefined; lead = { kicker: 'Your biggest gap', title: 'See your report', href: 'report.html' }; }
    if (last !== undefined && stored !== last) return; // the results changed meanwhile: the newer call fills it in
    kicker.textContent = lead.kicker;
    title.textContent = lead.title;
    a.href = lead.href;
  }
  return { el: a, refresh };
}

/** The pages that are nothing without the player's analysis, or that would start a new one: hidden while it cannot be opened. */
const HIDDEN = ['start', 'report', 'plan'];

/**
 * What every page shows when the player's saved analysis cannot be opened (``unread`` in ../app/store.js), instead of looking
 * like the page of somebody without one: what happened, a way to try again, and, after a second press that says what it
 * means, a way to go on without it for a browser whose database never opens again.
 */
function mountShut(host, current) {
  const make = (tag, className, text) => { const e = document.createElement(tag); e.className = className; if (text) e.textContent = text; return e; };
  const button = (text, className, press) => { const b = make('button', `btn ${className}`, text); b.type = 'button'; b.addEventListener('click', press); return b; };
  browser.onUnread(() => {
    if (document.querySelector('.nav-shut')) return;
    let partly = false; // an analysis is in localStorage as well, and the page shows that one
    try { partly = browser.getItem(RESULTS_KEY) !== null; } catch { /* blocked */ }
    const main = document.querySelector('main#main');
    const alone = !!main && HIDDEN.includes(current) && !(partly && current !== 'start');
    if (alone) main.style.display = 'none';

    const box = make('section', 'nav-shut');
    box.setAttribute('role', 'alert');
    Object.assign(box.style, { maxWidth: 'var(--page-max)', margin: '0 auto', padding: `var(--space-${alone ? 12 : 4}) var(--gutter)`, boxSizing: 'border-box' });
    const card = make('div', '');
    Object.assign(card.style, { border: 'var(--border-width) solid var(--border)', borderRadius: 'var(--radius-md)', background: 'var(--surface-raised)', padding: `var(--space-${alone ? 6 : 4})` });
    const row = () => { const d = make('div', ''); Object.assign(d.style, { display: 'flex', flexWrap: 'wrap', gap: 'var(--space-3)', marginTop: 'var(--space-4)' }); return d; };
    const line = (text) => { const p = make('p', '', text); Object.assign(p.style, { margin: 'var(--space-2) 0 0', maxWidth: '68ch' }); return p; };
    const title = (text) => { const h = make(alone ? 'h1' : 'h2', alone ? 't-h2' : 't-h3', text); h.style.margin = '0'; return h; };

    function say(focus) {
      const [what, kept] = SHUT.split(/(?<=now\.) /);
      const head = partly ? 'Some of your saved data could not be opened just now.' : what;
      const why = current === 'start' ? 'Until it opens, no new analysis can be started, so that none replaces it by mistake.'
        : partly ? 'What this page shows may be older than your latest analysis.'
          : alone ? 'If trying again does not help, close the other tabs of this site or restart the browser.'
            : 'Until it opens, samples stand in for your own games here.';
      const rest = `${kept} ${why}`;
      const buttons = row();
      const without = button('Go on without it', '', ask);
      buttons.append(button('Try again', 'btn--primary', () => location.reload()), without);
      card.replaceChildren(title(head), line(rest), buttons);
      if (focus) without.focus();
    }
    function ask() {
      const buttons = row();
      const cancel = button('Cancel', '', () => say(true));
      buttons.append(button('Go on without it', 'btn--primary', () => { browser.leave(); location.reload(); }), cancel);
      card.replaceChildren(title('Go on without your saved analysis?'),
        line('You can then analyse your games again, or restore a backup. If the saved analysis opens again later, one you made or restored in the meantime replaces it. Otherwise the saved one is back.'), buttons);
      cancel.focus();
    }
    say(false);
    box.append(card);
    host.after(box);
  });
}

const SVG = 'http://www.w3.org/2000/svg';

function mark() {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', 'brand-mark');
  svg.setAttribute('aria-hidden', 'true');
  // The Gapfinder mark (#351): a corner of a board with one square lifted out of it, the gap.
  // Drawn on the 24 px grid of assets/brand/mark-24.svg so every edge lands on a pixel; the
  // colours come from nav.css so the tile inverts in the dark theme.
  svg.innerHTML = '<rect class="bm-tile" width="24" height="24" rx="5.5"/>'
    + '<rect class="bm-sq" x="4" y="7" width="6" height="6" rx="1"/>'
    + '<rect class="bm-sq bm-sq--dim" x="4" y="14" width="6" height="6" rx="1"/>'
    + '<rect class="bm-sq" x="11" y="14" width="6" height="6" rx="1"/>'
    + '<rect class="bm-gap" x="13" y="4" width="7" height="7" rx="1.25"/>';
  return svg;
}

function menuIcon() {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 20 20');
  svg.setAttribute('class', 'nav-toggle-icon');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.5');
  svg.setAttribute('stroke-linecap', 'round');
  svg.innerHTML = '<path class="bar-a" d="M3.5 6.5h13"/><path class="bar-b" d="M3.5 13.5h13"/>';
  return svg;
}

/** The theme button's two icons: the one for the theme you would switch to shows (nav.css). */
const themeIcons = () => [svgElement('moon', { className: 'i-moon' }), svgElement('sun', { className: 'i-sun' })];

/** The tooltip follows the aria-label, which the theme button changes as the theme flips. */
function tipFromLabel(b) {
  const sync = () => { const l = b.getAttribute('aria-label'); if (l) b.dataset.tip = l; };
  new MutationObserver(sync).observe(b, { attributes: true, attributeFilter: ['aria-label'] });
  sync();
}

/** A page that does not wire #theme-toggle itself gets a working one: it flips light and dark. */
function themeButton() {
  const b = document.createElement('button');
  b.type = 'button';
  b.id = 'theme-toggle';
  b.className = 'btn btn--icon btn--ghost nav-icon';
  b.append(...themeIcons());
  const root = document.documentElement;
  const dark = () => (root.dataset.theme || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')) === 'dark';
  const label = () => b.setAttribute('aria-label', dark() ? 'Use light theme' : 'Use dark theme');
  // Registered first, and it stops the event, so a page script that also wires #theme-toggle
  // (the older pages do) does not flip the theme a second time. The label is kept right here.
  b.addEventListener('click', (e) => {
    e.stopImmediatePropagation();
    const next = dark() ? 'light' : 'dark';
    root.dataset.theme = next;
    try { localStorage.setItem('gf-theme', next); } catch { /* private mode */ }
    document.dispatchEvent(new CustomEvent('gf:settings', { detail: { key: 'theme', value: next } }));
  });
  document.addEventListener('gf:settings', label);
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', label);
  label();
  tipFromLabel(b);
  return b;
}

/** A page's own #theme-toggle (index, report) keeps its behaviour but takes the header's look and icons. */
function adoptThemeButton(b) {
  b.classList.remove('icon-btn');
  b.classList.add('btn', 'btn--icon', 'btn--ghost', 'nav-icon');
  b.replaceChildren(...themeIcons());
  tipFromLabel(b);
}

function settingsButton() {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'btn btn--icon btn--ghost nav-icon nav-settings';
  b.setAttribute('aria-label', 'Settings');
  b.dataset.tip = 'Settings';
  b.dataset.tipAlign = 'end';
  b.setAttribute('aria-haspopup', 'dialog');
  b.append(svgElement('settings'));
  b.addEventListener('click', openSettings);
  return b;
}

/** Keys of the old always-on background runner (CB-34): nothing reads them any more, so a page load removes them. */
export const STALE_KEYS = ['gapfinder.background.v1', 'gapfinder.background.lock', 'gapfinder.background.paused'];

/** Remove the stale background keys (a queue of games could hold hundreds of kilobytes). Never throws. */
export function removeStaleKeys(storage = null) {
  try { storage ||= globalThis.localStorage; } catch { return; }
  if (!storage) return;
  for (const k of STALE_KEYS) { try { storage.removeItem(k); } catch { /* blocked storage */ } }
}

/** Did the old address send this visitor here, now or before? Asked first, so that nobody else loads the module. */
function sentOn() {
  if (['old-address', 'old-data'].includes(new URLSearchParams(location.search).get('from'))) return true;
  try { return localStorage.getItem('gapfinder-old-address') === 'open'; } catch { return false; }
}

/**
 * Build the header into ``host``.
 * @param {HTMLElement} host
 * @param {{current?: string, child?: string, productName?: string, sections?: typeof SECTIONS}} [options]
 *        current: a section id; its link is highlighted and marked aria-current="page".
 *        child: the page inside a menu section (practice: puzzles, replay, play, openings, middlegame or endgames).
 * @returns {{close(): void, isOpen(): boolean}}
 */
export function mountNav(host, { current = null, child = null, productName = 'Gapfinder', sections = SECTIONS } = {}) {
  applySavedSettings();
  removeStaleKeys();
  mountShut(host, current);
  browser.warm(); // open by the time the page or the Practice menu asks for the results
  // Loaded on the side, so a blocker that refuses the file cannot take the header with it (#390).
  import('../app/measure.js').then((m) => m.startMeasuring()).catch(() => {});
  // Sent on from the site's old address: offer to bring over what was saved there (#389).
  if (sentOn()) import('../app/moved.js').then((m) => m.offerMove(host)).catch(() => {});
  const actions = [...host.querySelectorAll('[data-nav-actions]')];
  const ownTheme = host.querySelector('#theme-toggle');
  host.classList.add('top');
  host.replaceChildren();

  const inner = document.createElement('div');
  inner.className = 'top-in';

  const brand = document.createElement('a');
  brand.className = 'brand';
  brand.href = 'index.html';
  brand.setAttribute('aria-label', `${productName}, home`);
  brand.setAttribute('data-brand', '');
  const name = document.createElement('b');
  name.setAttribute('data-product-name', '');
  name.textContent = productName;
  brand.append(mark(), name);

  const nav = document.createElement('nav');
  nav.className = 'nav';
  nav.id = 'site-nav';
  nav.setAttribute('aria-label', 'Sections');
  const list = document.createElement('ul');
  list.className = 'nav-list';
  const menus = [];
  for (const s of sections) {
    const li = document.createElement('li');
    if (!s.children) {
      const a = document.createElement('a');
      a.className = 'nav-link';
      a.href = s.href;
      a.textContent = s.label;
      if (s.id === current) a.setAttribute('aria-current', 'page');
      li.append(a);
    } else {
      // A disclosure: the button opens a short list of pages under it (inline in the phone menu).
      li.className = 'nav-item has-menu';
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'nav-link nav-menu-btn';
      btn.setAttribute('aria-expanded', 'false');
      btn.setAttribute('aria-controls', `nav-sub-${s.id}`);
      if (s.id === current) btn.setAttribute('aria-current', 'page');
      btn.append(s.label, svgElement('chevron-down', { size: 16, className: 'nav-chevron' }));
      const sub = document.createElement('ul');
      sub.className = 'nav-sub';
      sub.id = `nav-sub-${s.id}`;
      const lead = s.id === 'practice' ? leadButton() : null;
      if (lead) { const first = document.createElement('li'); first.append(lead.el); sub.append(first); }
      for (const c of s.children) {
        const ci = document.createElement('li');
        const a = document.createElement('a');
        a.className = 'nav-sub-link';
        a.href = c.href;
        const t = document.createElement('span');
        t.className = 'nav-sub-title';
        t.textContent = c.label;
        const n = document.createElement('span');
        n.className = 'nav-sub-note';
        n.textContent = c.note;
        a.append(t, n);
        if (s.id === current && c.id === child) a.setAttribute('aria-current', 'page');
        ci.append(a);
        sub.append(ci);
      }
      li.append(btn, sub);
      menus.push({ li, btn, sub, lead });
    }
    list.append(li);
  }
  nav.append(list);

  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.className = 'btn btn--ghost nav-toggle';
  toggle.setAttribute('aria-expanded', 'false');
  toggle.setAttribute('aria-controls', nav.id);
  const toggleLabel = document.createElement('span');
  toggleLabel.className = 'nav-toggle-label';
  toggleLabel.textContent = 'Menu';
  toggle.append(toggleLabel, menuIcon());

  const right = document.createElement('div');
  right.className = 'nav-actions';
  right.append(...actions);
  if (ownTheme) adoptThemeButton(ownTheme);
  else right.append(themeButton());
  right.append(settingsButton());

  // The toggle comes before the panel it opens, so Tab from the button lands on Start.
  // On a phone, CSS order keeps the button at the right edge, after the actions.
  inner.append(brand, toggle, nav, right);
  host.append(inner);

  const isOpen = () => host.classList.contains('is-open');
  function set(open, { restore = false } = {}) {
    host.classList.toggle('is-open', open);
    toggle.setAttribute('aria-expanded', String(open));
    if (!open && restore) toggle.focus();
  }
  toggle.addEventListener('click', () => { for (const m of menus) m.lead?.refresh(); set(!isOpen()); });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && isOpen()) { e.preventDefault(); set(false, { restore: true }); }
  });
  // A press anywhere else closes the menu; so does leaving it with the keyboard.
  document.addEventListener('pointerdown', (e) => { if (isOpen() && !host.contains(e.target)) set(false); });
  host.addEventListener('focusout', (e) => { if (isOpen() && e.relatedTarget && !host.contains(e.relatedTarget)) set(false); });
  nav.addEventListener('click', (e) => { if (e.target.closest('a')) set(false); });
  // Growing the window past the breakpoint leaves nothing open behind it.
  matchMedia('(min-width: 860px)').addEventListener('change', (m) => { if (m.matches) set(false); });

  // The Practice menu: a click opens it, Escape closes it and returns to its button,
  // Arrow Down from the button goes to the first page. A press elsewhere closes it.
  const phone = matchMedia('(max-width: 859.98px)');
  for (const m of menus) {
    // Read the results as the pointer or the focus arrives, so the button is filled in by the time the menu shows.
    for (const type of ['pointerenter', 'focus', 'pointerdown']) m.btn.addEventListener(type, () => m.lead?.refresh());
    const setSub = (open, { restore = false } = {}) => {
      if (open) m.lead?.refresh();
      m.li.classList.toggle('is-open', open);
      m.btn.setAttribute('aria-expanded', String(open));
      if (!open && restore) m.btn.focus();
    };
    m.setSub = setSub;
    m.btn.addEventListener('click', () => setSub(!m.li.classList.contains('is-open')));
    m.btn.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') { e.preventDefault(); setSub(true); m.sub.querySelector('a').focus(); }
    });
    m.sub.addEventListener('keydown', (e) => {
      const links = [...m.sub.querySelectorAll('a')];
      const i = links.indexOf(document.activeElement);
      if (e.key === 'ArrowDown') { e.preventDefault(); links[Math.min(i + 1, links.length - 1)].focus(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); if (i > 0) links[i - 1].focus(); else m.btn.focus(); }
    });
    m.li.addEventListener('focusout', (e) => { if (!phone.matches && e.relatedTarget && !m.li.contains(e.relatedTarget)) setSub(false); });
    // On a phone the list sits open inside the menu panel when you are in it.
    if (phone.matches && m.btn.hasAttribute('aria-current')) setSub(true);
  }
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    for (const m of menus) if (m.li.classList.contains('is-open') && !phone.matches) { e.preventDefault(); m.setSub(false, { restore: true }); }
  });
  document.addEventListener('pointerdown', (e) => {
    for (const m of menus) if (!phone.matches && m.li.classList.contains('is-open') && !m.li.contains(e.target)) m.setSub(false);
  });
  phone.addEventListener('change', () => { for (const m of menus) m.setSub(false); });

  return { close: () => { set(false); for (const m of menus) m.setSub(false); }, isOpen };
}
