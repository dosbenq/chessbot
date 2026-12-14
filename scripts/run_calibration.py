"""Measure a calibration level, summarise levels, or compare UCI throughput.

Examples::

    .venv/bin/python scripts/run_calibration.py --a 'uci:core/chessbot-core@nodes=20000' \
        --stockfish-elo 1600 --stockfish-nodes 100000 --games 200 --out level1600.json
    .venv/bin/python scripts/run_calibration.py summarize level1400.json level1600.json level1900.json
    .venv/bin/python scripts/run_calibration.py speed \
        'uci:core/chessbot-core@nodes=150000' 'uci:stash-14@nodes=150000' \
        'uci:stash-20.0.1@nodes=150000' 'uci:stash-28.0@nodes=150000@Threads=1' \
        --out speed.json

The Stockfish shortcut expands to an explicit uci: spec. For a local core
binary, run from the repository root and use a relative path in --a; the
report keeps a portable label and never publishes a machine-specific path.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import statistics
import subprocess
import sys
import time
from collections.abc import Sequence
from functools import partial
from pathlib import Path

import chess
import chess.engine

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from chessbot.arena.calibration import (  # noqa: E402
    calibration_report, public_spec, summarize_scale, validate_level,
)
from chessbot.arena.match import play_match  # noqa: E402
from chessbot.arena.openings import select_openings  # noqa: E402
from chessbot.arena.references import EngineStartError, UciPlayer  # noqa: E402
from chessbot.arena.spec import SpecError, build_player  # noqa: E402


class _CalibrationPlayer(UciPlayer):
    eval_sha256: str | None = None
    expected_eval_sha256: str | None = None

    def _typed_options(self, engine: chess.engine.SimpleEngine) -> dict[str, object]:
        options = super()._typed_options(engine)
        if engine.id.get("name") != "chessbot-core":
            return options
        # Keep python-chess from reapplying defaults under the advertised names
        # when the same options were requested with different casing.
        declared = engine.options
        options = {declared[key].name if key in declared else key: value for key, value in options.items()}
        eval_file = options.get("EvalFile")
        if eval_file is None:
            return options
        value = str(eval_file)
        if "\n" in value or "\r" in value:
            raise ValueError("chessbot-core EvalFile cannot contain line breaks")
        # The core assembles the path from whitespace-delimited UCI words.
        path = " ".join(re.findall(r"\S+", value, flags=re.ASCII))
        if path in ("", "<empty>"):
            return options
        try:
            network = Path(path)
            if not network.is_file():
                raise ValueError("chessbot-core EvalFile must name a readable file")
            with network.open("rb") as handle:
                digest = hashlib.file_digest(handle, "sha256").hexdigest()
            if self.expected_eval_sha256 is not None:
                if digest != self.expected_eval_sha256:
                    raise ValueError("chessbot-core EvalFile changed since calibration started")
                return options
            # A rejected load prints an error and leaves classic evaluation active.
            # Capture the core's response directly since python-chess can miss it.
            probe = subprocess.run(self.argv, input=f"uci\nsetoption name EvalFile value {path}\nisready\nquit\n",
                                   capture_output=True, encoding="utf-8", errors="replace", timeout=engine.timeout)
        except (OSError, subprocess.TimeoutExpired) as exc:
            raise ValueError("could not verify chessbot-core EvalFile") from exc
        lines = probe.stdout.splitlines()
        if probe.returncode or "readyok" not in lines or any(line.startswith("info string error ") for line in lines):
            raise ValueError("chessbot-core rejected EvalFile")
        self.eval_sha256 = digest
        return options


def _calibration_player(spec: str, expected_eval_sha256: str | None = None) -> _CalibrationPlayer:
    player = build_player(spec)
    if not isinstance(player, UciPlayer):
        raise ValueError("calibration players must use uci: specs")
    if player.limit.nodes is None or player.limit.depth is not None:
        raise ValueError("calibration requires an explicit node limit for each player")
    calibration_player = _CalibrationPlayer(player.argv, player.options, player.limit, player.name)
    calibration_player.expected_eval_sha256 = expected_eval_sha256
    return calibration_player


def _identity(spec: str) -> dict:
    player = _calibration_player(spec)
    safe_options = dict(s.split("=", 1) for s in player.name.split("@")[1:] if not s.startswith("nodes="))
    try:
        engine = player.start_engine()
        name = engine.id.get("name")
        if not isinstance(name, str) or not name.strip():
            raise ValueError("UCI engine did not report an id name")
        # UCI id author can contain a personal handle. Only the engine's name
        # identifies the build in a public calibration report.
        name = name.replace("\\", "/").rsplit("/", 1)[-1]
        identity = {"uci_id": {"name": name},
                    "limit": {"nodes": player.limit.nodes}, "options": safe_options}
        if player.eval_sha256 is not None:
            identity["eval_sha256"] = player.eval_sha256
        return identity
    finally:
        player.close()


def _git_commit() -> str | None:
    result = subprocess.run(["git", "rev-parse", "HEAD"], cwd=Path(__file__).resolve().parents[1],
                            text=True, capture_output=True, check=False)
    return result.stdout.strip() if result.returncode == 0 else None


def _write(report: dict, path: str | None) -> None:
    body = json.dumps(report, indent=2, allow_nan=False) + "\n"
    if path:
        Path(path).write_text(body, encoding="utf-8")
    else:
        print(body, end="")


def measure_speed(specs: Sequence[str], *, rounds: int = 8, positions: int = 8,
                  seed: int = 601) -> dict:
    """Interleave node-limited UCI searches to compare observed throughput.

    Each round resets the engines' game tokens, warms each on the start
    position at 5,000 nodes, then searches the same opening positions. The
    interleaving and JSON fields match the original exploratory measurement.
    Timings depend on machine load and are not playing-strength ratings.
    """
    if len(specs) < 2:
        raise ValueError("speed measurement needs at least two UCI specs")
    for label, value in (("rounds", rounds), ("positions", positions)):
        if type(value) is not int or value < 1:
            raise ValueError(f"{label} must be a positive integer")
    if type(seed) is not int:
        raise ValueError("seed must be an integer")
    safe_specs = [public_spec(spec) for spec in specs]
    if len(set(safe_specs)) != len(safe_specs):
        raise ValueError("speed measurement needs distinct player specs")
    boards = []
    for line in select_openings(positions, seed):
        board = chess.Board()
        for move in line:
            board.push_uci(move)
        boards.append(board)
    players: list[_CalibrationPlayer] = []
    result = {"specs": safe_specs, "positions": positions, "seed": seed,
              "cpus": os.cpu_count(), "rounds": []}
    try:
        players.extend(_calibration_player(spec) for spec in specs)
        engines = [player.start_engine() for player in players]
        digests = [player.eval_sha256 for player in players]
        if any(digest is not None for digest in digests):
            result["eval_sha256"] = digests
        names = []
        for engine in engines:
            name = engine.id.get("name")
            if not isinstance(name, str) or not name:
                raise ValueError("a UCI engine did not report an id name")
            names.append(name.replace("\\", "/").rsplit("/", 1)[-1])
        result["names"] = names
        for round_index in range(rounds):
            load = os.getloadavg()[0]
            elapsed = [0.0] * len(players)
            counts = [0] * len(players)
            # Fresh game token per round; retain each engine's hash within it.
            for player, engine in zip(players, engines, strict=True):
                player.new_game()
                engine.play(chess.Board(), chess.engine.Limit(nodes=5000), game=player._game_token)
            for board_index, board in enumerate(boards):
                for slot in range(len(players)):
                    index = (round_index + board_index + (slot if round_index % 2 == 0 else -slot)) % len(players)
                    player = players[index]
                    start = time.perf_counter()
                    answer = engines[index].play(board, player.limit, game=player._game_token,
                                                 info=chess.engine.INFO_BASIC)
                    elapsed[index] += time.perf_counter() - start
                    if answer.move not in board.legal_moves:
                        raise ValueError(f"{safe_specs[index]} returned an illegal move in speed measurement")
                    nodes = answer.info.get("nodes")
                    if type(nodes) is not int or nodes < 1:
                        raise ValueError(f"{safe_specs[index]} did not report a valid node count")
                    counts[index] += nodes
            nps = [round(count / seconds) for count, seconds in zip(counts, elapsed, strict=True)]
            if nps[0] < 1:
                raise ValueError(f"{safe_specs[0]} reported no measurable throughput")
            result["rounds"].append({"load": round(load, 2), "nodes": counts,
                                     "seconds": [round(seconds, 6) for seconds in elapsed], "nps": nps})
        result["ratios"] = []
        for index in range(len(players)):
            ratios = [row["nps"][index] / row["nps"][0] for row in result["rounds"]]
            result["ratios"].append({"median": statistics.median(ratios),
                                     "minimum": min(ratios), "maximum": max(ratios)})
        json.dumps(result, allow_nan=False)
        return result
    finally:
        for player in players:
            player.close()


def main(argv: list[str] | None = None) -> int:
    argv = list(sys.argv[1:] if argv is None else argv)
    if argv and argv[0] == "speed":
        parser = argparse.ArgumentParser(description="Interleaved UCI throughput measurement")
        parser.add_argument("specs", nargs="+", help="two or more node-limited uci: player specs")
        parser.add_argument("--rounds", type=int, default=8)
        parser.add_argument("--positions", type=int, default=8)
        parser.add_argument("--seed", type=int, default=601)
        parser.add_argument("--out", help="speed JSON path (default: stdout)")
        args = parser.parse_args(argv[1:])
        try:
            _write(measure_speed(args.specs, rounds=args.rounds, positions=args.positions,
                                 seed=args.seed), args.out)
        except (SpecError, EngineStartError, chess.engine.EngineError, OSError, ValueError,
                ZeroDivisionError) as exc:
            parser.exit(2, f"calibration speed: {exc}\n")
        return 0
    if argv and argv[0] == "summarize":
        parser = argparse.ArgumentParser(description="Summarise level reports from one opponent scale")
        parser.add_argument("reports", nargs="+", help="one-level calibration JSON files")
        parser.add_argument("--out", help="summary JSON path (default: stdout)")
        args = parser.parse_args(argv[1:])
        try:
            reports = [json.loads(Path(path).read_text(encoding="utf-8")) for path in args.reports]
            _write(summarize_scale(reports), args.out)
        except (OSError, ValueError, KeyError, TypeError) as exc:
            parser.exit(2, f"calibration: {exc}\n")
        return 0

    parser = argparse.ArgumentParser(description="Measure one fixed-node UCI-vs-UCI calibration level")
    parser.add_argument("--a", required=True, help="subject uci: spec with @nodes=N")
    opponent = parser.add_mutually_exclusive_group(required=True)
    opponent.add_argument("--b", help="opponent uci: spec with explicit limit and options")
    opponent.add_argument("--stockfish-elo", type=int, help="Stockfish UCI_Elo convenience level")
    parser.add_argument("--stockfish-command", default="stockfish", help="bare command or relative executable")
    parser.add_argument("--stockfish-nodes", type=int, help="required with --stockfish-elo")
    parser.add_argument("--scale", help="opponent scale label (required with --b and --level)")
    parser.add_argument("--level", type=int, help="opponent level in --b; enables a scale rating")
    parser.add_argument("--games", type=int, default=200, help="even game count, both colours per opening")
    parser.add_argument("--workers", type=int, default=1)
    parser.add_argument("--seed", type=int, default=0)
    parser.add_argument("--max-plies", type=int, default=300)
    parser.add_argument("--out", help="write strict JSON to this file (default: stdout)")
    args = parser.parse_args(argv)
    if args.max_plies < 1:
        parser.error("--max-plies must be positive")

    if args.stockfish_elo is not None:
        if args.stockfish_nodes is None or args.stockfish_nodes < 1:
            parser.error("--stockfish-elo requires --stockfish-nodes >= 1")
        if args.level is not None:
            parser.error("--level is implied by --stockfish-elo")
        b = (f"uci:{args.stockfish_command}@nodes={args.stockfish_nodes}"
             f"@UCI_LimitStrength=true@UCI_Elo={args.stockfish_elo}@Threads=1@Hash=16")
        level = args.stockfish_elo
        scale = args.scale or "Stockfish UCI_Elo"
    else:
        if args.stockfish_nodes is not None or args.stockfish_command != "stockfish":
            parser.error("Stockfish flags require --stockfish-elo")
        b, level, scale = args.b, args.level, args.scale
        if level is not None and not scale:
            parser.error("--level requires --scale")
        scale = scale or "unlabelled opponent scale"
    try:
        public_spec(args.a)
        public_b = public_spec(b)
        validate_level(public_b, level)
        if not scale.strip():
            raise ValueError("opponent scale cannot be blank")
        # A long match can outlive a checkout update. Identify the starting revision.
        revision = _git_commit()
        a_info, b_info = _identity(args.a), _identity(b)
        a_player, b_player = [partial(_calibration_player, spec, info.get("eval_sha256"))
                              if info["uci_id"]["name"] == "chessbot-core" else spec
                              for spec, info in ((args.a, a_info), (b, b_info))]
        match = play_match(a_player, b_player, games=args.games, workers=args.workers,
                           max_plies=args.max_plies, seed=args.seed)
        version = b_info["uci_id"].get("name")
        report = calibration_report(
            match, a_spec=args.a, b_spec=b, opponent_scale=scale,
            opponent_level=level, opponent_version=version,
            metadata={"git_commit": revision, "seed": args.seed, "workers": args.workers,
                      "subject": a_info, "opponent": b_info,
                      "stockfish_weakening_randomized":
                          any(k.casefold() == "uci_limitstrength" and v == "true"
                              for k, v in b_info["options"].items())},
        )
        _write(report, args.out)
    except (SpecError, EngineStartError, OSError, ValueError) as exc:
        parser.exit(2, f"calibration: {exc}\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
