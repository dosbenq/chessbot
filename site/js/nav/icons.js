// Icons for the whole site (#337): inline SVG from Lucide, and a helper for an accessible icon button.
//
// Lucide, https://lucide.dev, version 1.94.0 (npm lucide-static). ISC License:
//   Copyright (c) 2026 Lucide Icons and Contributors. Permission to use, copy, modify, and/or distribute this
//   software for any purpose with or without fee is hereby granted, provided that the above copyright notice
//   and this permission notice appear in all copies. THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR
//   DISCLAIMS ALL WARRANTIES WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
//   MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT, INDIRECT, OR
//   CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
//   ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR
//   PERFORMANCE OF THIS SOFTWARE.
// Some Lucide icons derive from Feather (MIT, Copyright (c) 2013-2023 Cole Bemis).
// The path data is copied unchanged; each line names the Lucide icon it came from.
//
// Use:
//   import { svg, icon, iconButtonHTML } from '../nav/icons.js';
//   el.innerHTML = svg('flip');                                   // a decorative icon, aria-hidden
//   bar.append(icon('flip', { label: 'Flip board' }));            // a round icon button with a tooltip
//   host.innerHTML = iconButtonHTML('hint', { label: 'Hint' });   // the same button, as markup
// The button is a `.btn .btn--icon .btn--ghost` (base.css). Its label is required: it becomes aria-label
// and the tooltip (data-tip), so an icon never stands alone without words.

/** The inner markup of each icon, drawn on a 24 x 24 grid with round 2-unit strokes. */
export const ICONS = Object.freeze({
  first: '<path d="m17 18-6-6 6-6"/><path d="M7 6v12"/>', // chevron-first
  prev: '<path d="m15 18-6-6 6-6"/>', // chevron-left
  next: '<path d="m9 18 6-6-6-6"/>', // chevron-right
  last: '<path d="m7 18 6-6-6-6"/><path d="M17 6v12"/>', // chevron-last
  play: '<path d="M5 5a2 2 0 0 1 3.008-1.728l11.997 6.998a2 2 0 0 1 .003 3.458l-12 7A2 2 0 0 1 5 19z"/>', // play
  pause: '<rect x="14" y="3" width="5" height="18" rx="1"/><rect x="5" y="3" width="5" height="18" rx="1"/>', // pause
  flip: '<path d="m3 16 4 4 4-4"/><path d="M7 20V4"/><path d="m21 8-4-4-4 4"/><path d="M17 4v16"/>', // arrow-down-up
  settings: '<path d="M9.671 4.136a2.34 2.34 0 0 1 4.659 0 2.34 2.34 0 0 0 3.319 1.915 2.34 2.34 0 0 1 2.33 4.033 2.34 2.34 0 0 0 0 3.831 2.34 2.34 0 0 1-2.33 4.033 2.34 2.34 0 0 0-3.319 1.915 2.34 2.34 0 0 1-4.659 0 2.34 2.34 0 0 0-3.32-1.915 2.34 2.34 0 0 1-2.33-4.033 2.34 2.34 0 0 0 0-3.831A2.34 2.34 0 0 1 6.35 6.051a2.34 2.34 0 0 0 3.319-1.915"/><circle cx="12" cy="12" r="3"/>', // settings
  info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/>', // info
  help: '<circle cx="12" cy="12" r="10"/><path d="M9 9.5a3 2.5 0 0 1 6 0c0 2-2 2-3 3.5"/><path d="M12 17h.01"/>', // circle-question-mark
  retry: '<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/>', // rotate-ccw
  hint: '<path d="M15 14c.2-1 .7-1.7 1.5-2.5 1-.9 1.5-2.2 1.5-3.5A6 6 0 0 0 6 8c0 1 .2 2.2 1.5 3.5.7.7 1.3 1.5 1.5 2.5"/><path d="M9 18h6"/><path d="M10 22h4"/>', // lightbulb
  eye: '<path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0"/><circle cx="12" cy="12" r="3"/>', // eye
  'eye-off': '<path d="M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.8 10.8 0 0 1-1.444 2.49"/><path d="M14.084 14.158a3 3 0 0 1-4.242-4.242"/><path d="M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143"/><path d="m2 2 20 20"/>', // eye-off
  x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>', // x
  'chevron-down': '<path d="m6 9 6 6 6-6"/>', // chevron-down
  'chevron-up': '<path d="m18 15-6-6-6 6"/>', // chevron-up
  'chevrons-left': '<path d="m11 17-5-5 5-5"/><path d="m18 17-5-5 5-5"/>', // chevrons-left
  'chevrons-right': '<path d="m6 17 5-5-5-5"/><path d="m13 17 5-5-5-5"/>', // chevrons-right
  list: '<path d="M3 5h.01"/><path d="M3 12h.01"/><path d="M3 19h.01"/><path d="M8 5h13"/><path d="M8 12h13"/><path d="M8 19h13"/>', // list
  book: '<path d="M12 5v16"/><path d="M20.001 19A2 2 0 0 0 22 17V5a2 2 0 0 0-1.999-2L16 3.002A5 5 0 0 0 12 5a5 5 0 0 0-4-2H4a2 2 0 0 0-2 2v12a2 2 0 0 0 1.999 2H8a5 5 0 0 1 4 2 5 5 0 0 1 4-2z"/>', // book-open
  swords: '<path d="m13 19 6-6"/><path d="M14.5 17.5 3.586 6.586A2 2 0 0 1 3 5.172V3h2.172a2 2 0 0 1 1.414.586L17.5 14.5"/><path d="m14.828 6.172 2.586-2.586A2 2 0 0 1 18.828 3H21v2.172a2 2 0 0 1-.586 1.414l-2.586 2.586"/><path d="m16 16 4 4"/><path d="m19 21 2-2"/><path d="m5 14 4 4"/><path d="m5 21-2-2"/><path d="M7.5 16.5 4 20"/>', // swords
  target: '<circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="6"/><circle cx="12" cy="12" r="2"/>', // target
  sparkles: '<path d="M11.017 2.814a1 1 0 0 1 1.966 0l1.051 5.558a2 2 0 0 0 1.594 1.594l5.558 1.051a1 1 0 0 1 0 1.966l-5.558 1.051a2 2 0 0 0-1.594 1.594l-1.051 5.558a1 1 0 0 1-1.966 0l-1.051-5.558a2 2 0 0 0-1.594-1.594l-5.558-1.051a1 1 0 0 1 0-1.966l5.558-1.051a2 2 0 0 0 1.594-1.594z"/><path d="M20 2v4"/><path d="M22 4h-4"/><circle cx="4" cy="20" r="2"/>', // sparkles
  moon: '<path d="M20.985 12.486a9 9 0 1 1-9.473-9.472c.405-.022.617.46.402.803a6 6 0 0 0 8.268 8.268c.344-.215.825-.004.803.401"/>', // moon
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/>', // sun
  menu: '<path d="M4 5h16"/><path d="M4 12h16"/><path d="M4 19h16"/>', // menu
  check: '<path d="M20 6 9 17l-5-5"/>', // check
  'arrow-right': '<path d="M5 12h14"/><path d="m12 5 7 7-7 7"/>', // arrow-right
  copy: '<rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>', // copy
});

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ESC[c]);

