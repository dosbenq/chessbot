// Playwright checks and review screenshots for the arrows layer (#179 stage 6).
// Review material only; this folder can be dropped before merge.
//
//   python -m http.server -d site 8000 &
//   node site/arrow-shots/verify.mjs http://localhost:8000 site/arrow-shots
//
// Needs the playwright package with Chromium (NODE_PATH or a local install).
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright'); // honours NODE_PATH

const BASE = process.argv[2] || 'http://localhost:8000';
const OUT = process.argv[3] || '.';
const results = [];
const check = (name, ok, extra = '') => { results.push([name, ok]); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  ' + extra : ''}`); };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const browser = await chromium.launch();

async function open({ theme = 'light', width = 1280, height = 860, touch = false, motion = 'full', query = '' } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2, hasTouch: touch, isMobile: touch });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.log('PAGE ERROR', e.message));
  await page.goto(`${BASE}/board.html?theme=${theme}&board=stone&motion=${motion}${query}`);
  await page.waitForFunction(() => window.marks && window.board);
  await page.evaluate(() => document.fonts.ready);
  return { ctx, page };
}

const pt = (page, sq, dx = 0, dy = 0) => page.evaluate(([sq, dx, dy]) => {
  const r = board.el.getBoundingClientRect(), S = r.width / 8, c = board.squareCentre(sq);
  return { x: r.left + c.x * S + dx * S, y: r.top + c.y * S + dy * S };
}, [sq, dx, dy]);

async function rightDrag(page, from, to, { mod = null, steps = 12, releaseAt = null } = {}) {
  const a = await pt(page, from), b = releaseAt || await pt(page, to);
  if (mod) await page.keyboard.down(mod);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(b.x, b.y, { steps });
  await page.mouse.up({ button: 'right' });
  if (mod) await page.keyboard.up(mod);
}
const state = (page) => page.evaluate(() => ({ arrows: marks.arrows, rings: marks.rings }));
const dom = (page) => page.evaluate(() => ({
  arrows: board.marksLayer.querySelectorAll('.cb-marks-arrows > .cb-mark').length,
  rings: board.marksLayer.querySelectorAll('.cb-marks-rings > .cb-mark').length,
  preview: board.marksLayer.querySelectorAll('.cb-marks-preview .cb-mark').length,
  fading: board.marksLayer.querySelectorAll('.cb-marks-fading .cb-mark').length,
}));

