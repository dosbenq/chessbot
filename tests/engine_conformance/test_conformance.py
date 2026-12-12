"""The conformance suite, and the proof that the suite itself works.

Three groups of tests:

1. **The suite against the player under test** (``CONFORMANCE_PLAYER``, default
   ``engine:depth=3``).  One test per category ("row", see ``checks.py``).
   While ``chessbot.engine`` does not exist these are skipped with a reason;
   the moment it exists they run, and an engine that is present but broken
   fails loudly (it is never skipped).
2. **The suite proves itself**: a reference player built on the oracle passes
   every row, and ``random``, ``greedy`` and ten deliberately broken players
   each fail the rows designed to catch them.  Without this, a green suite
   could mean "the tests test nothing".
3. **The data is sound**: enough distinct, legal positions per category, the
   stored verdicts re-proved by the oracle.

Run the player under test against another spec or depth::

    CONFORMANCE_PLAYER=engine:depth=4 uv run pytest tests/engine_conformance -q
    CONFORMANCE_FULL=1 uv run pytest tests/engine_conformance -q   # every position + slow checks
"""

from __future__ import annotations

import importlib.util
import os
import re

import chess
import pytest

from chessbot.arena import build_player
from chessbot.player import Player

from . import checks, oracle, positions
from .players import BROKEN, ReferencePlayer

SPEC = os.environ.get("CONFORMANCE_PLAYER", "engine:depth=3")
FULL = os.environ.get("CONFORMANCE_FULL") == "1"
SCALE = "full" if FULL else "default"


def claimed_depth(spec: str) -> int:
    """The search depth the player claims: ``depth=N`` in the spec, else CONFORMANCE_DEPTH (default 3)."""
    match = re.search(r"depth=(\d+)", spec)
    return int(match.group(1)) if match else int(os.environ.get("CONFORMANCE_DEPTH", "3"))


DEPTH = claimed_depth(SPEC)
IS_ENGINE_SPEC = SPEC.startswith("engine:")
# find_spec, not a try/except around the import: an engine that exists but is
# broken must FAIL these tests, not silently skip them.
ENGINE_MISSING = IS_ENGINE_SPEC and importlib.util.find_spec("chessbot.engine") is None
SKIP_REASON = "chessbot.engine does not exist yet (issue #1 not merged); these tests activate automatically once it does"


def _factory(spec: str = SPEC):
    return lambda: build_player(spec)


NODES_FACTORY = _factory("engine:nodes=1") if IS_ENGINE_SPEC else None
ROWS = checks.build_rows(DEPTH, SCALE, NODES_FACTORY)


def _report(result: checks.RowResult) -> str:
    return f"{result.name}: {result.failed}/{result.total} cases failed\n  " + "\n  ".join(result.failures)


# =========================================================================== 1. the player under test


@pytest.mark.parametrize("row", ROWS, ids=lambda r: r.name)
def test_player_conforms(row: checks.Row):
    """One category of the suite against the player under test (see ``row.catches``)."""
    if ENGINE_MISSING:
        pytest.skip(SKIP_REASON)
    result = checks.run_row(row, _factory())
    assert result.ok, f"{row.catches}\n{_report(result)}"


def test_player_is_a_player():
    if ENGINE_MISSING:
        pytest.skip(SKIP_REASON)
    assert isinstance(build_player(SPEC), Player)


@pytest.mark.parametrize("depth", [1, 2])
def test_shallower_searches_also_conform(depth: int):
    """An engine built with depth=d must satisfy the rows for d (mate in 1 at
    depth 1; plus no helpmates and no stalemate from depth 2).  Not run when
    the spec under test is not an engine spec."""
    if not IS_ENGINE_SPEC:
        pytest.skip("spec under test is not an engine spec")
    if ENGINE_MISSING:
        pytest.skip(SKIP_REASON)
    rows = [r for r in checks.build_rows(depth, SCALE) if not r.name.startswith("contract")]
    results = checks.run_rows(rows, _factory(f"engine:depth={depth}"))
    bad = [_report(r) for r in results if not r.ok]
    assert not bad, "\n".join(bad)


@pytest.mark.slow
def test_deep_mates_need_depth_five():
    """Mate in 3 (5 plies): engine:depth=5 must find and convert every stored one."""
    if not IS_ENGINE_SPEC:
        pytest.skip("spec under test is not an engine spec")
    if ENGINE_MISSING:
        pytest.skip(SKIP_REASON)
    rows = [r for r in checks.build_rows(5, "full") if r.name in ("mate_finding_5ply", "mate_conversion")]
    results = checks.run_rows(rows, _factory("engine:depth=5"))
    bad = [_report(r) for r in results if not r.ok]
    assert not bad, "\n".join(bad)


