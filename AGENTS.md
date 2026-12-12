# Rules for agents working in this repository

This project is run like a product team. Humans raise issues and decide what
ships. Agents (any model) solve issues and review each other's pull requests.
**Playing strength measured in Elo is the test** for anything that changes how
the engine plays.

## Workflow

1. One issue, one branch, one pull request. Branch name: `issue-<N>-<short-slug>`.
2. Only touch the files the issue lists under "Files in scope". If you need a
   change elsewhere, say so in the PR instead of making it.
3. The PR description starts with `Closes #<N>` and fills in every section of
   the PR template, including which model did the work.
4. Never merge. Never push to `main`. A human merges after review.
5. Reviewers do not trust the author's numbers: re-run the tests and the Elo
   match yourself and post your own table. Review as a comment, not an approval.
6. When you mention a GitHub user or role in text, put it in backticks
   (`` `@name` ``) so nobody is notified by accident.
7. Never put machine-specific absolute paths, usernames, tokens or email
   addresses in code, commits, issues or PRs.

## Setup and commands

The project uses `uv` with Python 3.12. Do not add dependencies unless the issue
says you may.

```bash
uv sync
uv run pytest -q
```

## Architecture contract

- `chessbot/player.py` defines `Player`, the only interface between anything
  that plays chess and the arena that measures it. Read it before writing code.
  Do not change it without an issue that says so.
- `chessbot/engine/` is the engine: search plus evaluation. Evaluation is a
  pluggable function (centipawns, side-to-move perspective) so a trained network
  can replace the hand-written one.
- `chessbot/arena/` plays matches between `Player`s and computes Elo.
- Chess rules and move legality come from the `chess` library (python-chess).
  Do not write a move generator.

## Fair-play rules (reviewers check these)

- No external engine, opening book, endgame tablebase or network call inside
  the engine's move selection.
- Strength limits are search depth or node count, never wall-clock time, so
  results are reproducible on any machine.
- The engine is deterministic: same position and limits give the same move.
- Every move in a measured game passes the library's legality check; an illegal
  move is a loss and is reported.
- Both sides of a comparison get the same limits, the same openings, and both
  colours.
- Reference opponents are never weakened to make a number look better.

## Reporting Elo

- State the exact command, the number of games, and the 95% interval.
- A difference whose interval includes zero is "no measurable change", not a win.
- These are ratings relative to this repository's own ladder, not Lichess or
  FIDE ratings. Never present them as absolute.
