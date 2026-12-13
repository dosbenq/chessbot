"""The arena's engine specs select an evaluation without changing old specs."""

from __future__ import annotations

import pickle
import sys
import types

import chess
import pytest

from chessbot.arena.match import play_match
from chessbot.arena.spec import SpecError, build_player
from chessbot.engine.evaluate import evaluate as hce_evaluate
from chessbot.nn.infer import NetworkEvaluator


@pytest.mark.parametrize("limit", ["nodes=20000", "depth=4"])
def test_neural_specs_use_network_and_keep_spec_name(limit):
    spec = f"engine:{limit},eval=nn"
    player = build_player(spec)
    assert player.name == spec
    assert isinstance(player._searcher.evaluate, NetworkEvaluator)
    assert player._searcher.evaluate(chess.Board()) == NetworkEvaluator()(chess.Board())
    restored = pickle.loads(pickle.dumps(player))
    assert restored.name == spec
    assert isinstance(restored._searcher.evaluate, NetworkEvaluator)
    assert restored._searcher.evaluate(chess.Board()) == player._searcher.evaluate(chess.Board())


@pytest.mark.parametrize("suffix", ["", ",eval=hce"])
def test_hand_written_specs_keep_default_evaluation(suffix):
    spec = f"engine:nodes=100{suffix}"
    player = build_player(spec)
    assert player.name == spec
    assert player._searcher.evaluate is hce_evaluate


@pytest.mark.parametrize("spec", [
    "engine:nodes=100,eval=foo",
    "engine:depth=4,eval=",
    "engine:nodes=100,eval=nn,eval=hce",
    "engine:nodes=100,eval=hce,eval=nn",
])
def test_invalid_evaluations_raise_clear_errors(spec):
    with pytest.raises(SpecError, match="eval"):
        build_player(spec)


def test_network_is_imported_only_for_neural_specs(monkeypatch):
    monkeypatch.setitem(sys.modules, "chessbot.nn.infer", None)
    assert build_player("engine:depth=2")._searcher.evaluate is hce_evaluate
    assert build_player("engine:depth=2,eval=hce")._searcher.evaluate is hce_evaluate
    with pytest.raises(SpecError, match="neural evaluation is unavailable"):
        build_player("engine:depth=2,eval=nn")


def test_missing_network_weights_report_the_spec(monkeypatch):
    fake = types.ModuleType("chessbot.nn.infer")

    class BrokenEvaluator:
        weights_path = "broken.npz"

        @property
        def parameter_count(self):
            raise FileNotFoundError("missing weights")

    fake.NetworkEvaluator = BrokenEvaluator
    monkeypatch.setitem(sys.modules, "chessbot.nn.infer", fake)
    with pytest.raises(SpecError, match="missing weights") as err:
        build_player("engine:nodes=100,eval=nn")
    assert "engine:nodes=100,eval=nn" in str(err.value)


def test_neural_match_reproduces_across_worker_counts():
    a, b = "engine:nodes=100,eval=nn", "engine:nodes=100,eval=hce"
    one = play_match(a, b, games=4, workers=1, max_plies=16)
    four = play_match(a, b, games=4, workers=4, max_plies=16)
    assert one.a == a and one.b == b
    assert one.games == four.games
