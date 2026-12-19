// The icon set (#337): every icon is well-formed SVG on Lucide's 24 x 24 grid, and every icon button is
// accessible (a type, an aria-label, a matching tooltip, a hidden icon).
//   node --test site/js/nav/test/icons.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { ICONS, svg, iconButtonHTML } from '../icons.js';

const REQUIRED = ['first', 'prev', 'next', 'last', 'play', 'pause', 'flip', 'settings', 'info', 'help', 'retry', 'hint',
  'eye', 'x', 'chevron-down', 'chevron-up', 'chevrons-left', 'chevrons-right', 'list', 'book', 'swords', 'target', 'sparkles'];

// The shapes Lucide uses and the attributes each may carry.
const SHAPES = {
  path: ['d'],
  circle: ['cx', 'cy', 'r'],
  rect: ['x', 'y', 'width', 'height', 'rx', 'ry'],
  line: ['x1', 'y1', 'x2', 'y2'],
  polyline: ['points'],
  polygon: ['points'],
  ellipse: ['cx', 'cy', 'rx', 'ry'],
};
const NUMBER = /^-?(\d+\.?\d*|\.\d+)$/;
const PATH_DATA = /^[MmLlHhVvCcSsQqTtAaZz0-9.,\s-]+$/;

/** A small strict XML reader for one SVG string: returns its elements, or throws on anything malformed. */
function parse(markup) {
  const elements = [];
  const stack = [];
  let rest = markup;
  while (rest.length) {
    const m = /^<(\/?)([a-z]+)((?:\s+[a-zA-Z:-]+="[^"<>]*")*)\s*(\/?)>/.exec(rest);
    assert.ok(m, `malformed markup near: ${rest.slice(0, 40)}`);
    const [whole, closing, name, attrText, selfClosing] = m;
    if (closing) {
      assert.equal(stack.pop(), name, `</${name}> closes the wrong element`);
    } else {
      const attrs = {};
      for (const a of attrText.matchAll(/([a-zA-Z:-]+)="([^"]*)"/g)) {
        assert.ok(!(a[1] in attrs), `duplicate attribute ${a[1]} on <${name}>`);
        attrs[a[1]] = a[2];
      }
      elements.push({ name, attrs });
      if (!selfClosing) stack.push(name);
    }
    rest = rest.slice(whole.length);
  }
  assert.equal(stack.length, 0, `unclosed: ${stack.join(', ')}`);
  return elements;
}

test('every icon the pages need is there', () => {
  for (const name of REQUIRED) assert.ok(ICONS[name], `missing icon ${name}`);
});

test('every icon is valid SVG on the 24 x 24 grid', () => {
  for (const name of Object.keys(ICONS)) {
    const [root, ...shapes] = parse(svg(name));
    assert.equal(root.name, 'svg', name);
    assert.equal(root.attrs.viewBox, '0 0 24 24', name);
    assert.equal(root.attrs.xmlns, 'http://www.w3.org/2000/svg', name);
    assert.equal(root.attrs['aria-hidden'], 'true', `${name} is decorative`);
    assert.equal(root.attrs.stroke, 'currentColor', `${name} takes the text colour`);
    assert.ok(shapes.length > 0, `${name} draws something`);
    for (const s of shapes) {
      assert.ok(SHAPES[s.name], `${name}: unexpected <${s.name}>`);
      for (const [k, v] of Object.entries(s.attrs)) {
        assert.ok(SHAPES[s.name].includes(k), `${name}: <${s.name}> has unexpected ${k}`);
        if (k === 'd') assert.match(v, PATH_DATA, `${name}: path data`);
        else if (k !== 'points') assert.match(v, NUMBER, `${name}: ${k}="${v}"`);
      }
    }
  }
});

test('svg() sizes, strokes and classes the icon, and refuses unknown names', () => {
  const [root] = parse(svg('flip', { size: 16, stroke: 1.75, className: 'x-y' }));
  assert.equal(root.attrs.width, '16');
  assert.equal(root.attrs['stroke-width'], '1.75');
  assert.equal(root.attrs.class, 'icon icon-flip x-y');
  assert.throws(() => svg('nope'), /no icon named/);
});

test('an icon button carries its label as aria-label and tooltip, and hides its icon', () => {
  for (const name of Object.keys(ICONS)) {
    const [button, icon] = parse(iconButtonHTML(name, { label: `Do ${name}` }));
    assert.equal(button.name, 'button');
    assert.equal(button.attrs.type, 'button', 'never submits a form');
    assert.equal(button.attrs['aria-label'], `Do ${name}`);
    assert.equal(button.attrs['data-tip'], `Do ${name}`);
    assert.match(button.attrs.class, /\bbtn\b.*\bbtn--icon\b/);
    assert.equal(icon.attrs['aria-hidden'], 'true');
  }
});

test('an icon button needs a label', () => {
  assert.throws(() => iconButtonHTML('flip'), /needs a label/);
  assert.throws(() => iconButtonHTML('flip', { label: '  ' }), /needs a label/);
});

test('icon button options: size, look, toggle, tooltip edge, extra attributes, escaping', () => {
  const [b, i] = parse(iconButtonHTML('hint', {
    label: 'Show "hint" & more', size: 'sm', variant: 'secondary', pressed: false, align: 'end', id: 'h1', attrs: { 'data-act': 'hint' },
  }));
  assert.equal(b.attrs.class, 'btn btn--icon btn--secondary btn--sm');
  assert.equal(b.attrs['aria-pressed'], 'false');
  assert.equal(b.attrs['data-tip-align'], 'end');
  assert.equal(b.attrs.id, 'h1');
  assert.equal(b.attrs['data-act'], 'hint');
  assert.equal(b.attrs['aria-label'], 'Show &quot;hint&quot; &amp; more');
  assert.equal(i.attrs.width, '20');
  const [big, bigIcon] = parse(iconButtonHTML('play', { label: 'Play', size: 'lg', variant: 'outline' }));
  assert.equal(big.attrs.class, 'btn btn--icon btn--lg');
  assert.equal(bigIcon.attrs.width, '24');
  assert.equal(big.attrs['aria-pressed'], undefined, 'not a toggle unless asked');
});