// ------------------------------------------------------------------ behaviour (desktop)
{
  const { ctx, page } = await open();
  await rightDrag(page, 'e2', 'e4');
  await rightDrag(page, 'c1', 'h6', { mod: 'Shift' });
  await rightDrag(page, 'g1', 'f3', { mod: 'Alt' });
  await rightDrag(page, 'b8', 'c6', { mod: 'Control' });
  let s = await state(page);
  check('straight, diagonal and knight arrows in four colours', same(s.arrows, [
    { from: 'e2', to: 'e4', color: 'green' }, { from: 'c1', to: 'h6', color: 'red' },
    { from: 'g1', to: 'f3', color: 'blue' }, { from: 'b8', to: 'c6', color: 'violet' }]), JSON.stringify(s.arrows));
  const knightPts = await page.evaluate(() => board.marksLayer.querySelector('[data-key="g1f3"] path').getAttribute('d'));
  check('knight arrow bends once (L shape: three points)', knightPts.split('L').length === 3, knightPts);
  const opac = await page.evaluate(() => getComputedStyle(board.marksLayer.querySelector('[data-key="e2e4"]')).opacity);
  check('committed arrow at --arrow-opacity (0.85)', opac === '0.85', opac);

  // Preview: snaps to squares, never to the pointer.
  const a = await pt(page, 'd2'), b = await pt(page, 'd5', 0.3, -0.2), c = await pt(page, 'd5', -0.2, 0.25);
  await page.mouse.move(a.x, a.y); await page.mouse.down({ button: 'right' });
  const ringPreview = await dom(page);
  await page.mouse.move(b.x, b.y, { steps: 8 });
  const d1 = await page.evaluate(() => board.marksLayer.querySelector('.cb-marks-preview path').getAttribute('d'));
  await page.mouse.move(c.x, c.y, { steps: 4 });
  const d2 = await page.evaluate(() => board.marksLayer.querySelector('.cb-marks-preview path').getAttribute('d'));
  const pOp = await page.evaluate(() => getComputedStyle(board.marksLayer.querySelector('.cb-marks-preview .cb-mark')).opacity);
  check('a ring preview shows from the moment of the right press', ringPreview.preview === 1);
  check('preview identical anywhere inside the target square (no jitter)', d1 === d2, d1);
  check('preview at --arrow-preview-opacity (0.5)', pOp === '0.5', pOp);
  await page.keyboard.down('Shift');
  const live = await page.evaluate(() => board.marksLayer.querySelector('.cb-marks-preview .cb-mark').dataset.color);
  await page.keyboard.up('Shift');
  check('preview colour follows a modifier pressed mid-drag', live === 'red', live);
  // Escape cancels.
  await page.keyboard.press('Escape');
  await page.mouse.up({ button: 'right' });
  s = await state(page);
  check('Escape cancels the arrow being drawn', s.arrows.length === 4 && (await dom(page)).preview === 0);

  // Release off the board cancels.
  const off = await page.evaluate(() => { const r = board.el.getBoundingClientRect(); return { x: r.right + 60, y: r.top + 40 }; });
  await rightDrag(page, 'a2', null, { releaseAt: off });
  s = await state(page);
  check('release off the board cancels', s.arrows.length === 4 && (await dom(page)).preview === 0);
  // Back to the start square cancels.
  { const p = await pt(page, 'a2'), q = await pt(page, 'a4');
    await page.mouse.move(p.x, p.y); await page.mouse.down({ button: 'right' });
    await page.mouse.move(q.x, q.y, { steps: 5 }); await page.mouse.move(p.x, p.y, { steps: 5 });
    const pv = (await dom(page)).preview;
    await page.mouse.up({ button: 'right' });
    s = await state(page);
    check('leaving and returning to the start square cancels (no preview, nothing drawn)', pv === 0 && s.arrows.length === 4 && s.rings.length === 0); }
  // Left button pressed during a right-drag cancels.
  { const p = await pt(page, 'a2'), q = await pt(page, 'a4');
    await page.mouse.move(p.x, p.y); await page.mouse.down({ button: 'right' });
    await page.mouse.move(q.x, q.y, { steps: 5 }); await page.mouse.down({ button: 'left' });
    await page.mouse.move(q.x + 3, q.y + 3);
    await page.mouse.up({ button: 'left' }); await page.mouse.up({ button: 'right' });
    s = await state(page);
    check('pressing the left button during a right-drag cancels it', s.arrows.length === 4 && (await dom(page)).preview === 0); }

  // Toggle and recolour.
  await rightDrag(page, 'e2', 'e4');
  s = await state(page);
  check('same arrow, same colour, removes it', !s.arrows.some((x) => x.from === 'e2'));
  await page.waitForTimeout(250);
  await rightDrag(page, 'g1', 'f3', { mod: 'Shift' });
  s = await state(page);
  check('same arrow, other colour, recolours it (one mark per pair, moved to top)',
    s.arrows.filter((x) => x.from === 'g1').length === 1 && s.arrows.at(-1).color === 'red', JSON.stringify(s.arrows));

  // Rings.
  const r = await pt(page, 'd4');
  await page.mouse.click(r.x, r.y, { button: 'right' });
  await page.keyboard.down('Alt'); await page.mouse.click(r.x + 5, r.y - 5, { button: 'right' }); await page.keyboard.up('Alt');
  s = await state(page);
  check('right-click toggles a ring; another colour recolours it', same(s.rings, [{ square: 'd4', color: 'blue' }]), JSON.stringify(s.rings));
  await page.keyboard.down('Alt'); await page.mouse.click(r.x, r.y, { button: 'right' }); await page.keyboard.up('Alt');
  check('right-click again with the same colour removes the ring', (await state(page)).rings.length === 0);
  await page.mouse.click(r.x, r.y, { button: 'right' });

  // Context menu suppressed on the board, not elsewhere.
  const menus = await page.evaluate(() => {
    const ev = (el) => { const e = new MouseEvent('contextmenu', { bubbles: true, cancelable: true }); el.dispatchEvent(e); return e.defaultPrevented; };
    return { board: ev(board.el), page: ev(document.querySelector('h2')) };
  });
  check('context menu suppressed on the board only', menus.board && !menus.page, JSON.stringify(menus));

  // Clear by left click, with the fade; new marks during the fade are unaffected.
  await page.waitForTimeout(250); // let the ring removed above finish fading
  const before = (await dom(page));
  const e5 = await pt(page, 'e5');
  await page.mouse.click(e5.x, e5.y);
  const mid = await dom(page);
  await rightDrag(page, 'f2', 'f4');
  await page.waitForTimeout(260);
  const after = await dom(page);
  s = await state(page);
  check('left click clears all marks with a fade', before.arrows + before.rings > 0 && mid.arrows === 0 && mid.fading === before.arrows + before.rings, JSON.stringify({ before, mid }));
  check('an arrow drawn during the fade survives it', after.fading === 0 && same(s.arrows, [{ from: 'f2', to: 'f4', color: 'green' }]), JSON.stringify(after));

  // Clear by a move (made by dragging a piece).
  await rightDrag(page, 'd7', 'd5', { mod: 'Shift' });
  await page.evaluate(() => board.move('e2', 'e4'));
  check('any move clears all marks', (await state(page)).arrows.length === 0);
  await page.evaluate(() => board.move('e7', 'e5'));

  // Flip keeps the marks (as squares) and redraws them.
  await rightDrag(page, 'g1', 'f3');
  const d0 = await page.evaluate(() => board.marksLayer.querySelector('[data-key="g1f3"] path').getAttribute('d'));
  await page.evaluate(() => board.flip());
  const dF = await page.evaluate(() => board.marksLayer.querySelector('[data-key="g1f3"] path').getAttribute('d'));
  check('marks survive a flip and are redrawn for the new orientation', (await state(page)).arrows.length === 1 && d0 !== dF, `${d0} -> ${dF}`);
  await page.evaluate(() => board.flip());

  // Layering: under a dragged piece, over resting pieces.
  const z = await page.evaluate(() => ({ marks: +getComputedStyle(board.marksLayer).zIndex, piece: +getComputedStyle(board.pieces.get('e4')).zIndex }));
  check('marks above resting pieces', z.marks > z.piece, JSON.stringify(z));

  // Resize: the layer follows the board (viewBox units).
  await page.setViewportSize({ width: 1000, height: 700 });
  const fit = await page.evaluate(() => { const a = board.el.getBoundingClientRect(), b = board.marksLayer.getBoundingClientRect(); return Math.abs(a.width - b.width) < 1 && Math.abs(a.height - b.height) < 1; });
  check('marks layer scales with the board on resize', fit);

  // Reduced motion: fade shortened to 100 ms.
  await page.evaluate(() => document.documentElement.setAttribute('data-motion', 'reduce'));
  const dur = await page.evaluate(async () => {
    marks.add({ from: 'a2', to: 'a4' }); await new Promise((r) => setTimeout(r, 150));
    marks.clear();
    const a = board.marksLayer.querySelector('.cb-marks-out').getAnimations()[0];
    return a.effect.getTiming().duration;
  });
  check('reduced motion: clearing fade is 100 ms', dur === 100, String(dur));
  await ctx.close();
}

