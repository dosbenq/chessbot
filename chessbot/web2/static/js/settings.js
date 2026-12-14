// Settings remembered in this browser (localStorage), with change listeners.

const KEY = 'chessbot.web2.settings';
const reducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

export const DEFAULTS = {
  theme: 'walnut',
  pieces: 'bold',
  sound: 'wood',
  volume: 0.6,
  muted: false,
  appearance: 'auto', // auto | light | dark
  coords: true,
  hints: true,
  animation: reducedMotion ? 'instant' : 'fast', // instant | fast | normal | slow
  autoQueen: false,
  premovePromotion: 'q',
  showPerf: false,
  evalBar: true, // the evaluation bar (the server analyses only while it is on)
  color: 'white',
  preset: null,
};

// How long glides take, relative to "Fast" (80 to 130 ms; see BoardView.glideMs).
export const ANIMATION_SPEED = { instant: 0, fast: 1, normal: 1.7, slow: 2.8 };
const VERSION = 2; // 2: "fast" became the default and "off" became "instant"

function load() {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) || '{}');
    if (saved.v !== VERSION) {
      // Version 1 stored its default speed, "normal", which is now too slow for
      // the default; anyone who had it gets the new default.
      if (saved.animation === 'normal') saved.animation = DEFAULTS.animation;
      if (saved.animation === 'off') saved.animation = 'instant';
    }
    const out = { ...DEFAULTS };
    for (const key of Object.keys(DEFAULTS)) {
      if (key in saved && (DEFAULTS[key] === null || typeof saved[key] === typeof DEFAULTS[key])) out[key] = saved[key];
    }
    if (!(out.animation in ANIMATION_SPEED)) out.animation = DEFAULTS.animation;
    return out;
  } catch {
    return { ...DEFAULTS };
  }
}

export const settings = load();
const listeners = new Set();

export function set(key, value) {
  if (settings[key] === value) return;
  settings[key] = value;
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...settings, v: VERSION }));
  } catch {
    /* private mode or full storage: keep it for this page only */
  }
  for (const fn of listeners) fn(key, value);
}

export function onChange(fn) {
  listeners.add(fn);
}

// Another tab changed the settings: follow it.
window.addEventListener('storage', (event) => {
  if (event.key !== KEY) return;
  const fresh = load();
  for (const key of Object.keys(DEFAULTS)) {
    if (fresh[key] !== settings[key]) {
      settings[key] = fresh[key];
      for (const fn of listeners) fn(key, fresh[key]);
    }
  }
});
