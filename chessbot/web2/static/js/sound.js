// Sounds, synthesised in the page with Web Audio: no audio files at all.
// Three sound packs, each with the same events: move, capture, castle, check,
// promote, win, loss, draw, tick (a pre-move queued), cancel (the queue was dropped),
// illegal (a move the server refused), start and lowtime (your clock is getting low).

import { settings, onChange } from './settings.js';

let ctx = null;
let master = null;
let noiseBuffer = null;

/** Browsers only allow audio after a user gesture: call this from one. */
export function unlock() {
  if (!ctx) {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    ctx = new Ctx();
    master = ctx.createGain();
    master.gain.value = settings.volume;
    master.connect(ctx.destination);
    noiseBuffer = ctx.createBuffer(1, Math.floor(ctx.sampleRate * 0.25), ctx.sampleRate);
    const data = noiseBuffer.getChannelData(0);
    let seed = 12345; // a fixed pseudo-random sequence: the same sound every time
    for (let i = 0; i < data.length; i++) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      data[i] = (seed / 0x3fffffff - 1) * (1 - i / data.length);
    }
  }
  if (ctx.state === 'suspended') ctx.resume();
  if (!warmed) { // a silent blip on the first gesture: the output is running before the first move
    warmed = true;
    const src = ctx.createBufferSource();
    src.buffer = ctx.createBuffer(1, 1, ctx.sampleRate);
    src.connect(master);
    src.start();
  }
}

let warmed = false;

onChange((key, value) => {
  if (key === 'volume' && master) master.gain.setTargetAtTime(value, ctx.currentTime, 0.01);
});

// ---------------------------------------------------------------- building blocks

function tone(freq, at, dur, { type = 'sine', gain = 0.3, to = null, attack = 0.004 } = {}) {
  const osc = ctx.createOscillator();
  const amp = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, at);
  if (to) osc.frequency.exponentialRampToValueAtTime(to, at + dur);
  amp.gain.setValueAtTime(0.0001, at);
  amp.gain.exponentialRampToValueAtTime(gain, at + attack);
  amp.gain.exponentialRampToValueAtTime(0.0001, at + dur);
  osc.connect(amp).connect(master);
  osc.start(at);
  osc.stop(at + dur + 0.02);
}

function noise(at, dur, { freq = 1800, q = 1.2, gain = 0.5, type = 'bandpass' } = {}) {
  const src = ctx.createBufferSource();
  src.buffer = noiseBuffer;
  const filter = ctx.createBiquadFilter();
  filter.type = type;
  filter.frequency.value = freq;
  filter.Q.value = q;
  const amp = ctx.createGain();
  amp.gain.setValueAtTime(gain, at);
  amp.gain.exponentialRampToValueAtTime(0.0001, at + dur);
  src.connect(filter).connect(amp).connect(master);
  src.start(at);
  src.stop(at + dur + 0.02);
}

const chord = (freqs, at, gap, dur, opts) => freqs.forEach((f, i) => tone(f, at + i * gap, dur, opts));

// ---------------------------------------------------------------- the packs

const wood = {
  move: (t) => { noise(t, 0.05, { freq: 1900, q: 1.4, gain: 0.55 }); tone(190, t, 0.07, { gain: 0.25, to: 120 }); },
  capture: (t) => { noise(t, 0.07, { freq: 1300, q: 1.0, gain: 0.8 }); tone(140, t, 0.1, { gain: 0.35, to: 80 }); noise(t + 0.035, 0.05, { freq: 2600, q: 2, gain: 0.35 }); },
  castle: (t) => { wood.move(t); wood.move(t + 0.09); },
  check: (t) => { wood.move(t); tone(880, t + 0.02, 0.18, { type: 'triangle', gain: 0.12 }); tone(1320, t + 0.02, 0.14, { type: 'sine', gain: 0.05 }); },
  promote: (t) => { wood.move(t); chord([523, 659, 784, 1047], t + 0.03, 0.05, 0.16, { type: 'triangle', gain: 0.09 }); },
  win: (t) => chord([392, 494, 587, 784], t, 0.09, 0.5, { type: 'triangle', gain: 0.12 }),
  loss: (t) => chord([440, 349, 294, 220], t, 0.12, 0.55, { type: 'triangle', gain: 0.12 }),
  draw: (t) => chord([392, 392 * 1.25], t, 0.14, 0.45, { type: 'triangle', gain: 0.1 }),
  tick: (t) => tone(760, t, 0.03, { gain: 0.05 }),
  cancel: (t) => tone(330, t, 0.18, { type: 'square', gain: 0.05, to: 150 }),
  illegal: (t) => tone(120, t, 0.12, { type: 'square', gain: 0.06 }),
  start: (t) => chord([523, 784], t, 0.07, 0.2, { type: 'triangle', gain: 0.08 }),
  lowtime: (t) => { tone(988, t, 0.09, { type: 'triangle', gain: 0.12 }); tone(988, t + 0.16, 0.09, { type: 'triangle', gain: 0.12 }); },
};