// ------------------------------------------------------------------ touch
{
  const { ctx, page } = await open({ width: 390, height: 844, touch: true, theme: 'dark' });
  const cdp = await ctx.newCDPSession(page);
  const touch = (type, p) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: p ? [{ x: p.x, y: p.y, id: 1 }] : [] });
  const holdMs = await page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--touch-hold')));

  // Long press then drag: draws, moves nothing.
  const fen0 = await page.evaluate(() => board.fen());
  const a = await pt(page, 'g1'), b = await pt(page, 'f3');
  await touch('touchStart', a);
  await page.waitForTimeout(holdMs + 80);
  const held = await dom(page);
  for (let i = 1; i <= 8; i++) await touch('touchMove', { x: a.x + (b.x - a.x) * i / 8, y: a.y + (b.y - a.y) * i / 8 });
  await page.screenshot({ path: `${OUT}/touch-drawing-phone-dark.png` });
  await touch('touchEnd');
  let s = await state(page);
  check(`touch: hold (${holdMs} ms) shows a ring preview as feedback`, held.preview === 1);
  check('touch: long-press then drag draws an arrow and moves no piece',
    same(s.arrows, [{ from: 'g1', to: 'f3', color: 'green' }]) && fen0 === await page.evaluate(() => board.fen()));
  // Long press without moving: ring.
  const d = await pt(page, 'd4');
  await touch('touchStart', d); await page.waitForTimeout(holdMs + 80); await touch('touchEnd');
  check('touch: long-press and lift toggles a ring', same((await state(page)).rings, [{ square: 'd4', color: 'green' }]));
  // Quick drag still moves a piece (and clears marks).
  // A touch-dragged piece rides --touch-lift (0.6 S) above the finger, so the finger ends below e4.
  const e2 = await pt(page, 'e2'), e4 = await pt(page, 'e4', 0, 0.6);
  await touch('touchStart', e2);
  for (let i = 1; i <= 8; i++) await touch('touchMove', { x: e2.x, y: e2.y + (e4.y - e2.y) * i / 8 });
  await touch('touchEnd');
  const after = await page.evaluate(() => board.chess.history());
  check('touch: a quick drag still moves the piece', same(after, ['e4']), JSON.stringify(after));
  check('touch: the move cleared the marks', (await state(page)).arrows.length === 0);
  // Quick tap-tap still moves.
  const e7 = await pt(page, 'e7'), e5 = await pt(page, 'e5');
  await touch('touchStart', e7); await touch('touchEnd');
  await touch('touchStart', e5); await touch('touchEnd');
  check('touch: tap, tap still moves the piece', same(await page.evaluate(() => board.chess.history()), ['e4', 'e5']));
  await ctx.close();
}

