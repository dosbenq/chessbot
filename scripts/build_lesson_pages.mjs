// Writes one plain page per opening lesson and per endgame lesson into the built copy of the site (#394):
//
//   node scripts/build_lesson_pages.mjs _site        (scripts/vercel_build.sh runs it)
//
// The interactive lessons are drawn by JavaScript and share one address, so a search engine or an AI crawler that runs
// no scripts sees none of them. These pages hold the same lessons as text and board pictures: openings/<id>.html and
// endgames/<id>.html. Everything in them comes from the lesson files (site/js/lessons/data, site/data/endgames), so there
// is no second copy to keep in step; what only makes sense beside the buttons of the interactive lesson is left out
// (forReading). The script also links the pages from openings.html and endgames.html, where LINKS_MARK stands, and adds
// them to sitemap.xml.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { LESSONS } from '../site/js/lessons/catalog.js';
import { compile, formatLine } from '../site/js/lessons/model.js';
import { allLessons } from '../site/js/endgames/curriculum.js';
import { goalSentence, sideOf } from '../site/js/endgames/rules.js';
import { arrowGeometry, isLight, pieceName, placement, SQUARES, toScreen } from '../site/js/board/geometry.js';
import { BASE } from './check_pages.mjs';

export const LINKS_MARK = '<!-- lesson-pages -->';
const NAME = { w: 'White', b: 'Black' };

const esc = (s) => String(s).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const capital = (s) => s.charAt(0).toUpperCase() + s.slice(1);

/** A lesson's text without what the coach says about the page itself: greetings, "Your turn", which button to press. */
export function forReading(text) {
  return text.split(/(?<=[.!?])\s+(?=[A-Z0-9])/)
    .filter((s) => !/^(Hello|Welcome back|Well done|Your turn)\b[^:]*[.!]$/.test(s) && !/^Press\b|\bbuttons?\b|^This is the position where it starts\./.test(s))
    .map((s) => capital(s.replace(/^(Your turn: |Yes, (?=\d))/, '')))
    .join(' ');
}

// ------------------------------------------------------------------ the board picture

// The marks as the site's board draws them: the tokens --arrow-* and --ring-* of css/tokens.css, in squares.
const ARROW = { width: 0.17, headLength: 0.42, headWidth: 0.5, inset: 0.08, corner: 0.03 };
const RING = { radius: 0.44, width: 0.07 };
const n = (x) => String(+x.toFixed(3));
const path = (points) => points.map((p, i) => `${i ? 'L' : 'M'}${n(p.x)} ${n(p.y)}`).join('');

/** Where every piece stands, in words: "White: king e1, queen c2. Black: king d5." */
export function inWords(fen) {
  const at = placement(fen);
  return ['w', 'b'].map((color) => {
    const list = [];
    for (const type of 'KQRBNP') {
      for (const sq of SQUARES) if (at.get(sq) === color + type) list.push(`${pieceName({ color, type: type.toLowerCase() }).split(' ')[1]} ${sq}`);
    }
    return `${NAME[color]}: ${list.join(', ')}.`;
  }).join(' ');
}

/** A position as an SVG. ``label`` is what a reader who does not see it is told, before where the pieces stand. Without ``coordinates`` for a board too small to print them readably. */
export function boardSvg(fen, { side = 'white', last = null, marks = [], label = '', coordinates = true } = {}) {
  const place = (sq) => toScreen(sq, side);
  const centre = (sq) => { const s = place(sq); return { x: s.x + 0.5, y: s.y + 0.5 }; };
  const square = (sq) => { const s = place(sq); return `M${s.x} ${s.y}h1v1h-1z`; };
  const wash = last ? `<path class="lp-last" d="${last.map(square).join('')}"/>` : '';
  const out = [`<g class="lp-squares"><rect class="lp-light" width="8" height="8"/><path class="lp-dark" d="${SQUARES.filter((sq) => !isLight(sq)).map(square).join('')}"/>${wash}</g>`];
  if (coordinates) { // beside the board, where no piece covers them
    for (const sq of SQUARES) {
      const s = place(sq);
      if (s.x === 0) out.push(`<text x="-0.24" y="${n(s.y + 0.6)}">${sq[1]}</text>`);
      if (s.y === 7) out.push(`<text x="${n(s.x + 0.5)}" y="8.33">${sq[0]}</text>`);
    }
  }
  for (const [sq, piece] of placement(fen)) {
    const s = place(sq);
    out.push(`<image href="assets/pieces/cburnett/${piece}.svg" x="${s.x}" y="${s.y}" width="1" height="1"/>`);
  }
  for (const m of marks) {
    if (m.square) {
      const c = centre(m.square);
      out.push(`<circle class="lp-mark lp-${m.color}" cx="${c.x}" cy="${c.y}" r="${RING.radius}" fill="none" stroke-width="${RING.width}"/>`);
      continue;
    }
    const g = arrowGeometry(centre(m.from), centre(m.to), ARROW);
    out.push(`<g class="lp-mark lp-${m.color}"><path d="${path(g.body)}" fill="none" stroke-width="${g.width}"/><path d="${path(g.head)}Z" fill="currentColor" stroke-width="${n(g.corner * 2)}"/></g>`);
  }
  return `<svg class="mb lp-board" viewBox="${coordinates ? '-0.4 0 8.4 8.4' : '0 0 8 8'}" role="img" aria-label="${esc(`${label} ${inWords(fen)}`.trim())}">${out.join('')}</svg>`;
}

