# Gap finder, first version

The gap finder reads a player's games and says what kind of mistakes cost them
points. This first version turns one game into a list of flagged moves, each
with exactly one gap label and the reason, built from facts checked on the
board. Rating-band norms and the report page come later (phase 2 of #179).

Code: `chessbot/gaps/analyse.py` (scoring and flagging),
`chessbot/gaps/classify.py` (labels), `scripts/gaps_report.py` (the command).

```bash
uv run python scripts/gaps_report.py --pgn games.pgn --player NAME
uv run python scripts/gaps_report.py --pgn games.pgn --player NAME --nodes 100000 --examples 5
uv run python scripts/gaps_report.py --pgn games.pgn --player NAME --engine python --nodes 4000
```

It prints, for each game the player played in, the number of flagged moves of
each type and the worst few (FEN, the move, the engine's move, the label and
why).

## Scoring a move

**Engine.** This repository's own engine through the analysers of the second
play interface (`chessbot/web2/analysis.py`): the compiled core with the shipped
network and the baseline options used by web2's game review (built with
`sh core/build.sh`; `--core PATH` points at a binary elsewhere), else the
Python engine with its hand-written evaluation. The limit is a fixed node count
per position, never time: 200,000 nodes for the core and 4,000 for the Python
engine by default (`--nodes`). The same game gives the same report on any
machine.

**Expected score.** The engine's score `cp` in centipawns, from the player's
side, becomes an expected score with the Elo logistic:

```
E(cp) = 1 / (1 + 10 ** (-cp / 400))
```

The constant 400 is the one the Elo system uses (and web2's evaluation bar):
+400 centipawns is an expected score of 10/11, about 0.91; +100 is about 0.64.
A forced mate counts as 1 (0 if it is against the player); a finished game
counts as its result.

**Drop.** For each of the player's moves the engine scores the position before
the move and the position after it. The drop is `E(before) - E(after)`, never
below 0.

| Flag | Drop |
|---|---|
| mistake | at least 0.15 |
| blunder | at least 0.30 |

A move that is the engine's own choice is never flagged.

**Endgame guard.** The evaluation is known to be weak in some endgames: it
scores certain drawn positions (king and rook's pawn, wrong-coloured bishop,
many king and pawn endings) as clearly winning. When the position before *or*
after the move has only kings and pawns, plus at most one knight or bishop per
side, the thresholds are raised to **0.30** (mistake) and **0.45** (blunder).

**Lines.** For flagged moves only, the engine's preferred line from the
position before the move (`best_line`) and its line against the move played
(`reply_line`) are spelt out to four plies, asking the same engine at a tenth of
the budget for each further move, as web2's review does.

**Clock.** If the PGN has `%clk` comments, the time left after each move is
read from them, and the starting time from the `TimeControl` header (`600+5`
starts at 600 seconds; daily games have none).

## Gap types

Each flagged move gets exactly one label: the first in this order whose facts
hold. The other types whose facts also held are listed as "also" in the report,
so nothing is lost by the order. Board facts come from `chessbot/web2/explain.py`
(exchange evaluation, motifs, the engine's lines played out on the board) under
its rule: **say only what has been checked**. If no rule's facts are verified,
the label is `other`, never a guess.

| Order | Type | Defined as |
|---|---|---|
| 1 | `time_trouble` | Less than 10% of the starting time left on the player's clock after the move (from `%clk` and `TimeControl`). |
| 2 | `hung_piece` | **Left a piece en prise:** the engine's first reply captures a piece (not a pawn) of the player at once, the capture wins at least 2 pawns of material by static exchange on that square, the engine's line keeps that loss, and the engine's score after the move shows at least half of it. **Or missed a free capture:** the engine's best move is a capture that wins at least 2 pawns by static exchange, and its line and score confirm the gain. |
| 3 | `missed_tactic` | The engine's best move **mates in one**; or its line **mates in two** (checked: the line ends in checkmate on the board within two of the player's moves); or the best move makes a **fork, pin, skewer or discovered attack** (found on the board) and the engine's line wins material that its score confirms. Also: the move played **allowed** the opponent such a tactic, and the punishing line takes one of the pieces it names and wins material that the score confirms. |
| 4 | `king_safety` | The engine's punishing line **ends in checkmate** on the board; or the move **weakened the king** (moved one of the king's shelter pawns, i.e. a pawn on the king's file or a file next to it, one or two ranks in front of the king; or the king stepped out other than by castling) and the punishing line then **checks the king or captures next to it**. |
| 5 | `threw_away_win` | Expected score at least **0.85** before the move, and either below **0.70** after it, or the player did not win the game (draw or loss). |
| 6 | `opening_trouble` | The move was made within the **first 12 full moves** (move numbers 1 to 12 of the game score), for either colour. Habits web2's review checks (early queen, knight on the rim, the same piece twice, giving up castling) are named in the reason when they apply. |
| 7 | `other` | None of the above was verified. |

### Why this order

* **Time trouble first:** with seconds on the clock, the cause of the mistake is
  the clock, and the remedy (time management) differs from the others.
* **Concrete causes next** (hung piece, missed tactic, king safety), most
  specific first: a hung piece is checked with a single exchange; a tactic needs
  a line; a king attack needs a weakening and a line.
* **Threw away a win** after them: a winning position lost *because of* a hung
  piece is filed as a hung piece (with `threw_away_win` in "also"); this label
  names the winning positions spoiled without a concrete tactical cause, which
  is the conversion skill.
* **Opening trouble** last among the named types: a hung piece on move 8 is a
  hung piece. What remains are early moves that gave away a lot without a
  concrete tactic, which is what opening preparation fixes.

## Precision and known limits

* The labels are only as good as the engine at the chosen node budget. With
  the Python engine at a few thousand nodes, the engine's own lines are short
  and sometimes poor, so fewer facts verify and more moves end up as `other`
  (or are not flagged at all).
* In a position that is already lost (or won), expected score barely moves, so
  further mistakes are rarely flagged. A player who slides from slightly worse
  to lost through several small errors may have no flagged move at all
  (the Opera game in `tests/gaps/fixtures/classify/sample_games.pgn` is such a
  case at 200,000 nodes: black's largest single drop is 0.13).
* `threw_away_win` trusts the engine's "winning" verdict. In the endgames the
  guard covers, that verdict can be wrong; the guard raises the bar to flag,
  but a flagged move there can still be a false `threw_away_win`.
* The engine's lines are four plies. Mates and material wins further away are
  not verified and so are not claimed.
* `time_trouble` uses the clock after the move as recorded by `%clk`; the time
  the player actually had when deciding was a little more (by the increment).
* The thresholds (0.15/0.30, 0.85/0.70, 10%, 12 moves, 2 pawns) are first
  choices, not tuned on labelled games. They are constants at the top of
  `analyse.py` and `classify.py`.

## Tests

`tests/gaps/test_classify.py`: hand-made positions for each type (at least
three each, plus `other` cases and the boundaries: 10% of the clock, move 12
against move 13, 0.85), with the engine's scores and lines fixed in the test so
they are fast and deterministic; the analyser with a scripted engine (drops,
thresholds, the endgame guard, `%clk`); one short game scored by the Python
engine at 300 nodes; and the report script run on a fixture PGN.
