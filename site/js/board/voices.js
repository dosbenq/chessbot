// The site's sounds, computed (#372). Each is a short list of notes and knocks turned into samples here, so there
// is no audio file to load, to license or to go missing. No DOM and no Web Audio in this file: sound.js plays them.
//
//   render('right', 44100)   ->  Float32Array, mono, -1..1
//
// Moves are a wooden knock. A right move rises, a wrong one falls and is lower and softer, and a solved puzzle is
// the right move's two notes with two more on top, so the three are told apart without looking.

const TAU = Math.PI * 2;

/** A struck note: ``partials`` are [multiple of freq, level, how much faster it dies away]. */
const note = (at, freq, { level = 1, decay = 0.16, partials = [[1, 1, 1], [2, 0.18, 1.8], [4, 0.22, 4]], attack = 0.003 } = {}) =>
  ({ at, freq, level, decay, partials, attack, click: 0 });

/** A piece put on a wooden board: three quickly damped modes and the contact itself. */
const knock = (at, { pitch = 1, level = 1, click = 0.35 } = {}) => ({
  at, freq: 205 * pitch, level, decay: 0.034, attack: 0.0008, click,
  partials: [[1, 1, 1], [2.1, 0.55, 1.6], [5.6, 0.3, 3.4]],
});

const LOW = [[1, 1, 1], [2, 0.3, 1.5], [3, 0.12, 2]];

/** name -> {peak: the loudest sample, parts}. Times in seconds, frequencies in hertz. */
export const VOICES = Object.freeze({
  move: { peak: 0.5, parts: [knock(0)] },
  capture: { peak: 0.62, parts: [knock(0, { pitch: 1.5, click: 0.8 }), knock(0.038, { pitch: 0.95, level: 0.8, click: 0.5 })] },
  castle: { peak: 0.5, parts: [knock(0), knock(0.095, { pitch: 1.12, level: 0.85 })] },
  check: { peak: 0.5, parts: [knock(0), note(0.012, 1046.5, { level: 0.42, decay: 0.07 })] },
  right: { peak: 0.36, parts: [note(0, 659.3), note(0.085, 880, { decay: 0.2 })] },
  wrong: { peak: 0.36, parts: [note(0, 233.1, { decay: 0.075, partials: LOW }), note(0.11, 174.6, { decay: 0.12, partials: LOW })] },
  solved: { peak: 0.42, parts: [note(0, 659.3), note(0.08, 880), note(0.16, 1108.7), note(0.24, 1318.5, { decay: 0.3 })] },
  complete: {
    peak: 0.45,
    parts: [note(0, 440), note(0.1, 554.4), note(0.2, 659.3),
      note(0.32, 880, { decay: 0.45 }), note(0.32, 1108.7, { decay: 0.45, level: 0.7 }), note(0.32, 1318.5, { decay: 0.45, level: 0.6 })],
  },
});

/** How long a part is heard: until it has fallen by 60 dB (a decay time is one factor of e). */
const TAIL = 6.9;

export function render(name, rate = 44100) {
  const { peak, parts } = VOICES[name];
  const end = Math.max(...parts.map((p) => p.at + p.decay * TAIL));
  const out = new Float32Array(Math.ceil(end * rate));
  for (const p of parts) {
    const from = Math.round(p.at * rate);
    const n = Math.min(out.length - from, Math.ceil(p.decay * TAIL * rate));
    // The contact noise is a fixed sequence, so the same name always gives the same samples.
    let seed = 1;
    let smooth = 0;
    for (let i = 0; i < n; i++) {
      const t = i / rate;
      let v = 0;
      for (const [mult, level, faster] of p.partials) v += level * Math.sin(TAU * p.freq * mult * t) * Math.exp((-t * faster) / p.decay);
      if (p.click && t < 0.012) {
        seed = (seed * 16807) % 2147483647;
        smooth += 0.35 * ((seed / 1073741823.5) - 1 - smooth);
        v += p.click * smooth * Math.exp(-t / 0.0022);
      }
      out[from + i] += p.level * v * Math.min(1, t / p.attack);
    }
  }
  let max = 0;
  for (const v of out) max = Math.max(max, Math.abs(v));
  const fade = Math.round(0.006 * rate); // the last few milliseconds go to exactly zero: no click at the end
  for (let i = 0; i < out.length; i++) out[i] *= (peak / max) * Math.min(1, (out.length - 1 - i) / fade);
  return out;
}
