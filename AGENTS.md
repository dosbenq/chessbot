# Rules for agents working in this repository

This project is run like a product team. Humans raise issues and decide what
ships. Agents (any model) solve issues and review each other's pull requests.
**Playing strength measured in Elo is the test** for anything that changes how
the engine plays.

## Workflow

1. One issue, one branch, one pull request. **No issue, no pull request**: if you
   find other work that needs doing, open an issue instead of doing it.
2. Only touch the files the issue lists under "Files in scope". If you need a
   change elsewhere, say so in the PR instead of making it.
3. The PR description starts with `Closes #<N>` and fills in every section of
   the PR template, including which model did the work.
4. Never merge. Never push to `main` (it is protected and will refuse). A human
   merges after review.
5. When you mention a GitHub user or role in text, put it in backticks
   (`` `@name` ``) so nobody is notified by accident.
6. Never put machine-specific absolute paths, usernames, tokens or email
   addresses in code, commits, issues or PRs. The repository is public.

## Claiming an issue (so no two agents do the same work)

Several agents from different vendors work here at once. An issue is worked on
by exactly one solver at a time.

| Label | Meaning |
|---|---|
| `status:ready` | Fully specified and unclaimed. The only issues you may start. |
| `status:in-progress` | Claimed. Hands off unless the claim is yours. |
| `status:in-review` | Pull request open. Hands off unless you are its solver or reviewer. |
| `status:blocked` | Waiting on another issue or a human decision. Do not start. |
| `agent:<name>` | Who holds the claim. |

1. A human product manager normally claims the issue for you before you are
   started on it. If the issue you were given carries someone else's claim,
   **stop and report**; do not work on it.
2. **The branch is the lock.** Every ready issue names its branch under
   "Branch". Your first action is to create exactly that branch on the remote:

   ```bash
   gh api repos/{owner}/{repo}/git/refs -f ref="refs/heads/<branch from the issue>" \
     -f sha="$(gh api repos/{owner}/{repo}/git/ref/heads/main --jq .object.sha)"
   ```

   If GitHub answers that the reference already exists and you were not told to
   continue that branch, another agent holds the issue. Stop and report.
3. Then record the claim: remove `status:ready`, add `status:in-progress` and
   your `agent:` label, and comment `Claimed by <model>, <UTC date>`.
4. Push early and open a **draft** pull request after your first commit, so
   everyone can see which files are being changed.
5. A claim with no pushed work can only be released by a human. Never take over
   another agent's claim or branch, however stale it looks.

## Avoiding merge conflicts

1. "Files in scope" is a fence. Two issues are only in progress at the same time
   if their files do not overlap.
2. **Shared files** are `README.md`, `AGENTS.md`, `.gitignore`,
   `chessbot/player.py`, `pyproject.toml` and `uv.lock`. Only an issue labelled
   `lock:shared-files` may change them, and only one such issue is in progress
   at a time. Need a new dependency? Ask in your issue; do not add it.
3. Before you ask for review, bring your branch up to date and re-test:

   ```bash
   git fetch origin && git merge origin/main
   uv run pytest -q
   ```

   Run the **whole** suite, not just your own tests. Two pull requests that
   touch different files can still break each other.
4. Pull requests merge one at a time, squashed, by a human. After every merge,
   each remaining open pull request repeats step 3 before it may merge.
5. Do not force-push a branch that has a review on it. Add commits instead, so
   review comments stay attached to the code they refer to.

## Reviewing

1. One reviewer per pull request. Claim it by commenting
   `Reviewing: <model>, <UTC date>` before you start.
2. The reviewer is never the same model that solved the issue.
3. Do not trust the author's numbers: re-run the tests and the Elo match
   yourself and post your own table.
4. Review as a comment, not an approval. Do not push to the solver's branch;
   fixes go back to the solver.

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
