// The game review card: an evaluation graph over the whole game, the move on
// screen with the engine's verdict and preferred line, and the totals for both
// sides. Everything comes from the server's review of a finished game (our own
// engine, node-limited); this module only draws it.

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

export const MARKS = { inaccuracy: '?!', mistake: '?', blunder: '??' };
const WORDS = { best: 'best move', good: 'good', inaccuracy: 'inaccuracy', mistake: 'mistake', blunder: 'blunder' };

let graphKey = '';
let bound = false;

/** Draw the card for ``review`` with ``ply`` on screen; ``onPick(ply)`` jumps to a move. */
export function drawReview(review, ply, onPick) {
  const card = $('review');
  card.hidden = !review;
  if (!review) return;
  const progress = review.state === 'running'
    ? `analysing ${review.done} of ${review.total} positions…`
    : review.state === 'done' ? `${review.engine}`
      : review.state === 'failed' ? `the engine failed: ${review.error}` : 'stopped';
  $('review-progress').textContent = progress;
  drawGraph(review, ply, onPick);
  drawMove(review, ply);
  drawSummary(review);
}

function drawGraph(review, ply, onPick) {
  const svg = $('review-graph');
  const n = review.positions.length;
  const x = (i) => (n > 1 ? (i / (n - 1)) * 100 : 0);
  const y = (share) => (1 - share) * 40;
  const key = `${review.done}|${review.state}|${ply}|${n}`;
  if (key !== graphKey) {
    graphKey = key;
    let line = '';
    let area = `M0 40`;
    let last = null;
    review.positions.forEach((p, i) => {
      if (!p) return;
      line += `${line ? 'L' : 'M'}${x(i).toFixed(2)} ${y(p.share).toFixed(2)}`;
      area += `L${x(i).toFixed(2)} ${y(p.share).toFixed(2)}`;
      last = i;
    });
    if (last !== null) area += `L${x(last).toFixed(2)} 40Z`;
    const dots = review.moves
      .filter((m) => m.label === 'mistake' || m.label === 'blunder' || m.label === 'inaccuracy')
      .filter((m) => review.positions[m.ply])
      .map((m) => `<circle class="dot ${m.label}" cx="${x(m.ply).toFixed(2)}" cy="${y(review.positions[m.ply].share).toFixed(2)}" r="1.1"/>`)
      .join('');
    svg.innerHTML = `<rect class="bg" x="0" y="0" width="100" height="40"/>`
      + `<path class="area" d="${last !== null ? area : ''}"/>`
      + '<line class="mid" x1="0" y1="20" x2="100" y2="20"/>'
      + `<path class="line" d="${line}"/>${dots}`
      + `<line class="now" x1="${x(ply).toFixed(2)}" y1="0" x2="${x(ply).toFixed(2)}" y2="40"/>`;
  }
  if (!bound) {
    bound = true;
    svg.addEventListener('click', (e) => {
      const r = svg.getBoundingClientRect();
      const total = Number(svg.dataset.total || 1);
      onPickRef((Math.round(((e.clientX - r.left) / r.width) * (total - 1))));
    });
  }
  svg.dataset.total = String(n);
  onPickRef = onPick;
}
let onPickRef = () => {};

function drawMove(review, ply) {
  const box = $('review-move');
  if (ply === 0) {
    box.innerHTML = '<p>The starting position. Use the arrows, the move list or the graph to step through the game.</p>';
    return;
  }
  const m = review.moves[ply - 1];
  if (!m) {
    box.textContent = '';
    return;
  }
  const number = `${Math.ceil(m.ply / 2)}${m.color === 'white' ? '.' : '…'}`;
  const before = review.positions[ply - 1];
  const after = review.positions[ply];
  let html = `<p class="mv-title"><b>${number} ${esc(m.san)}</b>`;
  if (m.label) {
    const lost = m.loss >= 0.005 ? ` (−${Math.round(m.loss * 100)}% winning chances)` : '';
    html += ` <span class="lbl lbl-${m.label}">${WORDS[m.label]}</span>${lost}`;
  } else {
    html += ' <span class="lbl">analysing…</span>';
  }
  html += '</p>';
  if (before && after) html += `<p>Evaluation ${esc(before.label)} → ${esc(after.label)} (white's view).</p>`;
  if (m.best && m.line && m.line.length) {
    html += `<p>The engine preferred <b>${esc(m.line[0])}</b>: <span class="pv">${m.line.map(esc).join(' ')}</span></p>`;
  }
  box.innerHTML = html;
}

function drawSummary(review) {
  const s = review.summary;
  const cell = (side, label) => `<td class="lbl-${label}">${s[side].counts[label]}</td>`;
  const avg = (side) => (s[side].average_loss == null ? '–' : `${(s[side].average_loss * 100).toFixed(1)}%`);
  $('review-summary').innerHTML = '<thead><tr><th></th><th title="best move">Best</th><th>Good</th>'
    + '<th title="inaccuracy">?!</th><th title="mistake">?</th><th title="blunder">??</th><th title="average loss of winning chances per move">Avg loss</th></tr></thead><tbody>'
    + ['white', 'black'].map((side) => `<tr><th>${side === 'white' ? 'White' : 'Black'}</th>`
      + ['best', 'good', 'inaccuracy', 'mistake', 'blunder'].map((l) => cell(side, l)).join('')
      + `<td>${avg(side)}</td></tr>`).join('')
    + '</tbody>';
}

/** The engine's preferred move for the move on screen, as [from, to] square names, or null. */
export function bestArrow(review, ply) {
  if (!review || ply < 1) return null;
  const m = review.moves[ply - 1];
  if (!m || !m.best) return null;
  return [m.best.slice(0, 2), m.best.slice(2, 4)];
}
