// The list of games every page shows the same way (#408): a card per game with the final position, how it
// ended, the opponent, the date and the player's colour, one line that says what is known about the game, and
// what a press does. Cards fill the page's width; the list can be narrowed to wins, losses or draws and shows
// a page of cards at a time. css/games.css.
//
//   const list = createGameList(host, { cards, onPick, empty });
//   list.set(cards)          other games, or the same ones changed: the filter and the number shown stay
//   list.update(card)        one card changed
//
// A card: {
//   key         unique in the list
//   opponent, rating, date, color ('white' | 'black' | null), plies
//   outcome     'won' | 'lost' | 'drawn' | 'unknown'
//   thumb()     markup of the small board, asked for when the card comes near the screen (optional)
//   info()      markup of the line under the names, asked for at the same time (optional)
//   href        where the card leads, or none for a button that calls onPick(card)
//   action      the words at the right end ("Review", "Practise")
//   disabled, busy: {done, total}, note, cls   (optional)
// }

import { OUTCOME_WORD } from './result.js';

export const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

/** Cards shown at first, and how many more each "Show more" adds. */
export const PAGE = 12;

export const FILTERS = [
  { id: 'all', label: 'All' },
  { id: 'won', label: 'Won' },
  { id: 'lost', label: 'Lost' },
  { id: 'drawn', label: 'Drawn' },
];

/** The filters worth showing for these cards: [{id, label, count}]; none when there is nothing to choose between. */
export function filtersFor(cards) {
  const list = FILTERS.map((f) => ({ ...f, count: f.id === 'all' ? cards.length : cards.filter((c) => c.outcome === f.id).length }));
  const used = list.filter((f) => f.id === 'all' || f.count);
  return used.length > 2 ? used : [];
}

const TONE = { won: 'tag--success', lost: 'tag--danger', drawn: '', unknown: '' };

export function cardHtml(c) {
  const word = OUTCOME_WORD[c.outcome] || OUTCOME_WORD.unknown;
  const moves = c.plies ? `${Math.ceil(c.plies / 2)} moves` : '';
  const facts = [c.date, c.color ? `as ${c.color === 'white' ? 'White' : 'Black'}` : '', moves].filter(Boolean).map((f) => `<span>${esc(f)}</span>`).join('');
  const inner = `<span class="gcard-thumb" aria-hidden="true"></span>
      <span class="gcard-body">
        <span class="gcard-top"><span class="tag gcard-result ${TONE[c.outcome] || ''}" data-outcome="${esc(c.outcome)}">${word}</span><span class="gcard-opp"><span class="gcard-v">v</span> ${esc(c.opponent)}</span>${c.rating ? `<span class="gcard-rating t-num">${esc(c.rating)}</span>` : ''}</span>
        <span class="gcard-facts">${facts}</span>
        <span class="gcard-foot"><span class="gcard-info"></span><span class="gcard-act">${c.busy ? `Move ${Math.max(1, c.busy.done)} of ${c.busy.total}` : esc(c.action || '')}</span></span>
      </span>${c.busy ? `<span class="gcard-bar" role="progressbar" aria-label="Moves checked" aria-valuemin="0" aria-valuemax="${c.busy.total}" aria-valuenow="${c.busy.done}"><span style="transform:scaleX(${(c.busy.total ? c.busy.done / c.busy.total : 0).toFixed(3)})"></span></span>` : ''}`;
  const cls = `gcard ${c.cls || ''}${c.busy ? ' is-busy' : ''}`;
  const el = c.href
    ? `<a class="${cls}" href="${esc(c.href)}">${inner}</a>`
    : `<button type="button" class="${cls}"${c.disabled || c.busy ? ' disabled' : ''}>${inner}</button>`;
  return `${el}${c.note ? `<p class="gcard-note" role="status">${esc(c.note)}</p>` : ''}`;
}

