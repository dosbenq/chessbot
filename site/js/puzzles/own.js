// "From your games" puzzles built from the stored results (#232, story CB-28).
//
// Each flagged position of the report becomes one puzzle in the shape of the
// sample file's ``own`` entries (data/puzzles-sample.json): the position before
// the move, the engine's move as the answer, what was played and why it cost.
// Hardest losses first, so the clearest mistakes come up before the subtle ones.
// No DOM.

import { GAP_ORDER } from './data.js';
import { OPENING_SET } from '../report/names.js';

/** One report position as an own puzzle item. */
export function ownItem(p) {
  const r = p.record;
  return {
    id: `own-${p.game.index}-${r.ply}`,
    game: p.game.index,
    gameNo: p.game.index + 1,
    color: r.color,
    moveNumber: r.move_number,
    fen: r.fen,
    best: r.best,
    played: r.move,
    playedSan: r.san,
    previous: p.previous ?? null,
    reason: p.gap.reason,
    bestLine: r.best_line,
    drop: r.drop,
  };
}

/** {gap: [item]} for every set of the picker, from stored results. A costly opening move is in the set of its cause and in the opening set. */
export function ownFromStored(results) {
  const out = Object.fromEntries(GAP_ORDER.map((g) => [g, []]));
  for (const p of results.report.positions) {
    out[p.gap.label]?.push(ownItem(p));
    if (p.gap.phase === 'opening') out[OPENING_SET].push(ownItem(p));
  }
  for (const list of Object.values(out)) list.sort((a, b) => b.drop - a.drop || a.game - b.game || a.id.localeCompare(b.id, 'en', { numeric: true }));
  return out;
}
