"""Experiment #57 stage 1: overconfidence diagnosis, candidate comparison, and v2 vs v1 match.

All commands run with NumPy + python-chess only (no PyTorch dependency at play or analysis time).
Summaries go to ``results/network-v2/``; PGNs go to ``--out`` (git-ignored).

    uv run python scripts/run_network_experiment.py diagnose --data-dir data
    uv run python scripts/run_network_experiment.py speed --v2 chessbot/nn/weights/eval_net_v2.npz
    uv run python scripts/run_network_experiment.py sanity --v2 chessbot/nn/weights/eval_net_v2.npz --workers 4
    uv run python scripts/run_network_experiment.py match decide --v2 chessbot/nn/weights/eval_net_v2.npz --n 20000 --v2-nodes M --games 256 --workers 8
    uv run python scripts/run_network_experiment.py analyze-pgn --pgn results/network-v2/decide-n20000-mM.pgn --v2 chessbot/nn/weights/eval_net_v2.npz --n 20000 --v2-nodes M --workers 8
    uv run python scripts/run_network_experiment.py report
"""

from __future__ import annotations

import argparse
import json
import math
import multiprocessing
import os
import platform
import random
import statistics
import subprocess
import sys
import time
from collections import Counter
from concurrent.futures import ProcessPoolExecutor
from functools import partial
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import chess  # noqa: E402
import chess.pgn  # noqa: E402
import numpy as np  # noqa: E402

from chessbot.arena.elo import score_to_elo  # noqa: E402
from chessbot.arena.match import (  # noqa: E402
    DEFAULT_MAX_PLIES,
    GameResult,
    count_forfeits,
    play_match,
    tally,
    write_pgn,
)
from chessbot.nn.dataset import DATASET_DIRNAME, Split, load_split  # noqa: E402
from chessbot.nn.features import NUM_FEATURES  # noqa: E402
from chessbot.nn.infer import OUT_SCALE, NetworkEvaluator, load_weights  # noqa: E402

DEFAULT_K = OUT_SCALE  # 400.0 cp, matches chessbot.nn.model.DEFAULT_K without importing PyTorch

RESULTS = Path("results/network-v2")
V1_WEIGHTS = Path("chessbot/nn/weights/eval_net.npz")
SEED_POSITIONS = 12345
PIECE_CP = np.array([100.0, 300.0, 300.0, 500.0, 900.0, 0.0], dtype=np.float32)
BOARD_PIECE_CP = {
    chess.PAWN: 100,
    chess.KNIGHT: 300,
    chess.BISHOP: 300,
    chess.ROOK: 500,
    chess.QUEEN: 900,
    chess.KING: 0,
}


