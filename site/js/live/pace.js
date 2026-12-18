// The pace of the live view (#286): which moves of a finished game are shown,
// and how long each stays on the board. Pure, so Node can test it.
//
// The analyser hands over a whole game at a time, far faster than a person can
// read. The view therefore shows the part of a game worth reading: it starts a
// few moves before the first flagged moment (or in the middle of the game when
// nothing was flagged), plays about one move a second, and stays on every
// flagged moment for a couple of seconds. Moves before that point are fed to the
// view at once, so its graph and board are right, and so are long quiet
// stretches between two flagged moments. The moves after the last flagged
// moment are not shown. Nothing here reads a clock; the feeder owns the timers.

export const MOVE_MS = 1000; // one move per second
export const HOLD_MS = 2500; // a flagged moment stays this long
export const REPLY_MS = 500; // the opponent's reply is on the board this long before the player's move
export const END_MS = 2000; // a finished game stays on screen before the next one starts
export const LEAD = 3; // moves shown before a flagged moment
export const TAIL = 2; // moves shown after the last one
export const MAX_QUIET = 6; // longest quiet stretch between two flagged moments that is played, not skipped
export const QUIET_SPAN = 8; // moves shown from a game with no flagged moment

/**
 * Plan how a game is shown. `records` is the analysed player's moves in play
 * order (a flagged one has `severity`). Returns [{i, wait}]: record `i` goes to
 * the view next, and `wait` milliseconds pass before the step after it. A wait
 * of 0 means the move is fed at once (it is context, not something to read).
 * Records that are not listed are never shown.
 */
export function planGame(records) {
  const n = records.length;
  if (!n) return [];
  const flagged = [];
  records.forEach((r, i) => { if (r && r.severity) flagged.push(i); });

  let from;
  let to;
  if (flagged.length) {
    from = Math.max(0, flagged[0] - LEAD);
    to = Math.min(n - 1, flagged[flagged.length - 1] + TAIL);
  } else {
    from = Math.max(0, Math.floor(n / 2) - LEAD);
    to = Math.min(n - 1, from + QUIET_SPAN - 1);
  }

  // Long quiet stretches between two flagged moments are skipped, keeping the
  // moves right after the first one and right before the next one.
  const skipped = new Set();
  for (let k = 1; k < flagged.length; k++) {
    const a = flagged[k - 1];
    const b = flagged[k];
    if (b - a - 1 > MAX_QUIET) for (let i = a + TAIL + 1; i <= b - LEAD - 1; i++) skipped.add(i);
  }

  const steps = [];
  for (let i = 0; i <= to; i++) {
    if (i < from || skipped.has(i)) steps.push({ i, reply: 0, wait: 0 });
    else steps.push({ i, reply: REPLY_MS, wait: (records[i] && records[i].severity ? HOLD_MS : MOVE_MS) - REPLY_MS });
  }
  return steps;
}
