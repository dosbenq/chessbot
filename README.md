# chessbot

A chess engine built in stages, where every change is judged by one number:
**Elo, measured in matches.**

The project is also an experiment in running software like a product team with
AI agents. Humans write the issues and decide what ships. Agents solve the
issues and review each other's pull requests. See [AGENTS.md](AGENTS.md).

## Roadmap

| Milestone | Goal | How we know it worked |
|---|---|---|
| 1. Classical baseline | Alpha-beta search with a hand-written evaluation, plus an arena that measures Elo | A reproducible Elo ladder: random mover, greedy player, engine at several depths |
| 2. Learned evaluation | Train a neural network to evaluate positions and plug it into the search | The neural version beats the baseline by a margin whose 95% interval excludes zero |
| 3. Public rating | Calibrate against rated opponents and run as a Lichess bot | A public rating anyone can check |

## Results

Nothing measured yet. The baseline ladder will be published here when
milestone 1 closes.

## Running it

```bash
uv sync
uv run pytest -q
```
