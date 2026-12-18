// The lessons, in the order they are offered (#290, story CB-25). One data file per lesson in ./data/.

import italian from './data/italian-game.js';
import queensGambit from './data/queens-gambit.js';
import english from './data/english-opening.js';
import london from './data/london-system.js';
import sicilian from './data/sicilian-defense.js';
import caroKann from './data/caro-kann.js';

export const LESSONS = [italian, queensGambit, english, london, sicilian, caroKann];

export const findLesson = (id) => LESSONS.find((l) => l.id === id) || null;

/** The lesson after ``id``, or null after the last. */
export function nextLesson(id) {
  const i = LESSONS.findIndex((l) => l.id === id);
  return i >= 0 ? LESSONS[i + 1] || null : null;
}