const glass = {
  move: (t) => tone(1046, t, 0.12, { gain: 0.13, to: 1000 }),
  capture: (t) => { tone(784, t, 0.16, { gain: 0.16 }); tone(1175, t + 0.03, 0.14, { gain: 0.1 }); },
  castle: (t) => { glass.move(t); tone(1318, t + 0.08, 0.12, { gain: 0.1 }); },
  check: (t) => { tone(1568, t, 0.25, { gain: 0.12 }); tone(2093, t + 0.05, 0.22, { gain: 0.07 }); },
  promote: (t) => chord([1046, 1318, 1568, 2093], t, 0.045, 0.22, { gain: 0.09 }),
  win: (t) => chord([784, 988, 1175, 1568], t, 0.1, 0.7, { gain: 0.1 }),
  loss: (t) => chord([880, 698, 587, 440], t, 0.13, 0.7, { gain: 0.1 }),
  draw: (t) => chord([880, 1108], t, 0.15, 0.6, { gain: 0.09 }),
  tick: (t) => tone(1500, t, 0.03, { gain: 0.04 }),
  cancel: (t) => tone(660, t, 0.2, { gain: 0.08, to: 330 }),
  illegal: (t) => tone(330, t, 0.1, { gain: 0.08, type: 'triangle' }),
  start: (t) => chord([1046, 1568], t, 0.08, 0.3, { gain: 0.08 }),
  lowtime: (t) => { tone(1760, t, 0.12, { gain: 0.1 }); tone(1760, t + 0.18, 0.12, { gain: 0.1 }); },
};

const synth = {
  move: (t) => tone(420, t, 0.06, { type: 'triangle', gain: 0.2, to: 260 }),
  capture: (t) => { tone(300, t, 0.09, { type: 'sawtooth', gain: 0.08, to: 110 }); noise(t, 0.05, { freq: 900, gain: 0.3, type: 'lowpass' }); },
  castle: (t) => { synth.move(t); tone(520, t + 0.08, 0.06, { type: 'triangle', gain: 0.18, to: 320 }); },
  check: (t) => { tone(660, t, 0.08, { type: 'square', gain: 0.06 }); tone(990, t + 0.08, 0.1, { type: 'square', gain: 0.05 }); },
  promote: (t) => tone(330, t, 0.3, { type: 'triangle', gain: 0.15, to: 1320 }),
  win: (t) => chord([262, 330, 392, 523, 659], t, 0.07, 0.35, { type: 'square', gain: 0.05 }),
  loss: (t) => tone(392, t, 0.8, { type: 'sawtooth', gain: 0.06, to: 98 }),
  draw: (t) => chord([330, 330], t, 0.18, 0.25, { type: 'square', gain: 0.05 }),
  tick: (t) => tone(900, t, 0.025, { type: 'square', gain: 0.025 }),
  cancel: (t) => { tone(500, t, 0.07, { type: 'square', gain: 0.05 }); tone(250, t + 0.08, 0.12, { type: 'square', gain: 0.05 }); },
  illegal: (t) => tone(90, t, 0.15, { type: 'sawtooth', gain: 0.07 }),
  start: (t) => chord([392, 523, 784], t, 0.06, 0.15, { type: 'triangle', gain: 0.1 }),
  lowtime: (t) => { tone(880, t, 0.07, { type: 'square', gain: 0.05 }); tone(880, t + 0.14, 0.07, { type: 'square', gain: 0.05 }); },
};

export const PACKS = { wood: ['Wood', wood], glass: ['Glass', glass], synth: ['Arcade', synth] };

export function play(name, delay = 0) {
  if (!ctx || settings.muted || settings.volume <= 0) return;
  const pack = (PACKS[settings.sound] || PACKS.wood)[1];
  const fn = pack[name];
  if (fn) fn(ctx.currentTime + 0.005 + delay);
}

/** The sound for a move, read from its standard notation. */
export function forSan(san) {
  if (san.startsWith('O-O')) return san.includes('+') || san.includes('#') ? 'check' : 'castle';
  if (san.includes('+') || san.includes('#')) return 'check';
  if (san.includes('=')) return 'promote';
  if (san.includes('x')) return 'capture';
  return 'move';
}
