// The timeline of merged pull requests, one lane per model (#201 stage 2, CB-13).
//
// One SVG, redrawn when its width changes. Each dot is a link to its pull
// request. Identity is carried by the lane (position and a direct label), never
// by colour. Pointer: the nearest dot within reach lights up and shows a tip, so
// the target is far larger than the dot. Keyboard: the chart is one tab stop;
// arrows move along a lane (Left, Right, Home, End) and between lanes (Up, Down).

const SVGNS = 'http://www.w3.org/2000/svg';
const R = 5;              // dot radius: a 10 px marker
const STEP = 2 * R + 2;   // centre to centre when stacked: a 2 px gap
const REACH = 24;         // pointer reach around a dot, px
const HOUR = 3600000;

const el = (name, attrs = {}, parent) => {
  const n = document.createElementNS(SVGNS, name);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
  if (parent) parent.append(n);
  return n;
};

const two = (n) => String(n).padStart(2, '0');
const dayName = (t) => new Date(t).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
const stamp = (t) => {
  const d = new Date(t);
  return `${d.getUTCDate()} ${d.toLocaleDateString('en-GB', { month: 'short', timeZone: 'UTC' })}, ${two(d.getUTCHours())}:${two(d.getUTCMinutes())} UTC`;
};

/** Place dots on one lane: on the line if free, else alternately above and below. */
function swarm(xs) {
  const placed = [];
  return xs.map((x) => {
    for (let k = 0; ; k++) {
      const level = k === 0 ? 0 : (k % 2 ? -1 : 1) * Math.ceil(k / 2);
      const clash = placed.some((p) => p.level === level && Math.abs(p.x - x) < STEP);
      if (!clash) { placed.push({ x, level }); return level; }
    }
  });
}

