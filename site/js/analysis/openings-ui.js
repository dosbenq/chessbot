// The player's usual line in an opening against the engine (#341), for the Your openings view of the openings
// page (#369): each of the player's own moves in the line is checked, the first one the engine rates clearly
// lower than its own choice is the weak one, and Pip says why with the sentences of myopenings.js.
// The searches are at a node limit, one after another, and stop with `signal`. No page here.

import { usualLine } from '../openings/repertoire.js';
import { findBranch, makeJudge, branchReasons, fensOf, USUAL_PLIES, BEST_PLIES } from './myopenings.js';
import { moveLabel } from './explain.js';
import { scriptFrom } from './scripts.js';
import { Position } from '../gaps/board.js';

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** How many of `games` reached the position after `ucis[0..ply)`, and how many of them then played `ucis[ply]`. */
export function usualCount(games, ucis, ply) {
  const prefix = ucis.slice(0, ply).join(' ');
  const reached = games.filter((g) => g.ucis.slice(0, ply).join(' ') === prefix && g.ucis.length > ply);
  return { reached: reached.length, played: reached.filter((g) => g.ucis[ply] === ucis[ply]).length };
}

/** The usual line of an opening's games, as far as it is checked. */
export const checkedLine = (games) => usualLine(games, USUAL_PLIES);

/** How many moves of the line are the player's. */
export const ownMoves = (ucis, color) => (color === 'white' ? Math.ceil(ucis.length / 2) : Math.floor(ucis.length / 2));

/**
 * Check the usual line of `games` move by move: findBranch's answer ({ply, fen, played, best, gap, checked}, ply null
 * when every move holds up), or null when it was stopped. `onMove(n)` is called before the player's n-th move is searched.
 */
export async function checkUsualLine({ games, color, engine, signal, onMove = () => {}, isStale = () => false }) {
  const judge = makeJudge(engine, { signal });
  let n = 0;
  return findBranch({ ucis: checkedLine(games), color, isStale, judge: (fen, uci) => { n += 1; onMove(n); return judge(fen, uci); } });
}

/** What Pip says about the weak move: one sentence, everything else behind "Why?", and the better line for "Show me". */
export function scriptOfBranch({ id, name, games }, branch) {
  const ucis = checkedLine(games);
  const board = Position.fromFen(fensOf(ucis).fens[branch.ply]);
  const count = usualCount(games, ucis, branch.ply);
  const played = moveLabel(board, branch.played.san);
  const own = (color) => ({ from: branch.played.uci.slice(0, 2), to: branch.played.uci.slice(2, 4), color });
  const often = count.reached === 1 ? `In your game you played ${played} here` : `You ${count.played * 2 > count.reached ? 'usually' : 'often'} play ${played} here`;
  const lead = {
    text: `${often}. Better is ${moveLabel(board, branch.best.san)}.`, tone: 'neutral',
    marks: [own('red'), { from: branch.best.uci.slice(0, 2), to: branch.best.uci.slice(2, 4), color: 'green' }],
  };
  const counted = count.reached === 1 ? [] : [{
    text: `In your games you played ${played} here ${count.played === count.reached ? `every time (${plural(count.reached, 'game')})` : `in ${count.played} of ${plural(count.reached, 'game')}`}.`,
    marks: [own('amber')], deep: true,
  }];
  return scriptFrom({
    key: `mine-${id}`, kind: 'mine', title: `Move ${board.fullmoveNumber}`, chip: name, fen: branch.fen, mood: 'thinking',
    items: [lead, ...counted, ...branchReasons(branch).map((r) => ({ ...r, deep: true }))], show: branch.best.pv.slice(0, BEST_PLIES),
  });
}
