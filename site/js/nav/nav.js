// The shared site header (#210, stories CB-16 and CB-17): the product mark and the
// five sections. Plain DOM, no build step. A page adopts it with one line:
//
//   import { mountNav } from '../nav/nav.js';
//   mountNav(document.getElementById('site-header'), { current: 'start', productName: 'Gapfinder' });
//
// The host is an empty <header> (give it class "top"). Anything inside it marked
// data-nav-actions (a theme button, say) is kept and placed at the right edge.
// Pair it with css/nav.css. From 720 px up the sections sit in a row; below that
// they fold into a menu button that opens a panel under the header.

export const SECTIONS = [
  { id: 'start', label: 'Start', href: 'index.html' },
  { id: 'report', label: 'Report', href: 'report.html' },
  { id: 'plan', label: 'Your plan', href: 'plan.html' },
  // Practice has no page of its own yet; it points at the replay page for now.
  { id: 'practice', label: 'Practice', href: 'replay.html' },
  { id: 'analysis', label: 'Analysis board', href: 'analysis.html' },
];

const SVG = 'http://www.w3.org/2000/svg';

function mark() {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', 'brand-mark');
  svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML = '<rect x="1" y="1" width="22" height="22" rx="6" style="fill: var(--ink)"/><path d="M12 1H17A6 6 0 0 1 23 7V12H12Z" style="fill: var(--accent)"/>';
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

/**
 * Build the header into ``host``.
 * @param {HTMLElement} host
 * @param {{current?: string, productName?: string, sections?: typeof SECTIONS}} [options]
 *        current: a section id; its link is highlighted and marked aria-current="page".
 * @returns {{close(): void, isOpen(): boolean}}
 */
export function mountNav(host, { current = null, productName = 'Gapfinder', sections = SECTIONS } = {}) {
  const actions = [...host.querySelectorAll('[data-nav-actions]')];
  host.classList.add('top');
  host.replaceChildren();

  const inner = document.createElement('div');
  inner.className = 'top-in';

  const brand = document.createElement('a');
  brand.className = 'brand';
  brand.href = 'index.html';
  brand.setAttribute('aria-label', `${productName}, home`);
  const name = document.createElement('b');
  name.textContent = productName;
  brand.append(mark(), name);

  const nav = document.createElement('nav');
  nav.className = 'nav';
  nav.id = 'site-nav';
  nav.setAttribute('aria-label', 'Sections');
  const list = document.createElement('ul');
  list.className = 'nav-list';
  for (const s of sections) {
    const li = document.createElement('li');
    const a = document.createElement('a');
    a.className = 'nav-link';
    a.href = s.href;
    a.textContent = s.label;
    if (s.id === current) a.setAttribute('aria-current', 'page');
    li.append(a);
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
  toggle.addEventListener('click', () => set(!isOpen()));
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && isOpen()) { e.preventDefault(); set(false, { restore: true }); }
  });
  // A press anywhere else closes the menu; so does leaving it with the keyboard.
  document.addEventListener('pointerdown', (e) => { if (isOpen() && !host.contains(e.target)) set(false); });
  host.addEventListener('focusout', (e) => { if (isOpen() && e.relatedTarget && !host.contains(e.relatedTarget)) set(false); });
  nav.addEventListener('click', (e) => { if (e.target.closest('a')) set(false); });
  // Growing the window past the breakpoint leaves nothing open behind it.
  matchMedia('(min-width: 720px)').addEventListener('change', (m) => { if (m.matches) set(false); });

  return { close: () => set(false), isOpen };
}