export function createGameList(host, { cards = [], onPick = () => {}, page = PAGE } = {}) {
  let all = cards;
  let filter = 'all';
  let shown = page;
  host.classList.add('glist');
  host.innerHTML = '<div class="seg glist-filter" role="group" aria-label="Show games by result" hidden></div><ul class="glist-cards" role="list"></ul><button type="button" class="btn glist-more" hidden></button>';
  const [filterEl, listEl, moreEl] = host.children;

  const visible = () => (filter === 'all' ? all : all.filter((c) => c.outcome === filter));
  const cardOf = (li) => all.find((c) => String(c.key) === li.dataset.id);

  /** The board and the line of a card are only worked out when it comes near the screen. */
  function fill(li) {
    const c = cardOf(li);
    if (!c) return;
    li.dataset.filled = '1';
    li.querySelector('.gcard-thumb').innerHTML = c.thumb?.() ?? '';
    li.querySelector('.gcard-info').innerHTML = c.info?.() ?? '';
  }
  const io = typeof IntersectionObserver === 'function'
    ? new IntersectionObserver((entries) => { for (const e of entries) if (e.isIntersecting) { io.unobserve(e.target); fill(e.target); } }, { rootMargin: '600px 0px' })
    : null;

  function item(c) {
    const li = document.createElement('li');
    li.className = 'glist-item';
    li.dataset.id = String(c.key);
    li.innerHTML = cardHtml(c);
    return li;
  }

  function draw() {
    const filters = filtersFor(all);
    if (!filters.some((f) => f.id === filter)) filter = 'all';
    filterEl.hidden = !filters.length;
    // Changed in place, so the button just pressed keeps the keyboard's place.
    if (filterEl.children.length !== filters.length) filterEl.innerHTML = filters.map(() => '<button type="button"></button>').join('');
    filters.forEach((f, i) => {
      const b = filterEl.children[i];
      b.dataset.filter = f.id;
      b.setAttribute('aria-pressed', String(f.id === filter));
      b.textContent = `${f.label} ${f.count}`;
    });
    const list = visible();
    io?.disconnect();
    listEl.replaceChildren(...list.slice(0, shown).map(item));
    for (const li of listEl.children) { if (io) io.observe(li); else fill(li); }
    const left = list.length - shown;
    moreEl.hidden = left <= 0;
    moreEl.textContent = left > page ? `Show ${page} more of ${left}` : `Show ${left} more`;
  }

  filterEl.addEventListener('click', (e) => {
    const b = e.target.closest('[data-filter]');
    if (!b) return;
    filter = b.dataset.filter;
    shown = page;
    draw();
  });
  moreEl.addEventListener('click', () => {
    const from = shown;
    shown += page;
    draw();
    listEl.children[from]?.querySelector('.gcard')?.focus(); // the first new card, not the button that may be gone
  });
  listEl.addEventListener('click', (e) => {
    const b = e.target.closest('button.gcard');
    if (b && !b.disabled) onPick(cardOf(b.closest('.glist-item')));
  });

  draw();
  return {
    set(next) { all = next; draw(); },
    update(c) {
      const i = all.findIndex((x) => x.key === c.key);
      if (i < 0) return;
      all = all.map((x, k) => (k === i ? c : x));
      const li = [...listEl.children].find((x) => x.dataset.id === String(c.key));
      if (!li) return;
      // The small board stays as it is: only the words and the bar change.
      const thumb = li.querySelector('.gcard-thumb').firstElementChild;
      const filled = li.dataset.filled;
      const focused = li.contains(document.activeElement);
      li.innerHTML = cardHtml(c);
      if (filled) {
        li.querySelector('.gcard-info').innerHTML = c.info?.() ?? '';
        if (thumb) li.querySelector('.gcard-thumb').append(thumb); else li.querySelector('.gcard-thumb').innerHTML = c.thumb?.() ?? '';
      }
      if (focused) li.querySelector('.gcard').focus();
    },
  };
}
