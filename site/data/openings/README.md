# Opening names

`names.js` maps the first moves of a game to an ECO code and an opening name,
for example `C50`, "Italian Game", `e4 e5 Nf3 Nc6 Bc4`. The openings page uses it
to say which opening a player's game was in.

* Source: the `a.tsv` to `e.tsv` tables of
  [lichess-org/chess-openings](https://github.com/lichess-org/chess-openings),
  released into the public domain under CC0 1.0. Thank you to the Lichess
  contributors who maintain them. See `LICENSE`.
* Generated with `node site/js/openings/build-names.mjs <folder with the five files>`.
* The move sequences are lookup keys for naming a game. They are not moves to
  play and there are no scores or evaluations here, in line with the fair-play
  rules in `AGENTS.md`. The engine never reads this file to choose a move.