def material_diff_cp(x: np.ndarray) -> np.ndarray:
    """Plain material count (100/300/300/500/900) in cp, side to move minus other side, from features."""
    total = np.zeros(len(x), dtype=np.float32)
    for view, sign in ((0, 1.0), (1, -1.0)):
        idx = x[:, view].astype(np.int32)
        real = idx < NUM_FEATURES
        piece = np.minimum((idx % 384) // 64, 5)
        own = real & (idx < 384)
        total += sign * (PIECE_CP[piece] * own).sum(axis=1)
    return total


def board_material_diff_cp(board: chess.Board, color: chess.Color) -> int:
    """Plain 100/300/300/500/900 material balance in cp from ``color``'s perspective."""
    diff = 0
    for pt, val in BOARD_PIECE_CP.items():
        if val == 0:
            continue
        ours = chess.popcount(board.pieces_mask(pt, color))
        theirs = chess.popcount(board.pieces_mask(pt, not color))
        diff += val * (ours - theirs)
    return diff


# --------------------------------------------------------------------------- held-out evaluation (NumPy only)


def _predict_numpy(arrays: dict[str, np.ndarray], x: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Vectorized NumPy evaluation matching ``NetworkEvaluator`` on prepared index arrays ``(N, 2, 32)``."""
    ft_w = arrays["ft_weight"]  # (768, H)
    ft_b = arrays["ft_bias"]  # (H,)
    out_w = arrays["out_weight"]  # (2H,)
    out_b = float(arrays["out_bias"][0])
    hidden = ft_b.shape[0]
    w_pad = np.vstack([ft_w, np.zeros((1, hidden), dtype=np.float32)])
    w_us, w_them = out_w[:hidden], out_w[hidden:]

    n = len(x)
    preds = np.empty(n, dtype=np.float32)
    preds_flip = np.empty(n, dtype=np.float32)
    for start in range(0, n, 32768):
        end = min(start + 32768, n)
        chunk = x[start:end]
        acc_us = np.clip(w_pad[chunk[:, 0]].sum(axis=1) + ft_b, 0.0, 1.0)
        acc_them = np.clip(w_pad[chunk[:, 1]].sum(axis=1) + ft_b, 0.0, 1.0)
        preds[start:end] = OUT_SCALE * (acc_us @ w_us + acc_them @ w_them + out_b)
        preds_flip[start:end] = OUT_SCALE * (acc_them @ w_us + acc_us @ w_them + out_b)
    return preds, preds_flip


def evaluate_weights_numpy(
    weights_path: str | Path,
    split: Split,
    k: float = DEFAULT_K,
    limit: int | None = None,
) -> dict:
    """Evaluate a weights file on held-out ``split`` across material & compensation slices."""
    arrays = load_weights(weights_path)
    n = len(split) if limit is None else min(limit, len(split))
    x = np.asarray(split.x[:n])
    y = np.asarray(split.y[:n], dtype=np.float32)
    mat = material_diff_cp(x)
    preds, preds_flip = _predict_numpy(arrays, x)

    rp = 1.0 / (1.0 + np.exp(-np.clip(preds, -80.0 * k, 80.0 * k) / k))
    ry = 1.0 / (1.0 + np.exp(-np.clip(y, -80.0 * k, 80.0 * k) / k))
    sq = (rp - ry) ** 2
    ab = np.abs(preds - y)
    sq_cp = (preds - y) ** 2
    stm_sum = preds + preds_flip
    comp = y - mat

    def summarize(mask: np.ndarray) -> dict:
        cnt = int(mask.sum())
        if cnt == 0:
            return {"n": 0}
        return {
            "n": cnt,
            "share_pct": round(100.0 * cnt / n, 2),
            "loss": round(float(sq[mask].mean()), 6),
            "mae_cp": round(float(ab[mask].mean()), 2),
            "rmse_cp": round(float(np.sqrt(sq_cp[mask].mean())), 2),
            "mean_mat_cp": round(float(mat[mask].mean()), 1),
            "mean_y_cp": round(float(y[mask].mean()), 1),
            "mean_pred_cp": round(float(preds[mask].mean()), 1),
            "bias_cp": round(float((preds[mask] - y[mask]).mean()), 1),
            "pred_ge500_pct": round(float(100.0 * (preds[mask] >= 500.0).mean()), 3),
            "pred_ge500_while_y_le0_pct": round(
                float(100.0 * ((preds[mask] >= 500.0) & (y[mask] <= 0.0)).mean()), 3
            ),
        }

    slices = {
        "overall": summarize(np.ones(n, dtype=bool)),
        "behind_all": summarize(mat < 0),
        "behind_6plus": summarize(mat <= -600),
        "behind_3to5": summarize((mat > -600) & (mat <= -300)),
        "behind_1to2": summarize((mat > -300) & (mat < 0)),
        "behind_3plus": summarize(mat <= -300),
        "level": summarize(mat == 0),
        "ahead_all": summarize(mat > 0),
        "ahead_3plus": summarize(mat >= 300),
        "behind_no_comp": summarize((mat < 0) & (comp < 100)),
        "behind_mod_comp": summarize((mat < 0) & (comp >= 100) & (comp < 300)),
        "behind_strong_comp": summarize((mat < 0) & (comp >= 300) & (comp < 600)),
        "behind_huge_comp": summarize((mat < 0) & (comp >= 600)),
        "behind_3plus_sac_comp": summarize((mat <= -300) & (y >= 0)),
        "behind_3plus_losing": summarize((mat <= -300) & (y <= -300)),
    }
    return {
        "weights": Path(weights_path).name,
        "split": split.name,
        "n": n,
        "slices": slices,
        "stm_offset_mean_cp": round(float(stm_sum.mean()), 2),
        "stm_offset_median_cp": round(float(np.median(stm_sum)), 2),
        "pred_ge500_behind_count": int(((preds >= 500.0) & (mat < 0)).sum()),
        "pred_ge500_behind_3plus_count": int(((preds >= 500.0) & (mat <= -300)).sum()),
        "y_ge500_behind_3plus_count": int(((y >= 500.0) & (mat <= -300)).sum()),
    }


def cmd_diagnose(args) -> int:
    split = load_split(args.data_dir, args.split, mmap=True, dataset_dirname=args.dataset_dirname)
    paths = args.weights or [str(V1_WEIGHTS)]
    evaluations = [evaluate_weights_numpy(p, split, limit=args.limit) for p in paths]
    out = {
        "split": args.split,
        "n": evaluations[0]["n"],
        "models": evaluations,
    }
    RESULTS.mkdir(parents=True, exist_ok=True)
    out_json = Path(args.out_json) if args.out_json else RESULTS / "diagnosis.json"
    out_json.write_text(json.dumps(out, indent=2) + "\n", encoding="utf-8")

    lines = [
        f"# Held-out overconfidence diagnosis ({args.split}, n={out['n']:,})",
        "",
    ]
    for m in evaluations:
        s = m["slices"]
        lines += [
            f"## {m['weights']}",
            "",
            f"- STM offset `pred(us, them) + pred(them, us)`: mean {m['stm_offset_mean_cp']:+.2f} cp, "
            f"median {m['stm_offset_median_cp']:+.2f} cp",
            f"- `pred >= +500` while behind in material (`mat < 0`): {m['pred_ge500_behind_count']:,} "
            f"(down >= 3 pawns: {m['pred_ge500_behind_3plus_count']:,}; labels with `y >= +500` & `mat <= -300`: "
            f"{m['y_ge500_behind_3plus_count']:,})",
            "",
            "| Slice | n | Share | Loss | MAE cp | RMSE cp | Mean mat | Mean y | Mean pred | Bias cp | `pred>=500` |",
            "|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|",
        ]
        for key, d in s.items():
            if d["n"] == 0:
                continue
            lines.append(
                f"| `{key}` | {d['n']:,} | {d['share_pct']:.2f}% | {d['loss']:.6f} | {d['mae_cp']:.1f} | "
                f"{d['rmse_cp']:.1f} | {d['mean_mat_cp']:+.1f} | {d['mean_y_cp']:+.1f} | {d['mean_pred_cp']:+.1f} | "
                f"{d['bias_cp']:+.1f} | {d['pred_ge500_pct']:.2f}% |"
            )
        lines.append("")
    text = "\n".join(lines)
    out_md = out_json.with_suffix(".md")
    out_md.write_text(text, encoding="utf-8")
    print(text)
    return 0


# --------------------------------------------------------------------------- players & intervals


def make_engine(weights_path: str | None, name: str, nodes: int | None = None, depth: int | None = None):
    """Picklable factory for ``EnginePlayer`` backed by ``NetworkEvaluator(weights_path)``."""
    from chessbot.engine import EnginePlayer

    evaluator = NetworkEvaluator(weights_path)
    player = EnginePlayer(depth=depth, nodes=nodes, name=name, evaluate=evaluator)
    assert isinstance(player._searcher.evaluate, NetworkEvaluator), "player is not using NetworkEvaluator"
    return player


def limit_label(nodes: int | None, depth: int | None) -> str:
    return f"d{depth}" if depth is not None else f"n{nodes}"


def nn_player(weights_path: str | Path, label: str, nodes: int | None = None, depth: int | None = None):
    name = f"{label}-{limit_label(nodes, depth)}"
    return partial(make_engine, str(weights_path), name, nodes, depth)


def t_quantile_975(df: int) -> float:
    """97.5% point of Student's t (Cornish-Fisher series; error below 1e-4 for df >= 30)."""
    z = 1.959963984540054
    return (
        z
        + (z**3 + z) / (4 * df)
        + (5 * z**5 + 16 * z**3 + 3 * z) / (96 * df**2)
        + (3 * z**7 + 19 * z**5 + 17 * z**3 - 15 * z) / (384 * df**3)
    )


def per_opening_scores(games: list[GameResult], name: str) -> list[float]:
    by_opening: dict[int, list[float]] = {}
    for g in games:
        by_opening.setdefault(g.opening_index, []).append(g.score_for(name))
    return [sum(v) / len(v) for _, v in sorted(by_opening.items())]


def paired_interval(scores: list[float]) -> dict:
    n = len(scores)
    mean = sum(scores) / n
    sd = statistics.stdev(scores) if n > 1 else 0.0
    half = t_quantile_975(max(1, n - 1)) * sd / math.sqrt(n) if n > 1 else 0.0
    return {
        "openings": n,
        "mean_score": round(mean, 5),
        "sd": round(sd, 5),
        "score_low": round(mean - half, 5),
        "score_high": round(mean + half, 5),
        "elo": round(score_to_elo(mean), 1),
        "low": round(score_to_elo(max(0.0, mean - half)), 1),
        "high": round(score_to_elo(min(1.0, mean + half)), 1),
    }




def _fmt_bound(value: float | None, spec: str, inf: str) -> str:
    return inf if value is None else format(value, spec)


def _fmt_interval(low: float | None, high: float | None, spec: str) -> str:
    """``[lo, hi]``; an unmeasured end (``None``) is open: ``(-inf, hi]`` or ``[lo, +inf)``."""
    left, right = ("(" if low is None else "["), (")" if high is None else "]")
    return f"{left}{_fmt_bound(low, spec, '-inf')}, {_fmt_bound(high, spec, '+inf')}{right}"


def _fmt_point(est: dict, spec: str) -> str:
    """Point estimate of an Elo dict; an unmeasured one reads ``> low``, ``< high`` or ``undetermined``."""
    if est["elo"] is not None:
        return format(est["elo"], spec)
    if est["high"] is None and est["low"] is not None:
        return f"> {est['low']:{spec}}"
    if est["low"] is None and est["high"] is not None:
        return f"< {est['high']:{spec}}"
    return "undetermined"


def _fmt_est(est: dict, spec: str) -> str:
    """``point [lo, hi]`` with open ends handled."""
    return f"{_fmt_point(est, spec)} {_fmt_interval(est['low'], est['high'], spec)}"


def _widest(a: float | None, b: float | None, pick) -> float | None:
    """``min`` / ``max`` of two interval ends where ``None`` (open) is the widest."""
    return None if a is None or b is None else pick(a, b)


def _git(*args: str) -> subprocess.CompletedProcess:
    return subprocess.run(["git", *args], capture_output=True, text=True)


def head_commit() -> str:
    r = _git("rev-parse", "HEAD")
    return r.stdout.strip() if r.returncode == 0 else "unknown"


# --------------------------------------------------------------------------- lost-game overconfidence check


def _replay_one_lost_game(task: tuple) -> dict:
    """Replay one lost game deterministically to collect search scores and material balances."""
    game, player_name, weights_path, nodes, depth = task
    player = make_engine(weights_path, player_name, nodes=nodes, depth=depth)
    player.new_game()
    color = chess.WHITE if game.white == player_name else chess.BLACK

    board = chess.Board()
    mat_history: list[int] = [board_material_diff_cp(board, color)]
    opening_len = len(game.opening)
    search_records: list[tuple[int, int, int, int]] = []  # (ply, search_score, static_eval, mat_cp)

    for ply, uci in enumerate(game.moves):
        if ply >= opening_len and board.turn == color:
            chosen = player.choose_move(board.copy())
            if chosen.uci() != uci:
                raise RuntimeError(
                    f"non-deterministic replay for {player_name} at opening {game.opening_index} ply {ply}: "
                    f"expected {uci}, got {chosen.uci()}"
                )
            score = player.last_score
            static_eval = player._searcher.evaluate(board.copy())
            mat_cp = board_material_diff_cp(board, color)
            search_records.append((ply, int(score), int(static_eval), int(mat_cp)))
        board.push(chess.Move.from_uci(uci))
        mat_history.append(board_material_diff_cp(board, color))

    if not search_records:
        return {
            "opening_index": game.opening_index,
            "color": "white" if color == chess.WHITE else "black",
            "termination": game.termination,
            "max_search_score": None,
            "ge500": False,
            "behind_at_peak": False,
            "behind_within4": False,
            "behind_6plus_within4": False,
            "end_mat_cp": mat_history[-1],
        }

    peak_ply, peak_score, peak_static, peak_mat = max(search_records, key=lambda r: r[1])
    lo = max(0, peak_ply - 4)
    hi = min(len(mat_history) - 1, peak_ply + 4)
    best_mat_within4 = max(mat_history[lo : hi + 1])
    ge500 = peak_score >= 500
    return {
        "opening_index": game.opening_index,
        "color": "white" if color == chess.WHITE else "black",
        "termination": game.termination,
        "peak_ply": peak_ply,
        "max_search_score": peak_score,
        "static_at_peak": peak_static,
        "mat_at_peak_cp": peak_mat,
        "best_mat_within4_cp": best_mat_within4,
        "ge500": ge500,
        "ge500_plies": sum(1 for _, s, _, _ in search_records if s >= 500),
        "behind_at_peak": ge500 and peak_mat < 0,
        "behind_within4": ge500 and best_mat_within4 < 0,
        "behind_6plus_within4": ge500 and best_mat_within4 <= -600,
        "end_mat_cp": mat_history[-1],
    }


def analyze_overconfidence(
    games: list[GameResult],
    player_name: str,
    weights_path: str,
    nodes: int | None,
    depth: int | None,
    workers: int = 1,
) -> dict:
    """Count how often ``player_name`` scored its own position at >= +500 cp in lost games."""
    lost_games = [g for g in games if g.score_for(player_name) == 0.0]
    if not lost_games:
        return {
            "player": player_name,
            "losses": 0,
            "losses_ge500": 0,
            "losses_ge500_share": 0.0,
            "losses_ge500_behind_at_peak": 0,
            "losses_ge500_behind_within4": 0,
            "losses_ge500_behind_6plus_within4": 0,
            "ended_behind_in_material": 0,
        }
    tasks = [(g, player_name, weights_path, nodes, depth) for g in lost_games]
    if workers <= 1 or len(tasks) <= 1:
        rows = [_replay_one_lost_game(t) for t in tasks]
    else:
        ctx = multiprocessing.get_context("spawn")
        with ProcessPoolExecutor(max_workers=min(workers, len(tasks)), mp_context=ctx) as pool:
            rows = list(pool.map(_replay_one_lost_game, tasks))

    ge500_rows = [r for r in rows if r["ge500"]]
    return {
        "player": player_name,
        "losses": len(rows),
        "losses_ge500": len(ge500_rows),
        "losses_ge500_share": round(len(ge500_rows) / len(rows), 4),
        "losses_ge500_behind_at_peak": sum(1 for r in rows if r["behind_at_peak"]),
        "losses_ge500_behind_within4": sum(1 for r in rows if r["behind_within4"]),
        "losses_ge500_behind_6plus_within4": sum(1 for r in rows if r["behind_6plus_within4"]),
        "ended_behind_in_material": sum(1 for r in rows if r["end_mat_cp"] < 0),
        "total_ge500_plies_in_losses": sum(r.get("ge500_plies", 0) for r in rows),
    }


def load_pgn_games(path: Path) -> list[GameResult]:
    """Read PGN games written by ``chessbot.arena.match.write_pgn`` back into ``GameResult`` objects."""
    games: list[GameResult] = []
    with path.open("r", encoding="utf-8") as handle:
        while (pgn := chess.pgn.read_game(handle)) is not None:
            moves = tuple(m.uci() for m in pgn.mainline_moves())
            opening_plies = int(pgn.headers.get("OpeningPlies", "0"))
            opening_index = int(pgn.headers.get("OpeningIndex", "0"))
            games.append(
                GameResult(
                    white=pgn.headers["White"],
                    black=pgn.headers["Black"],
                    result=pgn.headers["Result"],
                    termination=pgn.headers.get("Termination", "unknown"),
                    offender=pgn.headers.get("Offender"),
                    detail="",
                    opening_index=opening_index,
                    opening=moves[:opening_plies],
                    moves=moves,
                )
            )
    return games


# --------------------------------------------------------------------------- commands


def describe(match, a: str, b: str) -> dict:
    games = match.games
    w, d, l = tally(games, a)
    arena = match.elo().to_dict()
    scores = per_opening_scores(games, a)
    paired = paired_interval(scores)
    widest_low = _widest(arena["low"], paired["low"], min)
    widest_high = _widest(arena["high"], paired["high"], max)
    plies = [len(g.moves) for g in games]
    lost = [g for g in games if g.score_for(a) == 0.0]
    won = [g for g in games if g.score_for(a) == 1.0]
    a_white = [g for g in games if g.white == a]
    a_black = [g for g in games if g.black == a]
    return {
        "a": a,
        "b": b,
        "games": len(games),
        "a_wins": w,
        "draws": d,
        "a_losses": l,
        "score_a": round((w + 0.5 * d) / len(games), 4),
        "arena_elo": arena,
        "paired": paired,
        "wider_interval": {"low": widest_low, "high": widest_high},
        "forfeits": {n: count_forfeits(games, n) for n in (a, b)},
        "per_opening_scores_a": scores,
        "terminations": dict(sorted(Counter(g.termination for g in games).items())),
        "plies": {
            "mean": round(statistics.mean(plies), 1),
            "median": statistics.median(plies),
            "min": min(plies),
            "max": max(plies),
        },
        "a_as_white_score": round(sum(g.score_for(a) for g in a_white) / len(a_white), 4),
        "a_as_black_score": round(sum(g.score_for(a) for g in a_black) / len(a_black), 4),
        "a_losses_by_termination": dict(sorted(Counter(g.termination for g in lost).items())),
        "a_wins_by_termination": dict(sorted(Counter(g.termination for g in won).items())),
    }


def make_positions(count: int, seed: int) -> list[chess.Board]:
    rng = random.Random(seed)
    boards: list[chess.Board] = []
    while len(boards) < count:
        board = chess.Board()
        for _ in range(rng.randint(4, 90)):
            moves = list(board.legal_moves)
            if not moves:
                break
            board.push(rng.choice(moves))
        if not board.is_game_over() and not board.is_check():
            boards.append(board.copy(stack=False))
    return boards


def cmd_speed(args) -> int:
    boards = make_positions(args.positions, SEED_POSITIONS)
    players = {
        "v1": make_engine(args.v1, "v1", nodes=args.nodes),
        "v2": make_engine(args.v2, "v2", nodes=args.nodes),
    }
    for p in players.values():
        p.choose_move(boards[0])

    def one_pass(key: str) -> tuple[int, float, float]:
        player = players[key]
        nodes = 0
        cpu0, wall0 = time.process_time(), time.perf_counter()
        for b in boards:
            player.choose_move(b)
            nodes += player.last_nodes
        return nodes, time.process_time() - cpu0, time.perf_counter() - wall0

    rounds, loads = [], []
    for r in range(args.rounds):
        order = ("v1", "v2") if r % 2 == 0 else ("v2", "v1")
        res = {k: one_pass(k) for k in order}
        loads.append(os.getloadavg()[0])
        rounds.append(
            {
                "v1_nps_cpu": res["v1"][0] / res["v1"][1],
                "v2_nps_cpu": res["v2"][0] / res["v2"][1],
                "v1_nps_wall": res["v1"][0] / res["v1"][2],
                "v2_nps_wall": res["v2"][0] / res["v2"][2],
                "v1_nodes": res["v1"][0],
                "v2_nodes": res["v2"][0],
            }
        )
        x = rounds[-1]
        print(
            f"round {r + 1}: v1 {x['v1_nps_cpu']:.0f} nps, v2 {x['v2_nps_cpu']:.0f} nps (cpu), "
            f"ratio {x['v2_nps_cpu'] / x['v1_nps_cpu']:.4f}; load1 {loads[-1]:.1f}",
            flush=True,
        )

    ratios_cpu = [x["v2_nps_cpu"] / x["v1_nps_cpu"] for x in rounds]
    ratios_wall = [x["v2_nps_wall"] / x["v1_nps_wall"] for x in rounds]
    ratio = statistics.median(ratios_cpu)
    out = {
        "what": "nodes per second of v2 vs v1 (same engine search, interleaved)",
        "v1_weights": Path(args.v1).name,
        "v2_weights": Path(args.v2).name,
        "positions": len(boards),
        "position_seed": SEED_POSITIONS,
        "node_budget_per_position": args.nodes,
        "rounds": args.rounds,
        "single_process": True,
        "timing": "process CPU time (primary; wall-clock ratio also recorded)",
        "per_round": [{k: round(v, 1) for k, v in x.items()} for x in rounds],
        "median_v1_nps_cpu": round(statistics.median(x["v1_nps_cpu"] for x in rounds)),
        "median_v2_nps_cpu": round(statistics.median(x["v2_nps_cpu"] for x in rounds)),
        "ratio_v2_over_v1_cpu": {
            "median": round(ratio, 4),
            "min": round(min(ratios_cpu), 4),
            "max": round(max(ratios_cpu), 4),
        },
        "ratio_v2_over_v1_wall": {
            "median": round(statistics.median(ratios_wall), 4),
            "min": round(min(ratios_wall), 4),
            "max": round(max(ratios_wall), 4),
        },
        "load_average_1min_per_round": [round(x, 1) for x in loads],
        "cpu_count": os.cpu_count(),
        "machine": f"{platform.system()} {platform.machine()}, Python {platform.python_version()}",
        "v2_nodes_for_equal_time": {str(n): round(n * ratio) for n in (5000, 20000)},
        "commit": head_commit(),
    }
    RESULTS.mkdir(parents=True, exist_ok=True)
    (RESULTS / "part-speed.json").write_text(json.dumps(out, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(out["v2_nodes_for_equal_time"], indent=2))
    return 0


def cmd_sanity(args) -> int:
    a = nn_player(args.v2, "v2", nodes=args.nodes)
    b = nn_player(args.v1, "v1", nodes=args.nodes)
    m1 = play_match(a, b, games=8, workers=args.workers, seed=0)
    m2 = play_match(a, b, games=8, workers=args.workers, seed=0)
    boards = make_positions(40, 777)
    p1 = make_engine(args.v1, "v1", nodes=args.nodes)
    p2 = make_engine(args.v2, "v2", nodes=args.nodes)
    differ = sum(p1.choose_move(x) != p2.choose_move(x) for x in boards)
    report = {
        "v1_weights": Path(args.v1).name,
        "v2_weights": Path(args.v2).name,
        "both_complete_games": {
            "games": len(m1.games),
            "illegal_moves_and_exceptions": sum(
                sum(count_forfeits(m1.games, n).values()) for n in (m1.a, m1.b)
            ),
            "terminations": dict(Counter(g.termination for g in m1.games)),
        },
        "same_match_twice_identical_games": [g.moves for g in m1.games] == [g.moves for g in m2.games],
        "positions_where_players_choose_different_moves": f"{differ} of {len(boards)}",
        "nodes_per_move": args.nodes,
        "commit": head_commit(),
    }
    RESULTS.mkdir(parents=True, exist_ok=True)
    (RESULTS / "part-sanity.json").write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(report, indent=2))
    return 0


def cmd_match(args) -> int:
    v2_nodes = args.v2_nodes if args.v2_nodes is not None else args.n
    a = nn_player(args.v2, args.v2_label, nodes=v2_nodes)
    b = nn_player(args.v1, args.v1_label, nodes=args.n)
    tag = args.tag or f"{args.kind}-n{args.n}-m{v2_nodes}"

    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    RESULTS.mkdir(parents=True, exist_ok=True)
    start = time.time()
    match = play_match(a, b, games=args.games, workers=args.workers, max_plies=args.max_plies, seed=args.seed)
    elapsed = time.time() - start
    pgn_path = out / f"{tag}.pgn"
    write_pgn(match.games, pgn_path)

    info = describe(match, match.a, match.b)
    overconf_v2 = analyze_overconfidence(match.games, match.a, args.v2, v2_nodes, None, workers=args.workers)
    overconf_v1 = analyze_overconfidence(match.games, match.b, args.v1, args.n, None, workers=args.workers)
    info.update(
        {
            "comparison": args.kind,
            "tag": tag,
            "v1_weights": Path(args.v1).name,
            "v2_weights": Path(args.v2).name,
            "limits": {"v1_nodes": args.n, "v2_nodes": v2_nodes},
            "overconfidence_in_losses": {"v2": overconf_v2, "v1": overconf_v1},
            "seed": args.seed,
            "max_plies": args.max_plies,
            "workers": args.workers,
            "wall_seconds": round(elapsed, 1),
            "commit": head_commit(),
        }
    )
    (RESULTS / f"part-{tag}.json").write_text(json.dumps(info, indent=2) + "\n", encoding="utf-8")
    e, p = info["arena_elo"], info["paired"]
    print(
        f"{info['a']} vs {info['b']}: +{info['a_wins']} ={info['draws']} -{info['a_losses']} of {info['games']}, "
        f"score {info['score_a'] * 100:.1f}%, arena {_fmt_est(e, '+.1f')}, "
        f"paired {_fmt_est(p, '+.1f')}"
    )
    print("overconfidence v2:", json.dumps(overconf_v2))
    print("overconfidence v1:", json.dumps(overconf_v1))
    return 0


def cmd_analyze_pgn(args) -> int:
    games = load_pgn_games(Path(args.pgn))
    v2_nodes = args.v2_nodes if args.v2_nodes is not None else args.n
    v2_name = args.v2_name or f"{args.v2_label}-{limit_label(v2_nodes, None)}"
    v1_name = args.v1_name or f"{args.v1_label}-{limit_label(args.n, None)}"
    out = {
        "pgn": Path(args.pgn).name,
        "games": len(games),
        "v2": analyze_overconfidence(games, v2_name, args.v2, v2_nodes, None, workers=args.workers),
        "v1": analyze_overconfidence(games, v1_name, args.v1, args.n, None, workers=args.workers),
    }
    print(json.dumps(out, indent=2))
    return 0


def verdict(parts: dict) -> str:
    decide = next((p for t, p in parts.items() if t.startswith("decide-")), None)
    if decide is None:
        return "incomplete: deciding 256-game equal-time match was not run"
    low, high = decide["wider_interval"]["low"], decide["wider_interval"]["high"]
    if high is not None and high < 0:
        return "does not ship: weaker than v1"
    if low is None or low <= 0:
        return "does not ship: 95% wider interval includes zero"
    return "ships"


def cmd_report(args) -> int:
    parts = {}
    for f in sorted(RESULTS.glob("part-*.json")):
        parts[f.stem[len("part-"):]] = json.loads(f.read_text(encoding="utf-8"))
    speed = parts.pop("speed", None)
    sanity = parts.pop("sanity", None)
    diagnosis = json.loads((RESULTS / "diagnosis.json").read_text(encoding="utf-8")) if (RESULTS / "diagnosis.json").exists() else None
    candidates = json.loads((RESULTS / "candidates.json").read_text(encoding="utf-8")) if (RESULTS / "candidates.json").exists() else None
    v2_prov_path = Path("chessbot/nn/weights/PROVENANCE_eval_net_v2.json")
    v2_prov = json.loads(v2_prov_path.read_text(encoding="utf-8")) if v2_prov_path.exists() else None

    summary = {
        "note": "Ratings are relative to version 1 (eval_net.npz) under identical search.",
        "verdict": verdict(parts),
        "ship_rule": "Deciding match wider 95% interval (arena vs paired) entirely above 0",
        "diagnosis": diagnosis,
        "candidates": candidates,
        "speed": speed,
        "sanity": sanity,
        "comparisons": parts,
        "v2_provenance": v2_prov,
    }
    RESULTS.mkdir(parents=True, exist_ok=True)
    (RESULTS / "summary.json").write_text(json.dumps(summary, indent=2) + "\n", encoding="utf-8")

    lines = [
        "# Network v2 experiment (issue #57, stage 1)",
        "",
        f"**Verdict: {summary['verdict']}.**",
        "",
        "Ratings are relative to version 1 (`eval_net.npz`) under identical engine search. "
        "Ship rule: wider of the arena and paired 95% intervals entirely above 0.",
        "",
    ]
    if diagnosis and diagnosis.get("models"):
        m0 = diagnosis["models"][0]
        s0 = m0["slices"]
        lines += [
            "## Diagnosis (v1 on held-out `val`, n={:,})".format(diagnosis["n"]),
            "",
            f"- STM offset `pred(us, them) + pred(them, us)`: mean `{m0['stm_offset_mean_cp']:+.2f}` cp, "
            f"median `{m0['stm_offset_median_cp']:+.2f}` cp.",
            f"- `pred >= +500` while behind (`mat < 0`): `{m0['pred_ge500_behind_count']:,}` "
            f"(`down >= 3 pawns`: `{m0['pred_ge500_behind_3plus_count']:,}`).",
            "- Overconfidence & loss concentrate in compensation positions (`behind_huge_comp`, 2.02% of val: "
            f"`loss={s0['behind_huge_comp']['loss']:.6f}`, `pred>=500`={s0['behind_huge_comp']['pred_ge500_pct']:.2f}%) vs "
            f"`behind_no_comp` (`loss={s0['behind_no_comp']['loss']:.6f}`, `pred>=500`={s0['behind_no_comp']['pred_ge500_pct']:.2f}%).",
            "",
            "| Slice (`eval_net.npz`) | Share | Loss | MAE cp | Bias cp | `pred>=500` |",
            "|---|---:|---:|---:|---:|---:|",
        ]
        for key in ("overall", "level", "ahead_all", "behind_all", "behind_3to5", "behind_6plus", "behind_no_comp", "behind_huge_comp"):
            d = s0[key]
            lines.append(
                f"| `{key}` | {d['share_pct']:.2f}% | {d['loss']:.6f} | {d['mae_cp']:.1f} | {d['bias_cp']:+.1f} | {d['pred_ge500_pct']:.2f}% |"
            )
        lines.append("")

    if candidates:
        for group_key, title in (("full_candidates", "## Full-data candidate remedies (15.87M train rows)"), ("screening_pilots", "## 15-epoch / 4M screening pilots")):
            rows = candidates.get(group_key, [])
            if not rows:
                continue
            lines += [
                title,
                "",
                "| Candidate | Seed | Overall loss | `behind_all` loss | `behind_no_comp` loss | `level` loss | `pred>=500` behind | STM offset mean | 64g `n=5000` vs v1 |",
                "|---|---:|---:|---:|---:|---:|---:|---:|---|",
            ]
            for c in rows:
                sl = c["val_slices"]
                pm = c.get("pilot_match")
                pm_str = (
                    f"{pm['score_a']*100:.1f}% ({_fmt_point(pm['arena_elo'], '+.1f')} Elo)"
                    if pm
                    else "-"
                )
                lines.append(
                    f"| `{c['name']}` | {c['seed']} | {sl['overall']['loss']:.6f} | {sl['behind_all']['loss']:.6f} | "
                    f"{sl['behind_no_comp']['loss']:.6f} | {sl['level']['loss']:.6f} | "
                    f"{c['pred_ge500_behind_count']:,} | {c['stm_offset_mean_cp']:+.2f} cp | {pm_str} |"
                )
            lines.append("")
            for c in rows:
                lines.append(f"- **`{c['name']}`** (hypothesis: {c['hypothesis']}): `{c['command']}`")
            lines.append("")

    if speed:
        r = speed["ratio_v2_over_v1_cpu"]
        lines += [
            "## Speed & sanity",
            "",
            f"{speed['positions']} positions, {speed['node_budget_per_position']} nodes/pos, {speed['rounds']} interleaved rounds (CPU time): "
            f"v1 {speed['median_v1_nps_cpu']} nps vs v2 {speed['median_v2_nps_cpu']} nps (ratio {r['median']}, range {r['min']}..{r['max']}; "
            f"equal-time budget for N=20,000 is {speed['v2_nodes_for_equal_time']['20000']} nodes).",
            "",
        ]
    if sanity:
        bc = sanity["both_complete_games"]
        lines += [
            f"Sanity: {bc['games']} games completed ({bc['illegal_moves_and_exceptions']} illegal/exceptions), "
            f"deterministic replay identical: `{sanity['same_match_twice_identical_games']}`, "
            f"different moves on `{sanity['positions_where_players_choose_different_moves']}` test positions.",
            "",
        ]
    if parts:
        lines += [
            "## Deciding match (v2 first, equal thinking time)",
            "",
            "| Match | W/D/L | Score | Arena Elo [95%] | Paired Elo [95%] | Wider 95% | Illegal/exc. |",
            "|---|---|---:|---|---|---|---:|",
        ]
        for tag, p in parts.items():
            e, q, w = p["arena_elo"], p["paired"], p["wider_interval"]
            bad = sum(f["illegal_moves"] + f["exceptions"] for f in p["forfeits"].values())
            lines.append(
                f"| {tag} | {p['a_wins']}/{p['draws']}/{p['a_losses']} | {p['score_a'] * 100:.1f}% | "
                f"{_fmt_est(e, '+.1f')} | "
                f"{_fmt_est(q, '+.1f')} | "
                f"{_fmt_interval(w['low'], w['high'], '+.1f')} | {bad} |"
            )
        lines += [
            "",
            "## Overconfidence in lost games (`>= +500 cp` self-eval)",
            "",
            "| Match | Player | Losses | `>= +500 cp` | Behind at peak | Behind within 4 plies | Down >=6 pawns within 4 plies |",
            "|---|---|---:|---:|---:|---:|---:|",
        ]
        for tag, p in parts.items():
            ov = p.get("overconfidence_in_losses", {})
            for role in ("v2", "v1"):
                d = ov.get(role)
                if not d:
                    continue
                lines.append(
                    f"| {tag} | {d['player']} | {d['losses']} | {d['losses_ge500']} ({d['losses_ge500_share']*100:.1f}%) | "
                    f"{d['losses_ge500_behind_at_peak']} | {d['losses_ge500_behind_within4']} | {d['losses_ge500_behind_6plus_within4']} |"
                )
        lines.append("")

    if v2_prov:
        ts = v2_prov["test_summary"]["slices"]
        lines += [
            "## Held-out test confirmation & verification (`eval_net_v2.npz`)",
            "",
            f"- Weights SHA-256: `{v2_prov['weights_sha256']}` (layer arrays only; input is current position only).",
            f"- `test` (`n={v2_prov['positions_test']:,}`): `overall loss={ts['overall']['loss']:.6f}` (`mae={ts['overall']['mae_cp']:.2f} cp`), "
            f"`behind_all loss={ts['behind_all']['loss']:.6f}`, `behind_no_comp loss={ts['behind_no_comp']['loss']:.6f}`, "
            f"`pred>=500 behind={v2_prov['test_summary']['pred_ge500_behind_count']:,}` (`>=3 pawns`: `{v2_prov['test_summary']['pred_ge500_behind_3plus_count']:,}`), "
            f"`STM offset mean={v2_prov['test_summary']['stm_offset_mean_cp']:+.2f} cp`.",
            "",
        ]

    md = "\n".join(lines)
    (RESULTS / "summary.md").write_text(md, encoding="utf-8")
    print(md)
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)

    dg = sub.add_parser("diagnose")
    dg.add_argument("--data-dir", default="data")
    dg.add_argument("--dataset-dirname", default=DATASET_DIRNAME)
    dg.add_argument("--split", default="val", choices=("train", "val", "test"))
    dg.add_argument("--limit", type=int, default=None)
    dg.add_argument("--weights", nargs="*", default=None)
    dg.add_argument("--out-json", default=None)
    dg.set_defaults(fn=cmd_diagnose)

    sp = sub.add_parser("speed")
    sp.add_argument("--v1", default=str(V1_WEIGHTS))
    sp.add_argument("--v2", required=True)
    sp.add_argument("--positions", type=int, default=40)
    sp.add_argument("--nodes", type=int, default=2000)
    sp.add_argument("--rounds", type=int, default=8)
    sp.set_defaults(fn=cmd_speed)

    sa = sub.add_parser("sanity")
    sa.add_argument("--v1", default=str(V1_WEIGHTS))
    sa.add_argument("--v2", required=True)
    sa.add_argument("--nodes", type=int, default=2000)
    sa.add_argument("--workers", type=int, default=4)
    sa.set_defaults(fn=cmd_sanity)

    mt = sub.add_parser("match")
    mt.add_argument("kind", choices=("decide", "equal-nodes", "pilot"))
    mt.add_argument("--v1", default=str(V1_WEIGHTS))
    mt.add_argument("--v2", required=True)
    mt.add_argument("--v1-label", default="v1")
    mt.add_argument("--v2-label", default="v2")
    mt.add_argument("--n", type=int, default=20000)
    mt.add_argument("--v2-nodes", type=int, default=None)
    mt.add_argument("--games", type=int, default=256)
    mt.add_argument("--workers", type=int, default=8)
    mt.add_argument("--seed", type=int, default=0)
    mt.add_argument("--max-plies", type=int, default=DEFAULT_MAX_PLIES)
    mt.add_argument("--tag", default=None)
    mt.add_argument("--out", default="data/matches")
    mt.set_defaults(fn=cmd_match)

    apg = sub.add_parser("analyze-pgn")
    apg.add_argument("--pgn", required=True)
    apg.add_argument("--v1", default=str(V1_WEIGHTS))
    apg.add_argument("--v2", required=True)
    apg.add_argument("--v1-label", default="v1")
    apg.add_argument("--v2-label", default="v2")
    apg.add_argument("--v1-name", default=None)
    apg.add_argument("--v2-name", default=None)
    apg.add_argument("--n", type=int, default=20000)
    apg.add_argument("--v2-nodes", type=int, default=None)
    apg.add_argument("--workers", type=int, default=8)
    apg.set_defaults(fn=cmd_analyze_pgn)

    rp = sub.add_parser("report")
    rp.set_defaults(fn=cmd_report)

    args = ap.parse_args()
    return args.fn(args)


if __name__ == "__main__":
    raise SystemExit(main())
