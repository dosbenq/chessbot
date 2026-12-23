<div align="center">

<img src="site/favicon.svg" width="72" height="72" alt="Gapfinder logo">

# Gapfinder

**Find the gaps between you and the next rating band.**

Gapfinder reads your own chess games, finds the habits that cost you the most,<br>
and turns them into practice.

### [Try it with your username →](https://gapfinder-murex.vercel.app)

Free · No account · Runs in your browser

<br>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/home-dark.webp">
  <img src="docs/images/home-light.webp" alt="The Gapfinder start page: type a chess.com or Lichess username, or add a PGN file" width="100%">
</picture>

</div>

## How it works

1. **Bring your games.** Type your chess.com or Lichess username, or add a PGN file.
2. **See your gaps.** Stockfish checks every move, and the report ranks what costs you the most.
3. **Fix them.** You get a plan built from your own positions, with puzzles that match your mistakes.

## A look inside

<table>
<tr>
<td width="50%" valign="top">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/report-dark.webp">
  <img src="docs/images/report-light.webp" alt="The gap report, showing the most costly habit with a position from the player’s own game" width="100%">
</picture>

**Your gap report**<br>
Your costliest habits, ranked, each shown in a position from your own games.

</td>
<td width="50%" valign="top">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/plan-dark.webp">
  <img src="docs/images/plan-light.webp" alt="The training plan, with one exercise for today and a path of steps" width="100%">
</picture>

**Your plan**<br>
One thing to do today, and the path of exercises behind it.

</td>
</tr>
<tr>
<td width="50%" valign="top">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/find-the-move-dark.webp">
  <img src="docs/images/find-the-move-light.webp" alt="Find the move: the player has found the best move and the page says why it works" width="100%">
</picture>

**Find the move**<br>
Go back to the moment it went wrong, find the better move, and read why it works.

</td>
<td width="50%" valign="top">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/puzzles-dark.webp">
  <img src="docs/images/puzzles-light.webp" alt="A puzzle picked for the player, with the coach Pip beside the board" width="100%">
</picture>

**Puzzles picked for you**<br>
Over 42,000 Lichess puzzles, chosen to match your mistakes and your rating.

</td>
</tr>
<tr>
<td width="50%" valign="top">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/review-dark.webp">
  <img src="docs/images/review-light.webp" alt="The game review, with a blunder marked on the board and the engine’s lines" width="100%">
</picture>

**Game review**<br>
Every move marked from brilliant to blunder, with an accuracy for both sides.

</td>
<td width="50%" valign="top">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/openings-dark.webp">
  <img src="docs/images/openings-light.webp" alt="The openings page, with the results and usual line of each opening the player plays" width="100%">
</picture>

**Openings**<br>
How your openings score, where they go wrong, and how to repair them.

</td>
</tr>
</table>

There is also an endgame course, a middlegame page, an analysis board, and a way to play your lost positions
out against Stockfish. Pip, the coach, can guide you through a position when you are stuck.

<sub>The screenshots use example games made for this page, not a real player's.</sub>

## Your games stay with you

The analysis runs on your own device, and your results are saved only in your browser. There are no accounts,
cookies or ads. Page visits are counted without recording who made them. The
[privacy page](https://gapfinder-murex.vercel.app/privacy.html) has the details.

## Run it yourself

The site is plain HTML, CSS and JavaScript, with no build step. You need `curl` and Python 3.

```bash
git clone https://github.com/dosbenq/chessbot.git
cd chessbot
sh scripts/fetch_stockfish.sh              # downloads the analysis engine
python3 -m http.server -d site 8000        # then open http://localhost:8000
```

## What's in this repository

| Folder | What it holds |
|---|---|
| [`site/`](site/) | The Gapfinder website |
| [`docs/site/`](docs/site/) | How the site works: [finding gaps](docs/site/gaps.md), [matching puzzles](docs/site/puzzles.md), [design](docs/site/design.md), [hosting](docs/site/hosting.md) |
| [`core/`](core/) and [`chessbot/`](chessbot/) | Our own chess engine, which also plays on Lichess as a bot |
| [`results/`](results/) | The engine's match records |

**About the engine.** Gapfinder began as a project to build a chess engine, and that work continues here. Every
change to it is judged by matches. See [the engine's story and results](docs/engine.md).

## Contributing

Found a bug, or have an idea? [Open an issue](https://github.com/dosbenq/chessbot/issues). People decide what gets
built, and AI agents write the code and review each other's work, following the rules in [AGENTS.md](AGENTS.md).

## Credits

- [Stockfish](https://stockfishchess.org) analyses the games, through [stockfish.js](https://github.com/nmrugg/stockfish.js) (GPL-3.0).
- The puzzles come from the [Lichess puzzle database](https://database.lichess.org/#puzzles) (CC0).
- The default pieces are by [Colin M.L. Burnett](https://en.wikipedia.org/wiki/User:Cburnett) (GPLv2+).
- Chess rules on the site come from [chess.js](https://github.com/jhlywa/chess.js).

Gapfinder is an independent project and is not affiliated with chess.com or Lichess.
