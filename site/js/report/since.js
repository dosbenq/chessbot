// The comparison with the player's last report, counted by cause (#357, #366). No DOM, so Node can test it.
//
// The history (../app/history.js) keeps the counts of each report. Counts made by the rules before #366 say nothing about a
// change, so a report is only compared with one that was counted by cause.

import { dayOf, gameId, lastReport } from '../app/history.js';
import { countedByCause, groupsByGame } from './causes.js';
import { compareReports } from './data.js';

// Whether a game shows a group, and whether the group could be seen in it: read from the games on show, not from the
// flags in the stored summary, which only know the groups of before.
const showed = ({ groups }, type) => groups.has(type);
const measurable = ({ won, clock }, type) => (type === 'threw_away_win' ? won : type === 'time_trouble' ? clock : true);

/**
 * What changed since the last report: null when there is none to compare with, else {current, last, same, diff}, the first two
 * being the summaries of the history. ``diff`` is
 * compareReports()'s answer; ``same`` is false when the last one was counted by other rules, and then diff.gaps is empty.
 */
export function sinceLast({ report, games, savedAt }, storage) {
  const pair = lastReport(report.player, savedAt, storage);
  if (!pair) return null;
  const shown = groupsByGame({ report, games });
  const rows = games.map((g) => [gameId(g), dayOf(g.headers?.Date), shown.get(g.index)]);
  const diff = compareReports({ last: pair.last, current: { ...pair.current, rows } }, { showed, measurable });
  if (!diff) return null;
  const same = countedByCause(pair.last.gaps);
  return { ...pair, same, diff: same ? diff : { ...diff, gaps: [] } };
}
