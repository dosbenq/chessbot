// Sample data for the gap report (#201 stage 1, story CB-9).
//
// SAMPLE DATA. The player, the counts, the dates and the band norms are made
// up to design the page against; the page says so in one line. The real
// numbers come from the import and analysis (and the norms from the Lichess
// database, story CB-7) later.
//
// The positions are not made up. Each one is a real, legal position from a
// game played out by this repository's engine, one side handicapped (a very
// small node budget on some or all of its moves) so that it makes the kind of
// mistakes the report is about. Each record and label below is what
// chessbot/gaps/analyse.py and chessbot/gaps/classify.py (#181) returned for
// it, with the compiled core at 60,000 nodes per position: the ``record`` is
// MoveRecord.public() (the evaluation objects left out) and the ``gap`` is
// Gap.public(). Before they were copied here they were checked with
// python-chess: the position follows from the game's moves, the move played
// and the engine's move are legal and different, and both engine lines are
// legal from their positions.
//
// Shape:
//   player     username, site, rating, band (now) and nextBand
//   games      analysed: how many games were read; from, to: their dates
//   engine     nodes per position and the flagging threshold (expected score)
//   gaps       per group of names.js: measured (games the type could be measured on;
//              for threw_away_win, games in which the player was winning) and
//              games (how many of those it showed up in)
//   norms      per band, per gap type: games in 100 (of measured games) in
//              which players of that band show the gap
//   positions  [{game: {index}, previous: UCI of the move before, record, gap}]
//              (``gap`` is what the classifier said; the pages work out the cause
//              themselves, causes.js, as they do for a player's own report)

