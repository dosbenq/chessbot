// Sample games for the live view's demo page (#211, story CB-18).
//
// SAMPLE DATA. The games are well-known opening lines continued by hand and
// the scores are written by hand to show the design: they are not engine
// output. What is real is the shape: `buildRecords` plays each game through
// chess.js and returns one record per move of the analysed player, with the
// fields of MoveRecord.public() in chessbot/gaps/analyse.py (fen before the
// move, UCI move, SAN, the engine's move, the mover's expected scores, the
// drop, the severity), plus the optional white-side `cp` or `mate` that the
// live view uses for the bar, and a `gap` ({label, reason}) on flagged moves,
// the shape of Gap.public() in chessbot/gaps/classify.py.

import { Chess } from '../../vendor/chess.js/chess.js';
import { expected } from './model.js';

const MISTAKE = 0.15;
const BLUNDER = 0.30;

export const GAMES = [
  {
    id: 1, color: 'white', white: 'sample_player', black: 'opponent_one', result: 'loss', moves:
      'e4 e5 Nf3 Nc6 Bb5 a6 Ba4 Nf6 O-O Be7 Re1 b5 Bb3 d6 c3 O-O h3 Nb8 d4 Nbd7 Nbd2 Bb7 Bc2 Re8 Nf1 Bf8 Ng3 g6 ' +
      'a4 c5 d5 c4 Bg5 h6 Be3 Nc5 Qd2 h5 Nxh5 gxh5 Bxc5 dxc5 Qg5+ Bg7',
    cp: [30, 25, 30, 25, 20, 25, 30, 25, 20, 30, 25, 30, 35, 30, 40, 55, -90, -60, -40, -330, -250, -300],
    flags: {
      16: { best: 'Qd3', gap: { label: 'missed_tactic', reason: 'Bg5 let ...Nxe4 win a pawn: the e4 pawn was no longer defended.' } },
      19: { best: 'Qe2', gap: { label: 'hung_piece', reason: 'Nxh5 gave up a knight for a pawn; the h-pawn could simply take it.' } },
    },
  },
  {
    id: 2, color: 'black', white: 'opponent_two', black: 'sample_player', result: 'loss', moves:
      'e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3 a6 Be3 e5 Nb3 Be6 f3 Be7 Qd2 O-O O-O-O Nbd7 g4 b5 g5 b4 Ne2 Ne8 f4 a5 f5 Bxb3 axb3 a4',
    cp: [25, 30, 25, 30, 30, 35, 30, 35, 30, 35, 50, 70, 110, 260, 420, 950],
    flags: {
      13: { best: 'Bxg5', gap: { label: 'king_safety', reason: 'a5 pushed a pawn on the far wing while the white pawns were closing in on the king.' } },
      15: { best: 'g6', gap: { label: 'missed_tactic', reason: 'a4 ignored the attack on the king: g6 kept the lines closed.' } },
    },
  },
  {
    id: 3, color: 'black', white: 'opponent_three', black: 'sample_player', result: 'loss', moves:
      'e4 e5 Bc4 Nc6 Qh5 Nf6 Qxf7#',
    cp: [25, 20, null],
    mate: { 2: 1 },
    flags: {
      2: { best: 'g6', gap: { label: 'missed_tactic', reason: 'Nf6 allowed Qxf7, mate: the f7 pawn was defended once and attacked twice.' } },
    },
  },
];

const r4 = (v) => Math.round(v * 10000) / 10000;

/** The records of the analysed player's moves in `game`, as the analyser would give them. */
export function buildRecords(game) {
  const chess = new Chess();
  const mover = game.color === 'white' ? 'w' : 'b';
  const out = [];
  let k = 0;
  let beforeWhite = 0.5; // White's expected score before the player's first move
  game.moves.split(' ').forEach((san, i) => {
    const fen = chess.fen();
    const turn = chess.turn();
    const m = chess.move(san);
    if (!m) throw new Error(`illegal sample move ${san} in game ${game.id}`);
    if (turn !== mover) return;
    const mate = game.mate && game.mate[k];
    const cp = game.cp[k];
    const white = mate ? (mate > 0 ? 1 : 0) : expected(cp);
    const toMover = (w) => (mover === 'w' ? w : 1 - w);
    const before = toMover(beforeWhite);
    const after = toMover(white);
    const drop = Math.max(0, before - after);
    const flag = game.flags[k];
    let best = m.from + m.to + (m.promotion || '');
    if (flag) {
      const probe = new Chess(fen);
      const b = probe.move(flag.best);
      if (!b) throw new Error(`illegal sample best move ${flag.best} in game ${game.id}`);
      best = b.from + b.to + (b.promotion || '');
    }
    const severity = drop >= BLUNDER ? 'blunder' : drop >= MISTAKE ? 'mistake' : null;
    const record = {
      ply: i + 1,
      move_number: Math.floor(i / 2) + 1,
      color: game.color,
      fen,
      move: m.from + m.to + (m.promotion || ''),
      san: m.san,
      best,
      best_line: [],
      reply_line: [],
      expected_before: r4(before),
      expected_after: r4(after),
      drop: r4(drop),
      severity,
      endgame_guard: false,
      clock: null,
      initial_clock: null,
      result: game.result,
    };
    if (mate) record.mate = mate; else record.cp = cp;
    if (severity && flag) record.gap = flag.gap;
    out.push(record);
    beforeWhite = white;
    k += 1;
  });
  return out;
}
