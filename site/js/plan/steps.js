// The plan as things to do (#288). No DOM, so Node can test it.
//
// planSteps(path, done) turns the learning path (path.js) into an ordered list of
// steps, each saying what it asks of the player: "Stop leaving pieces undefended",
// with what it contains ("2 positions · 1
// puzzle set · 1 game to play") and how far along it is. Everything comes from the gap
// plan (build.js) and the course summaries; nothing is invented, and no wording
// depends on the player remembering a game.
//
// nextExercise(steps) is the first exercise not done yet, with the board to show.

import { GAPS } from '../report/copy.js';
import { chooseFromQuery, listMoments } from '../replay/session.js';
import { ACTIONS, COURSE_ACTIONS, FOCUS, OPEN_LABEL } from './copy.js';
import { lessonFor, goalLesson, opponentOf } from './names.js';
import { tryHref } from '../report/samplelinks.js';

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

/** "2 positions to solve, then 1 set of puzzles, then 1 position to play out" for the sessions of one gap. */
export function gapContents(sessions) {
  const n = (kind) => sessions.filter((s) => s.kind === kind).length;
  const parts = [];
  if (n('replay')) parts.push(plural(n('replay'), 'position', 'positions'));
  if (n('puzzles')) parts.push(plural(n('puzzles'), 'puzzle set', 'puzzle sets'));
  if (n('play')) parts.push(plural(n('play'), 'game to play', 'games to play'));
  if (n('repair')) parts.push(plural(n('repair'), 'opening to repair', 'openings to repair'));
  return parts.join(' · ');
}

/**
 * The position the replay page will actually open for a replay link when it is
 * given the sample games (it falls back to another game for a link that names
 * a game the sample set does not have, #228). Null when it opens nothing.
 */
export function sampleReplayPosition(href, sampleGames) {
  const choice = chooseFromQuery(sampleGames, href.slice(href.indexOf('?')));
  if (!choice.game) return null;
  const m = listMoments(choice.game, choice.gap)[choice.start];
  if (!m) return null;
  return { game: choice.game.id, ply: m.record.ply, moveNumber: m.record.move_number, color: m.record.color, fen: m.record.fen };
}

/** href with its game and ply query values replaced, any #fragment kept. */
function withGamePly(href, game, ply) {
  const hash = href.indexOf('#');
  const base = hash < 0 ? href : href.slice(0, hash);
  const frag = hash < 0 ? '' : href.slice(hash);
  const q = base.indexOf('?');
  const params = new URLSearchParams(q < 0 ? '' : base.slice(q + 1));
  params.set('game', String(game));
  params.set('ply', String(ply));
  return `${q < 0 ? base : base.slice(0, q)}?${params}${frag}`;
}

/**
 * The lesson and the game of one exercise: {lesson, game}. ``game`` is "against <opponent>",
 * or "in game N" when no name is stored, or '' for puzzles and for a replay that opens nothing.
 */
function nameParts(s, position, { sampleGames, games, positions }) {
  if (s.kind === 'puzzles' || s.kind === 'repair') return { lesson: s.title, game: '' };
  // A replay that opens nothing has no game to name; the second one says it is another.
  if (!position) return { lesson: lessonFor(null, null, s.gap), game: s.title === 'Find another move' ? 'another position' : '' };
  // The sample page opens a sample game for a replay link; everything else is the report's own game.
  const sample = sampleGames && s.kind === 'replay' && sampleGames.some((g) => g.id === position.game);
  const from = sample ? sampleGames.find((g) => g.id === position.game) : games.find((g) => String(g.index) === String(position.game));
  const moment = sample
    ? from?.moments.find((m) => m.record.ply === position.ply)
    : positions.find((p) => String(p.game.index) === String(position.game) && p.record.ply === position.ply);
  const lesson = s.kind === 'play' ? goalLesson(s.goal) : lessonFor(moment?.record, moment?.gap, s.gap);
  const opponent = opponentOf(from);
  const no = Number(position.game);
  const game = opponent ? `against ${opponent}` : Number.isInteger(no) ? `in game ${no + (games.length ? 1 : 0)}` : '';
  return { lesson, game };
}

/** Two exercises with one name get the move number too, so they can be told apart. */
function tellApart(items) {
  const name = (x) => `${x.lesson}\n${x.game}`;
  const names = items.map(name);
  items.forEach((x, i) => {
    if (x.position && names.indexOf(names[i]) !== names.lastIndexOf(names[i])) x.game = `at move ${x.position.moveNumber} ${x.game}`.trim();
    x.title = x.game ? `${x.lesson}, ${x.game}` : x.lesson;
  });
}

