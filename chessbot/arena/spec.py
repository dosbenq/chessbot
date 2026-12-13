"""Build a player from a short text spec, so scripts and worker processes can
describe players with plain strings (strings pickle; live engine objects don't).

Grammar::

    random                       random mover, seed 0
    random:seed=7                random mover with another seed
    greedy                       one-ply material-greedy mover
    engine:depth=3               our engine, fixed search depth
    engine:nodes=20000           our engine, fixed node budget
    engine:nodes=20000,eval=nn   our engine with the trained evaluation network
    engine:depth=4,eval=hce      our engine with hand-written evaluation (the default)
    uci:<command>@depth=8        external UCI engine; command may contain spaces
    uci:<command>@nodes=50000@Threads=1@UCI_Elo=1500
                                 every @key=value after the command is either a
                                 limit (depth, nodes) or a UCI option

The spec string itself becomes the player's name, so result tables show exactly
what was run. The exception is ``uci:``: its name is the executable's base name
plus the limits and options (``uci:stockfish@depth=8@Threads=1``), never a
directory, because results are published.
"""

from __future__ import annotations

import chess.engine

from chessbot.player import Player

from .references import GreedyPlayer, RandomPlayer, UciPlayer


class SpecError(ValueError):
    """The player spec is malformed or cannot be built."""


def _parse_params(text: str, allowed: set[str], spec: str) -> dict[str, int]:
    params: dict[str, int] = {}
    for part in filter(None, (p.strip() for p in text.split(","))):
        key, sep, value = part.partition("=")
        if not sep or key not in allowed:
            raise SpecError(f"bad parameter {part!r} in spec {spec!r} (allowed: {', '.join(sorted(allowed))})")
        try:
            params[key] = int(value)
        except ValueError:
            raise SpecError(f"parameter {key} in spec {spec!r} must be an integer") from None
        if params[key] < (0 if key == "seed" else 1):
            raise SpecError(f"parameter {key} in spec {spec!r} is out of range")
    return params


def build_player(spec: str) -> Player:
    """Create the player described by ``spec`` (see module docstring)."""
    kind, _, rest = spec.partition(":")
    if kind == "random":
        params = _parse_params(rest, {"seed"}, spec)
        return RandomPlayer(seed=params.get("seed", 0), name=spec)
    if kind == "greedy":
        if rest:
            raise SpecError(f"greedy takes no parameters: {spec!r}")
        return GreedyPlayer(name=spec)
    if kind == "engine":
        evaluation = "hce"
        seen_evaluation = False
        numeric_parts = []
        for part in rest.split(","):
            key, sep, value = part.strip().partition("=")
            if key == "eval" and sep:
                if seen_evaluation:
                    raise SpecError(f"duplicate eval parameter in spec {spec!r}")
                seen_evaluation = True
                if value not in {"hce", "nn"}:
                    raise SpecError(f"unknown eval {value!r} in spec {spec!r} (choose hce or nn)")
                evaluation = value
            else:
                numeric_parts.append(part)
        params = _parse_params(",".join(numeric_parts), {"depth", "nodes"}, spec)
        if not params:
            raise SpecError(f"engine spec needs depth= or nodes=: {spec!r}")
        try:
            # Lazy on purpose: the arena must work before the engine exists.
            from chessbot.engine import EnginePlayer
        except ImportError as exc:
            raise SpecError(
                f"cannot build {spec!r}: chessbot.engine.EnginePlayer is not available ({exc})"
            ) from exc
        if evaluation == "nn":
            from zipfile import BadZipFile

            try:
                from chessbot.nn.infer import NetworkEvaluator
            except ImportError as exc:
                raise SpecError(f"cannot build {spec!r}: neural evaluation is unavailable ({exc})") from exc
            evaluator = NetworkEvaluator()
            try:
                evaluator.parameter_count  # validate the bundled weights before starting a match or browser
            except (ImportError, OSError, ValueError, BadZipFile) as exc:
                raise SpecError(f"cannot build {spec!r}: neural weights {evaluator.weights_path} are unavailable ({exc})") from exc
            return EnginePlayer(depth=params.get("depth"), nodes=params.get("nodes"), name=spec,
                                evaluate=evaluator)
        return EnginePlayer(depth=params.get("depth"), nodes=params.get("nodes"), name=spec)
    if kind == "uci":
        command, *extras = rest.split("@")
        if not command.strip():
            raise SpecError(f"uci spec needs a command: {spec!r}")
        limit: dict[str, int] = {}
        options: dict[str, str] = {}
        for extra in extras:
            key, sep, value = extra.partition("=")
            if not sep or not key:
                raise SpecError(f"bad @key=value part {extra!r} in spec {spec!r}")
            if key in ("depth", "nodes"):
                try:
                    limit[key] = int(value)
                except ValueError:
                    raise SpecError(f"{key} in spec {spec!r} must be an integer") from None
                if limit[key] < 1:
                    raise SpecError(f"{key} in spec {spec!r} must be positive")
            else:
                options[key] = value
        if not limit:
            raise SpecError(f"uci spec needs @depth=N or @nodes=N (no hidden default limit): {spec!r}")
        return UciPlayer(command.strip(), options, chess.engine.Limit(**limit))
    raise SpecError(f"unknown player spec {spec!r}; expected random, greedy, engine:... or uci:...")
