// The endgames stage of the learning path (#243, story CB-32).
//
//   import { courseSummary } from '.../endgames/summary.js';
//   courseSummary(results)   // results: the parsed stored results, or null for sample data
//
// Pure: no DOM, no engine, no network. It reads the course (curriculum.js) and, unless `options` say
// otherwise, the progress saved in this browser. Lessons are ordered by what the player's games show
// (the most endgame mistakes matched to a lesson first), then by course order; lessons already done
// come last. Contract: docs of issue #243, "Course summaries".

import { curriculum as loaded, allLessons } from './curriculum.js';
import { Progress, browserStorage } from './progress.js';
import { ownEndgames } from './own.js';

export const PAGE = 'endgames.html';

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * @param results parsed stored results or null
 * @param options {curriculum, storage} for tests; by default the course and this browser's progress
 */
export function courseSummary(results, options = {}) {
  const c = options.curriculum === undefined ? loaded : options.curriculum;
  const lessons = allLessons(c);
  const base = { stage: 'endgames', title: 'Your endgames' };
  if (!lessons.length) {
    return { ...base, headline: 'The endgame course could not be loaded.', steps: [] };
  }
  const progress = new Progress(options.storage === undefined ? browserStorage() : options.storage, lessons.flatMap((l) => l.positions.map((p) => p.id)));
  const own = ownEndgames(results, { lessonIds: lessons.map((l) => l.id), limit: 1000 });
  const byLesson = new Map();
  for (const it of own) if (it.lesson) byLesson.set(it.lesson, (byLesson.get(it.lesson) || 0) + 1);

  const rows = lessons.map((l) => ({ l, n: byLesson.get(l.id) || 0, done: progress.lessonDone(l) }));
  rows.sort((a, b) => (a.done - b.done) || (b.n - a.n) || (a.l.index - b.l.index));

  const steps = rows.map(({ l, n, done }) => {
    const left = progress.count(l.positions);
    let why;
    if (n) why = `${plural(n, 'endgame mistake')} in your games fit this lesson.`;
    else if (done) why = 'You have been through every position.';
    else why = l.idea;
    return {
      id: `endgames-${l.id}`,
      title: l.title,
      why,
      href: `${PAGE}?lesson=${encodeURIComponent(l.id)}`,
      minutes: l.minutes,
      priority: done ? 3 : n ? 1 : 2,
      done,
      progress: `${left.done} of ${left.total}`,
    };
  });

  let headline;
  if (!results) {
    headline = 'Sample data: analyse your games to see which endgames cost you points. The course below goes in teaching order.';
  } else if (!own.length) {
    headline = 'No endgame mistakes were flagged in your games, so the course goes in teaching order.';
  } else {
    // The lesson with the most matched moves, finished or not; ties go to the earlier lesson.
    let top = null;
    for (const r of rows) if (r.n && (!top || r.n > top.n || (r.n === top.n && r.l.index < top.l.index))) top = r;
    const general = own.filter((it) => !it.lesson).length;
    headline = `Your games have ${plural(own.length, 'flagged endgame move')}`
      + (top ? `, ${top.n === own.length ? 'all' : top.n} of them in the lesson \u201c${top.l.title}\u201d` : '')
      + (general && !top ? ', none that fit a lesson yet' : '') + '.';
  }
  return { ...base, headline, steps };
}
