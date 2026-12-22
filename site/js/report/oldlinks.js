// Saved links to the replay page that name a kind of mistake as it was before #366. No DOM, so Node can test it.
//
// Most ids did not change (names.js), but a position can be in another group now, and "opening trouble" is a phase and no
// longer a gap. The replay page shows only the positions of the ``gap`` and ``type`` in its address, so an old link would
// open on nothing. A link that already fits is left alone.

import { CAUSES } from '../gaps/diagnose.js';
import { OPENING_SET, TYPES } from './names.js';

/**
 * The query string that opens today what ``search`` asked for, or null when it needs no change.
 * ``positions`` are the report's, with their causes (causes.js).
 */
export function currentQuery(search, positions) {
  const q = new URLSearchParams(search);
  if (!q.has('gap') && !q.has('type')) return null;
  const was = q.toString();
  const kind = TYPES[q.get('type')];
  if (kind && q.has('gap')) q.set('gap', CAUSES[kind.cause]); // the type decides: it is the finer of the two
  if (q.get('type') === 'opening') { q.delete('type'); q.set('gap', OPENING_SET); }

  const mine = positions.filter((p) => !q.get('game') || String(p.game.index) === q.get('game'));
  const at = q.get('ply') ? mine.find((p) => q.get('game') && String(p.record.ply) === q.get('ply')) : null;
  if (at) {
    if (q.has('gap')) q.set('gap', at.gap.label);
    if (kind && kind.cause !== at.gap.cause) q.delete('type');
  } else if (q.get('gap') === OPENING_SET) {
    // The costliest opening move stands for the old group; the replay page cannot be asked for a phase.
    const [top] = mine.filter((p) => p.gap.phase === 'opening').sort((a, b) => b.record.drop - a.record.drop);
    q.delete('gap');
    if (top) { q.set('game', String(top.game.index)); q.set('ply', String(top.record.ply)); }
  } else if (q.get('gap') && !mine.some((p) => p.gap.label === q.get('gap'))) {
    q.delete('gap');
  }
  return q.toString() === was ? null : `?${q}`;
}
