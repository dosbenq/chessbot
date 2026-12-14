# The second play interface

A richer page for playing the bot, next to the first interface (`scripts/serve.py`),
which is unchanged. Issue #155.

## Running it

```sh
uv run python scripts/serve2.py                     # built-in and engine opponents
uv run python scripts/serve2.py --player builtin    # built-in opponents only, starts at once
```

Then open <http://127.0.0.1:8766/>. The server listens on 127.0.0.1 only. Port 8766
is the default, so it can run beside the first interface on 8765.

| Option | Meaning |
|---|---|
| `--player SPEC` | An opponent: `builtin`, `builtin:<random\|greedy\|lookahead>`, or any arena spec such as `engine:nodes=5000`. You can repeat it, and the first is the default. A spec that cannot be built stops the server; it is never replaced by another opponent. |
| `--think-delay S` | Every opponent takes at least S seconds a move (default: 0.5 for built-ins, 0 otherwise). Useful for trying pre-moves. |
| `--answer-timeout S` | Stop the game with a message if the opponent has not answered after S seconds (default 120). |
| `--port`, `--open`, `--verbose` | Port, open a browser, log requests. |

Without `--player` you get the same opponents as the first interface. If the compiled
core has been built (`sh core/build.sh`), you also get it at 50,000 and 400,000 nodes,
with its classic evaluation and default options.

## What it does

* **Play.** Drag and drop, or click-to-move. Legal-move hints, highlights for the
  last move and for check, a promotion picker (with an "always promote to a queen"
  setting), and castling and en passant drawn as single moves. Arrows and circles
  with the right button. Move list with click-to-view, arrow-key and Home/End
  navigation. Board flip, side choice, opponent choice, take back, resign (press
  twice), new game and rematch.
* **Pre-moves.** While the opponent thinks you can drag or click a move for later; it
  is shown in its own colour. The server plays it the instant the opponent's move
  arrives, if it is legal then. If it is not, it is dropped with a sound, a flash and
  a message. Right-click or Esc cancels it. You can only queue one pre-move at a time.
  A pre-move may go through or onto your own pieces (a recapture), because the
  position will have changed when it is played. Make one onto your own piece by
  dragging; clicking your own piece selects it.
* **Pre-move promotion (decision).** A pre-move promotion does not open the picker,
  because the opponent's reply could arrive while it is open. It promotes to the
  piece chosen under Settings, "Pre-moves promote to" (a queen by default). The
  status line shows the piece while the pre-move waits.
* **Results.** The banner and the status card show every ending in words:
  checkmate, stalemate, insufficient material, repetition, the fifty- and
  seventy-five-move rules, resignation, an abandoned game (no winner is announced),
  and an opponent that crashed, returned an illegal move or did not answer in time.
  The full text can always be read in the status card, without hovering.
* **Look and feel.** Five board themes (Walnut, Ocean, Moss, Slate, Dusk) and four
  piece sets:
  * Bold and Facet, drawn as SVG for this interface;
  * Glyph, the Unicode chess symbols in the browser's own font;
  * Classic, the drawings of the first interface, read from
    `chessbot/web/static/pieces/`, not copied.

  Light, dark or automatic. The layout fits a phone and a wide screen. Animation can
  be off, fast, normal or slow, and is off by default when the system asks for reduced
  motion. Coordinates and move hints can be switched off.
* **Sounds.** Three styles (Wood, Glass, Arcade), all made in the page with Web
  Audio: no sound files. They cover move, capture, castle, check, promotion, win,
  loss, draw, a cancelled pre-move, a refused move and game start. There is a mute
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
    another site.
* In a real browser (Chromium in the desktop app's browser pane) at desktop width and
  at 375 x 812 (phone):
  * whole games against the random built-in, by drag, click, typed moves and the
    keyboard;
  * pre-moves played, cancelled, and cancelled with Esc;
  * take back, resign with confirmation, the fifty-move draw banner, rematch as black;
  * two tabs on one game;
  * a server restart in mid-game;
  * every theme and piece set, light and dark.

  The console showed no script errors. The only errors were the failed requests
  expected while the server was restarted.
* Speed, measured in the page by its own instrumentation (Settings, "Show speed
  measurements", or `chessbotPerf.summary()` in the console). The measurements come
  from a scripted run of about 70 moves through pointer events, on a heavily loaded
  machine (other agents were running engine matches at the same time):

  | | median | 90th percentile |
  |---|---|---|
  | drop to the next frame | 4.6 ms | 12.6 ms |
  | drop, the page's own work (DOM update plus style and layout) | 6.8 ms | 18.9 ms |
  | engine answer arriving to the next frame | 7.4 ms | 14.5 ms |
  | engine answer arriving, the page's own work | 7.0 ms | 18.3 ms |

  Building the legal-move list costs the server about 8 ms per position on the same
  loaded machine, and it is built once per position.

## Limits

* Games are kept in memory only. They are not saved to `games/`, there is no running
  score, and a server restart ends them.
* The sounds were checked to play without errors, but nobody has listened to them in
  this check.