/**
 * One icon as an SVG string. Decorative: aria-hidden, and it takes its colour from the text (currentColor).
 * @param {keyof typeof ICONS} name
 * @param {{size?: number, stroke?: number, className?: string}} [options]
 *        size: the side in CSS pixels (default 20, --icon-size). stroke: the line width in grid units (default 2,
 *        Lucide's own; 1.75 reads lighter at 20 px and below).
 */
export function svg(name, { size = 20, stroke = 2, className = '' } = {}) {
  const inner = ICONS[name];
  if (!inner) throw new Error(`no icon named "${name}"`);
  const cls = ['icon', `icon-${name}`, className].filter(Boolean).join(' ');
  return `<svg xmlns="http://www.w3.org/2000/svg" class="${esc(cls)}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${stroke}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${inner}</svg>`;
}

/**
 * An icon button as markup, for pages that build their HTML as a string.
 * @param {keyof typeof ICONS} name
 * @param {{label: string, size?: 'sm'|'md'|'lg', variant?: 'ghost'|'secondary'|'primary'|'outline',
 *          align?: 'start'|'end', pressed?: boolean, id?: string, className?: string, attrs?: Record<string, string>}} options
 *        label: what the button does, in a few words ("Flip board"); required.
 *        size: 36, 40 (default) or 48 px. variant: the look (default ghost). align: keep the tooltip inside the
 *        window at an edge. pressed: makes it a toggle (aria-pressed). attrs: any other attributes, e.g. data-act.
 */
export function iconButtonHTML(name, { label, size = 'md', variant = 'ghost', align, pressed, id, className = '', attrs = {} } = {}) {
  if (!label || !String(label).trim()) throw new Error(`icon button "${name}" needs a label`);
  const cls = ['btn', 'btn--icon', variant !== 'outline' && `btn--${variant}`, size !== 'md' && `btn--${size}`, className].filter(Boolean).join(' ');
  const extra = Object.entries(attrs).map(([k, v]) => ` ${esc(k)}="${esc(v)}"`).join('');
  return `<button type="button" class="${esc(cls)}"${id ? ` id="${esc(id)}"` : ''} aria-label="${esc(label)}" data-tip="${esc(label)}"`
    + `${align ? ` data-tip-align="${esc(align)}"` : ''}${pressed === undefined ? '' : ` aria-pressed="${pressed ? 'true' : 'false'}"`}${extra}>`
    + `${svg(name, { size: size === 'lg' ? 24 : 20 })}</button>`;
}

/**
 * An icon button as an element (same options as iconButtonHTML). Needs a document.
 * @returns {HTMLButtonElement}
 */
export function icon(name, options = {}) {
  const t = document.createElement('template');
  t.innerHTML = iconButtonHTML(name, options);
  return t.content.firstElementChild;
}

/** An icon as an element, for code that builds the DOM node by node. Needs a document. */
export function svgElement(name, options = {}) {
  const t = document.createElement('template');
  t.innerHTML = svg(name, options);
  return t.content.firstElementChild;
}
