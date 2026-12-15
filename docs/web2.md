# The second play interface

A richer page for playing the bot, next to the first interface (`scripts/serve.py`),
which is unchanged. Issue #155; the second round of owner feedback is issue #173.

## Running it

```sh
uv run python scripts/serve2.py                     # the bot ladder, levels 1 to 9
uv run python scripts/serve2.py --player builtin    # built-in opponents only, starts at once
```

Then open <http://127.0.0.1:8766/>. The server listens on 127.0.0.1 only. Port 8766
is the default, so it can run beside the first interface on 8765.

| Option | Meaning |
|---|---|
| `--player SPEC` | An opponent: `builtin` (the greedy and lookahead built-ins), `builtin:<greedy\|lookahead\|random>`, or any arena spec such as `engine:nodes=5000`. The random mover is offered only if named exactly. You can repeat it, and the first is the default. A spec that cannot be built stops the server; it is never replaced by another opponent. |
| `--think-delay S` | Every opponent takes at least S seconds a move. The default is 0: every opponent, the built-ins included, answers as soon as it has a move. (The first interface gives its built-ins 0.5 s; this one does not.) A delay is handy for trying pre-moves. |
| `--eval-nodes N` | Node budget per position for the evaluation bar: 100,000 by default with the compiled core, 4,000 with the Python engine. |
| `--no-eval` | Offer no evaluation bar. |
| `--review-nodes N` | Node budget per position for a game review: 200,000 by default with the compiled core, 8,000 with the Python engine. |
| `--answer-timeout S` | Stop the game with a message if the opponent has not answered after S seconds (default 120). |
| `--port`, `--open`, `--verbose` | Port, open a browser, log requests. |

Without `--player` the opponents are **the bot ladder** (#173, `chessbot/web2/levels.py`):
nine named bots from beginner to maximum, all of them this repository's own engines.
`--player` replaces the ladder with the opponents it names.

| Level | Name | In words | Engine | Nodes per move (no clock) |
|---|---|---|---|---|
| 1 | Sprout | Beginner | built-in greedy player: the most valuable capture, else a random move | none (no search) |
| 2 | Pip | Novice | built-in lookahead: a two-ply material search that takes mate in one | none (two plies) |
| 3 | Bramble | Casual | compiled core, shipped network | 100 |
| 4 | Finch | Improving | compiled core, shipped network | 600 |
| 5 | Quill | Club player | compiled core, shipped network | 3,000 |
| 6 | Harbor | Strong club player | compiled core, shipped network | 15,000 |
| 7 | Atlas | Expert (the default) | compiled core, shipped network | 60,000 |
| 8 | Vega | Master | compiled core, shipped network | 250,000 |
| 9 | Titan | Maximum | compiled core, shipped network | 2,000,000; on a clock as many as its time allows, up to 30,000,000 |

* **Names and words, no ratings.** The page lists "Level 7 · Atlas · Expert" with a
  one-line description of how it plays. The words describe the order of the ladder,
  not a rating: the levels have not been rated against anything outside this
  repository, and the repository's ratings are relative to its own ladder (AGENTS.md,
  "Reporting Elo"), so no number is shown. The exact configuration (engine,
  evaluation, options, node budget) is under "Exact settings" below the list, in the
  tooltip of each entry, and in the tooltip on the opponent's name during a game.
