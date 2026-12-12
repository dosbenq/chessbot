// Move sounds synthesised with the Web Audio API: no audio files.
// The mute choice is remembered in localStorage.

const KEY = "rookery.muted";
let ctx = null;
let muted = localStorage.getItem(KEY) === "1";
let noiseBuffer = null;

export const isMuted = () => muted;

export function setMuted(value) {
  muted = value;
  localStorage.setItem(KEY, value ? "1" : "0");
}

// Browsers only allow audio after a user gesture; call this from one.
export function unlock() {
  if (!ctx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    ctx = new AC();
  }
  if (ctx.state === "suspended") ctx.resume();
}

function noise() {
  if (!noiseBuffer) {
    noiseBuffer = ctx.createBuffer(1, ctx.sampleRate * 0.2, ctx.sampleRate);
    const data = noiseBuffer.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  }
  const src = ctx.createBufferSource();
  src.buffer = noiseBuffer;
  return src;
}

// A short wooden "tock": filtered noise plus a falling sine thump.
function tock({ gain = 0.5, tone = 190, length = 0.07, bright = 1400 }) {
  const t = ctx.currentTime;
  const src = noise();
  const filter = ctx.createBiquadFilter();
  filter.type = "bandpass";
  filter.frequency.value = bright;
  filter.Q.value = 0.9;
  const g = ctx.createGain();
  g.gain.setValueAtTime(gain, t);
  g.gain.exponentialRampToValueAtTime(0.001, t + length);
  src.connect(filter).connect(g).connect(ctx.destination);
  src.start(t);
  src.stop(t + length + 0.02);

  const osc = ctx.createOscillator();
  const og = ctx.createGain();
  osc.frequency.setValueAtTime(tone * 1.6, t);
  osc.frequency.exponentialRampToValueAtTime(tone, t + 0.05);
  og.gain.setValueAtTime(gain * 0.8, t);
  og.gain.exponentialRampToValueAtTime(0.001, t + length * 1.6);
  osc.connect(og).connect(ctx.destination);
  osc.start(t);
  osc.stop(t + length * 1.7);
}

function beep(freq, start, length, type = "triangle", gain = 0.18) {
  const t = ctx.currentTime + start;
  const osc = ctx.createOscillator();
  const g = ctx.createGain();
  osc.type = type;
  osc.frequency.value = freq;
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(gain, t + 0.01);
  g.gain.exponentialRampToValueAtTime(0.0001, t + length);
  osc.connect(g).connect(ctx.destination);
  osc.start(t);
  osc.stop(t + length + 0.02);
}

export function play(kind) {
  if (muted || !ctx || ctx.state !== "running") return;
  switch (kind) {
    case "move":
      tock({});
      break;
    case "capture":
      tock({ gain: 0.8, tone: 140, length: 0.11, bright: 1000 });
      break;
    case "check":
      tock({ gain: 0.6 });
      beep(660, 0.04, 0.12);
      break;
    case "start":
      beep(440, 0, 0.1);
      beep(660, 0.08, 0.14);
      break;
    case "win":
      beep(523, 0, 0.16);
      beep(659, 0.14, 0.16);
      beep(784, 0.28, 0.3);
      break;
    case "lose":
      beep(392, 0, 0.2, "sine");
      beep(330, 0.18, 0.2, "sine");
      beep(262, 0.36, 0.36, "sine");
      break;
    case "draw":
      beep(440, 0, 0.2, "sine");
      beep(440, 0.22, 0.3, "sine");
      break;
    case "discard":
      beep(150, 0, 0.14, "square", 0.07);
      break;
  }
}