export const SAMPLE = {
  sample: true,
  sampleNote: 'Sample report: the player, counts and band figures are made up to show the design. The positions and their checked reasons are real output of the gap classifier.',

  player: { username: 'sample_player', site: 'chesscom', rating: 1462, band: 1450, nextBand: 1600 },
  games: { analysed: 100, from: '14 September', to: '12 December 2026' },
  engine: { nodes: 60000, threshold: 0.15 },

  gaps: {
    hung_piece: { measured: 100, games: 41 },
    missed_tactic: { measured: 100, games: 26 },
    bad_trade: { measured: 100, games: 22 },
    missed_defence: { measured: 100, games: 14 },
    king_safety: { measured: 100, games: 12 },
    threw_away_win: { measured: 21, games: 5 },
    pawn_play: { measured: 100, games: 11 },
    piece_activity: { measured: 100, games: 6 },
    time_trouble: { measured: 100, games: 9 },
  },

  norms: {
    1450: { hung_piece: 33, missed_tactic: 28, king_safety: 13, threw_away_win: 36, opening_trouble: 21, time_trouble: 11 },
    1600: { hung_piece: 24, missed_tactic: 20, king_safety: 11, threw_away_win: 29, opening_trouble: 19, time_trouble: 10 },
  },

  positions: [
    {
      "game": {
        "index": 83
      },
      "previous": "b7d5",
      "record": {
        "ply": 32,
        "move_number": 17,
        "color": "white",
        "fen": "2r2rk1/p2p2pp/4p3/qP1b1p2/n1P1n2P/5RP1/P1Q1PPB1/1RB2KN1 w - - 1 17",
        "move": "f3f5",
        "san": "Rxf5",
        "best": "f3a3",
        "best_line": [
          "f3a3",
          "c8c4",
          "g2e4",
          "f5e4"
        ],
        "reply_line": [
          "e6f5",
          "g1f3",
          "d5c4",
          "f1g1"
        ],
        "expected_before": 0.2403,
        "expected_after": 0.0637,
        "drop": 0.1766,
        "severity": "mistake",
        "endgame_guard": false,
        "clock": null,
        "initial_clock": null,
        "result": "loss"
      },
      "gap": {
        "label": "hung_piece",
        "reason": "Rxf5 left the rook on f5 en prise: ...exf5 wins 4 pawns of material by exchange.",
        "also": [],
        "facts": [
          {
            "kind": "loses_material",
            "side": "played",
            "square": "f5",
            "piece": "rook",
            "loss": 4,
            "by": "...exf5",
            "took": "pawn",
            "how": "moved_piece"
          },
          {
            "kind": "pin",
            "side": "better",
            "piece": "rook",
            "square": "a3",
            "pinned": "a4",
            "behind": "a5",
            "absolute": false
          }
        ]
      }
    },
    {
      "game": {
        "index": 61
      },
      "previous": "g8h8",
      "record": {
        "ply": 38,
        "move_number": 20,
        "color": "white",
        "fen": "r6k/pp2p2p/3pB1p1/q1pPP3/2P1n2P/2P5/P2B1r2/R2QK2R w KQ - 3 20",
        "move": "d1g4",
        "san": "Qg4",
        "best": "h4h5",
        "best_line": [
          "h4h5",
          "a5a3",
          "h5g6",
          "f2f7"
        ],
        "reply_line": [
          "f2d2",
          "e1g1",
          "a5c3",
          "a1d1"
        ],
        "expected_before": 0.2847,
        "expected_after": 0.113,
        "drop": 0.1718,
        "severity": "mistake",
        "endgame_guard": false,
        "clock": null,
        "initial_clock": null,
        "result": "loss"
      },
      "gap": {
        "label": "hung_piece",
        "reason": "Qg4 left the bishop on d2 en prise: ...Rxd2 wins 4 pawns of material by exchange.",
        "also": [],
        "facts": [
          {
            "kind": "loses_material",
            "side": "played",
            "square": "d2",
            "piece": "bishop",
            "loss": 4,
            "by": "...Rxd2",
            "how": "ignored_threat"
          }
        ]
      }
    },
    {
      "game": {
        "index": 12
      },
      "previous": "d7d5",
      "record": {
        "ply": 10,
        "move_number": 6,
        "color": "white",
        "fen": "r1bqkb1r/ppp2ppp/2n5/3pp3/2B1N3/5N2/PPPP1PPP/R1BQK2R w KQkq - 0 6",
        "move": "d2d3",
        "san": "d3",
        "best": "c4d3",
        "best_line": [
          "c4d3",
          "d5e4",
          "d3e4",
          "d8d6"
        ],
        "reply_line": [
          "d5c4",
          "e1g1",
          "c4d3",
          "f1e1"
        ],
        "expected_before": 0.4942,
        "expected_after": 0.2743,
        "drop": 0.2199,
        "severity": "mistake",
        "endgame_guard": false,
        "clock": null,
        "initial_clock": null,
        "result": "loss"
      },
      "gap": {
        "label": "hung_piece",
        "reason": "d3 left the bishop on c4 en prise: ...dxc4 wins 2 pawns of material by exchange.",
        "also": [
          "opening_trouble"
        ],
        "facts": [
          {
            "kind": "loses_material",
            "side": "played",
            "square": "c4",
            "piece": "bishop",
            "loss": 2,
            "by": "...dxc4",
            "how": "ignored_threat"
          },
          {
            "kind": "saves_piece",
            "side": "better",
            "square": "c4",
            "piece": "bishop",
            "to": "d3"
          }
        ]
      }
    },
    {
      "game": {
        "index": 94
      },
      "previous": "h4h5",
      "record": {
        "ply": 56,
        "move_number": 29,
        "color": "white",
        "fen": "2q2rk1/1b2pp1p/6p1/1Pp4r/8/4NPn1/R1PP2P1/Q3NRK1 w - - 0 29",
        "move": "a1c3",
        "san": "Qc3",
        "best": "g1f2",
        "best_line": [
          "g1f2",
          "c8b8",
          "a1c3",
          "b8f4"
        ],
        "reply_line": [
          "g3e2",
          "g1f2",
          "e2c3",
          "d2c3"
        ],
        "expected_before": 0.2102,
        "expected_after": 0.024,
        "drop": 0.1862,
        "severity": "mistake",
        "endgame_guard": false,
        "clock": null,
        "initial_clock": null,
        "result": "loss"
      },
      "gap": {
        "label": "missed_tactic",
        "reason": "Qc3 allowed a fork: ...Ne2+ (29... Ne2+ 30. Kf2 Nxc3 31. dxc3) wins 6 pawns of material.",
        "also": [],
        "facts": [
          {
            "kind": "loses_material",
            "side": "played",
            "square": "c3",
            "piece": "queen",
            "loss": 6,
            "by": "...Nxc3",
            "how": null
          },
          {
            "kind": "fork",
            "side": "played",
            "piece": "knight",
            "square": "e2",
            "targets": [
              "g1",
              "c3"
            ],
            "check": true,
            "by": "...Ne2+"
          }
        ]
      }
    },
    {
      "game": {
        "index": 47
      },
      "previous": "b6e6",
      "record": {
        "ply": 36,
        "move_number": 19,
        "color": "white",
        "fen": "r1b1n1k1/pp2p1b1/4q1p1/nNppN3/P2PP3/6R1/1PP3PP/2BQ2K1 w - - 3 19",
        "move": "e5g6",
        "san": "Nxg6",
        "best": "g3g6",
        "best_line": [
          "g3g6",
          "d5e4",
          "g6e6",
          "c8e6"
        ],
        "reply_line": [
          "e6e4",
          "g6e5",
          "c8f5",
          "c1h6"
        ],
        "expected_before": 0.9447,
        "expected_after": 0.728,
        "drop": 0.2167,
        "severity": "mistake",
        "endgame_guard": false,
        "clock": null,
        "initial_clock": null,
        "result": "win"
      },
      "gap": {
        "label": "missed_tactic",
        "reason": "Nxg6 missed a pin: 19. Rxg6 dxe4 20. Rxe6 Bxe6 wins 4 pawns of material.",
        "also": [],
        "facts": [
          {
            "kind": "wins_material",
            "side": "better",
            "gain": 4,
            "takes": "g6",
            "taken": "pawn"
          },
          {
            "kind": "pin",
            "side": "better",
            "piece": "rook",
            "square": "g6",
            "pinned": "g7",
            "behind": "g8",
            "absolute": true
          }
        ]
      }
    },
    {
      "game": {
        "index": 70
      },
      "previous": "e8c8",
      "record": {
        "ply": 32,
        "move_number": 17,
        "color": "white",
        "fen": "2kr3r/pb1n1p2/2p1p2p/1p2P3/1bp1PP2/2N1B3/PP2B2P/2RK3R w - - 1 17",
        "move": "e2h5",
        "san": "Bh5",
        "best": "d1c2",
        "best_line": [
          "d1c2",
          "h8g8",
          "c2b1",
          "b4c3"
        ],
        "reply_line": [
          "d7f6",
          "d1e1",
          "f6h5",
          "h1g1"
        ],
        "expected_before": 0.2641,
        "expected_after": 0.0553,
        "drop": 0.2088,
        "severity": "mistake",
        "endgame_guard": false,
        "clock": null,
        "initial_clock": null,
        "result": "loss"
      },
      "gap": {
        "label": "missed_tactic",
        "reason": "Bh5 allowed a discovered: ...Nf6+ (17... Nf6+ 18. Ke1 Nxh5 19. Rg1) wins 3 pawns of material.",
        "also": [],
        "facts": [
          {
            "kind": "loses_material",
            "side": "played",
            "square": "h5",
            "piece": "bishop",
            "loss": 3,
            "by": "...Nxh5",
            "how": null
          },
          {
            "kind": "discovered",
            "side": "played",
            "piece": "rook",
            "square": "d8",
            "target": "d1",
            "check": true,
            "moved": "f6",
            "by": "...Nf6+"
          }
        ]
      }
    },
    {
      "game": {
        "index": 88
      },
      "previous": "e8f7",
      "record": {
        "ply": 40,
        "move_number": 21,
        "color": "white",
        "fen": "r7/1p2bk2/2nppN2/p3p3/P1P1P3/1N6/1P3Ppr/R2Q1RK1 w - - 1 21",
        "move": "d1g4",
        "san": "Qg4",
        "best": "g1h2",
        "best_line": [
          "g1h2",
          "g2f1n",
          "h2g2",
          "a8h8"
        ],
        "reply_line": [
          "a8h8",
          "g4g3",
          "c6d4",
          "b3d4"
        ],
        "expected_before": 0.9681,
        "expected_after": 0.6937,
        "drop": 0.2744,
        "severity": "mistake",
        "endgame_guard": false,
        "clock": null,
        "initial_clock": null,
        "result": "draw"
      },
      "gap": {
        "label": "threw_away_win",
        "reason": "Qg4 took the expected score from 0.97 (winning) to 0.69.",
        "also": [],
        "facts": []
      }
    },
    {
      "game": {
        "index": 37
      },
      "previous": "g2g4",
      "record": {
        "ply": 33,
        "move_number": 17,
        "color": "black",
        "fen": "2br4/1pp1bkp1/2p2n1p/r4P2/p2N2P1/2N1BP2/PPpK3P/2R3R1 b - - 0 17",
        "move": "e7b4",
        "san": "Bb4",
        "best": "c6c5",
        "best_line": [
          "c6c5",
          "d2d3",
          "c5d4",
          "e3d4"
        ],
        "reply_line": [
          "d2c2",
          "f6d5",
          "e3d2",
          "b4d6"
        ],
        "expected_before": 0.9638,
        "expected_after": 0.5966,
        "drop": 0.3671,
        "severity": "blunder",
        "endgame_guard": false,
        "clock": null,
        "initial_clock": null,
        "result": "win"
      },
      "gap": {
        "label": "threw_away_win",
        "reason": "Bb4 took the expected score from 0.96 (winning) to 0.60.",
        "also": [],
        "facts": [
          {
            "kind": "wins_material",
            "side": "better",
            "gain": 2
          }
        ]
      }
    },
    {
      "game": {
        "index": 29
      },
      "previous": "c4d6",
      "record": {
        "ply": 40,
        "move_number": 21,
        "color": "white",
        "fen": "r5k1/pb1q2bp/1p1np1p1/5NB1/P7/2P5/1P2QPP1/2R1K2R w K - 0 21",
        "move": "f5d6",
        "san": "Nxd6",
        "best": "f5e7",
        "best_line": [
          "f5e7",
          "g8f7",
          "h1h7",
          "b7e4"
        ],
        "reply_line": [
          "d7d6",
          "c1d1",
          "d6c6",
          "f2f3"
        ],
        "expected_before": 0.9609,
        "expected_after": 0.8083,
        "drop": 0.1525,
        "severity": "mistake",
        "endgame_guard": false,
        "clock": null,
        "initial_clock": null,
        "result": "draw"
      },
      "gap": {
        "label": "threw_away_win",
        "reason": "Nxd6 took the expected score from 0.96 (winning) to 0.81, and the game was a draw.",
        "also": [],
        "facts": [
          {
            "kind": "wins_material",
            "side": "better",
            "gain": 1
          },
          {
            "kind": "saves_piece",
            "side": "better",
            "square": "f5",
            "piece": "knight",
            "to": "e7"
          }
        ]
      }
    }
  ],
};
