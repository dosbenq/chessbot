// Twenty-four generated games (an engine at a limited strength against itself, no real player), their first 24 plies,
// and the first weak move the "My openings" tab of the analysis board named in each opening before the openings page
// took it over (#369). That tab listed eight openings per colour, 16 of these 20; the other four are the same check's
// answers. [opening, ply, move played, better move], or [opening, null] when the usual line held up.

// [colour of the player, result, moves]
export const GAMES = [
  ['white', '1-0', 'e4 e5 Nf3 Nc6 Bc4 Bc5 d3 Nf6 Nc3 O-O O-O Na5 Na4 Be7 b3 Nc6 d4 d6 d5 Na5 Bd3 b6 h3 Nb7'],
  ['black', '1-0', 'e4 e5 Nf3 Nc6 Bc4 Bc5 O-O d6 c3 Bg4 d4 Bb6 h3 Bh5 Re1 Nge7 a4 exd4 g4 Na5 Bd5 c6 b4 Bg6'],
  ['white', '1-0', 'e4 c5 Nf3 d6 d4 cxd4 Bb5+ Nd7 Qxd4 Nf6 Bg5 e5 Bxf6 Qa5+ Qc3 Qxb5 Bg5 Nb6 Na3 Qa6 Qd3 Bd7 Be3 Qxd3'],
  ['black', '1-0', 'e4 c5 Nf3 d6 d4 cxd4 c3 e5 Bb5+ Bd7 Qb3 Bxb5 Qxb5+ Nd7 cxd4 Nf6 O-O a6 Qb3 Nxe4 Qxb7 Ndf6 dxe5 Rb8'],
  ['white', '0-1', 'd4 d5 c4 e6 Nc3 Nf6 Bg5 Nbd7 cxd5 h6 dxe6 hxg5 exd7+ Qxd7 Nf3 Bb4 e3 g4 Ng5 Qe7 Qb3 g3 Be2 Bd7'],
  ['black', '0-1', 'd4 d5 c4 e6 Nc3 Nf6 Nf3 Bb4 Bg5 h6 Qa4+ Nc6 Bh4 Bd7 Bxf6 Qxf6 e3 Nxd4 Qxd7+ Kxd7 exd4 Bxc3+ Nd2 Bxd2+'],
  ['white', '0-1', 'e4 c6 d4 d5 e5 Bf5 h4 Nh6 f3 f6 Nc3 fxe5 Bxh6 gxh6 g4 Bd7 Qd3 Bg7 Nge2 exd4 Nd1 c5 c3 Qb6'],
  ['black', '1-0', 'e4 c6 d4 d5 e5 Bf5 h4 Na6 Bxa6 Qa5+ Nd2 Qxa6 Nb3 f6 c3 b6 g4 Be6 f4 Bd7 h5 e6 a4 Nh6'],
  ['white', '1/2-1/2', 'e4 e6 d4 d5 Nc3 Bb4 Qe2 Nc6 exd5 Nxd4 Qd1 Nf5 Bb5+ Bd7 Qd3 c6 Ba4 exd5 a3 Be7 Nf3 Be6 Bf4 Nf6'],
  ['black', '1-0', 'e4 e6 d4 d5 Nc3 Bb4 e5 Be7 Bd3 a6 Bd2 b5 a4 b4 Nce2 Bb7 Nf3 a5 h4 c6 h5 c5 dxc5 Qc7'],
  ['white', '1/2-1/2', 'd4 Nf6 c4 g6 Nc3 Bg7 h4 d6 a3 O-O e4 e5 dxe5 Nfd7 exd6 Re8 Be3 cxd6 h5 Na6 hxg6 fxg6 Qd5+ Kf8'],
  ['black', '1-0', 'd4 Nf6 c4 g6 Nc3 Bg7 Nf3 O-O e4 d6 h3 c6 Be3 d5 e5 Nfd7 cxd5 c5 Rc1 cxd4 Bxd4 Na6 Qd2 Nb6'],
  ['white', '0-1', 'e4 e5 Nf3 Nf6 Nxe5 Qe7 Nf3 Qxe4+ Be2 d5 O-O Bd6 Re1 Qg4 Bf1+ Kd8 d4 Nc6 h3 Qf5 g4 Nxg4 hxg4 Qg6'],
  ['black', '1-0', 'e4 e5 Nf3 Nf6 Nxe5 Qe7 Ng4 Nc6 d3 Nxg4 Be2 h5 h3 Nge5 a3 Nd4 Bxh5 d5 Be3 Rxh5 Bxd4 Bg4 f3 Be6'],
  ['white', '0-1', 'd4 d5 Bf4 Nf6 e3 e6 a3 c5 Nf3 Nh5 Bxb8 Rxb8 c4 Nf6 b4 b5 Be2 Be7 cxd5 cxb4 a4 a6 Ne5 Qxd5'],
  ['black', '1-0', 'd4 d5 Bf4 Nf6 e3 Bf5 c4 c5 dxc5 e6 cxd5 Qxd5 Nc3 Qxd1+ Kxd1 Nbd7 Nf3 Nxc5 Bb5+ Ke7 Ke1 Nfe4 Nh4 g6'],
  ['white', '1-0', 'e4 d5 exd5 Qxd5 Nc3 Qa5 Rb1 Nc6 a3 Qf5 d4 a6 d5 Ne5 f4 Nd7 Bd3 Qf6 Be3 Qd6 Bc4 g6 Ne4 Nh6'],
  ['black', '1-0', 'e4 d5 exd5 Qxd5 Nc3 Qd6 d4 Nf6 a3 Bg4 Nf3 c6 Qd3 g6 Ne5 Bg7 Qg3 Bd7 Be2 Be6 Bg5 Qc7 f4 c5'],
  ['white', '0-1', 'c4 e5 Nc3 Nf6 e3 d5 Nf3 Bg4 Qa4+ c6 cxd5 Bxf3 gxf3 a6 Bg2 Be7 f4 exf4 dxc6 Nxc6 Bxc6+ bxc6 Rg1 O-O'],
  ['black', '0-1', 'c4 e5 Nc3 Nf6 e4 c5 Nd5 Nxe4 Bd3 Nd6 Ne2 Nc6 O-O g6 Nec3 f5 Rb1 Bg7 b4 Nxb4 Bc2 Nc6 a4 O-O'],
  ['white', '0-1', 'e4 e5 Nf3 Nc6 Bc4 Bc5 c3 Qf6 Be2 Nge7 d3 Bb6 Bg5 Qd6 Na3 Qe6 Nc4 d5 Ne3 d4 cxd4 exd4 Nc2 h6'],
  ['black', '0-1', 'e4 e5 Nf3 Nc6 Bc4 Bc5 c3 Nf6 O-O d6 b4 Bb6 Ng5 Bg4 Bxf7+ Ke7 Qa4 a6 Bb3 Be2 Re1 Bd3 Ne6 Qd7'],
  ['white', '0-1', 'e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Bb5+ Bd7 Bxd7+ Nbxd7 Nc3 e6 f4 Qb6 f5 d5 fxe6 fxe6 exd5 Nxd5 Qg4 Bb4'],
  ['black', '0-1', 'e4 c5 Nf3 d6 d4 cxd4 Nxd4 e5 Nb5 Nc6 c4 Be6 Be3 a6 N5a3 Nh6 Qb3 Ng4 Qxb7 Nxe3 Qxc6+ Bd7 c5 Bxc6'],
];

