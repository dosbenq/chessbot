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
  replyDelay: 0, // ms the opponent's reply is held back (0, 500 or 1000); the server holds it
  showPerf: false,
  evalBar: true, // the evaluation bar (the server analyses only while it is on)
  color: 'white',
  preset: null,
  timeControl: 'none', // 'none', a time control id such as '180+2', or 'custom'
  customBase: 5, // minutes, for 'custom'
  customInc: 3, // seconds, for 'custom'
};

// Speed levels; the glide times for each are in BoardView.glideMs.
export const ANIMATION_LEVELS = ['instant', 'fast', 'normal', 'slow'];
// 2: "fast" became the default and "off" became "instant".
// 3: every level got quicker; everyone on an older version moves to the new
//    "fast" unless they had chosen Instant.
const VERSION = 3;

function load() {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) || '{}');
    const migrate = Object.keys(saved).length > 0 && saved.v !== VERSION;
    if (migrate) {
      const instant = saved.animation === 'instant' || saved.animation === 'off';
      saved.animation = instant ? 'instant' : 'fast';
    }
    const out = { ...DEFAULTS };
    for (const key of Object.keys(DEFAULTS)) {
      if (key in saved && (DEFAULTS[key] === null || typeof saved[key] === typeof DEFAULTS[key])) out[key] = saved[key];
    }
    if (!ANIMATION_LEVELS.includes(out.animation)) out.animation = DEFAULTS.animation;
    if (migrate) store(out); // written back at once, so the migration happens only once
    return out;
  } catch {
    return { ...DEFAULTS };
  }
}

function store(values) {
  localStorage.setItem(KEY, JSON.stringify({ ...values, v: VERSION }));
}

export const settings = load();
const listeners = new Set();

export function set(key, value) {
  if (settings[key] === value) return;
  settings[key] = value;
  try {
    store(settings);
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
