// Sample games for the replay page (#213, story CB-20).
//
// SAMPLE DATA. The player names, ratings and dates are made up. The games are
// real: this repository's Python engine played them out, the "player" side
// handicapped with an occasional random move so that it makes the kinds of
// mistakes the gap finder looks for. Each moment is what
// chessbot/gaps/analyse.py (MoveRecord.public()) and chessbot/gaps/classify.py
// (Gap.public()) returned for that move, with the Python engine at 1,500 nodes
// per position, so the fields are exactly the gap analysis output.
//
// Shape of a game:
//   id, white/black {name, rating}, player ('white' or 'black', the side the
//   player had), date, result (null when the excerpt ends before the game did),
//   moves (UCI, from the initial position), moments [{record, gap}].
// record.ply is the number of plies played before the flagged move, so a game
// is stopped at that ply and the record's fen is the position then.

export const SAMPLE_GAMES = [
  {
    "id": "sample-1",
    "white": {
      "name": "sample_player",
      "rating": 1431
    },
    "black": {
      "name": "opp_ivanov",
      "rating": 1470
    },
    "player": "white",
    "date": "3 December 2026",
    "result": null,
    "moves": [
      "e2e4",
      "e7e5",
      "g1f3",
      "b8c6",
      "f1c4",
      "g8f6",
      "b1c3",
      "f8b4",
      "d2d3",
      "d7d5",
      "c4b5",
      "c8g4",
      "c1d2",
      "e8g8",
      "e1g1",
      "c6d4",
      "b5a4",
      "b4c3",
      "d2c3",
      "d5e4",
      "d3e4",
      "d4f3",
      "g2f3",
      "d8d1",
      "f1d1",
      "g4f3",
      "d1e1",
      "f6e4",
      "c3e5",
      "c7c5",
      "a4d7",
      "c5c4",
      "d7f5",
      "e4c5",
      "h2h4",
      "g7g6",
      "e1e3",
      "g6f5",
      "e3f3",
      "f7f6",
      "e5d6",
      "f8c8",
      "f3f5",
      "c5e4",
      "d6f4",
      "c8c5",
      "f5c5",
      "e4c5",
      "b2b4",
      "c5e6",
      "f4d6",
      "e6d4",
      "a1c1",
      "d4e2",
      "g1h2",
      "e2c1",
      "a2a4",
      "c1e2",
      "h4h5",
      "g8f7",
      "h5h6"
    ],
    "moments": [
      {
        "record": {
          "ply": 34,
          "move_number": 18,
          "color": "white",
          "fen": "r4rk1/pp3ppp/8/2n1BB2/2p5/5b2/PPP2P1P/R3R1K1 w - - 2 18",
          "move": "h2h4",
          "san": "h4",
          "best": "e5d6",
          "best_line": [
            "e5d6",
            "g7g6",
            "d6f8",
            "a8f8"
          ],
          "reply_line": [
            "g7g6",
            "f5h3",
            "f8e8",
            "h3g2"
          ],
          "expected_before": 0.609,
          "expected_after": 0.372,
          "drop": 0.2371,
          "severity": "mistake",
          "endgame_guard": false,
          "clock": null,
          "initial_clock": null,
          "result": "unknown"
        },
        "gap": {
          "label": "missed_tactic",
          "reason": "h4 missed a fork: 18. Bd6 g6 19. Bxf8 Rxf8 wins 2 pawns of material.",
          "also": [],
          "facts": [
            {
              "kind": "wins_material",
              "side": "better",
              "gain": 2
            },
            {
              "kind": "fork",
              "side": "better",
              "piece": "bishop",
              "square": "d6",
              "targets": [
                "c5",
                "f8"
              ],
              "check": false
            }
          ]
        }
      },
      {
        "record": {
          "ply": 52,
          "move_number": 27,
          "color": "white",
          "fen": "r5k1/pp5p/3B1p2/8/1Ppn3P/8/P1P2P2/R5K1 w - - 3 27",
          "move": "a1c1",
          "san": "Rc1",
          "best": "h4h5",
          "best_line": [
            "h4h5",
            "d4c2",
            "a1d1",
            "c4c3"
          ],
          "reply_line": [
            "d4e2",
            "g1h2",
            "e2c1",
            "a2a4"
          ],
          "expected_before": 0.4299,
          "expected_after": 0.0683,
          "drop": 0.3617,
          "severity": "blunder",
          "endgame_guard": false,
          "clock": null,
          "initial_clock": null,
          "result": "unknown"
        },
        "gap": {
          "label": "missed_tactic",
          "reason": "Rc1 allowed a fork: ...Ne2+ (27... Ne2+ 28. Kh2 Nxc1 29. a4) wins 4 pawns of material.",
          "also": [],
          "facts": [
            {
              "kind": "loses_material",
              "side": "played",
              "square": "c1",
              "piece": "rook",
              "loss": 4,
              "by": "...Nxc1",
              "how": null
            },
            {
              "kind": "fork",
              "side": "played",
              "piece": "knight",
              "square": "e2",
              "targets": [
                "c1",
                "g1"
              ],
              "check": true,
              "by": "...Ne2+"
            }
          ]
        }
      }
    ]
  },
  {
    "id": "sample-2",
    "white": {
      "name": "sample_player",
      "rating": 1458
    },
    "black": {
      "name": "opp_lindgren",
      "rating": 1502
    },
    "player": "white",
    "date": "28 November 2026",
    "result": null,
    "moves": [
      "e2e4",
      "e7e5",
      "g1f3",
      "b8c6",
      "f1c4",
      "g8f6",
      "b1c3",
      "f8b4",
      "d2d3",
      "d7d5",
      "c4b5",
      "c8g4",
      "c1d2",
      "e8g8",
      "e1g1",
      "c6d4",
      "a2a4",
      "b4c3",
      "d2c3",
      "d5e4",
      "d3e4",
      "d4f3",
      "g2f3",
      "d8d1",
      "f1d1",
      "g4f3",
      "d1e1",
      "f6e4",
      "b5e8",
      "f8e8",
      "a4a5",
      "e4c3",
      "b2c3",
      "e5e4",
      "c3c4",
      "c7c5",
      "h2h4"
    ],
    "moments": [
      {
        "record": {
          "ply": 28,
          "move_number": 15,
          "color": "white",
          "fen": "r4rk1/ppp2ppp/8/1B2p3/P3n3/2B2b2/1PP2P1P/R3R1K1 w - - 0 15",
          "move": "b5e8",
          "san": "Be8",
          "best": "c3e5",
          "best_line": [
            "c3e5",
            "a7a6",
            "b5c4",
            "c7c5"
          ],
          "reply_line": [
            "f8e8",
            "a4a5",
            "e4c3",
            "b2c3"
          ],
          "expected_before": 0.3951,
          "expected_after": 0.0499,
          "drop": 0.3452,
          "severity": "blunder",
          "endgame_guard": false,
          "clock": null,
          "initial_clock": null,
          "result": "unknown"
        },
        "gap": {
          "label": "hung_piece",
          "reason": "Be8 left the bishop on e8 en prise: ...Rfxe8 wins 3 pawns of material by exchange.",
          "also": [],
          "facts": [
            {
              "kind": "loses_material",
              "side": "played",
              "square": "e8",
              "piece": "bishop",
              "loss": 3,
              "by": "...Rfxe8",
              "how": "moved_piece"
            },
            {
              "kind": "wins_material",
              "side": "better",
              "gain": 1,
              "takes": "e5",
              "taken": "pawn"
            }
          ]
        }
      }
    ]
  },
  {
    "id": "sample-3",
    "white": {
      "name": "sample_player",
      "rating": 1462
    },
    "black": {
      "name": "opp_okafor",
      "rating": 1415
    },
    "player": "white",
    "date": "21 November 2026",
    "result": null,
    "moves": [
      "e2e4",
      "e7e5",
      "g1f3",
      "b8c6",
      "f1c4",
      "g8f6",
      "b1c3",
      "f8b4",
      "d2d3",
      "d7d5",
      "c4b5",
      "c8g4",
      "c1d2",
      "e8g8",
      "e1g1",
      "c6d4",
      "a2a4",
      "b4c3",
      "d2c3",
      "d5e4",
      "d3e4",
      "d4f3",
      "g1h1",
      "d8d1",
      "f1d1",
      "f6e4",
      "g2f3",
      "g4f3",
      "h1g1",
      "f3d1",
      "a1d1"
    ],
    "moments": [
      {
        "record": {
          "ply": 22,
          "move_number": 12,
          "color": "white",
          "fen": "r2q1rk1/ppp2ppp/5n2/1B2p3/P3P1b1/2B2n2/1PP2PPP/R2Q1RK1 w - - 0 12",
          "move": "g1h1",
          "san": "Kh1",
          "best": "g2f3",
          "best_line": [
            "g2f3",
            "d8d1",
            "f1d1",
            "g4f3"
          ],
          "reply_line": [
            "d8d1",
            "f1d1",
            "f6e4",
            "g2f3"
          ],
          "expected_before": 0.4131,
          "expected_after": 0.1073,
          "drop": 0.3058,
          "severity": "blunder",
          "endgame_guard": false,
          "clock": null,
          "initial_clock": null,
          "result": "unknown"
        },
        "gap": {
          "label": "hung_piece",
          "reason": "Kh1 missed a free capture: gxf3 takes the knight on f3 and wins 3 pawns of material by exchange.",
          "also": [
            "opening_trouble"
          ],
          "facts": [
            {
              "kind": "wins_material",
              "side": "better",
              "gain": 2,
              "takes": "f3",
              "taken": "knight"
            }
          ]
        }
      }
    ]
  },
  {
    "id": "sample-4",
    "white": {
      "name": "sample_player",
      "rating": 1470
    },
    "black": {
      "name": "opp_haddad",
      "rating": 1487
    },
    "player": "white",
    "date": "9 November 2026",
    "result": null,
    "moves": [
      "d2d4",
      "d7d5",
      "c2c4",
      "e7e6",
      "b1c3",
      "g8f6",
      "e2e3",
      "b8c6",
      "g1f3",
      "f8d6",
      "f1d3"
    ],
    "moments": [
      {
        "record": {
          "ply": 2,
          "move_number": 2,
          "color": "white",
          "fen": "rnbqkbnr/ppp1pppp/8/3p4/3P4/8/PPP1PPPP/RNBQKBNR w KQkq - 0 2",
          "move": "c2c4",
          "san": "c4",
          "best": "g1f3",
          "best_line": [
            "g1f3",
            "g8f6",
            "b1c3",
            "b8c6"
          ],
          "reply_line": [
            "d5c4",
            "g1f3",
            "g8f6",
            "d1a4"
          ],
          "expected_before": 0.5715,
          "expected_after": 0.3841,
          "drop": 0.1873,
          "severity": "mistake",
          "endgame_guard": false,
          "clock": null,
          "initial_clock": null,
          "result": "loss"
        },
        "gap": {
          "label": "opening_trouble",
          "reason": "c4 on move 2 cost 0.19 of the expected score.",
          "also": [],
          "facts": [
            {
              "kind": "loses_material",
              "side": "played",
              "square": "c4",
              "piece": "pawn",
              "loss": 1,
              "by": "...dxc4",
              "how": "moved_piece"
            },
            {
              "kind": "develops",
              "side": "better",
              "piece": "knight",
              "to": "f3"
            }
          ]
        }
      }
    ]
  }
];
