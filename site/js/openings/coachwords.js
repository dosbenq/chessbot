// What Pip says on the openings page, with the engine's numbers put into words (#368, GF-14). The coach's
// sentences are written by ../analysis/**, which the analysis board shares; here only this page's copy changes.

import { chanceOf, sideWords, standing, bothWords, capital } from '../report/words.js';

/** An evaluation as ../analysis/depth.js writes it: "+0.3", "-1.2", "0.0", "M3", "-M2". */
const TOKEN = String.raw`(?:[+\u2212-]\d+(?:\.\d+)?|0\.0|-?M\d+)`;
const EVAL = new RegExp(String.raw`(?<![\w.])${TOKEN}(?![\w]|\.\d)`, 'g');

/** {cp, mate} of an evaluation token. */
export function parseEval(token) {
  const t = token.replace('\u2212', '-');
  const mate = /^(-?)M(\d+)$/.exec(t);
  if (mate) return { cp: null, mate: Number(mate[2]) * (mate[1] ? -1 : 1) };
  return { cp: Math.round(Number(t) * 100), mate: null };
}

const BRANCH = new RegExp(String.raw`^The engine prefers (.+?): it rates it (${TOKEN}) for (?:White|Black), and your (.+?) (${TOKEN})\.$`);

/** The sentence that compares the usual move with the better one. Its two numbers are the mover's. */
function branchWords(B, best, P, played) {
  const [a, b] = [chanceOf(parseEval(best)), chanceOf(parseEval(played))];
  const [wa, wb] = [standing(a), standing(b)];
  const how = wa === wb ? bothWords(wa, B) : `With ${B} you are ${wa}; after your ${P} you are ${wb}.`;
  return `The engine prefers ${B}. ${how}`;
}

const RATED = /(After it )?[Tt]he engine rates the (?:position|line) ([^ :]+)(?: at depth \d+)?: [^.]*\./g;

/**
 * explain.js's "the engine rates the position +3.0: Black is clearly better." on this page's one scale, so it says
 * what the reply chip and the bar say for the same number.
 */
function rated(afterIt, token) {
  const score = token === '1-0' ? { winner: 'white' } : token === '0-1' ? { winner: 'black' } : parseEval(token);
  let said;
  if (score.winner) said = `${sideWords(score)}.`;
  else if (score.mate) said = `${score.mate > 0 ? 'White' : 'Black'} has a forced mate in ${Math.abs(score.mate)}.`;
  else {
    const [side, word] = sideWords(score).split(' ');
    said = word ? `${side} is ${word}.` : 'the position is level.';
  }
  return afterIt ? `After it, ${said}` : capital(said);
}

const FIRST = 'It is the engine\u2019s first choice.';

export function coachText(text) {
  if (!text) return text;
  const branch = BRANCH.exec(text);
  if (branch) return branchWords(branch[1], branch[2], branch[3], branch[4]);
  return text
    .replace(/Still looking deeper: depth \d+ so far, and the numbers may change\./g, 'Still thinking, so this may change.')
    .replace(/; the numbers below are from depth \d+/g, '; what follows comes from an earlier look')
    .replace(RATED, (_, afterIt, token) => rated(afterIt, token))
    .replace(/The engine rates it highest of the moves it looked at\./g, FIRST)
    .replace(new RegExp(String.raw`The engine rates it ${TOKEN}\.`, 'g'), 'The engine rates nothing higher.')
    .replace(/(higher), by \d+(?:\.\d+)? pawns/g, '$1')
    .replace(EVAL, (t) => sideWords(parseEval(t)));
}

const sentence = (s) => (typeof s === 'string' ? coachText(s) : { ...s, text: coachText(s.text) });

/** A step of analysis/explain.js, or a script of analysis/scripts.js: no score in the title or on the chip. */
export function coachTopic(t) {
  if (t.lines) {
    const lines = t.lines.map(sentence);
    // explain.js's lead may already have said "3...Nf6 is the engine's first choice.": once is enough.
    const led = lines.some((s) => /is the engine['\u2019]s first choice\./.test(s.text ?? s));
    const said = (list) => (led ? list.filter((s) => (s.text ?? s) !== FIRST) : list);
    return { ...t, score: null, chipScore: null, lines: said(lines), deeper: said(t.deeper.map(sentence)) };
  }
  return { ...t, score: null, paras: t.paras.map((p) => ({ ...p, text: coachText(p.text), ...(p.items ? { items: p.items.map(sentence) } : {}) })) };
}

/** A coach panel (analysis/coach-panel.js) that says everything in these words. */
export function plainPanel(panel) {
  const list = (topics) => topics.map(coachTopic);
  const options = (o) => (o?.note ? { ...o, note: coachText(o.note) } : o);
  const plain = {
    setSteps: (topics, o) => panel.setSteps(list(topics), options(o)),
    speak: (topics, o) => panel.speak(list(topics), options(o)),
    setLead: (t) => panel.setLead(t && coachTopic(t)),
    answer: (t) => panel.answer(coachTopic(t)),
    say: (note, o) => panel.say(coachText(note), o),
  };
  return new Proxy(panel, { get: (target, key) => plain[key] ?? Reflect.get(target, key) });
}