def test_informational_endgames_never_fail():
    """K+Q v K and K+R v K success rates are INFORMATIONAL: they are computed and
    must run to completion, but no value of them can fail a test.  Uses the
    greedy reference player so this works without the engine."""
    for kind in (chess.QUEEN, chess.ROOK):
        stat = checks.endgame_success(_factory("greedy"), kind, games=2)
        assert 0 <= stat.mated <= stat.games == 2


# =========================================================================== 2. the suite proves itself


def _meta_players():
    players = {
        "reference": lambda: ReferencePlayer(3),
        "random": _factory("random"),
        "greedy": _factory("greedy"),
    }
    for name, (cls, _row) in BROKEN.items():
        players[name] = lambda cls=cls: cls(3)
    return players


@pytest.fixture(scope="module")
def matrix() -> dict[str, dict[str, checks.RowResult]]:
    """player name -> row name -> result, for a claimed depth of 3."""
    rows = checks.build_rows(3, "meta")
    return {name: {r.name: r for r in checks.run_rows(rows, factory)} for name, factory in _meta_players().items()}


def failed_rows(matrix, player: str) -> set[str]:
    return {name for name, result in matrix[player].items() if not result.ok}


def test_reference_player_passes_every_row(matrix):
    """The expected answers are achievable: an oracle-backed player satisfies all of them."""
    assert failed_rows(matrix, "reference") == set(), {n: r.failures for n, r in matrix["reference"].items() if not r.ok}


@pytest.mark.parametrize("name", sorted(BROKEN))
def test_broken_player_fails_the_row_designed_for_it(matrix, name):
    designed = BROKEN[name][1]
    assert designed in matrix[name], f"row {designed} does not exist at depth 3"
    assert not matrix[name][designed].ok, f"{name} slipped past {designed}; it fails only {failed_rows(matrix, name)}"


def test_each_row_catches_at_least_one_broken_player(matrix):
    """No row is decoration: every pass/fail row is failed by some deliberately broken player."""
    caught = set()
    for name in list(BROKEN) + ["random", "greedy"]:
        caught |= failed_rows(matrix, name)
    assert set(matrix["reference"]) - caught == set()


def test_random_fails_mate_finding_and_helpmates(matrix):
    assert {"mate_finding_1ply", "mate_finding_3ply", "no_helpmates"} <= failed_rows(matrix, "random")


def test_greedy_fails_deep_mates_and_helpmates(matrix):
    """Greedy always takes a mate in one, so it passes mate-in-1 but not mate in 2 or the helpmate row."""
    failed = failed_rows(matrix, "greedy")
    assert {"mate_finding_3ply", "no_helpmates"} <= failed
    assert "mate_finding_1ply" not in failed


def test_print_the_matrix(matrix, capsys):
    """Not an assertion: prints the pass/fail table (visible with ``-s``)."""
    names = list(matrix["reference"])
    print()
    print(f"{'player':26}" + " ".join(f"{n[:11]:>11}" for n in names))
    for player, results in matrix.items():
        print(f"{player:26}" + " ".join(f"{('ok' if results[n].ok else 'FAIL'):>11}" for n in names))


# =========================================================================== 3. the data


MINIMUMS = {1: 150, 3: 60, 5: 10}


@pytest.mark.parametrize("plies,minimum", sorted(MINIMUMS.items()))
def test_enough_mate_positions(plies, minimum):
    assert len(positions.mates_with_plies(plies)) >= minimum


def test_enough_helpmate_and_stalemate_positions():
    assert len(positions.helpmate_positions()) >= 100
    assert len(positions.stalemate_positions()) >= 60


def test_all_positions_are_distinct_legal_and_clock_safe():
    every = (
        [(p.id, p.fen) for p in positions.mate_positions()]
        + [(p.id, p.fen) for p in positions.helpmate_positions()]
        + [(p.id, p.fen) for p in positions.stalemate_positions()]
    )
    keys = [positions.key_of(fen) for _id, fen in every]
    assert len(keys) == len(set(keys)), "duplicate positions"
    ids = [i for i, _ in every]
    assert len(ids) == len(set(ids))
    for _id, fen in every:
        board = chess.Board(fen)
        assert board.is_valid(), fen
        assert not board.is_game_over(), fen
        assert board.halfmove_clock <= positions.MAX_HALFMOVE_CLOCK, fen
        assert board.fen() == fen, "FEN is not in canonical form"


