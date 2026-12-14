// Piece sets. "Bold" and "Facet" were drawn for this interface, by hand, as
// plain SVG shapes in a 100 x 100 box; they are not traced or derived from any
// existing set or font. "Glyph" uses the Unicode chess symbols in the
// browser's own font. "Classic" is the artwork that ships with the first
// interface, served read-only from its own folder.
//
// The active set is installed as one <style> element: every piece is a <div
// class="pc wK"> whose background is a data: URL, so drawing a piece is one
// class change and nothing is fetched.

const SVG_OPEN = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">';

// ------------------------------------------------------------------ Bold
// Rounded silhouettes with a dark outline; details in the contrasting colour.

const BOLD_SHAPES = {
  p: '<rect x="23" y="78" width="54" height="10" rx="4"/>'
    + '<path d="M33 78 Q34 64 44 58 L42 55 H58 L56 58 Q66 64 67 78 Z"/>'
    + '<rect x="36" y="49" width="28" height="7" rx="3.5"/><circle cx="50" cy="36" r="13"/>',
  r: '<rect x="20" y="79" width="60" height="9" rx="3"/><rect x="26" y="71" width="48" height="8" rx="2"/>'
    + '<path d="M32 71 L35 40 H65 L68 71 Z"/>'
    + '<path d="M28 40 V19 H37 V26 H45.5 V19 H54.5 V26 H63 V19 H72 V40 Z"/>',
  b: '<rect x="22" y="80" width="56" height="8" rx="4"/>'
    + '<path d="M34 80 Q36 67 43 61 Q30 53 32 38 Q34 24 50 15 Q66 24 68 38 Q70 53 57 61 Q64 67 66 80 Z"/>'
    + '<rect x="36" y="57" width="28" height="7" rx="3.5"/><circle cx="50" cy="11" r="5.5"/>',
  n: '<rect x="22" y="80" width="58" height="8" rx="4"/>'
    + '<path d="M30 80 Q27 66 37 56 Q44 49 45 42 Q38 46 31 51 Q24 54 20 49 Q17 45 21 40 L36 25 Q38 18 43 13 L46 20 Q51 15 57 13 L57 21 Q71 27 75 45 Q79 63 73 80 Z"/>',
  q: '<rect x="19" y="80" width="62" height="8" rx="4"/>'
    + '<path d="M27 80 L18 33 L33 55 L35 25 L44 53 L50 21 L56 53 L65 25 L67 55 L82 33 L73 80 Z"/>'
    + '<circle cx="18" cy="29" r="5"/><circle cx="35" cy="21" r="5"/><circle cx="50" cy="16" r="5.5"/>'
    + '<circle cx="65" cy="21" r="5"/><circle cx="82" cy="29" r="5"/>',
  k: '<rect x="19" y="80" width="62" height="8" rx="4"/>'
    + '<path d="M28 80 Q20 57 30 47 Q41 39 50 51 Q59 39 70 47 Q80 57 72 80 Z"/>'
    + '<path d="M43 38 H57 L55 47 H45 Z"/>'
    + '<path d="M46.5 8 H53.5 V16 H61 V23 H53.5 V36 H46.5 V23 H39 V16 H46.5 Z"/>',
};

const BOLD_DETAILS = {
  p: '',
  r: '<path d="M34 50 H66 M33 62 H67"/>',
  b: '<path d="M57 27 L46 42"/>',
  n: '<circle cx="44" cy="30" r="2.6" stroke="none" fill="currentColor"/><path d="M58 22 Q68 32 69 48 M27 45 L31 43"/>',
  q: '<path d="M30 70 H70"/>',
  k: '<path d="M30 70 H70 M50 53 V66"/>',
};

function bold(color, type) {
  const white = color === 'w';
  const fill = white ? '#f8f4ea' : '#2c2b31';
  const line = white ? '#26231f' : '#0f0f12';
  const detail = white ? '#26231f' : '#e9e4d8';
  return SVG_OPEN
    + `<g fill="${fill}" stroke="${line}" stroke-width="3.2" stroke-linejoin="round">${BOLD_SHAPES[type]}</g>`
    + `<g fill="none" stroke="${detail}" color="${detail}" stroke-width="2.6" stroke-linecap="round" opacity="${white ? 0.6 : 0.75}">${BOLD_DETAILS[type]}</g>`
    + '</svg>';
}

// ------------------------------------------------------------------ Facet
// Angular, cut-gem shapes: each piece is lit from the left, the right half shaded.