// ------------------------------------------------------------------ screenshots
const SCENE = [['g1', 'f3', null], ['c4', 'f7', 'Shift'], ['e1', 'g1', 'Alt'], ['d1', 'h5', 'Control'], ['f3', 'e5', null], ['d5', 'e5', 'Shift']];
const FEN = 'r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/8/PPPP1PPP/RNBQK1NR w KQkq - 2 3';
async function scene(page) {
  for (const [f, t, m] of SCENE) await rightDrag(page, f, t, { mod: m });
  const p = await pt(page, 'f7');
  await page.keyboard.down('Control'); await page.mouse.click(p.x, p.y, { button: 'right' }); await page.keyboard.up('Control');
  const q = await pt(page, 'd4');
  await page.mouse.click(q.x, q.y, { button: 'right' });
  await page.mouse.move(5, 5);
  await page.waitForTimeout(200);
}
for (const theme of ['light', 'dark']) {
  for (const [w, h, name] of [[1280, 860, 'desktop'], [390, 844, 'phone']]) {
    const { ctx, page } = await open({ theme, width: w, height: h, query: `&fen=${encodeURIComponent(FEN)}` });
    await scene(page);
    await page.screenshot({ path: `${OUT}/${name}-${theme}.png` });
    if (name === 'desktop') {
      await page.locator('#board').screenshot({ path: `${OUT}/board-${theme}.png` });
    }
    await ctx.close();
  }
}

// Close-up: preview mid-draw, plus a frame sequence of drawing and of the fade.
{
  const { ctx, page } = await open({ query: `&fen=${encodeURIComponent(FEN)}`, width: 1280, height: 860 });
  const box = await page.locator('#board').boundingBox();
  const frames = [];
  const grab = async (label) => { frames.push([label, (await page.screenshot({ clip: box })).toString('base64')]); };
  await rightDrag(page, 'c4', 'f7', { mod: 'Shift' });
  const a = await pt(page, 'g1'), b = await pt(page, 'f3', 0.2, 0.15), c = await pt(page, 'e5', -0.15, 0.2);
  await grab('before');
  await page.mouse.move(a.x, a.y); await page.mouse.down({ button: 'right' }); await grab('right press: ring preview');
  await page.mouse.move((a.x + b.x) / 2 + 10, (a.y + b.y) / 2, { steps: 4 }); await grab('first square crossed: preview');
  await page.mouse.move(b.x, b.y, { steps: 4 }); await grab('on f3: knight L preview');
  await page.mouse.up({ button: 'right' }); await grab('released: committed');
  await page.mouse.move(a.x, a.y); await page.mouse.down({ button: 'right' }); await page.mouse.move(c.x, c.y, { steps: 6 }); await grab('second arrow preview');
  await page.mouse.up({ button: 'right' }); await page.mouse.move(5, 5); await grab('two arrows');
  await page.locator('#board').screenshot({ path: `${OUT}/preview-closeup.png` });
  // Fade: pause the animation at fixed points (the clock of the animation, not the wall).
  await page.evaluate(() => { const e = board.squareAt; });
  const h3 = await pt(page, 'h3');
  await page.mouse.click(h3.x, h3.y);
  for (const t of [0, 40, 80, 120, 160]) {
    await page.evaluate((t) => { for (const a of board.marksLayer.querySelector('.cb-marks-out').getAnimations()) { a.pause(); a.currentTime = t; } }, t);
    await grab(`fade ${t} ms`);
  }
  // Compose a contact sheet.
  const sheet = await ctx.newPage();
  await sheet.setViewportSize({ width: 1400, height: 800 });
  await sheet.setContent(`<style>body{margin:0;padding:16px;background:#f4f3ef;font:13px system-ui;display:grid;grid-template-columns:repeat(4,1fr);gap:12px}figure{margin:0}img{width:100%;display:block;border-radius:4px}figcaption{padding:6px 0;color:#444}</style>` +
    frames.map(([l, d]) => `<figure><img src="data:image/png;base64,${d}"><figcaption>${l}</figcaption></figure>`).join(''));
  await sheet.waitForLoadState();
  await sheet.screenshot({ path: `${OUT}/frames.png`, fullPage: true });
  await ctx.close();
}

await browser.close();
const failed = results.filter((r) => !r[1]).length;
console.log(`\n${results.length - failed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