// ------------------------------------------------------------------ an opening lesson

/**
 * An opening lesson cut into parts to read, each ending at a position worth a picture: a question of the lesson, a
 * choice with side lines, or its end. A part is {moves: its heading, sans, text: [...], also: [{move, text}], board, sides: [...]}.
 * ``also`` holds what the lesson says about other moves in place of its own.
 */
export function openingParts(lesson) {
  const walk = compile(lesson);
  const parts = [];
  let text = [];
  let from = 0; // how many moves were played before this part
  lesson.steps.forEach((step, i) => {
    const at = walk.steps[i];
    const isLast = i === lesson.steps.length - 1;
    const said = forReading(step.say);
    if (said) text.push(said);
    if (i === 0 && !step.ask) { // the introduction stands above the first part
      parts.push({ moves: null, sans: [], text, also: [], board: null, sides: [] });
      text = [];
      return;
    }
    if (!step.ask && !step.previews && !isLast) return;
    const numbered = (list, before) => formatLine(list, { first: Math.floor(before / 2) + 1, black: before % 2 === 1 });
    const also = [];
    if (step.ask) {
      const [own, ...others] = step.ask.answers;
      text.push(forReading(own.say));
      for (const [san, say] of [...others.map((a) => [a.san, a.say]), ...Object.entries(step.ask.nudges ?? {})]) also.push({ move: numbered([san], at.arrived.length), text: forReading(say) });
    }
    const upTo = at.arrived.length + (step.ask ? 1 : 0);
    const sans = walk.sans.slice(from, upTo);
    parts.push({
      moves: sans.length ? numbered(sans, from) : step.previews ? `What ${NAME[at.turn]} can play` : 'What to remember',
      sans,
      text,
      also,
      board: sans.length ? { fen: at.after.fen, last: at.after.last, marks: (step.ask ? step.ask.marks : step.marks) ?? [], line: formatLine(walk.sans.slice(0, upTo)) } : null,
      sides: at.previews.map((p, k) => {
        const line = numbered(p.moves.map((m) => m.san), upTo);
        return { moves: line, sans: p.moves.map((m) => m.san), text: forReading(step.previews[k].say), board: { ...p.at, marks: step.previews[k].marks ?? [], line: formatLine([...walk.sans.slice(0, upTo), ...p.moves.map((m) => m.san)]) } };
      }),
    });
    text = [];
    from = upTo;
  });
  return parts;
}

const para = (text, cls = '') => `<p${cls ? ` class="${cls}"` : ''}>${esc(text)}</p>`;
/** What is said about another move, with that move in front unless the text itself begins with it. */
const otherMove = ({ move, text }) => `<p class="lp-also">${text.startsWith(move.replace(' ', '')) ? '' : `<strong>Instead ${esc(move)}:</strong> `}${esc(text)}</p>`;
const picture = (board, side, coordinates = true) => `<figure class="lp-fig">${boardSvg(board.fen, { side, last: board.last, marks: board.marks, coordinates, label: `Board after ${board.line}.` })}</figure>`;

