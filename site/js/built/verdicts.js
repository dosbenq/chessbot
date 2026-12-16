// The Elo verdicts: each change against the version before it, with its 95%
// interval, on one shared scale with zero marked (#201 stage 2, story CB-13).

const DOMAIN = [-175, 175];
const TICKS = [-150, -100, -50, 0, 50, 100, 150];

const MINUS = '−';
const signed = (x) => {
  const s = Number.isInteger(x) ? String(Math.abs(x)) : Math.abs(x).toFixed(1);
  return (x > 0 ? '+' : x < 0 ? MINUS : '') + s;
};

/** "+87 [+46, +131]" with a true minus sign. */
export function formatElo(v) {
  return `${signed(v.elo)} [${signed(v.ci[0])}, ${signed(v.ci[1])}]`;
}

const pct = (x) => ((x - DOMAIN[0]) / (DOMAIN[1] - DOMAIN[0])) * 100;

const ICON_SHIPS = '<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 6.25 5 8.5l4.5-5"/></svg>';
const ICON_NONE = '<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><path d="M3 6h6"/></svg>';

export function drawVerdicts({ scale, list, verdicts, pr }) {
  for (const t of TICKS) {
    const s = document.createElement('span');
    s.className = 'v-tick' + (t === 0 ? ' is-zero' : '');
    s.style.left = `${pct(t)}%`;
    s.textContent = t === 0 ? '0' : signed(t);
    scale.append(s);
  }

  for (const v of verdicts) {
    const li = document.createElement('li');
    li.className = 'v-row';
    li.dataset.verdict = v.verdict;
    const ships = v.verdict === 'ships';
    const grid = TICKS.map((t) => `<span class="v-grid${t === 0 ? ' is-zero' : ''}" style="left:${pct(t)}%"></span>`).join('');
    li.innerHTML = `
      <div class="v-label">
        <p class="v-name"></p>
        <p class="v-setup"></p>
      </div>
      <div class="v-track" aria-hidden="true">
        ${grid}
        <span class="v-bar" style="left:${pct(v.ci[0])}%;width:${pct(v.ci[1]) - pct(v.ci[0])}%"></span>
        <span class="v-dot" style="left:${pct(v.elo)}%"></span>
      </div>
      <div class="v-value">
        <a class="v-elo"></a>
        <span class="tag v-tag ${ships ? 'tag--success' : 'is-none'}">${ships ? ICON_SHIPS : ICON_NONE}<span></span></span>
      </div>`;
    li.querySelector('.v-name').textContent = v.name;
    const setup = li.querySelector('.v-setup');
    setup.append(`${v.setup} · ${v.games.toLocaleString('en-GB')} games · `);
    const a = document.createElement('a');
    a.href = pr(v.pr);
    a.textContent = `PR ${v.pr}`;
    a.setAttribute('aria-label', `pull request ${v.pr}`);
    setup.append(a);
    const elo = li.querySelector('.v-elo');
    elo.href = v.src;
    elo.innerHTML = `${signed(v.elo)} <span class="ci">[${signed(v.ci[0])}, ${signed(v.ci[1])}]</span>`;
    elo.setAttribute('aria-label',
      `${signed(v.elo).replace(MINUS, 'minus ')} Elo, 95% interval ${signed(v.ci[0]).replace(MINUS, 'minus ')} to ${signed(v.ci[1]).replace(MINUS, 'minus ')}; source`);
    li.querySelector('.v-tag > span').textContent = v.label;
    list.append(li);
  }
}