const FACET_BASE = '<path d="M23 89 L27 79 H73 L77 89 Z"/>';
const FACET_SHAPES = {
  p: '<path d="M50 20 L61 33 L50 46 L39 33 Z"/><path d="M36 79 L44 49 H56 L64 79 Z"/>',
  r: '<path d="M33 79 L36 41 H64 L67 79 Z"/><path d="M29 41 V21 H38 V29 H46 V21 H54 V29 H62 V21 H71 V41 Z"/>',
  b: '<path d="M50 10 L66 34 L58 57 H42 L34 34 Z"/><path d="M42 57 H58 L64 79 H36 Z"/>',
  n: '<path d="M33 79 L40 57 L23 51 L21 42 L39 27 L42 13 L50 21 L60 17 L74 41 L71 79 Z"/>',
  q: '<path d="M30 79 L20 29 L37 50 L50 15 L63 50 L80 29 L70 79 Z"/>'
    + '<path d="M20 22 L24 28 L20 34 L16 28 Z"/><path d="M80 22 L84 28 L80 34 L76 28 Z"/><path d="M50 8 L54 14 L50 20 L46 14 Z"/>',
  k: '<path d="M32 79 L25 45 L50 38 L75 45 L68 79 Z"/><path d="M46 6 H54 V14 H62 V22 H54 V38 H46 V22 H38 V14 H46 Z"/>',
};
const FACET_DETAILS = {
  p: '', r: '<path d="M36 52 H64"/>', b: '<path d="M55 25 L45 40"/>',
  n: '<path d="M41 32 L47 33"/>', q: '<path d="M31 68 H69"/>', k: '<path d="M31 66 H69"/>',
};

function facet(color, type) {
  const white = color === 'w';
  const light = white ? '#fbf8f1' : '#55525d';
  const shade = white ? '#d5cbb8' : '#2d2b33';
  const line = white ? '#2b2621' : '#111014';
  const detail = white ? '#2b2621' : '#d9d3c6';
  const shape = FACET_BASE + FACET_SHAPES[type];
  return SVG_OPEN
    + '<defs><clipPath id="r"><rect x="50" y="0" width="50" height="100"/></clipPath></defs>'
    + `<g fill="${light}">${shape}</g><g fill="${shade}" clip-path="url(#r)">${shape}</g>`
    + `<g fill="none" stroke="${line}" stroke-width="2.6" stroke-linejoin="round">${shape}</g>`
    + `<g fill="none" stroke="${detail}" stroke-width="2.4" stroke-linecap="round" opacity=".7">${FACET_DETAILS[type]}</g>`
    + '</svg>';
}

// ------------------------------------------------------------------ the sets

// U+265A..U+265F are the solid symbols; U+FE0E asks for the text (not emoji) form.
export const GLYPHS = { k: '♚', q: '♛', r: '♜', b: '♝', n: '♞', p: '♟' };

export const SETS = {
  bold: { label: 'Bold', draw: bold },
  facet: { label: 'Facet', draw: facet },
  glyph: { label: 'Glyph', glyph: true },
  classic: { label: 'Classic', url: (code) => `/pieces/classic/${code}.svg`, needsServer: true },
};

const CODES = [];
for (const c of 'wb') for (const t of 'kqrbnp') CODES.push([c, t]);

const dataUrl = (svg) => `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;

/** CSS for one set, scoped to ``.pieces-<id>`` (the page) and ``.preview-<id>`` (a sample). */
export function cssFor(id) {
  const set = SETS[id];
  const scope = `.pieces-${id}`;
  // Previews in the settings sit inside the page's own set; the extra class wins.
  const preview = `.preview-${id}`;
  if (set.glyph) {
    return CODES.map(([c, t]) => {
      const code = `${c}${t.toUpperCase()}`;
      return `${scope} .${code}::before,${preview} .pc.${code}::before{content:"${GLYPHS[t]}\\FE0E"}`;
    }).join('\n') + `\n${scope} .pc,${preview} .pc.pc{background:none}`;
  }
  return CODES.map(([c, t]) => {
    const code = `${c}${t.toUpperCase()}`;
    const image = set.url ? `url("${set.url(code)}")` : dataUrl(set.draw(c, t));
    return `${scope} .${code},${preview} .pc.${code}{background-image:${image}}`;
  }).join('\n') + `\n${preview} .pc.pc::before{content:none}`;
}

const installed = new Set();

/** Make sure the CSS for ``id`` is in the page (each set is installed once). */
export function install(id) {
  if (installed.has(id) || !SETS[id]) return;
  installed.add(id);
  const style = document.createElement('style');
  style.dataset.pieces = id;
  style.textContent = cssFor(id);
  document.head.appendChild(style);
  if (SETS[id].url) for (const [c, t] of CODES) new Image().src = SETS[id].url(`${c}${t.toUpperCase()}`); // fetch before first use
}

/** Piece letter as in FEN (K, n, ...) to the class used on the board, e.g. "wK" or "bN". */
export const pieceClass = (p) => (p === p.toUpperCase() ? 'w' : 'b') + p.toUpperCase();