function openingBody(lesson) {
  const [intro, ...parts] = openingParts(lesson);
  const sections = parts.map((p) => `<section class="lp-part">
    ${p.board ? picture(p.board, lesson.side) : ''}
    <div class="lp-text">
      <h2>${esc(p.moves)}</h2>
      ${p.text.map((t) => para(t)).join('\n      ')}
      ${p.also.map(otherMove).join('\n      ')}
    </div>
  </section>${p.sides.map((s) => `
  <section class="lp-part lp-side">
    ${picture(s.board, lesson.side, false)}
    <div class="lp-text">
      <p class="t-overline">Side line</p>
      <h3>${esc(s.moves)}</h3>
      ${para(s.text)}
    </div>
  </section>`).join('')}`);
  return `${intro.text.map((t) => para(t, 'lp-intro')).join('\n  ')}
  <p class="lp-line"><span class="t-overline">The whole line</span> ${esc(formatLine(compile(lesson).sans))}</p>
  ${sections.join('\n  ')}`;
}

// ------------------------------------------------------------------ an endgame lesson

function endgameBody(lesson) {
  return `${lesson.text.map((t) => para(t, 'lp-intro')).join('\n  ')}
  ${lesson.positions.map((p, i) => {
    const mover = sideOf(p.fen);
    return `<section class="lp-part">
    <figure class="lp-fig">${boardSvg(p.fen, { side: mover === 'b' ? 'black' : 'white', label: `${p.title}. ${NAME[mover]} to move.` })}</figure>
    <div class="lp-text">
      <h2>${esc(p.title)}</h2>
      <p><strong>${NAME[mover]} to move.</strong> ${esc(goalSentence(p))}</p>
      <details class="lp-hint"><summary>Show the hint</summary>${para(p.hint)}</details>
      <p><a class="btn" href="endgames.html?lesson=${lesson.id}&amp;pos=${i + 1}">Play it against the engine</a></p>
    </div>
  </section>`;
  }).join('\n  ')}`;
}

// ------------------------------------------------------------------ the pages

/** Every page: {file, kind, title, name, description, lead, facts, body, play, more}. */
export function lessonPages() {
  const openings = LESSONS.map((l) => ({
    file: `openings/${l.id}.html`,
    kind: 'openings',
    name: l.title,
    title: `${l.title}: the opening explained move by move`,
    description: `${l.blurb} The main line for ${capital(l.side)} on a board, with the ideas behind the moves.`,
    lead: l.blurb,
    facts: `for ${capital(l.side)}`,
    body: openingBody(l),
    play: { href: `openings.html?view=lessons#${l.id}`, label: 'Play this lesson on the board' },
  }));
  const endgames = allLessons().map((l) => ({
    file: `endgames/${l.id}.html`,
    kind: 'endgames',
    name: l.title,
    title: `${l.title}: chess endgame lesson`,
    description: l.idea,
    lead: l.idea,
    facts: `${l.stage.title}`,
    body: endgameBody(l),
    play: { href: `endgames.html?lesson=${l.id}`, label: 'Practise this endgame' },
  }));
  if (!openings.length || !endgames.length) throw new Error('no lessons to write pages from');
  return [...openings, ...endgames].map((page, i, all) => ({ ...page, more: all.filter((p) => p.kind === page.kind && p !== page) }));
}

const links = (pages) => pages.map((p) => `<a href="${p.file}">${esc(p.name)}</a>`).join('\n    ');