export function drawTimeline({ plot, tip, list, lanes, counts, merged, milestones, pr }) {
  const laneName = Object.fromEntries(lanes.map((l) => [l.id, l.name]));
  const items = merged.map((m, i) => ({ n: m.n, title: m.t, lane: m.lane, from: m.from, i, time: Date.parse(m.at) }));

  // The time axis runs from the midnight before the first merge to six hours after the last.
  const t0 = Math.floor(items[0].time / (24 * HOUR)) * 24 * HOUR;
  const t1 = Math.ceil(items[items.length - 1].time / (6 * HOUR)) * 6 * HOUR + 3 * HOUR;

  // The table view: every pull request in order, readable without the chart.
  list.replaceChildren(...items.map((m) => {
    const li = document.createElement('li');
    const n = document.createElement('a');
    n.className = 'n';
    n.href = pr(m.n);
    n.textContent = `#${m.n}`;
    const text = document.createElement('span');
    text.textContent = m.title;
    const who = document.createElement('span');
    who.className = 'who';
    who.textContent = `${stamp(m.time)} · ${laneName[m.lane]}${m.from ? `, started by ${m.from}` : ''}`;
    text.append(who);
    li.append(n, text);
    return li;
  }));

  let state = { current: 0, hot: -1, nodes: [], pos: [], keyboard: false, width: 0 };

  function render() {
    const width = Math.round(plot.clientWidth);
    if (!width || width === state.width) return;
    state.width = width;
    const narrow = width < 560;
    const gutter = narrow ? 0 : Math.min(176, Math.round(width * 0.2));
    const top = narrow ? 8 : 52;          // room for milestone labels
    const x = (t) => gutter + R + ((t - t0) / (t1 - t0)) * (width - gutter - 2 * R);

    // Lay out lanes from the swarm depth each needs at this width.
    const laneTop = [];
    const laneMid = [];
    let y = top;
    const levels = new Map();
    for (const lane of lanes) {
      const inLane = items.filter((m) => m.lane === lane.id);
      const lv = swarm(inLane.map((m) => x(m.time)));
      inLane.forEach((m, k) => levels.set(m.i, lv[k]));
      const up = Math.max(0, ...lv.map((l) => -l));
      const down = Math.max(0, ...lv);
      const label = narrow ? 24 : 0;
      laneTop.push(y);
      const mid = y + label + 12 + up * STEP + R;
      laneMid.push(mid);
      y = Math.max(mid + down * STEP + R + 12, y + label + 40);
    }
    const bottom = y;
    const height = bottom + 28;

    const svg = el('svg', {
      class: 'tl-svg' + (state.keyboard ? ' is-keyboard' : ''),
      viewBox: `0 0 ${width} ${height}`,
      width, height,
      role: 'group',
      'aria-label': `Timeline of ${items.length} merged pull requests, one lane per model`,
    });

    // Days: a hairline at each midnight, the date below the plot.
    for (let t = t0; t <= t1; t += 24 * HOUR) {
      const xx = Math.round(x(t)) + 0.5;
      if (narrow) {
        // Names sit above each lane here, so the day lines skip them.
        laneTop.forEach((lt, k) => {
          const end = k + 1 < laneTop.length ? laneTop[k + 1] : bottom;
          el('line', { class: 'tl-day-line', x1: xx, x2: xx, y1: lt + 26, y2: end }, svg);
        });
      } else {
        el('line', { class: 'tl-day-line', x1: xx, x2: xx, y1: top, y2: bottom }, svg);
      }
      if (x(t1) - x(t) > 64) {
        const lab = el('text', { class: 'tl-day', x: xx + 6, y: bottom + 18 }, svg);
        lab.textContent = narrow ? new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' }) : dayName(t);
      }
    }
    const utc = el('text', { class: 'tl-day-hour', x: width, y: bottom + 18, 'text-anchor': 'end' }, svg);
    utc.textContent = 'UTC';

    // Lanes: a line between them and the model's name.
    lanes.forEach((lane, k) => {
      if (k > 0) el('line', { class: 'tl-lane-line', x1: 0, x2: width, y1: laneTop[k] + 0.5, y2: laneTop[k] + 0.5 }, svg);
      const ty = narrow ? laneTop[k] + 18 : laneMid[k] - 2;
      const name = el('text', { class: 'tl-name', x: 0, y: ty }, svg);
      name.textContent = lane.name;
      const note = narrow
        ? el('text', { class: 'tl-note', x: width, y: ty, 'text-anchor': 'end' }, svg)
        : el('text', { class: 'tl-note', x: 0, y: ty + 16 }, svg);
      const n = el('tspan', { class: 'n' }, note);
      n.textContent = String(counts[lane.id]);
      note.append(narrow ? ' merged' : ` merged · ${lane.note}`);
    });

    // Milestones (wide screens only): a dashed leader up to a label, labels staggered.
    if (!narrow) {
      milestones.forEach((ms, k) => {
        const m = items.find((it) => it.n === ms.n);
        if (!m) return;
        const lane = lanes.findIndex((l) => l.id === m.lane);
        const cx = x(m.time);
        const cy = laneMid[lane] + levels.get(m.i) * STEP;
        const ly = k % 2 ? 34 : 14;
        el('line', { class: 'tl-ms-line', x1: cx, x2: cx, y1: ly + 6, y2: cy - R - 3 }, svg);
        const right = cx > width - 220;
        const label = el('text', { class: 'tl-ms-text', x: right ? cx + 4 : cx - 4, y: ly, 'text-anchor': right ? 'end' : 'start' }, svg);
        const n = el('tspan', { class: 'n' }, label);
        n.textContent = `#${m.n} `;
        label.append(ms.label);
      });
    }

    // Dots.
    const nodes = [];
    const pos = [];
    for (const m of items) {
      const lane = lanes.findIndex((l) => l.id === m.lane);
      const cx = x(m.time);
      const cy = laneMid[lane] + levels.get(m.i) * STEP;
      pos[m.i] = { x: cx, y: cy, lane };
      const by = laneName[m.lane] + (m.from ? `, started by ${m.from}` : '');
      const a = el('a', {
        class: 'tl-dot' + (m.from ? ' is-handover' : ''),
        href: pr(m.n),
        tabindex: m.i === state.current ? 0 : -1,
        'aria-label': `Pull request ${m.n}, merged ${stamp(m.time)}, by ${by}: ${m.title}`,
      }, svg);
      el('circle', { class: 'ring', cx, cy, r: R + 4 }, a);
      el('circle', { class: 'd', cx, cy, r: m.from ? R - 0.75 : R }, a);
      a.addEventListener('focus', () => { state.current = m.i; setHot(m.i); });
      nodes[m.i] = a;
    }

    // Layer for the lit dot, above every other mark; it never takes the pointer.
    state.top = el('g', { class: 'tl-top', 'aria-hidden': 'true', 'pointer-events': 'none' }, svg);

    state.nodes = nodes;
    state.pos = pos;
    state.svg = svg;
    plot.replaceChildren(svg);
    svg.addEventListener('keydown', onKey);
    svg.addEventListener('pointermove', onMove);
    svg.addEventListener('pointerleave', () => { if (!svg.contains(document.activeElement)) setHot(-1); });
    svg.addEventListener('click', onClick);
    svg.addEventListener('focusout', (e) => { if (!svg.contains(e.relatedTarget)) setHot(-1); });
    if (state.hot >= 0) setHot(state.hot, true);
  }

  function setHot(i, force = false) {
    if (i === state.hot && !force) return;
    if (state.hot >= 0 && state.nodes[state.hot]) state.nodes[state.hot].classList.remove('is-hot', 'is-current');
    state.hot = i;
    if (i < 0) { tip.hidden = true; if (state.top) state.top.replaceChildren(); return; }
    const node = state.nodes[i];
    node.classList.add('is-hot');
    if (document.activeElement === node) node.classList.add('is-current');
    // The lit dot is drawn again on a layer above all the others, so its ring is
    // never under a neighbour. (Moving the link itself would drop its focus.)
    state.top.replaceChildren();
    const lit = node.cloneNode(true);
    lit.removeAttribute('href');
    lit.removeAttribute('tabindex');
    lit.removeAttribute('aria-label');
    state.top.append(lit);
    showTip(items[i], state.pos[i]);
  }

  function showTip(m, p) {
    tip.replaceChildren();
    const meta = document.createElement('p');
    meta.className = 'tip-meta';
    meta.textContent = `#${m.n} · ${stamp(m.time)}`;
    const title = document.createElement('p');
    title.className = 'tip-title';
    title.textContent = m.title;
    const who = document.createElement('p');
    who.className = 'tip-who';
    who.textContent = laneName[m.lane] + (m.from ? `, after ${m.from} started it` : '');
    tip.append(meta, title, who);
    tip.hidden = false;
    // Above the dot if there is room, else below; kept inside the figure.
    const fig = tip.offsetParent || tip.parentElement;
    const plotBox = plot.getBoundingClientRect();
    const figBox = fig.getBoundingClientRect();
    const ox = plotBox.left - figBox.left;
    const oy = plotBox.top - figBox.top;
    const w = tip.offsetWidth;
    const h = tip.offsetHeight;
    let left = ox + p.x - w / 2;
    left = Math.max(8, Math.min(left, figBox.width - w - 8));
    let topY = oy + p.y - R - 10 - h;
    if (topY < 8) topY = oy + p.y + R + 10;
    tip.style.transform = `translate(${Math.round(left)}px, ${Math.round(topY)}px)`;
  }

  function nearest(px, py) {
    let best = -1;
    let bestD = REACH * REACH;
    state.pos.forEach((p, i) => {
      const d = (p.x - px) ** 2 + (p.y - py) ** 2;
      if (d < bestD) { bestD = d; best = i; }
    });
    return best;
  }

  function local(e) {
    const box = state.svg.getBoundingClientRect();
    return [e.clientX - box.left, e.clientY - box.top];
  }

  function onMove(e) {
    if (e.pointerType === 'touch') return;
    const i = nearest(...local(e));
    if (i >= 0) setHot(i);
    else if (!state.svg.contains(document.activeElement)) setHot(-1);
    state.svg.style.cursor = i >= 0 ? 'pointer' : '';
  }

  // A click near a dot opens it; a click on the dot itself is the link's own.
  function onClick(e) {
    if (e.target.closest('.tl-dot')) return;
    const i = nearest(...local(e));
    if (i >= 0) state.nodes[i].dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: e.ctrlKey, metaKey: e.metaKey, shiftKey: e.shiftKey }));
  }

  function laneOrder(lane) {
    return items.filter((m) => state.pos[m.i].lane === lane).map((m) => m.i);
  }

  function onKey(e) {
    const cur = state.current;
    const lane = state.pos[cur].lane;
    const row = laneOrder(lane);
    const at = row.indexOf(cur);
    let next = -1;
    if (e.key === 'ArrowRight') next = row[Math.min(row.length - 1, at + 1)];
    else if (e.key === 'ArrowLeft') next = row[Math.max(0, at - 1)];
    else if (e.key === 'Home') next = row[0];
    else if (e.key === 'End') next = row[row.length - 1];
    else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      const step = e.key === 'ArrowUp' ? -1 : 1;
      for (let l = lane + step; l >= 0 && l < lanes.length; l += step) {
        const other = laneOrder(l);
        if (!other.length) continue;
        const t = items[cur].time;
        next = other.reduce((a, b) => (Math.abs(items[b].time - t) < Math.abs(items[a].time - t) ? b : a));
        break;
      }
      if (next < 0) next = cur;
    } else {
      return;
    }
    e.preventDefault();
    move(next);
  }

  function move(i) {
    state.keyboard = true;
    state.svg.classList.add('is-keyboard');
    state.nodes[state.current].setAttribute('tabindex', '-1');
    state.current = i;
    const node = state.nodes[i];
    node.setAttribute('tabindex', '0');
    node.focus();
    node.classList.add('is-current');
    setHot(i, true);
  }

  // Keyboard focus that arrives by Tab also shows the ring; a mouse click does not.
  plot.addEventListener('keyup', (e) => {
    if (e.key === 'Tab' && state.svg && state.svg.contains(document.activeElement)) {
      state.keyboard = true;
      state.svg.classList.add('is-keyboard');
      state.nodes[state.current].classList.add('is-current');
      setHot(state.current, true);
    }
  });
  plot.addEventListener('pointerdown', () => {
    state.keyboard = false;
    if (state.svg) state.svg.classList.remove('is-keyboard');
  });

  render();
  new ResizeObserver(() => render()).observe(plot);
}