export const FOUND = [
  ['white-italian-game', null],
  ['white-sicilian-defense', null],
  ['white-caro-kann-defense', 8, 'f3', 'Nc3'],
  ['white-english-opening', 6, 'Nf3', 'cxd5'],
  ['white-french-defense', 6, 'Qe2', 'e5'],
  ['white-kings-indian-defense', 8, 'a3', 'e4'],
  ['white-petrovs-defense', 12, 'Re1', 'Bb5+'],
  ['white-queens-gambit-declined', 10, 'dxe6', 'Bxf6'],
  ['white-queens-pawn-game', 12, 'c4', 'Bb5+'],
  ['white-scandinavian-defense', 8, 'a3', 'Bb5'],
  ['black-italian-game', null],
  ['black-sicilian-defense', null],
  ['black-caro-kann-defense', 7, 'Na6', 'h5'],
  ['black-english-opening', 5, 'c5', 'Bc5'],
  ['black-french-defense', 5, 'Bb4', 'Nf6'],
  ['black-kings-indian-defense', 13, 'd5', 'Na6'],
  ['black-petrovs-defense', 5, 'Qe7', 'd6'],
  ['black-queens-gambit-declined', null],
  ['black-queens-pawn-game', 15, 'Nbd7', 'Bxc5'],
  ['black-scandinavian-defense', 1, 'd5', 'e5'],
];

/** The games as the start page stores them (without records: no single game says where it went wrong). */
export function storedGames() {
  const games = GAMES.map(([color, result, sans], index) => ({
    index, color, records: [], headers: { White: 'a', Black: 'b', Result: result, Date: '2026.12.01', Link: '' },
    pgn: `[Result "${result}"]\n\n${sans} ${result}`,
  }));
  return {
    version: 1, savedAt: '2026-12-21T10:00:00.000Z',
    report: { player: { username: 'testplayer', site: 'lichess', rating: 1700, band: 1700, nextBand: 1800 }, games: { analysed: games.length, from: '', to: '' }, engine: { nodes: 20000, threshold: 0.15 }, gaps: {}, norms: {}, normsSample: true, positions: [] },
    games,
  };
}