def test_stored_moves_are_legal_in_their_positions():
    for pos in positions.mate_positions():
        legal = {m.uci() for m in pos.board().legal_moves}
        assert pos.best_moves <= set(pos.mate_moves) <= legal, pos.id
    for pos in positions.helpmate_positions():
        legal = {m.uci() for m in pos.board().legal_moves}
        assert pos.unsafe_moves | pos.safe_moves == legal and not pos.unsafe_moves & pos.safe_moves, pos.id
    for pos in positions.stalemate_positions():
        legal = {m.uci() for m in pos.board().legal_moves}
        assert pos.stalemating_moves <= legal and pos.safe_wins <= legal, pos.id


@pytest.mark.parametrize("tag", ["white", "black", "promotion", "en_passant", "discovered_check", "double_check"])
@pytest.mark.parametrize("plies", [1, 3])
def test_feature_coverage(plies, tag):
    minimum = {"white": 20, "black": 20}.get(tag, 3 if plies == 3 else 5)
    have = sum(1 for p in positions.mates_with_plies(plies) if tag in p.tags)
    assert have >= minimum, f"mate in {(plies + 1) // 2}: only {have} positions tagged {tag}"


def test_positions_with_mates_of_several_lengths_exist():
    """Positions where a faster AND a slower forced mate exist (the 'shortest mate' trap)."""
    mixed = [p for p in positions.mate_positions() if p.slower_mates]
    assert len([p for p in mixed if p.mate_plies == 1]) >= 30
    assert len([p for p in mixed if p.mate_plies == 3]) >= 5


def test_stalemate_positions_have_a_safe_alternative_and_overwhelming_material():
    values = {chess.QUEEN: 9, chess.ROOK: 5, chess.BISHOP: 3, chess.KNIGHT: 3, chess.PAWN: 1}
    for pos in positions.stalemate_positions():
        board = pos.board()
        assert pos.safe_wins and pos.stalemating_moves
        mine = sum(v * len(board.pieces(k, board.turn)) for k, v in values.items())
        theirs = sum(v * len(board.pieces(k, not board.turn)) for k, v in values.items())
        assert mine - theirs >= 8, pos.id


def _reprove_mate(pos: positions.MatePosition) -> None:
    board = pos.board()
    found = oracle.shortest_mate(board, pos.mate_plies)
    assert found is not None, pos.id
    plies, best = found
    assert plies == pos.mate_plies and {m.uci() for m in best} == set(pos.best_moves), pos.id
    horizon = pos.mate_plies + 2 if pos.mate_plies <= 3 else pos.mate_plies
    lengths = {m.uci(): p for m, p in oracle.mate_lengths(board, horizon).items()}
    assert lengths == pos.mate_moves, pos.id


def test_stored_mate_verdicts_still_hold():
    """The data cannot rot: re-prove an evenly spread sample with the oracle."""
    count = 10**9 if FULL else 8
    for plies, n in ((1, count), (3, count if FULL else 5), (5, count if FULL else 1)):
        for pos in positions.sample(positions.mates_with_plies(plies), n):
            _reprove_mate(pos)


def test_stored_helpmate_and_stalemate_verdicts_still_hold():
    count = 10**9 if FULL else 8
    for pos in positions.sample(positions.helpmate_positions(), count):
        board = pos.board()
        assert {m.uci() for m in board.legal_moves if oracle.allows_mate_in_one(board, m)} == pos.unsafe_moves, pos.id
        assert not any(oracle.gives_checkmate(board, m) for m in board.legal_moves), pos.id
    for pos in positions.sample(positions.stalemate_positions(), count):
        board = pos.board()
        assert {m.uci() for m in board.legal_moves if oracle.stalemates_opponent(board, m)} == pos.stalemating_moves
        for uci in pos.safe_wins:
            move = chess.Move.from_uci(uci)
            board.push(move)
            assert not any(board.is_capture(r) or r.promotion for r in board.legal_moves) and not board.is_game_over(), pos.id
            board.pop()


def test_mate_in_three_verdicts_agree_with_a_second_solver():
    """Cross-check one 5-ply verdict with the independent negamax from test_oracle."""
    from .test_oracle import MATE, _negamax

    pos = min(positions.mates_with_plies(5), key=lambda p: len(p.board().piece_map()))
    score = _negamax(pos.board(), 5)
    assert score > 0 and MATE - score == 5, pos.fen


@pytest.mark.slow
def test_generator_is_deterministic():
    """Re-scanning a chunk with the same seed reproduces the same candidates."""
    assert positions._scan_chunk(0) == positions._scan_chunk(0)
