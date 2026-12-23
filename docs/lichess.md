# Playing on Lichess: the runbook

This page is for someone who has never run a chess bot. It explains how to let the engine (the compiled
core with the shipped network) play on Lichess as a **bot account**, and what the bot will and will not do.
The bridge is `scripts/run_lichess_bot.py`; its code is in `chessbot/lichess/`. It uses only the Python
standard library and the `chess` package the project already has.

**About the rating.** The number Lichess shows for a bot is a *Lichess bot rating*. It is not comparable to a
human Lichess rating, to a FIDE rating, or to the Elo figures of this repository's own ladder. Do not quote
it as any of those.

## What you need

* A Lichess account that has **never played a game** and that you are happy to turn into a bot account
  (this cannot be undone; see step 4). Create it at lichess.org like any account and do not play on it.
* The compiled core: `sh core/build.sh` (once), and `uv sync`.
* About ten minutes. Use a terminal on a computer that stays awake and online while the bot plays.

In this page `<the bot account>` stands for whatever name you chose. Nothing here needs it written down in
the repository.

## 1. Create the token

A token is a long secret string that lets a program act as the account. Treat it like a password.

1. Signed in as the new account, open Lichess's API access token page (Preferences, then "API access tokens").
2. Create a new token. Tick **only** the permission for the scope `bot:play` (Lichess words it something like "Play bot moves"). Nothing else.
3. Copy the token once, when Lichess shows it. Lichess will not show it again.

## 2. Save the token in a file

Keep the token in a file **outside** the repository, readable only by you. This sequence reads it from the
keyboard without showing it, so it never lands in your shell history or on the screen. Run it in the terminal,
paste the token when nothing seems to happen, press Enter:

```sh
mkdir -p ~/.config/chessbot && chmod 700 ~/.config/chessbot
( umask 077; read -rs LICHESS_TOKEN_INPUT && printf '%s\n' "$LICHESS_TOKEN_INPUT" > ~/.config/chessbot/lichess-token )
unset LICHESS_TOKEN_INPUT
chmod 600 ~/.config/chessbot/lichess-token
```

The bridge looks for the token in this order: the environment variable `LICHESS_BOT_TOKEN`, then the file
`~/.config/chessbot/lichess-token` (change it with `--token-file`). The token is **never** a command-line
argument (it would show in the process list). If the file can be read by other users, the bridge warns you.
The token is not written to any log, error message or child process.

## 3. Check

```sh
uv run python scripts/run_lichess_bot.py check
```

This reads the account and says whether it is a bot account. It changes nothing. A normal account answers
"NOT a bot account"; that is expected before step 4. If it says the token is refused, make the token again.

## 4. Upgrade (once, cannot be undone)

Lichess only lets a program play through the Bot API with a **bot account**, and turning an account into one
is permanent: it can never play as a human again. Lichess allows it only if the account has played no games.

```sh
uv run python scripts/run_lichess_bot.py upgrade
```

With no further argument this prints the account name and what would happen, and does nothing. To really do
it, run it again with the long flag and the account name typed out, which must match the account:

```sh
uv run python scripts/run_lichess_bot.py upgrade --upgrade-account-permanently <the bot account>
```

It refuses if the account is already a bot, has played any game, or if Lichess's answer is not what was
expected. `run` never upgrades anything.

## 5. Run

```sh
uv run python scripts/run_lichess_bot.py run
```

Leave it running. It connects, waits for challenges, and plays accepted games one at a time. Useful options
(all have defaults; `--help` lists them):

| Option | Default | Meaning |
|---|---|---|
| `--move-overhead-ms` | 300 | milliseconds kept back from the clock on every move for network delay; raise it on a slow connection |
| `--max-games` | 1 | games at the same time |
| `--speeds` | `bullet,blitz,rapid` | speeds accepted |
| `--no-rated`, `--no-casual` | off | decline rated / casual games |
| `--no-bots`, `--no-humans` | off | decline challenges from bots / from humans |
| `--clock-search` | off | Lichess mode: the core searches against the real clock instead of a node budget (see below) |
| `--threads N` | 1 | Lichess mode: search threads, 1 to 16; needs `--clock-search` |
| `--search-upgrades` | off | turns on the core's `PartialRoot`, `Aspiration` and `Iir` options |
| `--fast-search` | off | uses the core's second, much stronger search (`FastSearch`, with a 256 MB memory kept between moves) instead of the first one and its options |
| `--eval-file` | the shipped network | another network file for the core |
| `--core` | `core/chessbot-core` | another build of the core |

At start-up the shipped network is exported to a temporary folder, which is deleted when the bridge exits.
Each game gets its own engine process, stopped when the game ends.

## 6. Stop

* **Press Ctrl+C once.** The bot stops accepting challenges (new ones are declined with "later"), finishes the
  game in progress, and exits.
* **Press Ctrl+C a second time** to resign the game in progress and exit at once.

In both cases no engine process is left running. (If the whole computer loses power or the terminal is
killed, Lichess will treat the game as lost on time.)

## 7. Challenge someone by hand (optional)

The bot never challenges anyone by itself. To send one challenge yourself, name the time control:

```sh
uv run python scripts/run_lichess_bot.py challenge <opponent> --time 180 --increment 2
```

It is casual unless you add `--rated`. Run `run` in another terminal to play the game.

## What the bot will and will not do

It **will**: play standard chess from the start position only; accept rated and casual challenges in bullet,
blitz and rapid, from bots and humans, one game at a time; decline everything else politely with Lichess's
standard reasons; decline draw offers and play every game out; reconnect with back-off if a connection drops;
wait a full minute after Lichess answers "too many requests"; resign a game if its engine crashes or returns
anything that is not a legal move (and say so in the log).

It **will not**: send a challenge, a chat message or a draw offer on its own; choose, change, delay on
purpose or look up a move (the move sent is exactly the engine's, there is no opening book and no tablebase;
nothing but this repository's engine is consulted); play ultrabullet, correspondence, unlimited games or
variants; play several games at once unless you set `--max-games`; ever change the engine's strength.

How time works: the bridge passes Lichess's clock values (both clocks and both increments) to the core's
timed search, which turns them into a node budget, with the move-overhead allowance above. The search itself
never reads a clock. Before its first move each game's engine does a short speed measurement
(a fraction of a second, longer on a busy machine), so the first move can be a little slower than later ones.

**Lichess mode** (`--clock-search`, optionally `--threads N`; both off by default, allowed for online play only,
never for a measurement or any Elo number in this repository, see `AGENTS.md`): the core is started with
`ClockSearch true` (and `Threads N`). The bridge still sends only the real clock values; the core then
searches against the clock with a soft and a hard limit (`core/docs/uci.md`) instead of a node budget, makes no
speed measurement, and with `Threads` above 1 searches on several threads with a shared table (Lazy SMP). The
result is no longer reproducible move for move. Because the node budget is the weaker plan on a bullet clock,
a bridge run without `--clock-search` should decline bullet: `--speeds blitz,rapid`. The default of `--speeds`
is unchanged.

## What was not verified before this page was written

The bridge was built and tested against a **fake Lichess server**; no account or token existed, and nothing
was sent to lichess.org. Until you run `check` with the real token, these are unconfirmed in practice:
that the token and its scope are accepted; the exact shape of the real event and game streams (the code
follows the published API reference); that Lichess accepts the `User-Agent` the bridge sends; real network
delay against the default 300 ms overhead; and how the engine fares on a real clock. Start with a casual game
against a friendly opponent and watch the log.
