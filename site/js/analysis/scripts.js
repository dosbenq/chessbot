// What Pip says, one sentence at a time (#341). Pure: the coach's steps (explain.js) become scripts, and
// every sentence carries the marks it points at.
//
// A script is
//   {key, kind, title, chip, fen, score, mood, lines: [sentence], deeper: [sentence], show: [uci] | null}
// and a sentence {text, marks, tone: 'good' | 'bad' | 'neutral'}. `lines` are said first, one per "Next";
// `deeper` is what "Why?" adds; `show` is the line "Show me" plays from `fen`.

import { sentences } from '../lessons/coach.js';
import { marksFor } from '../coach/pointing.js';
import { evalText } from './depth.js';

const TONE = { 'The good': 'good', 'The bad': 'bad' };

/** The sentences of a paragraph of a step (its items when it has them), with its label in front when it has one. */
function parts(para) {
  const texts = (para.items?.length ? para.items : sentences(para.text)).map((t) => (typeof t === 'string' ? { text: t } : t));
  if (!para.label || TONE[para.label]) return texts;
  // "Black wants: black wants to ..." says the side twice: a sentence that already names it keeps its own words.
  const who = para.label.split(' ')[0];
  return texts.map((t, i) => (i === 0 && !t.text.startsWith(`${who} `) ? { ...t, text: `${para.label}: ${t.text.replace(/^./, (c) => c.toLowerCase())}` } : t));
}

/** A step of explain.js as a script. The step's own marks go with its first sentence; the others point at what they name. */
export function scriptOf(step) {
  const fen = step.fen;
  const line = step.pv ?? [];
  const say = (text, tone) => ({ text, tone, marks: marksFor(fen, text, { line, tone }) });
  const lines = [];
  const deeper = [];
  for (const para of step.paras) {
    if (para.mono) continue; // the line itself is what "Show me" plays
    const tone = para.tone ?? TONE[para.label] ?? 'neutral';
    const into = para.label && (TONE[para.label] || /wants$/.test(para.label)) ? deeper : lines;
    // An item may carry its own marks (a threat arrow is not a legal move of the position, so the text alone cannot draw it).
    for (const t of parts(para)) into.push(t.marks ? { text: t.text, tone, marks: t.marks } : say(t.text, tone));
  }
  // "White to move." says what the board already shows: it goes when something follows it.
  if (lines.length > 1 && /^(White|Black) to move\.$/.test(lines[0].text)) lines.shift();
  // What each side wants is for "Why?"; when the lead says nothing, the first of it is said first.
  if (!lines.length && deeper.length) lines.push(deeper.shift());
  if (lines.length && step.marks?.length) lines[0] = { ...lines[0], marks: [...lines[0].marks.filter((m) => m.threat), ...step.marks].slice(0, 4) };
  // Every sentence about a move keeps that move drawn, in the colour of what the sentence says about it.
  if (step.uci) {
    const own = { from: step.uci.slice(0, 2), to: step.uci.slice(2, 4) };
    for (const s of [...lines.slice(1), ...deeper]) {
      if (s.marks.some((m) => m.from === own.from && m.to === own.to)) continue;
      s.marks = [{ ...own, color: s.tone === 'bad' ? 'red' : s.tone === 'good' ? 'green' : 'amber' }, ...s.marks].slice(0, 4);
    }
  }
  const chip = step.kind === 'overview' ? 'Overview' : step.san ?? step.title;
  return {
    key: step.key, kind: step.kind, title: step.title, chip, fen, score: step.score ?? null, chipScore: step.kind === 'overview' || !step.score ? null : evalText(step.score),
    mood: step.mood ?? 'talk', lines, deeper, show: line.length ? line.slice(0, 8) : null, uci: step.uci ?? null, san: step.san ?? null,
  };
}

/** A script from plain sentences: [{text, marks?, tone?, deep?}] (myopenings.js, pieceinfo.js, the prep verdict). */
export function scriptFrom({ key, kind = 'note', title, chip = title, fen, mood = 'talk', items, show = null, score = null }) {
  const lines = [];
  const deeper = [];
  for (const it of items) {
    const s = { text: it.text, tone: it.tone ?? 'neutral', marks: it.marks ?? marksFor(fen, it.text, { line: it.show ?? show ?? [], tone: it.tone }) };
    (it.deep ? deeper : lines).push(s);
    if (it.show && !show) show = it.show;
  }
  return { key, kind, title, chip, fen, score, chipScore: null, mood, lines, deeper, show, uci: null, san: null };
}
