// Plays the site's sounds (#372). voices.js makes them; this file owns the browser's audio and the on/off choice.
//
//   play('right')                 one of the names in voices.js
//   play('move', { delay: 90 })   ... that many milliseconds from now
//   play(voiceOf(move))           the sound of a chess.js move: a knock, a capture, castling or a check
//   soundOn()  setSoundOn(false)  the choice, kept with the other settings ("Sound" in the settings panel)
//
// Browsers allow sound only after the visitor has pressed something, so the audio starts at the first press. A
// sound asked for before that (the opponent's first move on a fresh page) is dropped, not saved up for later.
// Without Web Audio, or when the browser refuses, every call does nothing.

import { setSetting, currentSettings } from '../settings/settings.js';
import { render } from './voices.js';

/** A sound that could not start within this many milliseconds would no longer match what is on the board. */
const TOO_LATE = 250;

let ctx = null;
const buffers = new Map(); // name -> AudioBuffer

export const soundOn = () => currentSettings().sound === 'on';
export const setSoundOn = (on) => setSetting('sound', on ? 'on' : 'off');

function wake() {
  if (!soundOn()) return;
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) return;
  try {
    ctx ??= new Ctx({ latencyHint: 'interactive' });
    // Also after a phone call or a locked screen, which leave the audio suspended.
    if (ctx.state !== 'running') ctx.resume().catch(() => {});
  } catch { ctx = null; }
}
// Which of these counts as a press differs: a mouse button going down, a finger going up, a key.
for (const type of ['pointerdown', 'pointerup', 'keydown']) document.addEventListener(type, wake, { capture: true, passive: true });

// Turned on, here or in the settings panel: a knock says so. (That press came while the sound was off.)
document.addEventListener('gf:settings', (e) => {
  if (e.detail.key !== 'sound' || !soundOn()) return;
  wake();
  play('move');
});

function bufferOf(name) {
  if (!buffers.has(name)) {
    const samples = render(name, ctx.sampleRate);
    const b = ctx.createBuffer(1, samples.length, ctx.sampleRate);
    b.getChannelData(0).set(samples);
    buffers.set(name, b);
  }
  return buffers.get(name);
}

export function play(name, { delay = 0 } = {}) {
  if (!ctx || !soundOn()) return;
  const asked = performance.now();
  const start = () => {
    const late = performance.now() - asked;
    if (ctx.state !== 'running' || late > TOO_LATE || !soundOn()) return;
    const src = ctx.createBufferSource();
    src.buffer = bufferOf(name);
    src.connect(ctx.destination);
    src.start(ctx.currentTime + Math.max(0, delay - late) / 1000);
    document.dispatchEvent(new CustomEvent('gf:sound', { detail: { name } }));
  };
  if (ctx.state === 'running') start();
  else ctx.resume().then(start, () => {});
}

/** The sound of a chess.js move object. */
export function voiceOf(move) {
  if (/[+#]$/.test(move.san)) return 'check';
  if (move.captured) return 'capture';
  return /^O-O/.test(move.san) ? 'castle' : 'move';
}
