// The coach: a small illustrated character (our own drawing, inline SVG) and how it speaks (#290, story CB-25).
//
// The drawing uses only colour tokens, so it follows the light and dark themes. Its face has four moods, chosen
// by the page from the step: 'talk' (calm), 'ask' (a question for the player), 'warn' (a red arrow is shown) and
// 'cheer' (the player answered well). Nothing on it moves by itself; only the face changes with the mood.

const SVG = 'http://www.w3.org/2000/svg';

/** The avatar as an <svg> element, mood 'talk'. Set `svg.dataset.mood` to change the face. */
export function createAvatar() {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 96 96');
  svg.setAttribute('class', 'coach-avatar');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', 'Your coach');
  svg.dataset.mood = 'talk';
  svg.innerHTML = `
    <circle class="av-disc" cx="48" cy="48" r="46"/>
    <g class="av-body">
      <path class="av-shoulders" d="M14 92c1-15 12-24 34-24s33 9 34 24a46 46 0 0 1-68 0Z"/>
      <path class="av-scarf" d="M31 68c5 6 11 8 17 8s12-2 17-8l5 7c-6 7-14 10-22 10s-16-3-22-10Z"/>
      <path class="av-scarf-tail" d="M58 79l8 13h-9l-5-11Z"/>
    </g>
    <g class="av-head">
      <rect class="av-neck" x="41" y="56" width="14" height="14" rx="6"/>
      <ellipse class="av-face" cx="48" cy="40" rx="21" ry="23"/>
      <path class="av-hair" d="M26 38c-1-14 8-24 22-24s24 8 22 24c-4-6-8-10-14-11-8 5-18 7-30 11Z"/>
      <path class="av-hair" d="M44 15c2-6 8-8 12-5-3 0-5 1-6 5Z"/>
      <g class="av-glasses">
        <circle cx="38.5" cy="42" r="7"/>
        <circle cx="57.5" cy="42" r="7"/>
        <path d="M45.5 42h5"/>
      </g>
      <g class="av-eyes"><circle cx="38.5" cy="42.5" r="1.9"/><circle cx="57.5" cy="42.5" r="1.9"/></g>
      <g class="av-brows">
        <path class="b-talk" d="M32.5 33.5q6-3 11 0M52.5 33.5q6-3 11 0"/>
        <path class="b-ask" d="M32.5 32q6-4.5 11-1M52.5 33.5q6-3 11 0"/>
        <path class="b-warn" d="M32.5 31.5l11 3.5M63.5 31.5l-11 3.5"/>
        <path class="b-cheer" d="M32.5 32q6-4.5 11 0M52.5 32q6-4.5 11 0"/>
      </g>
      <g class="av-mouth">
        <path class="m-talk" d="M41 54q7 5 14 0"/>
        <path class="m-ask" d="M43 55q5 2 10-.5"/>
        <path class="m-warn" d="M42 56q6-3 12 0"/>
        <path class="m-cheer" d="M40 52q8 9 16 0Z"/>
      </g>
    </g>`;
  return svg;
}

export const MOODS = ['talk', 'ask', 'warn', 'cheer'];

/** The mood for a step: a question asks, a red mark warns, a good answer cheers. */
export function moodFor({ asking = false, answered = false, marks = [] } = {}) {
  if (answered) return 'cheer';
  if (asking) return 'ask';
  return marks.some((m) => m.color === 'red') ? 'warn' : 'talk';
}

// A move or a square inside a sentence: "1.e4", "2...Nc6", "Bxd2+", "O-O-O", "f7".
const TOKEN = /\b\d+\.{1,3}(?:[KQRBN]?[a-h]?[1-8]?x?[a-h][1-8](?:=[QRBN])?[+#]?|O-O(?:-O)?[+#]?)|\b[KQRBN][a-h]?[1-8]?x?[a-h][1-8][+#]?(?![a-z0-9])|\bO-O(?:-O)?\b|\b[a-h]x[a-h][1-8][+#]?|\b[a-h][1-8]\b/g;

/** Split a sentence into pieces: plain text and moves (so the page can set the moves in the mono face). */
export function pieces(text) {
  const out = [];
  let at = 0;
  for (const m of text.matchAll(TOKEN)) {
    if (m.index > at) out.push({ text: text.slice(at, m.index) });
    out.push({ text: m[0], san: true });
    at = m.index + m[0].length;
  }
  if (at < text.length) out.push({ text: text.slice(at) });
  return out;
}

/** Sentences of a text ("Hello. It is me." gives two); a move number such as "1.e4" has no space after its dot, so it never splits. */
export const sentences = (text) => text.split(/(?<=[.!?])\s+/).map((s) => s.trim()).filter(Boolean);
