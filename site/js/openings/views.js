// The four views of the openings page and their addresses (#369). Pure: no DOM, no engine.
//
//   openings.html[#<opening id>]            your openings (the repertoire)
//   openings.html?repair[=<opening id>]     repair
//   openings.html?view=prepare[&fen=<FEN>]  prepare
//   openings.html?view=lessons[#<lesson>]   lessons; &step=4 starts at the fourth step
//
// The old addresses lead here: lessons.html (all its parameters kept), analysis.html?tab=openings and
// analysis.html?tab=prep. Those two pages forward with a line of their own, before they paint.

export const VIEWS = ['repertoire', 'repair', 'prepare', 'lessons'];

/** The lesson for an opening of the repertoire (a test checks this against the lessons themselves, which load only when needed). */
const LESSONS = {
  'white-italian-game': 'italian-game',
  'white-queens-gambit': 'queens-gambit',
  'white-english-opening': 'english-opening',
  'white-london-system': 'london-system',
  'black-sicilian-defense': 'sicilian-defense',
  'black-caro-kann-defense': 'caro-kann',
};
const LESSON_IDS = new Set(Object.values(LESSONS));

/** The lesson that teaches an opening (or the opening a variation belongs to), or null. */
export const lessonFor = (openingId) => LESSONS[String(openingId).split('--')[0]] ?? null;

const decode = (hash) => { try { return decodeURIComponent(hash.replace(/^#/, '')); } catch { return ''; } };

/** What an address asks for: {view, id, fen, step}. Anything unknown is the repertoire. */
export function readAddress(search, hash = '') {
  const q = new URLSearchParams(search);
  const id = decode(hash) || null;
  const view = q.get('view');
  if (q.has('repair') || view === 'repair') return { view: 'repair', id: q.get('repair') || null };
  if (view === 'prepare') return { view, id: null, fen: q.get('fen') || null };
  if (view === 'lessons' || LESSON_IDS.has(id)) return { view: 'lessons', id: LESSON_IDS.has(id) ? id : null, step: Math.max(0, Number(q.get('step')) - 1 || 0) };
  return { view: 'repertoire', id };
}

/** The address of a view, from the search part on. What belongs to another view goes; the rest (theme=dark) stays. */
export function addressOf(search, { view, id = null }) {
  const q = new URLSearchParams(search);
  for (const k of ['repair', 'view', 'fen', 'step', 'from', 'item']) q.delete(k);
  if (view === 'repair') q.set('repair', id ?? '');
  else if (view !== 'repertoire') q.set('view', view);
  const s = String(q);
  return `${s ? `?${s}` : ''}${id && view !== 'repair' ? `#${id}` : ''}`;
}