function gapStep(g, path, doneSet, from) {
  const { sampleGames } = from;
  const sessions = path.stages[0].steps.filter((s) => s.gap === g.type);
  const items = sessions.map((s) => {
    let position = s.position || null;
    // A position's name says the lesson; the side and move are on the board it opens.
    let detail = position ? '' : s.why;
    let href = s.href;
    // With the sample report the replay link opens one of the sample games: draw that position, not the report's.
    if (sampleGames && s.kind === 'replay' && position) {
      const at = sampleReplayPosition(s.href, sampleGames);
      // Name that exact game and ply, so the replay page opens the position the card shows. With no such game the
      // exercise is the report's own position, on the play page.
      if (at) { position = at; href = withGamePly(href, at.game, at.ply); } else href = tryHref(s.position);
    }
    return {
      id: s.id, kind: s.kind, ...nameParts(s, position, from), detail, href, position,
      done: doneSet.has(s.id), open: OPEN_LABEL[s.kind], minutes: s.minutes,
    };
  });
  return { id: g.type, kind: 'gap', title: ACTIONS[g.type] || g.name, contents: gapContents(sessions), because: g.name, focus: FOCUS[g.type], items };
}

function courseStep(stage, doneSet) {
  const items = stage.steps.map((s) => ({
    id: s.id, kind: stage.id, title: s.title, lesson: s.title, game: '', detail: s.why, href: s.href, position: null,
    done: doneSet.has(s.id), open: OPEN_LABEL[stage.id], minutes: s.minutes,
  }));
  let contents;
  if (stage.state === 'soon') contents = 'Coming soon';
  else if (stage.id === 'progress') contents = 'Analyse your newest games, then compare them with this report';
  else contents = plural(items.length, 'lesson', 'lessons');
  // What the course found in the player's games: said under "Why this step", not in the summary.
  const headline = stage.state === 'soon' || !stage.headline ? '' : stage.headline.replace(/\.$/, '');
  const o = stage.order;
  const because = o && o.games > 0 ? `${o.games} of your ${plural(o.of, 'lost game', 'lost games')} turned in the ${stage.title.toLowerCase()}` : '';
  return { id: stage.id, kind: stage.id === 'progress' ? 'check' : 'course', title: COURSE_ACTIONS[stage.id], contents, headline, because, focus: '', items, soon: stage.state === 'soon' };
}

/**
 * @param path  from buildPath()
 * @param done  Set of finished step ids (doneSet())
 * @param opts  {sampleGames}: the replay page's sample games, given only when the plan is built from the sample report;
 *              {games, positions}: the stored games and the report's positions, which name the exercises
 * @returns [{id, n, kind: 'gap'|'course'|'check', title, contents, items: [{id, kind, title, lesson, game, detail, href, position, done (true when finished), open, minutes}],
 *            done (how many items are finished), total, state: 'todo'|'doing'|'done'|'soon'}]  numbered from 1 in the order to work in
 */
export function planSteps(path, done, { sampleGames = null, games = [], positions = [] } = {}) {
  const doneSet = done instanceof Set ? done : new Set(done);
  const out = [];
  const gaps = path.stages[0];
  for (const g of gaps.gaps || []) out.push(gapStep(g, path, doneSet, { sampleGames, games, positions }));
  tellApart(out.flatMap((s) => s.items));
  for (const st of path.stages.slice(1)) out.push(courseStep(st, doneSet));
  out.forEach((s, i) => {
    s.n = i + 1;
    s.total = s.items.length;
    s.done = s.items.filter((x) => x.done).length;
    s.state = s.soon ? 'soon' : s.total && s.done === s.total ? 'done' : s.done ? 'doing' : 'todo';
  });
  return out;
}

/**
 * The first exercise not done yet, in plan order, and the step it belongs to.
 * @returns {{step, item, label, why, fen, orientation} | null} null when everything is done;
 *   fen is null for an exercise that has no single position (puzzles, a lesson)
 */
export function nextExercise(steps) {
  for (const step of steps) {
    if (step.soon) continue;
    const item = step.items.find((x) => !x.done);
    if (!item) continue;
    const pos = item.position;
    return {
      step, item,
      label: item.open,
      why: step.focus || item.detail,
      fen: pos ? pos.fen : null,
      orientation: pos ? pos.color : 'white',
    };
  }
  return null;
}
