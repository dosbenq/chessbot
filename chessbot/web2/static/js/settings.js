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
  animation: reducedMotion ? 'off' : 'normal', // off | fast | normal | slow
  autoQueen: false,
  premovePromotion: 'q',
  showPerf: false,
  color: 'white',
  preset: null,
};

export const ANIMATION_MS = { off: 0, fast: 110, normal: 190, slow: 320 };

function load() {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) || '{}');
    const out = { ...DEFAULTS };
    for (const key of Object.keys(DEFAULTS)) {
      if (key in saved && (DEFAULTS[key] === null || typeof saved[key] === typeof DEFAULTS[key])) out[key] = saved[key];
    }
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
    localStorage.setItem(KEY, JSON.stringify(settings));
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
