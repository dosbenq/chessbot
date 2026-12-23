// Checks what search engines and link previews read in every page (#393), in site/ or in the built copy:
//
//   node scripts/check_pages.mjs [folder]      (default: site)
//
// A page that is about the site is public: it needs its own title and description, its main address, social tags and
// a place in the sitemap. A page that shows only the player's own data, or only forwards, says noindex and stays out.
// Prints one line per problem and ends with status 1 when there is any. docs/site/search.md explains the rules.

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const BASE = 'https://gapfinderchess.com/';
/** Pages for developers: scripts/vercel_build.sh leaves them out of the built copy. */
const INTERNAL = ['styleguide.html', 'board.html'];
/** Pages that only forward or move data: nobody shares them, so they need no social tags. */
const PASSING = ['lessons.html', 'move.html'];
/** Pages a search must not list: a visitor from there would find them empty, or a demonstration. */
const PERSONAL = ['report.html', 'plan.html', 'replay.html', 'live.html'];
/** The folders of pages that scripts/build_lesson_pages.mjs writes. */
const LESSONS = ['openings', 'endgames'];

const attribute = (tag, name) => tag.match(new RegExp(`\\b${name}="([^"]*)"`))?.[1] ?? null;

/** What the head of a page says. */
export function readHead(html) {
  const head = html.split('</head>')[0].replace(/<!--[\s\S]*?-->/g, '');
  const meta = {};
  for (const [tag] of head.matchAll(/<meta\b[^>]*>/g)) {
    const key = attribute(tag, 'name') ?? attribute(tag, 'property');
    if (key) meta[key] ??= attribute(tag, 'content');
  }
  const canonical = [...head.matchAll(/<link\b[^>]*>/g)].map(([t]) => t).filter((t) => attribute(t, 'rel') === 'canonical').map((t) => attribute(t, 'href'));
  return { title: head.match(/<title>([^<]*)<\/title>/)?.[1].trim() ?? '', canonical, meta };
}

/** Problems of a set of pages: ``pages`` is {file name: html}, ``sitemap`` and ``robots`` are those files' texts. */
export function checkPages(pages, sitemap, robots) {
  const problems = [];
  const listed = [...sitemap.matchAll(/<loc>([^<]*)<\/loc>/g)].map((m) => m[1]);
  const seen = { title: new Map(), description: new Map() };
  const open = [];
  for (const [file, html] of Object.entries(pages)) {
    if (INTERNAL.includes(file)) continue;
    const say = (text) => problems.push(`${file}: ${text}`);
    const { title, canonical, meta } = readHead(html);
    const address = BASE + (file === 'index.html' ? '' : file);
    const hidden = /\bnoindex\b/.test(meta.robots ?? '');

    if (!title) say('no title');
    if (!PASSING.includes(file)) {
      if (!meta.description) say('no description');
      for (const key of ['og:title', 'og:description', 'og:image', 'og:image:alt', 'twitter:card', 'twitter:title', 'twitter:description', 'twitter:image']) if (!meta[key]) say(`no ${key}`);
      if (meta['og:url'] !== address) say(`og:url is not ${address}`);
      for (const key of ['og:image', 'twitter:image']) if (meta[key] && !meta[key].startsWith(BASE)) say(`${key} is not a full address on ${BASE}`);
    }
    if (!hidden && [...PASSING, ...PERSONAL].includes(file)) say('does not say noindex');
    if (hidden) {
      if (listed.includes(address)) say('says noindex but is in the sitemap');
      if (canonical.length) say('says noindex and names a main address too');
      continue;
    }
    open.push(address);
    if (canonical.length !== 1 || canonical[0] !== address) say(`the main address (canonical) is not ${address}`);
    if (!listed.includes(address)) say('is not in the sitemap');
    if (title.length > 65) say(`the title has ${title.length} characters, more than a search result shows`);
    for (const [what, text] of [['title', title], ['description', meta.description]]) {
      if (!text) continue;
      if (seen[what].has(text)) say(`same ${what} as ${seen[what].get(text)}`);
      seen[what].set(text, file);
    }
  }
  for (const address of listed) if (!open.includes(address)) problems.push(`sitemap.xml: ${address} is not a public page`);
  if (new Set(listed).size !== listed.length) problems.push('sitemap.xml: lists a page twice');
  if (/^\s*Disallow:\s*\S/im.test(robots)) problems.push('robots.txt: keeps search engines out of a part of the site');
  if (!robots.includes(`Sitemap: ${BASE}sitemap.xml`)) problems.push(`robots.txt: does not name ${BASE}sitemap.xml`);
  return problems;
}

/** The same for a folder. */
export function checkFolder(folder) {
  const read = (name) => (existsSync(join(folder, name)) ? readFileSync(join(folder, name), 'utf8') : '');
  const files = readdirSync(folder).filter((f) => f.endsWith('.html')).sort();
  for (const kind of LESSONS) { // only in the built copy
    if (existsSync(join(folder, kind))) files.push(...readdirSync(join(folder, kind)).filter((f) => f.endsWith('.html')).sort().map((f) => `${kind}/${f}`));
  }
  if (!files.length) return [`${folder}: no pages`];
  return checkPages(Object.fromEntries(files.map((f) => [f, read(f)])), read('sitemap.xml'), read('robots.txt'));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const folder = process.argv[2] ?? 'site';
  const problems = checkFolder(folder);
  for (const p of problems) console.log(p);
  console.log(problems.length ? `${problems.length} problem(s)` : `${folder}: every page is in order`);
  process.exitCode = problems.length ? 1 : 0;
}
