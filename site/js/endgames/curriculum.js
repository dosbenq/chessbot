// The endgame course, read from site/data/endgames/lessons.json (#243, story CB-32).
//
// `curriculum` is the parsed file (stages, lessons, positions) or null when it cannot be read; the
// lookups below never throw. It is loaded once, at the top level of this module, so every importer
// (the page, the course summary, the tests) can use it as a plain value. In a browser the file is
// fetched from next to the site; in Node it is read from disk.

// Note for whoever adds a data file: .gitignore has a rule for `data/`, so a new file under
// site/data/endgames/ is silently left out of a commit unless it is added with `git add -f`
// (lessons.json and sample-own.json are already tracked; see issue #256).
const FILE = new URL('../../data/endgames/lessons.json', import.meta.url);

async function read() {
  try {
    if (FILE.protocol === 'file:') {
      const { readFile } = await import('node:fs/promises');
      return JSON.parse(await readFile(FILE, 'utf8'));
    }
    const res = await fetch(FILE);
    return res.ok ? await res.json() : null;
  } catch {
    return null;
  }
}

export const curriculum = await read();

/** Every lesson in course order, each with its stage: [{...lesson, stage: {id, title}, index}]. */
export function allLessons(c = curriculum) {
  if (!c || !Array.isArray(c.stages)) return [];
  const out = [];
  for (const stage of c.stages) {
    for (const lesson of stage.lessons || []) out.push({ ...lesson, stage: { id: stage.id, title: stage.title }, index: out.length });
  }
  return out;
}

export function findLesson(id, c = curriculum) {
  return allLessons(c).find((l) => l.id === id) || null;
}

/** The lesson after `id` in course order, or null. */
export function nextLesson(id, c = curriculum) {
  const all = allLessons(c);
  const i = all.findIndex((l) => l.id === id);
  return i >= 0 && i + 1 < all.length ? all[i + 1] : null;
}

/** Every position id, to tell progress ticks that are still valid from stale ones. */
export function positionIds(c = curriculum) {
  return allLessons(c).flatMap((l) => l.positions.map((p) => p.id));
}
