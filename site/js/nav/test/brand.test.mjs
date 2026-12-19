// The brand files (#351): every page links the icons and the manifest, the manifest is valid and its
// icons exist at the sizes it claims, and the home page carries the social card.
//
//   node --test site/js/nav/test/brand.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SITE = resolve(fileURLToPath(new URL('../../../', import.meta.url)));
const pages = readdirSync(SITE).filter((f) => f.endsWith('.html'));

/** Width and height of a PNG, from its IHDR chunk. */
function pngSize(file) {
  const b = readFileSync(join(SITE, file));
  assert.equal(b.toString('latin1', 1, 4), 'PNG', `${file} is a PNG`);
  return [b.readUInt32BE(16), b.readUInt32BE(20)];
}

test('every page links the favicon, the touch icon, the manifest and both theme colours', () => {
  assert.ok(pages.length > 10);
  for (const page of pages) {
    const head = readFileSync(join(SITE, page), 'utf8').split('</head>')[0];
    for (const tag of [
      '<link rel="icon" href="favicon.ico" sizes="32x32">',
      '<link rel="icon" href="favicon.svg" type="image/svg+xml">',
      '<link rel="apple-touch-icon" href="apple-touch-icon.png">',
      '<link rel="manifest" href="site.webmanifest">',
      'name="theme-color" content="#f4f4f1" media="(prefers-color-scheme: light)"',
      'name="theme-color" content="#121211" media="(prefers-color-scheme: dark)"',
    ]) assert.ok(head.includes(tag), `${page}: ${tag}`);
  }
});

test('the manifest parses and its icons exist at the sizes it names', () => {
  const m = JSON.parse(readFileSync(join(SITE, 'site.webmanifest'), 'utf8'));
  assert.equal(m.name, 'Gapfinder');
  assert.ok(m.short_name && m.start_url && m.theme_color && m.background_color && m.display);
  assert.ok(m.icons.some((i) => i.sizes === '192x192') && m.icons.some((i) => i.sizes === '512x512'));
  assert.ok(m.icons.some((i) => i.purpose === 'maskable'));
  for (const icon of m.icons) {
    assert.ok(existsSync(join(SITE, icon.src)), icon.src);
    if (icon.type === 'image/png') assert.deepEqual(pngSize(icon.src).join('x'), icon.sizes, icon.src);
  }
  assert.deepEqual(pngSize('apple-touch-icon.png'), [180, 180]);
});

test('favicon.ico holds 16, 32 and 48 px images', () => {
  const b = readFileSync(join(SITE, 'favicon.ico'));
  assert.equal(b.readUInt16LE(2), 1, 'icon type');
  const n = b.readUInt16LE(4);
  const sizes = Array.from({ length: n }, (_, i) => b.readUInt8(6 + 16 * i));
  assert.deepEqual(sizes, [16, 32, 48]);
});

test('the home page has the social card, an absolute 1200 x 630 image', () => {
  const html = readFileSync(join(SITE, 'index.html'), 'utf8');
  const image = html.match(/<meta property="og:image" content="([^"]+)">/)?.[1];
  assert.match(image, /^https:\/\/.+\/og-image\.png$/);
  assert.ok(html.includes('<meta name="twitter:card" content="summary_large_image">'));
  for (const p of ['og:title', 'og:description', 'og:url']) assert.ok(html.includes(`property="${p}"`), p);
  assert.deepEqual(pngSize('og-image.png'), [1200, 630]);
});
