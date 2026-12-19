// Renders the candidate logo marks side by side: each at 16, 32, 48 and 180 px, and at 16 px inside
// a mock browser tab, light and dark. Writes site/brand-shots/candidates.png (and an @2x copy).
//
//   NODE_PATH="$(npm root -g)" node scripts/brand/compare.mjs
import { readFileSync, readdirSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const dir = join(root, 'site', 'brand-shots', 'candidates');
const out = join(root, 'site', 'brand-shots');
mkdirSync(out, { recursive: true });

const files = readdirSync(dir).filter((f) => f.endsWith('.svg')).sort();
const uri = (f) => `data:image/svg+xml;base64,${readFileSync(join(dir, f)).toString('base64')}`;

const tab = (f, theme) => `
  <div class="strip ${theme}"><div class="tab"><img src="${uri(f)}" width="16" height="16"><span>Gapfinder</span><i>×</i></div><div class="tab off"><span>New tab</span></div></div>`;

const row = (f) => `
  <section><h2>${f.replace('.svg', '')}</h2>
    <div class="sizes">${[16, 32, 48, 180].map((s) => `<figure><img src="${uri(f)}" width="${s}" height="${s}"><figcaption>${s}</figcaption></figure>`).join('')}</div>
    ${tab(f, 'light')}${tab(f, 'dark')}
  </section>`;

const html = `<!doctype html><meta charset="utf-8"><style>
  body { margin: 0; padding: 24px; font: 13px system-ui, sans-serif; background: #fff; color: #1a1a18; width: max-content; }
  section { display: grid; grid-template-columns: 140px auto 220px 220px; align-items: center; gap: 24px; padding: 16px 0; border-bottom: 1px solid #e1e1dc; }
  h2 { font-size: 14px; margin: 0; }
  .sizes { display: flex; align-items: flex-end; gap: 16px; }
  figure { margin: 0; display: grid; justify-items: center; gap: 4px; color: #696963; }
  img { image-rendering: auto; display: block; }
  .strip { display: flex; align-items: flex-end; height: 40px; padding: 0 8px; border-radius: 8px; }
  .strip.light { background: #dfe3e8; } .strip.dark { background: #1f1f1f; }
  .tab { display: flex; align-items: center; gap: 8px; height: 34px; padding: 0 10px; width: 120px; border-radius: 8px 8px 0 0; font: 12px system-ui, sans-serif; }
  .light .tab { background: #fff; color: #1f1f1f; } .dark .tab { background: #3c3c3c; color: #e3e3e3; }
  .tab.off { background: transparent; color: inherit; opacity: .7; }
  .light .tab.off { color: #444; } .dark .tab.off { color: #bbb; }
  .tab span { flex: 1; } .tab i { font-style: normal; opacity: .6; }
</style>${files.map(row).join('')}`;

const browser = await chromium.launch();
for (const scale of [1, 2]) {
  const page = await browser.newPage({ deviceScaleFactor: scale });
  await page.setContent(html);
  await page.locator('body').screenshot({ path: join(out, scale === 1 ? 'candidates.png' : 'candidates@2x.png') });
  await page.close();
}
await browser.close();
console.log(`compared ${files.length} candidates -> site/brand-shots/candidates.png`);