* **A level never changes during a game**, and nothing weakens a bot except its stated
  budget; in a timed game the time manager may give it fewer nodes than that when its
  clock runs low, never more (Titan's cap on a clock is 30,000,000).
* **Without the compiled core** the same names play with the Python engine and the
  shipped network, at 30, 120, 500, 1,500, 4,000 and 10,000 nodes, and Titan at
  25,000 (up to 200,000 on a clock); the Python engine is about a hundred times slower
  per node. This order was not measured.
* **Old choices.** A browser that stored an opponent from before the ladder gets the
  level it became: the core at 50,000 nodes becomes Atlas (level 7, the old default
  strength), at 400,000 Vega (8); the Python engine at 5,000 nodes with the network
  Quill (5), the other Python presets Finch (4); greedy and the random mover Sprout
  (1), lookahead Pip (2).
* **The order was checked** with short node-limited matches between neighbours
  (scratch script with `chessbot.arena.match.play_match`, the core with the shipped
  network and the baseline options as above, 12 openings with both colours, `--workers
  2` equivalent, seed 0; heavily loaded machine). Each row is the lower level's score
  and the Elo difference, lower minus higher, with its 95% interval. These are
  differences within this match only, not ratings.

  | Pair (lower first) | Games | Lower level's score | Elo, lower minus higher, 95% interval |
  |---|---|---|---|
  | Sprout (1) vs Pip (2) | 24 | 0 / 24 (0%) | below -178 (open bound) |
  | Pip (2) vs Bramble (3) | 24 | 1.5 / 24 (6%) | -470 [-722, -174] |
  | Bramble (3) vs Finch (4) | 24 | 3.5 / 24 (15%) | -307 [-486, -128] |
  | Finch (4) vs Quill (5) | 24 | 2.5 / 24 (10%) | -374 [-554, -172] |
  | Quill (5) vs Harbor (6) | 24 | 0.5 / 24 (2%) | -669 [-996, -176] |
  | Harbor (6) vs Atlas (7) | 24 | 2.5 / 24 (10%) | -374 [-623, -125] |
  | Atlas (7) vs Vega (8) | 24 | 5 / 24 (21%) | -232 [-388, -75] |
  | Vega (8) vs Titan (9) | 12 | 0 / 12 (0%) | below -28 (open bound) |

  Every interval lies wholly below zero: each level is measurably stronger than the one
  beneath it in these matches. The scratch script that ran them is in pull request 174.

**The compiled core plays with the shipped network.** At start-up the launcher
exports `chessbot/nn/weights/eval_net.npz` to the core's integer format. It uses the
repository's own exporter, `scripts/export_net_for_core.py`, calling its functions
in-process, and writes into a temporary folder that is removed when the server exits;
nothing is written into the repository. It passes that file as `EvalFile`, together
with the recorded baseline options `Selective=true QsSee=true Rfp=true Futility=true
CheckExt=true LmrLog=true NullDynamic=true Hash=64 Pvs=true SeeOrder=true EndgameScale=true`. If the export fails, the core runs with its classic evaluation, the
levels' exact settings say so, and the server prints why. No other network is ever used. The temporary folder is removed
when the server stops, whether by Ctrl+C, SIGTERM or a normal exit; a test checks
SIGTERM.

## What it does

* **Play.** Drag and drop, or click-to-move. Legal-move hints, highlights for the
  last move and for check, a promotion picker (with an "always promote to a queen"
  setting), and castling and en passant drawn as single moves. Arrows and circles
  with the right button. Move list with click-to-view, arrow-key and Home/End
  navigation. Board flip, side choice, opponent choice, take back, resign (press
  twice), new game and rematch.
* **Picking up a piece (#173).** The piece lifts in the pointer-down handler itself,
  centred under the pointer, so the very next frame shows it in the hand; it never
  waits for the pointer to move and then jumps. It follows the pointer by a transform
  written directly in the move handler (the last coalesced sample, and raw pointer
  updates where the browser has them), with no frame of delay and no layout read: the
  board's rectangle is read once, at pointer-down. Nothing else changes while it is
  held: no transition, no `filter`, no `scale`; a faint copy stays on the square it
  came from. Moving less than 4 px before letting go is a click: the piece drops
  straight back and the click selects it (a second click on it deselects it, and
  click-click still moves). Under a finger the piece is drawn 0.6 of a square higher
  so it stays visible; the square it lands on is the one under the piece, which is
  also the one highlighted while you drag. Pre-moves are dragged the same way.
* **Pre-moves (a queue, #176).** Whenever it is not your turn you can queue up to 10
  pre-moves, one after another. Each is entered on the board as it will look after the
  earlier ones: the piece is drawn on its destination square (so the next pre-move can
  start from there), the from and to squares of every queued pre-move are tinted in the
  pre-move colour, the destination carries its place in the queue (1, 2, 3, ...), and a
  piece a queued pre-move would take is hidden under the capturer with a red ring on the
  square. The server owns the queue. After each opponent move it plays the first queued
  pre-move if it is legal then (costing no clock time), the opponent answers, then it
  plays the next, and so on. The first one that is not legal is dropped together with
  everything queued after it, with the cancel sound, a flash and a message that says
  which move was dropped and how many went with it.
  * **Cancel.** Right-click on the board or Esc clears the whole queue (one cancel
    sound); Backspace or the "Undo last pre-move" button removes only the newest (a
    soft tick); "Clear pre-moves" clears all. A take back, a new game, a resignation
    and the end of the game clear it. On a touch screen use the buttons: a tap on an
    empty square no longer cancels, so one stray tap cannot lose a queue.
  * **What may be entered.** A move is accepted for entry if the piece could make it by
    its movement pattern alone, from a static table the server sends once with the
    configuration (piece and square to squares, on an empty board; pawns: push, double
    step and both diagonals; kings: their steps and the two-square castling moves from
    the start square). Nothing in the table depends on the position, and the page has no
    move generator. Never onto your own piece (planned position). The server checks the
    same table, and decides legality only when the pre-move's turn comes.
  * **Stale requests.** Every request carries the ply and the queue length it was made
    against; the server rejects (409) a request made against anything else, so a late
    request can never land in the wrong place. The one exception is an empty queue and an
    opponent that answered while the request was on its way: the pre-move is then played
    at once if legal, dropped with a notice if not.
  * **Reload and reconnect.** The queue lives on the server and is in the game state, so
    a reloaded page draws it again.
  * **Opponent replies after (setting).** No delay (default), half a second or one
    second. It only delays when the opponent's already computed reply is applied and
    shown (the opponent is still "thinking" until then, so pre-moves can be entered); it
    never changes the move or the engine's node budget. Clock rule: the delay is charged
    to the opponent, whose clock keeps running until its reply is applied, and the
    player's clock does not run (it is not the player's move): the player loses no time,
    and the opponent gets no free time. Queued pre-moves are played the instant the held
    reply is applied. The page sends the setting with each new game, move and pre-move.
* **Smoothness pass (#176).** The speed panel gains the browser's own Event Timing
  (pointer-down, pointer-up and key press to next paint; median, p90 and worst of the
  last 50; only inputs of 16 ms or more are reported by the API) and the count and worst
  of long animation frames (long tasks where unsupported). Changes: the audio output is
  warmed with a silent blip on the first gesture; a server answer that only confirms the
  move already drawn leaves the board and its marks alone; piece images are decoded at
  load; no transition is longer than 50 ms outside the glide; the speed panel does no work
  while hidden. Already so: the move list is updated incrementally, no transition is on
  `all`, the board has `touch-action: none` and the document-level listeners are not
  blocking. Before and after numbers: see the pull request.
* **Pre-move promotion (decision).** A pre-move promotion does not open the picker,
  because the opponent's reply could arrive while it is open. It promotes to the
  piece chosen under Settings, "Pre-moves promote to" (a queen by default). The
  status line shows the piece while the pre-move waits.
* **Clocks (#173).** Choose the time in the New game card: no clock (the default), 1 min,
  3 min, 3 min + 2 s, 5 min, 10 min, 10 min + 5 s, 15 min + 10 s, or Custom (15 seconds
  to 180 minutes each, 0 to 60 seconds added a move). A rematch keeps the game's time
  control. Both sides have a clock beside their name; the one that is running is
  outlined.
  * **The server keeps the time.** It charges each side the time between the moment its
    clock started and the moment its move reached the server, using its own monotonic
    clock. Every state it sends carries both times as of the moment the state was made,
    and which clock runs. The page counts the running clock down from there and is
    corrected by every new state, so a reload, a reconnect or a second tab shows the
    right time. The page never decides that time is up.
  * **Rules.** White's first move is not timed; the clocks start once it is made. After
    every timed move the increment is added. Your clock stops on the screen the moment
    you move (the server charges you up to the moment your move arrives, a few
    milliseconds later).
  * **Running out of time.** The server sets a timer for the moment the running side's
    time would run out, and also checks on every request. When it runs out the game
    ends at once and the banner says so: "You ran out of time" or "<bot> ran out of
    time". If the side with time left cannot possibly checkmate (python-chess
    `has_insufficient_material`, for example a bare king), it is a draw, and the banner
    says that too. A move that reaches the server after its side's time ran out does
    not count.
  * **Pre-moves cost no time.** A pre-move is played the instant the bot's reply
    arrives, so your clock is charged nothing for it and gets its increment.
  * **Take back gives no time back (decision).** Both clocks keep what they show, and
    the side to move (you) runs from the moment of the take back. Giving time back
    would let a player think on the bot's clock and then undo. Taking back to the
    starting position stops the clocks again until white's first move. A game lost on
    time cannot be taken back.
  * **Low time.** When your time falls under 10% of the starting time (at least 10
    seconds, at most 30), your clock turns red and a short double beep plays once.
    Under 20 seconds it shows tenths.
* **The bot plays to its clock.** The search never reads a clock (AGENTS.md,
  fair-play rules). A separate layer, `chessbot/web2/clock.py`, turns the bot's
  remaining time and increment into a node budget for each move, and the engine is
  asked for exactly that many nodes:
  * **Speed.** At start-up the launcher measures the compiled core on this machine:
    three positions (opening, middlegame, endgame) at 200,000 nodes each, and the fixed
    cost of a move as a one-node search. Speed = the median nodes per second. After
    each move the bot plays, the speed of that move is folded in: a slower move counts
    at once, a faster one by a fifth, and the budget uses the slower of the start-up
    and recent figures. (Measured here, heavily loaded machine: about 840,000 nodes a
    second, under 1 ms fixed cost.) This is a measurement taken around the search, not
    a clock inside it.
  * **Budget.** With `left` ms on the bot's clock and an increment of `inc` ms:

    ```
    usable    = left - 700                       (a reserve that is never planned for)
    move time = min(usable / 30 + 0.75 * inc,  usable / 4),  and 0 if usable <= 0
    nodes     = (move time - fixed cost) / 1000 * speed * 0.6
    budget    = between 64 and the level's own node budget
    ```

    The 0.6 plans with 60% of the measured speed, so a machine that slows down by 40%
    still keeps to the plan; the 700 ms reserve covers starting each search, the server's
    own work and a slow moment. With almost no time left the bot plays 64-node moves,
    which take a few milliseconds. A test plays this rule over 150 moves against an engine
    40% slower than measured with twice the fixed cost, at 15 s, 1 min and 3 + 2: the bot
    never runs out. The budget is worked out when the bot starts thinking, after any wait
    for its engine, from the time it has left at that moment. The page shows nothing of
    it; the state carries it as `think_nodes`.
  * **Without a clock** the bot plays at its level's own budget, exactly as before.
  * An opponent given with `--player` that cannot take a budget (any arena spec) plays
    at its fixed limit even in a timed game, and can lose on time. So does a ladder bot
    when `--think-delay` is given (the delay wraps it and hides its budget): the delay is
    a testing aid, not for timed games.
* **Results.** The banner and the status card show every ending in words:
  checkmate, stalemate, insufficient material, repetition, the fifty- and
  seventy-five-move rules, resignation, running out of time (a loss, or a draw when
  the other side cannot mate), an abandoned game (no winner is announced),
  and an opponent that crashed, returned an illegal move or did not answer in time.
  The full text can always be read in the status card, without hovering.
* **Look and feel.** Five board themes (Walnut, Ocean, Moss, Slate, Dusk) and six
  piece sets, chosen with the **Pieces & board** button under the board (also reachable
  from Settings). It opens a picker in which every choice is a live preview: each piece
  set is shown on the current board colours, each board on the current pieces, and a
  strip at the top shows all twelve pieces as they are now. A choice applies to the
  board at once and is remembered. The sets:
  * Bold and Facet, drawn as SVG for this interface;
  * Satin (slim pieces with fine outlines and a soft light-to-shade gradient) and
    Pebble (short, rounded, toy-like pieces in two flat tones with a thick rim), also
    drawn by hand as SVG for this interface in round two (#173), not traced from or
    based on any existing set or font;
  * Glyph, the Unicode chess symbols in the browser's own font;
  * Classic, the drawings of the first interface, read from
    `chessbot/web/static/pieces/`, not copied.

  Light, dark or automatic. The layout fits a phone and a wide screen. Coordinates and
  move hints can be switched off.
* **Animation.** Quick by default. Only the compositor does the work: transform and
  opacity, with a piece given its own layer only while it moves. Glide times in ms:

  | | Fast (default) | Normal | Slow |
  |---|---|---|---|
  | your click or typed move | 40 | 80 to 100 | 136 to 170 |
  | the opponent's move (one square to a long move) | 60 to 75 | 110 to 130 | 187 to 221 |
  | stepping through the move list, take back | 60 | 110 | 187 |
  | each of the two steps when a reply arrives with your pre-move | 50 | 95 | 162 |

  * A piece you **drop** after dragging never glides: it is already under the pointer,
    so it snaps to its square in the same frame.
  * With castling the rook glides; with en passant the taken pawn fades; a promotion
    fades the new piece in. Captured pieces fade during the glide, not after it.
  * The curve is a plain ease-out, with no delay. A CSS transition is still at its
    start on the frame that begins it, so every glide starts one frame (16 ms) in, and
    the piece still lands at the time in the table. Measured at about 75 frames a
    second: a click move e2-e4 had covered 42% of the way by the first frame (12 ms)
    and landed by about 45 ms. The opponent's pawn move glided for 63 ms.
  * Move sounds play as the piece lands: at once for a dropped piece, at the end of
    the glide otherwise.
  * A reply that arrives together with your pre-move is shown as two steps (when no pre-move was drawn yet; a queued pre-move is already on the board, so only the reply moves), one after
    the other, so both are seen in order.
  * Instant turns all of it off, and is the default when the system asks for reduced
    motion.
  * Settings are stored with a version number. A browser on an older version (from
    the first two builds) moves to the new Fast unless it had chosen Instant, and
    the migrated settings are written back at once.

* **Evaluation bar.** A bar beside the board shows who is winning, according to our
  engine. It stands upright on the left of the board on a wide screen and lies as a
  thin strip above it on a phone. White's part grows from the side white plays from,
  so it turns over with the board. The number is in pawns from white's side (+1.3),
  M5 or -M5 for a forced mate, and 1-0 or 0-1 once it is mate. It shows "…" while a
  value is being computed. Switch it on or off in Settings, with the "Eval" button
  under the board, or with the E key. It is on by default and the browser remembers
  the choice. The page tells the server, and **while it is off the server analyses
  nothing for that game.** When you step back through the move list, the bar shows
  the value of the position on screen.
* **Game review.** When a game is over, the banner's **Review** button has our own
  engine review it.
  * **The engine.** The same analysis player as the bar, with a larger budget: the
    compiled core with the shipped network at **200,000 nodes per position**
    (`--review-nodes`), or the Python engine at 8,000 nodes if the core is not
    built. It runs in a thread of its own per review, holds no game lock while it
    searches, and uses the engine one review at a time.
  * **What it covers.** Every position of the game is analysed once, in order, and
    the progress is pushed on the event stream. A game is reviewed only once; asking
    again shows the same review. The review stops if the game is replaced (new game,
    rematch) or forgotten.
  * **Which games.** Only a game that is over for good can be reviewed: ended by
    checkmate, a draw, resignation or abandonment. A game still in progress cannot be
    reviewed. Neither can a game the opponent stopped (an error, a timeout or an
    illegal move), because it can still be resumed with a take back; finish it
    first. As a safeguard, anything that changes a game's moves (a take back) cancels
    and discards any review of it. A review that does not match the game's moves is
    discarded rather than shown.
  * **What it shows.**
    * a graph of the bar's value over the whole game; click it to go to a move;
    * the evaluation bar, forced on with the review's values;
    * for the move on screen, the evaluation before and after it, and a label;
    * when the engine preferred another move, that move as a blue arrow on the
      board, with its line in notation;
    * marks in the move list (?! ? ??);
    * for each side, the count of each label and the average loss.
  * **The line.** Neither engine reports a principal variation, so the line is the
    engine's preferred move followed by the engine's own next three moves, each
    asked at a tenth of the review budget. In a second pass, after every position
    has its evaluation (so the evaluations stay exactly what the engine gave), the
    same is done for every flagged move of either side: the engine's preferred line,
    and its line after the move that was played (its best answer and the three moves
    it expects next). For each of your moves the engine chose, its line after the move
    is spelled out too, for praise.
  * **The labels** are measured in winning chances on the same curve as the bar.
    The loss of a move is the mover's share of the bar before the move minus after
    it (never below 0):

    | label | loss |
    |---|---|
    | best | the move the engine chose |
    | good | under 0.05 |
    | inaccuracy (?!) | 0.05 to under 0.10 |
    | mistake (?) | 0.10 to under 0.20 |
    | blunder (??) | 0.20 or more |

    Because the bar never goes below 3% for a non-mate score, a position that is
    already lost is not filled with blunders. The average loss is the mean loss per
    labelled move.
  * **Leaving it.** Arrows step through the game, Home and End jump, and Esc (or
    "Back to result") leaves the review. Rematch and New game are on the card.
  * **Only after the game.** The engine's opinion of the moves is sent only for a
    game that is over. During a game nothing beyond the evaluation bar's number is
    revealed: no preferred move and no arrow.
* **The review in plain language (#173).** Every move the review flags (inaccuracy,
  mistake, blunder), yours or the bot's, gets a short explanation, written on the
  server by `chessbot/web2/explain.py` once the engine has finished:
  * **What you played and what went wrong**, for example "This ignores the threat to
    your queen on h5; ...gxh5 wins the queen." or "This takes the pawn, but your queen
    on d4 is then lost to Bxd4: the queen for a pawn."
  * **What the engine suggests and what it achieves**, for example "Qd1 was stronger:
    it gets the queen away from the attack." or "The engine prefers Nc7+: the knight
    checks the king and hits the rook on a8 (a fork), winning a rook."
  * **The lines in notation**, smaller, underneath: the engine's line, its expected
    answer to the move played, and the evaluation before and after (the number only
    here, never in the main text).
  * **Praise** for one of your moves only when there is something concrete: it mates,
    it is a fork, pin, skewer or discovered attack, or it wins at least a piece. A
    recapture is never praised. (The engine cannot report a second-best move, so "the
    only move" is never claimed.)
  * **A summary of the game**: how many of your moves were flagged, up to three
    turning points (the biggest mistakes of either side, each one click away), and one
    or two things to work on, chosen from what went wrong in your moves (pieces left
    en prise, mates allowed, back rank, forks, pins, missed wins, missed mates, king
    safety, development).

  **How a statement is checked.** Each sentence is built from a fact that a function
  has verified on the board it is about, with python-chess; the wording is assembled
  from the facts, with a few phrasings for each kind picked by the game and the move
  (so a review does not read like a form, and is the same every time it is drawn):
  * *Material* is counted along the engine's own line, with an exchange the line
    stops in the middle of played out on that square. A loss is claimed only if the
    line loses it compared with the engine's preferred line (material lost either way
    was not lost by this move), and only if the engine's score shows at least half of
    it. A win likewise. "The queen" or "a rook" is said only if that piece is taken in
    the line; a mixed exchange is described as such ("two rooks for the queen").
  * *Why it was lost*: the piece is the one that just moved, or the piece that moved
    was its only guard, or it was already attacked (static exchange evaluation with
    the other side to move) and the move did nothing about it, or it is undefended.
  * *Tactics*, read from the position after the move: a **fork** (one piece attacking
    two or more that it could win, or the king and one), a **pin** (a line piece
    attacking a piece with the king or a more valuable piece behind it, and the pinned
    piece cannot simply take it), a **skewer** (the more valuable piece, or the king,
    in front), a **discovered attack** (another line piece now attacking something it
    did not), **check**, **mate** (the engine's mate score, and the line ending in
    checkmate when it does), a **back-rank mate**, **promotion**.
  * *Quieter reasons*, only when no tactic was found: castling (and whether the
    king's file was open or half-open), a passed pawn past the middle of the board,
    development of a knight or bishop in the first twelve moves, a pawn to the
    centre, trading when ahead, a knight put on the edge (with the squares it reaches
    there and on the engine's square), an early queen (and the move that chases it),
    the same piece moved twice while a knight or bishop is still at home.
  * Where nothing is verified, the text says only what the engine thinks ("The engine
    counts this as a mistake: you go from about equal to clearly worse.") and gives
    its main answer. In a game that was already decided (the mover's share of the bar
    under 12% or over 88%) the winning-chances scale hardly moves: a move labelled
    "good" there is shown as "game already decided", with a sentence saying the scale
    does not tell whether it was good, and a flagged move without an explanation says
    the game was already decided.

  Nothing of this exists while a game is in progress: the review, and with it every
  explanation, is built only for a finished game.
* **Sounds.** Three styles (Wood, Glass, Arcade), all made in the page with Web
  Audio: no sound files. They cover move, capture, castle, check, promotion, win,
  loss, draw, a cancelled pre-move, a refused move, game start and low time on your clock. There is a mute
  switch (also the M key) and a volume control.
* **Keyboard.** With the board focused, the arrow keys move a cursor and Enter or
  Space picks up and puts down a piece. You can also type moves in standard notation
  or as from-to squares (from-to squares set a pre-move while the opponent thinks).
  F flips the board, M mutes, Esc cancels. Moves and selections are announced to
  screen readers.
* **Settings** are remembered in this browser (localStorage) and shared between tabs.

## How it is built, and why it is fast

The page is plain HTML, CSS and JavaScript modules served by `chessbot/web2/server.py`
(standard library only). It loads nothing from another site, has no build step, and
needs no new dependency.

* **Rules stay on the server.** With every position, `chessbot/web2/service.py` sends
  each legal move with everything needed to draw it: the resulting FEN, the rook's
  squares when castling, the captured square (different from the target for en
  passant), the promotion piece, a check flag and the standard notation. These come
  from python-chess. The page holds no move generator. For pre-move hints, the server
  also sends once a table of where each piece could go on an empty board, built with
  python-chess. The server checks every pre-move when it is played.
* **Your move is drawn in the same frame.** On the drop the page draws the move from
  that description, plays its sound and only then sends it. When the server answers,
  nothing moves if it agrees. If it disagrees (rare: a stale position), the board
  returns to the true position.
* **The reply is pushed.** Each game has a server-sent event stream
  (`/api/games/<id>/events`) that delivers the new state as soon as the opponent's
  move is on the server's board. Every connect starts with the full current state, so
  a dropped connection, a reload or a second tab never misses anything. The browser
  reconnects by itself.
* **The pre-move is applied on the server, in order.** When the opponent answers, the
  service pushes that move and then the pre-move (if legal) under one lock, and only
  then publishes. The page receives both moves together. A test proves the order and
  that no state with only the opponent's move is ever published.
* **Drawing is cheap.** There is one element per piece, moved only with CSS
  transforms. A new position is applied as a difference: pieces that stayed are not
  touched, and a moved piece keeps its element and slides. Highlights are a handful of
  small elements. The board's size is read once per resize, never during a move.
  Commands are queued so a pre-move never overtakes the move before it. Nagle's
  algorithm is off on the server's sockets, so small answers are not held back.

### The evaluation bar's engine

* **Which engine.** The number comes from this repository's own engine only, run by
  the server as a separate analysis player. It is never the opponent's player object
  and never an outside engine:
  * when the compiled core has been built, it runs in its own process exactly as the
    "Compiled core" opponents do (the shipped network and the baseline options above,
    or the classic evaluation if the export failed), at **100,000 nodes per
    position** (`--eval-nodes`);
  * otherwise the Python engine runs with its hand-written evaluation at **4,000
    nodes per position**.

  The page's tooltip and the server's start-up line name the engine and budget in
  use. Limits are node counts, never time.
* **Off the move path.** One worker thread per server evaluates the queued positions.
  It holds no lock the game uses while the engine runs, and takes the game lock only
  briefly to store the result. Results are cached per position (FEN) and pushed on the
  game's event stream. A result for a position that is no longer on screen (after a
  move, a take back, a new game or navigating the move list) is not delivered. With
  the compiled core the analysis runs in a separate process, so it cannot slow the
  opponent. With the Python fallback it shares the interpreter, so a Python opponent
  may take a little longer in wall-clock time; its moves and node counts are the same
  (a test checks this). The speed panel shows how long the last evaluation took.
* **From score to bar.** White's share is `1 / (1 + 10^(-cp / 400))`: the Elo
  expected-score curve applied to the centipawn score, so +4.0 gives a 10:1 bar. It
  is clamped to between 3% and 97%, so only a forced mate fills the bar (100% when
  white mates, 0% when black does). See `chessbot/web2/analysis.py`.
* **Fair play.** The bar is the engine's opinion, shown to the human at the human's
  request. It does not alter any move, and the opponent never sees it.

### Robustness

| Situation | What happens |
|---|---|
| The opponent raises an error or returns an illegal move | The game stops with the opponent's message. Take back to try again, or start a new game. |
| The opponent never answers | After `--answer-timeout` seconds the game stops with "did not answer". The call is abandoned (Python cannot interrupt it), and its late answer is ignored. While it is still running, later games against the same opponent also time out with the same message. Other opponents are not affected. |
| A new game while one is in progress | Press Play twice to confirm. The old game is marked abandoned, with no result. Resigning before your first move also abandons the game. |
| A game nobody looks at for two hours | It is abandoned. Finished games are forgotten an hour later. |
| Two tabs | Both show the same game and stay in step. A new game in one tab is followed by the other. |
| Reload in the middle of a game | The game id is kept in the browser and the page carries on where it was. |
| Dropped stream | The browser reconnects and gets the full state at once. The dot in the top bar shows the connection. |
| Server restart | Games live in memory, so the page says the game is no longer on the server and offers a new one. |

## How it was checked

* `uv run pytest -q -p no:cacheprovider tests/test_web2.py` covers:
  * the legal-move payload (against python-chess, including castling, en passant,
    promotion and check);
  * a full game to checkmate, and playing as black;
  * refused moves;
  * the pre-move order, cancellation, replacement, clearing and race, and pre-move
    promotion;
  * take back and resign, and abandoned games;
  * an opponent that crashes, cheats or never answers;
  * concurrent games;
  * the event stream (pushed moves, the full state on every reconnect), HTTP errors,
    Host and Origin checks, static files, and that the page loads nothing from
    another site;
  * the evaluation bar: score-to-share conversion (mates, both orientations), no
    analysis while it is off, a stale result not delivered, earlier positions on
    request, the opponent's moves and node counts identical with the bar on and off,
    and nothing left queued for finished or evicted games;
  * the clocks, with a fake clock: time runs only for the side to move; the
    increment is added after a move; the first move is untimed; a flag fall loses, a
    late move is refused, and against a bare king it is a draw (both ways round); the
    bot's own flag fall, with its late answer ignored; a pre-move costs no time and gets
    the increment; take back gives no time back; a reconnect gets times as of the moment
    the state was made, and counting down from there gives the true time; the bot's
    budget shrinks as its clock runs down, is capped by the level, and the bot never
    runs out of time through its own slowness; a real timer ends a game with no request;
    the time controls offered over HTTP and a bad one refused;
  * the review in plain language: 37 hand-made positions, each checked by hand on a
    board, covering every motif above; for each the facts are asserted (kinds,
    squares, pieces, amounts), not the wording; a property test that no explanation
    names a piece on a square where it is not (in any position it talks about) or a
    square no fact or move refers to, for both voices; the wording is stable and has
    no engine jargon or numbers; material is not claimed when the engine's score does
    not show it; good moves get no text and praise needs a concrete reason; the game
    summary; and three whole games, reviewed by the Python engine, in which every
    flagged move has an explanation and nothing appears during the game;
  * the game review: refused while the game is in progress; its values equal
    independent calls to the same engine at the same budget; the labels follow the
    thresholds; a replaced game's review is cancelled and its thread ends; and a
    later game's moves are unchanged by a review running in the background.
* In a real browser (Chromium, the desktop app's browser pane), at desktop width and at
  375 x 812 (phone):
  * whole games against the random built-in, played by mouse drag, click,
    script-driven pointer events and typed moves; one ended in the fifty-move draw
    banner;
  * a move made with the keyboard alone (cursor, Enter, cursor, Enter);
  * pre-moves: played when legal, cancelled when not (with the message), cancelled
    with Esc and with a real right-click, and shown again after a reload;
  * from a set position, en passant (the captured pawn disappears), castling (the
    rook moves too) and promotion through the picker (and Esc closing it);
  * take back, resign with confirmation, rematch as black (board flipped);
  * banners for an opponent that never answers (watchdog) and one that crashes,
    with take back still available, and an abandoned game reported to the other tab;
  * two tabs on one game, including a new game in one tab followed by the other;
  * a server restart with the page open: the page says the game is gone within a
    second or two;
  * the compiled core (50,000 nodes) and `engine:nodes=5000,eval=hce` as opponents.
    Stopping the server also ends the core's process;
  * every board theme and piece set, light and dark; Satin and Pebble also at 118 px
    a square and in the 34 px picker tiles;
  * the evaluation bar with the compiled core at 100,000 nodes (about 35 ms a
    position):
    * the value after 1. e4 Nc6 2. Qh5 Nf6 (-0.5) and for an earlier position (+0.3);
    * the flipped board;
    * the phone layout;
    * switching it off (the server stops analysing) and on again.

  The console showed no script errors. The only errors were the failed requests
  expected while the server was restarted.
* Speed, measured in the page by its own instrumentation (Settings, "Show speed
  measurements", or `chessbotPerf.summary()` in the console). The panel records every
  move, whether dragged, clicked or typed. It splits the opponent's reply into
  "thinking" (the server's time from receiving your move to having the answer),
  "delivery" (from the server to the page) and "drawing" (from receiving the answer to
  the next frame). It also counts frames dropped during the last animation. The figures
  come from a visible tab at about 75 frames a second, with the default opponents and
  no think delay. Each opponent got 8 to 15 moves, by drag, click and typed move in
  turn. The machine was heavily loaded (load average about 17 to 20, other agents
  running engine matches).

  | Opponent | your move to screen | opponent thinking | delivery | drawing | dropped frames |
  |---|---|---|---|---|---|
  | Built-in random mover | 2.3 ms (p90 2.8) | 11 ms (p90 26) | 5 ms | 7 ms (p90 11) | 0 in 16 animations |
  | Compiled core, 50,000 nodes | 2.4 ms (p90 14) | 55 ms (p90 68) | 2 ms | 7 ms (p90 12) | 0 in 9 |
  | Compiled core, 400,000 nodes | 8.9 ms (p90 11) | 226 ms (p90 418) | 2 ms | 6 ms (p90 12) | 0 in 14 |

  All figures are medians unless marked p90. "To screen" means up to the frame that
  shows the move, so it includes waiting for that frame. Against the random mover, the
  reply now reaches the board in about 25 ms in all; it used to wait the built-ins' old
  0.5 s delay first. A reply that arrived with a pre-move was seen in two steps: the
  reply glided first, the pre-move started 97 ms later, and both had landed by about
  192 ms.

  Building the legal-move list costs the server about 8 ms per position on the same
  loaded machine, and it is built once per position.

* Picking up a piece (#173), measured with a script in the page (desktop app's
  browser pane, about 75 frames a second, 13.3 ms a frame): pointer-down on a piece
  grabbed off-centre, then one pointer move per frame for two seconds. "Lifted" is the
  first frame in which the piece is in the hand; "off by" is the distance from the
  piece's centre to the pointer in that frame. The old build is pull request 157's
  branch, run beside it on another port at the same time. The machine was heavily
  loaded (load average about 17, engine matches running), and the pane was not on
  screen, so the browser sometimes ran it at 15 frames a second or paused it for a
  second; runs hit by that are left out.

  | | old: lifted after | old: off by | new: lifted after | new: off by | new: dropped frames in a 2 s drag |
  |---|---|---|---|---|---|
  | desktop (739 px board, mouse) | 40 ms (3 frames: it waited for 4 px of movement) | 53 to 63 px, then one frame behind the pointer | 13.4 ms (the next frame) | 0 px, and 0 px in every later frame | 0 or 1 in 149 frames |
  | phone (375 x 812, 359 px board, touch) | 67 ms (5 frames) | 30 px | 13.4 ms | the intended 0.6 of a square above the finger | 0 or 1 in 149 frames |

  The page records both on its own as well: Settings, "Show speed measurements",
  rows "Pick-up to screen" and "Dropped frames while dragging".

## Limits

* Games are kept in memory only. They are not saved to `games/`, there is no running
  score, and a server restart ends them.
* The sounds were checked to play without errors, but nobody has listened to them in
  this check.
* On a touch screen, clear pre-moves with the buttons (there is no right button).
* Stop the server with Ctrl+C. An engine process it started ends with it.
