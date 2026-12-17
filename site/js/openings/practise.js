// "Practise this line": the player finds each of their moves in a line, the other side's
// moves are played for them (#241). No DOM; the page draws it.
//
//   const p = createPractise({fen, line: [uci...], color: 'white'});
//   p.pending          the next step {uci, san, fen, from, to, color} or null when the line is done
//   p.isMine           whether the next step is the player's to find
//   p.reply()          play the other side's next move: returns that step
//   p.submit('e2e4')   {ok, step} for the player's move; a wrong move changes nothing
//   p.hint()           {level: 1|2, text, square, arrow?} for the next move of the player (two steps, then the same)
//   p.done, p.found    finished; how many of the player's moves were found
//   p.restart()

import { spellLine } from '../replay/session.js';

const NAMES = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };

export function createPractise({ fen, line, color }) {
  const steps = spellLine(fen, line);
  const mine = color === 'black' ? 'b' : 'w';
  let index = 0;
  let found = 0;
  let hints = 0;
  return {
    steps,
    get index() { return index; },
    get pending() { return steps[index] || null; },
    get done() { return index >= steps.length; },
    get found() { return found; },
    get total() { return steps.filter((s) => s.color === mine).length; },
    get isMine() { return !!steps[index] && steps[index].color === mine; },
    /** The position the board shows now. */
    get fen() { return index ? steps[index - 1].fen : fen; },
    reply() {
      if (this.done || this.isMine) return null;
      const s = steps[index];
      index += 1;
      hints = 0;
      return s;
    },
    submit(uci) {
      if (!this.isMine) return { ok: false, step: null };
      const s = steps[index];
      if (uci !== s.uci && uci.slice(0, 4) !== s.uci.slice(0, 4)) return { ok: false, step: s };
      index += 1;
      found += 1;
      hints = 0;
      return { ok: true, step: s };
    },
    hint() {
      if (!this.isMine) return null;
      const s = steps[index];
      hints = Math.min(2, hints + 1);
      if (hints === 1) {
        // Which piece: the piece on the from square (the step's own san names it, so read the board it was made on).
        const piece = pieceOn(index ? steps[index - 1].fen : fen, s.from);
        return { level: 1, text: `Look at your ${piece} on ${s.from}.`, square: s.from };
      }
      return { level: 2, text: `Move it to ${s.to}.`, square: s.from, arrow: { from: s.from, to: s.to } };
    },
    restart() { index = 0; found = 0; hints = 0; },
  };
}

function pieceOn(fen, square) {
  const rows = fen.split(' ')[0].split('/');
  const rank = 8 - Number(square[1]);
  const file = square.charCodeAt(0) - 97;
  let f = 0;
  for (const ch of rows[rank]) {
    if (/\d/.test(ch)) f += Number(ch);
    else { if (f === file) return NAMES[ch.toLowerCase()] || 'piece'; f += 1; }
  }
  return 'piece';
}
