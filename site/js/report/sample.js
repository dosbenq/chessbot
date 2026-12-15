// Sample data for the gap report (#201 stage 1, story CB-9).
//
// SAMPLE DATA. The player, the counts, the dates and the band norms are made
// up to design the page against; the page says so in one line. The real
// numbers come from the import and analysis (and the norms from the Lichess
// database, story CB-7) later.
//
// The positions are not made up. Each one is a real, legal position from a
// game played out by this repository's engine (a deliberately weak side
// against a stronger one), and each record and label below is what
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
//   gaps       per gap type: measured (games the type could be measured on;
//              for threw_away_win, games in which the player was winning) and
//              games (how many of those it showed up in)
//   norms      per band, per gap type: games in 100 (of measured games) in
//              which players of that band show the gap
//   positions  [{game: {index}, previous: UCI of the move before, record, gap}]

export const SAMPLE = {
  sample: true,
  sampleNote: 'Sample report: the player, counts and band figures are made up to show the design. The positions and their checked reasons are real output of the gap classifier.',

  player: { username: 'sample_player', site: 'chesscom', rating: 1462, band: 1450, nextBand: 1600 },
  games: { analysed: 100, from: '14 September', to: '12 December 2026' },
  engine: { nodes: 200000, threshold: 0.15 },

  gaps: {
    hung_piece: { measured: 100, games: 41 },
    missed_tactic: { measured: 100, games: 35 },
    king_safety: { measured: 100, games: 12 },
    threw_away_win: { measured: 21, games: 9 },
    opening_trouble: { measured: 100, games: 18 },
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
        "index": 70
      },
      "previous": "h8e5",
      "record": {
        "ply": 42,
        "move_number": 22,
        "color": "white",
        "fen": "2r1k1r1/1p1qpp2/p1bp3N/P1p1b1p1/4PnP1/2NPB2P/1PP4K/R3QR2 w - - 1 22",
        "move": "e1f2",
        "san": "Qf2",
        "best": "f1f3",
        "best_line": [
          "f1f3",
          "f4d3",
          "h2h1",
          "d3e1"
        ],
        "reply_line": [
          "f4d3",
          "h2g2",
          "d3f2",
          "c3d5"
        ],
        "expected_before": 0.2789,
        "expected_after": 0.1004,
        "drop": 0.1786,
        "severity": "mistake",
        "endgame_guard": false,
        "clock": null,
        "initial_clock": null,
        "result": "draw"
      },
      "gap": {
        "label": "missed_tactic",
        "reason": "Qf2 allowed a discovered: ...Nxd3+ (22... Nxd3+ 23. Kg2 Nxf2 24. Nd5) wins 3 pawns of material.",
        "also": [],
        "facts": [
          {
            "kind": "loses_material",
            "side": "played",
            "square": "d3",
            "piece": "pawn",
            "loss": 3,
            "by": "...Nxd3+",
            "how": "ignored_threat"
          },
          {
            "kind": "discovered",
            "side": "played",
            "piece": "bishop",
            "square": "e5",
            "target": "h2",
            "check": true,
            "moved": "d3",
            "by": "...Nxd3+"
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
        "index": 29
      },
      "previous": "g8h8",
      "record": {
        "ply": 40,
        "move_number": 21,
        "color": "white",
        "fen": "r3qr1k/p3Nppp/3B4/1pnB4/4b3/2b5/P4PPP/R2QR1K1 w - - 2 21",
        "move": "a1c1",
        "san": "Rc1",
        "best": "e1e3",
        "best_line": [
          "e1e3",
          "a8d8",
          "d6c5",
          "e4d5"
        ],
        "reply_line": [
          "c3e1",
          "c1c5",
          "e4d5",
          "d1e1"
        ],
        "expected_before": 0.8584,
        "expected_after": 0.6998,
        "drop": 0.1586,
        "severity": "mistake",
        "endgame_guard": false,
        "clock": null,
        "initial_clock": null,
        "result": "draw"
      },
      "gap": {
        "label": "threw_away_win",
        "reason": "Rc1 took the expected score from 0.86 (winning) to 0.70.",
        "also": [],
        "facts": [
          {
            "kind": "wins_material",
            "side": "better",
            "gain": 3
          },
          {
            "kind": "saves_piece",
            "side": "better",
            "square": "e1",
            "piece": "rook",
            "to": "e3"
          }
        ]
      }
    }
  ],
};
