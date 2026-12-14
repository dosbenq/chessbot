// The two clocks beside the board. The server is the authority on time: every
// state it sends carries each side's time as of the moment the state was made
// (``as_of``, epoch ms) and which clock runs. Between states the page counts
// the running side down from there, and every new state corrects it. The page
// never decides that a flag has fallen; the server ends the game and says so.

const LOW_FLOOR_MS = 10_000;
const LOW_CAP_MS = 30_000;

/** When a side's time counts as low: 10% of the starting time, but at least 10 s and at most 30 s. */
export function lowMs(baseMs) {
  return Math.min(LOW_CAP_MS, Math.max(LOW_FLOOR_MS, baseMs * 0.1));
}

/** 1:05:00, 4:59, 0:19.4 (tenths under 20 seconds). */
export function formatMs(ms) {
  const left = Math.max(0, ms);
  if (left < 20_000) {
    const tenths = Math.floor(left / 100);
    return `0:${String(Math.floor(tenths / 10)).padStart(2, '0')}.${tenths % 10}`;
  }
  const total = Math.ceil(left / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
}

export class Clocks {
  /** ``els`` maps 'top' and 'bottom' to the clock elements; ``onLow`` is called once when your time gets low. */
  constructor(els, onLow) {
    this.els = els;
    this.onLow = onLow;
    this.clock = null;
    this.frozen = null; // { color, ms }: the human's clock held while their move is on its way
    this.sides = { white: 'bottom', black: 'top' };
    this.human = 'white';
    this.warned = '';
    this.frame = 0;
    this.text = { top: '', bottom: '' };
    this.tick = this.tick.bind(this);
  }

  /**
   * ``clock`` as the server sent it (or null: no clock); ``orientation`` decides
   * which clock is at the top; ``pending`` holds the human's clock still while
   * their move is drawn but not yet confirmed; ``gameId`` resets the warning.
   */
  update(clock, { orientation, human, pending, over, gameId }) {
    this.clock = clock;
    this.human = human;
    this.over = over;
    this.sides = orientation === 'white' ? { white: 'bottom', black: 'top' } : { white: 'top', black: 'bottom' };
    if (gameId !== this.gameId) {
      this.gameId = gameId;
      this.warned = '';
    }
    if (!pending || !clock) this.frozen = null;
    else if (!this.frozen) this.frozen = { color: human, ms: this.leftNow(human) }; // held from the moment of the move
    for (const where of ['top', 'bottom']) this.els[where].hidden = !clock;
    this.draw();
    if (clock && clock.running && !over && !this.frame) this.frame = requestAnimationFrame(this.tick);
  }

  leftNow(color) {
    const c = this.clock;
    if (!c) return 0;
    if (this.frozen && this.frozen.color === color) return this.frozen.ms;
    const ms = color === 'white' ? c.white_ms : c.black_ms;
    if (c.running !== color || this.over) return ms;
    return ms - (Date.now() - c.as_of);
  }

  running(color) {
    const c = this.clock;
    return !!c && !this.over && c.running === color && !(this.frozen && this.frozen.color === color);
  }

  draw() {
    const c = this.clock;
    if (!c) return;
    const low = lowMs(c.base_ms);
    for (const color of ['white', 'black']) {
      const where = this.sides[color];
      const el = this.els[where];
      const ms = this.leftNow(color);
      const text = formatMs(ms);
      if (text !== this.text[where]) {
        this.text[where] = text;
        el.textContent = text;
      }
      el.classList.toggle('running', this.running(color));
      el.classList.toggle('low', ms < low);
      el.classList.toggle('mine', color === this.human);
      el.setAttribute('aria-label', `${color === this.human ? 'Your' : "Opponent's"} clock: ${text}`);
      if (color === this.human && ms < low && this.running(color) && this.warned !== this.gameId) {
        this.warned = this.gameId;
        this.onLow();
      }
    }
  }

  tick() {
    this.frame = 0;
    this.draw();
    const c = this.clock;
    if (c && c.running && !this.over) this.frame = requestAnimationFrame(this.tick);
  }
}
