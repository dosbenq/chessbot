// Sample games for the openings page when nothing is stored (#241).
//
// SAMPLE DATA. The first four games are the replay page's sample games (real output of the
// gap classifier on made-up players, see ../replay/sample.js); the results are made up. The
// other games are short made-up lines with no analysis, so they show the tree but no
// evaluations, except the Italian Game games: they carry made-up records (invented numbers, the
// moves are real) so the repair view has a repeated mistake to show. The page says this.

import { SAMPLE_GAMES } from '../replay/sample.js';
import { Chess } from '../../vendor/chess.js/chess.js';
import { NAMING_PLIES } from './repertoire.js';

const RESULTS = { 'sample-1': '1-0', 'sample-2': '0-1', 'sample-3': '1-0', 'sample-4': '1/2-1/2' };

// [color, result, moves in SAN]
const LINES = [
  ['white', '0-1', 'e4 e5 Nf3 Nc6 Bc4 Bc5 Bxf7+ Kxf7 Nxe5+ Nxe5 d4 Bxd4', { ply: 6, best: 'c2c3' }],
  ['white', '0-1', 'e4 e5 Nf3 Nc6 Bc4 Bc5 Bxf7+ Kxf7 Nxe5+ Nxe5 d4 Bd6', { ply: 6, best: 'c2c3' }],
  ['white', '1-0', 'e4 e5 Nf3 Nc6 Bc4 Bc5 Bxf7+ Kxf7 Nxe5+ Nxe5 d4 Bb4+', { ply: 6, best: 'c2c3' }],
  ['white', '1-0', 'e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3 a6 Be3 e5'],
  ['white', '0-1', 'e4 c5 Nc3 Nc6 Nf3 e6 d4 cxd4 Nxd4 Nf6'],
  ['white', '0-1', 'e4 c5 Nf3 e6 d4 cxd4 Nxd4 Nc6 Nc3 Qc7'],
  ['white', '1/2-1/2', 'd4 d5 c4 e6 Nc3 Nf6 Bg5 Be7 e3 O-O'],
  ['black', '0-1', 'e4 e5 Nf3 Nc6 Bb5 a6 Ba4 Nf6 O-O Be7 Re1 b5'],
  ['black', '1-0', 'e4 e5 Nf3 Nc6 Bb5 a6 Ba4 Nf6 O-O Be7 Re1 b5'],
  ['black', '0-1', 'e4 e5 Nf3 Nc6 Bb5 Nf6 O-O Nxe4 d4 Nd6'],
  ['black', '1-0', 'd4 d5 c4 c6 Nf3 Nf6 Nc3 e6 e3 Nbd7'],
  ['black', '0-1', 'd4 Nf6 c4 g6 Nc3 Bg7 e4 d6 Nf3 O-O'],
  ['black', '1/2-1/2', 'e4 c6 d4 d5 Nc3 dxe4 Nxe4 Bf5'],
];

/** A made-up record (invented numbers) for the player's move at ``ply``, with ``best`` as the better move. */
function madeUpRecord(sans, color, { ply, best }) {
  const chess = new Chess();
  sans.slice(0, ply).forEach((san) => chess.move(san));
  const fen = chess.fen();
  const m = chess.move(sans[ply]);
  return {
    ply, move_number: Math.floor(ply / 2) + 1, color, fen, move: m.from + m.to + (m.promotion || ''), san: m.san, best,
    best_line: [], reply_line: [], expected_before: 0.58, expected_after: 0.41, drop: 0.17, severity: 'mistake',
    endgame_guard: false, clock: null, initial_clock: null, result: 'unknown',
  };
}

const sansToUcis = (sans) => {
  const chess = new Chess();
  return sans.map((s) => { const m = chess.move(s); return m.from + m.to + (m.promotion || ''); });
};

/** The sample games in the repertoire shape (see repertoire.js). */
export function sampleGames() {
  const games = SAMPLE_GAMES.map((g, i) => {
    const chess = new Chess();
    const sans = [];
    for (const uci of g.moves.slice(0, NAMING_PLIES)) sans.push(chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] }).san);
    const records = g.moments.map((m) => m.record);
    return { index: i, color: g.player, sans, ucis: g.moves.slice(0, NAMING_PLIES), score: ({ '1-0': 1, '0-1': 0, '1/2-1/2': 0.5 })[RESULTS[g.id]] ?? null, records };
  });
  LINES.forEach(([color, result, text, leak], i) => {
    const sans = text.split(' ');
    const score = result === '1/2-1/2' ? 0.5 : (result === '1-0') === (color === 'white') ? 1 : 0;
    games.push({ index: SAMPLE_GAMES.length + i, color, sans, ucis: sansToUcis(sans), score, records: leak ? [madeUpRecord(sans, color, leak)] : [] });
  });
  return games;
}
