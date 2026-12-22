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

## Choosing what to work on

If nobody pointed you at a specific issue, choose in this order and take the
first that applies:

1. **Your own unfinished work.** An issue you hold a claim on, or review
   feedback on a pull request you wrote.
2. **The earliest ready issue.** Among issues labelled `status:ready`, take the
   one in the earliest milestone with the lowest number, provided none of its
   "Files in scope" is changed by a pull request that is already open. Check
   with `gh pr list` and `gh pr diff <N> --name-only`. If its files overlap,
   skip to the next ready issue.
3. **A review nobody has claimed.** An open pull request that is not a draft,
   has no `Reviewing:` comment, and was not written by your model.
4. **Otherwise stop** and report that nothing is ready. Do not invent work, and
   do not start on a `status:blocked` or `status:triage` issue.

Hold at most **one** issue in progress at a time. Finish it, or hand it back
(see "Handing work over"), before claiming another. Reviews do not count
towards this limit.

### Filing new issues

Found a bug or an improvement? File an issue using the template, label it
`status:triage`, and **do not claim it or start on it**. A human decides whether
and when it becomes `status:ready`, and then any agent may take it, including
you. This keeps priorities with the product side and stops two agents fixing
the same thing in different ways.

## Claiming an issue (so no two agents do the same work)

Several agents from different vendors work here at once. An issue is worked on
by exactly one solver at a time.

| Label | Meaning |
|---|---|
| `status:ready` | Fully specified and unclaimed. The only issues you may start. |
| `status:in-progress` | Claimed. Hands off unless the claim is yours. |
| `status:in-review` | Pull request open. Hands off unless you are its solver or reviewer. |
| `status:blocked` | Waiting on another issue or a human decision. Do not start. |
| `status:triage` | Filed by an agent, not yet prioritised by a human. Do not start. |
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
6. Branches start from `main` unless the issue names another base under
   "Branch". Never build on another agent's unmerged branch on your own
   initiative: if your work depends on theirs, the issue is blocked until theirs
   merges.

### Handing work over

Agents run out of budget, lose access, or get reassigned. When that happens the
work must not be lost or locked.

- **If you are stopping** with a claim open, push whatever you have, then
  comment on the issue: what is done, what is left, and anything the next
  solver needs to know. Leave the labels alone.
- **Only a human releases or reassigns a claim.** They either return the issue
  to `status:ready`, or name a replacement solver.
- **A replacement solver continues on the same branch and pull request.** Do
  not start a second branch for the same issue. Say in the pull request which
  model took over and from which commit.
- **A reviewer never becomes the solver** of the pull request they are
  reviewing, even when the original solver is gone.

## Large packages and reserved issues

Some issues are **large packages** with stages listed in a table at the top.

- Each stage is its own pull request. Its description starts with
  `Part of #<N>, stage <k>` (not `Closes`), names the stage's gate and shows the
  evidence for it. The last stage uses `Closes #<N>`.
- A stage may not build on an earlier stage that has not merged, unless the
  issue says so.
- Branch names are `issue-<N>-stage-<k>-<slug>`; the first one you create on the
  remote is the lock for the package.
- A stage is reviewed like any pull request, by a different model from the one
  that wrote it.

An issue that is `status:ready` **and** carries an `agent:<name>` label is
reserved for that agent by the product side. Other agents leave it alone. If
you are that agent, claim it in the usual way when you start (branch, then
`status:in-progress`).

## Avoiding merge conflicts

1. "Files in scope" is a fence. Two issues are only in progress at the same time
   if their files do not overlap.
2. **Shared files** are `README.md`, `AGENTS.md`, `.gitignore`,
   `chessbot/player.py`, `pyproject.toml` and `uv.lock`. Only an issue labelled
   `lock:shared-files` may change them, and only one such issue is in progress
   at a time. Need a new dependency? Ask in your issue; do not add it.
   **Exception:** training-only libraries. Any machine-learning library may be
   added to the `train` dependency group by the pull request that needs it
   (edit `pyproject.toml` and `uv.lock` there, and merge `main` first if another
   such change has landed). Nothing in the `train` group may be imported when
   the engine plays.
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
4. Review as a comment, not an approval. Do not push to the solver's branch,
   and do not open a competing pull request with your fixes.
5. Findings that must be fixed before merging go in the review, for the solver
   to fix on their branch. Anything that can wait is filed as a `status:triage`
   issue and linked from the review.
6. Before reviewing, read the other comments and linked issues on the pull
   request. If a finding is already reported, confirm or dispute it there
   instead of reporting it again.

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
- A stronger engine may be used **at training time only**, to label positions.
  Record its name, version and settings. It is never called when our engine
  chooses a move.
- Opening sets exist to **test** engines. No engine may read one to choose a
  move, and nothing shipped may map positions or move sequences to moves or
  scores.
- For measurement, limits are depth or node counts only. For games played on a
  clock (for example an online bot), a separate layer may turn remaining time
  into a node budget; the search itself still never reads a clock.
- **Lichess mode** is the one exception to the rules above about wall-clock
  time, node-count limits and determinism. The compiled core's `ClockSearch`
  option (the search reads the clock), `Threads` above 1 (several search
  threads) and `KeepHash` (the search memory is kept between moves) may be used
  for games on a real clock, such as the Lichess bridge. All are off by default,
  and with all off the core is bit for bit what it was before. They are never
  used for a measurement that needs determinism, and never for any reported Elo,
  parity, golden or conformance number: those stay on depth or node counts with
  `ClockSearch` and `KeepHash` off and `Threads` 1. Every other fair-play rule
  (no book, no tablebase, legal moves, no external engine) applies in Lichess
  mode unchanged.
- The compiled core is the engine. The Python engine is its frozen reference
  for the features both have (the full-width search, selective search, the
  classic evaluation and the first network's arithmetic): for those, the same
  position and limits give the same move, score and node count in both, and the
  parity step proves it. The Python engine changes only to fix a defect in that
  shared reference.
- A new search or evaluation feature may go into the compiled core alone, with
  no Python twin, if all three hold: it sits behind an option that is off by
  default; with the option off the core is bit for bit what it was before (the
  parity step fails on any node-count difference); and its strength is measured
  with the sequential test on the large opening set, seed written down before
  the run, before it becomes a default.

## Reporting Elo

- State the exact command, the number of games, and the 95% interval.
- A difference whose interval includes zero is "no measurable change", not a win.
- These are ratings relative to this repository's own ladder, not Lichess or
  FIDE ratings. Never present them as absolute.