/** A page as HTML. ``base`` lets it use the same relative addresses as the pages at the top of the site. */
export function render(page) {
  const address = BASE + page.file;
  const image = `${BASE}og-image.png`;
  const main = page.kind === 'openings' ? { href: 'openings.html?view=lessons', label: 'Openings' } : { href: 'endgames.html', label: 'Endgames' };
  return `<!DOCTYPE html>
<!-- Written by scripts/build_lesson_pages.mjs from the lesson files. Do not edit. -->
<html lang="en">
<head>
<meta charset="utf-8">
<base href="/">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${esc(page.title)}</title>
<meta name="description" content="${esc(page.description)}">
<link rel="canonical" href="${address}">
<meta property="og:type" content="article">
<meta property="og:site_name" content="Gapfinder">
<meta property="og:title" content="${esc(page.title)}">
<meta property="og:description" content="${esc(page.description)}">
<meta property="og:url" content="${address}">
<meta property="og:image" content="${image}">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="The Gapfinder mark and name, with the line: Find the gaps between you and the next rating band.">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${esc(page.title)}">
<meta name="twitter:description" content="${esc(page.description)}">
<meta name="twitter:image" content="${image}">
<meta name="color-scheme" content="light dark">
<link rel="icon" href="favicon.ico" sizes="32x32">
<link rel="icon" href="favicon.svg" type="image/svg+xml">
<link rel="apple-touch-icon" href="apple-touch-icon.png">
<link rel="manifest" href="site.webmanifest">
<meta name="theme-color" content="#f4f4f1" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#121211" media="(prefers-color-scheme: dark)">
<link rel="stylesheet" href="css/tokens.css">
<link rel="stylesheet" href="css/base.css">
<link rel="stylesheet" href="css/board.css">
<link rel="stylesheet" href="css/nav.css">
<link rel="stylesheet" href="css/settings.css">
<link rel="stylesheet" href="css/lesson-page.css">
<link rel="preload" href="assets/fonts/inter/inter-latin-var.woff2" as="font" type="font/woff2" crossorigin>
<script>
  // Apply a requested or saved theme before first paint, so the page never flashes.
  (function () {
    var q = new URLSearchParams(location.search);
    var root = document.documentElement;
    ["theme", "board", "motion"].forEach(function (k) {
      var v = q.get(k);
      try { v = v || localStorage.getItem("gf-" + k); } catch (e) {}
      if (v) root.setAttribute("data-" + k, v);
    });
  })();
</script>
</head>
<body>

<a class="skip btn" href="${page.file}#main">Skip to the lesson</a>

<header id="site-header" class="top"><div class="top-in"><a class="brand" href="index.html"><b>Gapfinder</b></a></div></header>
<script type="module">
  import { mountNav } from './js/nav/nav.js';
  mountNav(document.getElementById('site-header'), { current: 'practice', child: '${page.kind}' });
</script>

<main id="main" class="lp">
  <p class="t-overline"><a href="${main.href}">${main.label}</a> · ${esc(page.facts)}</p>
  <h1>${esc(page.name)}</h1>
  <p class="t-lead">${esc(page.lead)}</p>
  <p class="lp-play"><a class="btn btn--primary btn--lg" href="${page.play.href}">${page.play.label}</a></p>
  ${page.body}
  <aside class="lp-next card">
    <h2>Does this cost you games?</h2>
    <p>Type your chess.com or Lichess username, and Gapfinder reads your recent games in your browser to find the gaps that cost you the most points. It is free, with no account.</p>
    <p class="lp-play"><a class="btn btn--primary" href="index.html">Find my gaps</a> <a class="btn" href="${page.play.href}">${page.play.label}</a></p>
  </aside>
  <nav class="lp-more" aria-labelledby="lp-more">
    <h2 id="lp-more">More ${page.kind === 'openings' ? 'opening' : 'endgame'} lessons</h2>
    <div class="lp-links">
    ${links(page.more)}
    </div>
  </nav>
  <p class="lp-foot t-caption">Written for this site. Not affiliated with chess.com or Lichess.</p>
</main>
</body>
</html>
`;
}

/** Write the pages into ``folder``, a copy of site/, link them and add them to its sitemap. Returns their files. */
export function buildInto(folder) {
  const pages = lessonPages();
  const change = (name, from, to) => {
    const file = join(folder, name);
    const text = readFileSync(file, 'utf8');
    if (text.split(from).length !== 2) throw new Error(`${name}: expected "${from}" once`);
    writeFileSync(file, text.replace(from, () => to));
  };
  for (const kind of ['openings', 'endgames']) {
    const own = pages.filter((p) => p.kind === kind);
    mkdirSync(join(folder, kind), { recursive: true });
    for (const page of own) writeFileSync(join(folder, page.file), render(page));
    change(`${kind}.html`, LINKS_MARK, `<nav class="lesson-links" aria-label="Lessons to read"><span class="t-caption">Lessons to read:</span>\n    ${links(own)}</nav>`);
  }
  change('sitemap.xml', '</urlset>', `${pages.map((p) => `  <url><loc>${BASE}${p.file}</loc></url>\n`).join('')}</urlset>`);
  return pages.map((p) => p.file);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const folder = process.argv[2];
  if (!folder || resolve(folder) === fileURLToPath(new URL('../site', import.meta.url))) throw new Error('name the built copy, such as _site: the pages are not kept in site/');
  console.log(`${folder}: ${buildInto(folder).length} lesson pages`);
}
