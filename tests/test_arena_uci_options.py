"""Option values of external UCI engines (``UciPlayer`` / ``uci:`` specs).

A fake UCI engine logs every ``setoption`` line it receives, so these tests show
exactly what reaches the engine. It declares a ``check``, two ``spin`` options and
a ``string`` option. No real engine is needed.
"""

from __future__ import annotations

import shlex
import sys
import textwrap
from pathlib import Path

import chess
import chess.engine
import pytest

from chessbot.arena.match import play_match
from chessbot.arena.references import EngineStartError, UciPlayer
from chessbot.arena.spec import build_player

FAKE = textwrap.dedent(
    """
    import sys
    import chess

    logfile = sys.argv[1]
    board = chess.Board()
    for line in sys.stdin:
        parts = line.split()
        if not parts:
            continue
        cmd = parts[0]
        if cmd == "uci":
            print("id name fake", flush=True)
            print("option name Threads type spin default 1 min 1 max 8", flush=True)
            print("option name UCI_Elo type spin default 1500 min 1320 max 3190", flush=True)
            print("option name UCI_LimitStrength type check default false", flush=True)
            print("option name Label type string default none", flush=True)
            print("option name OnByDefault type check default true", flush=True)
            print("option name Style type combo default Calm var Calm var Aggressive", flush=True)
            print("uciok", flush=True)
        elif cmd == "setoption":
            with open(logfile, "a") as handle:
                handle.write(line)
        elif cmd == "isready":
            print("readyok", flush=True)
        elif cmd == "position":
            board = chess.Board() if parts[1] == "startpos" else chess.Board(" ".join(parts[2:8]))
            rest = parts[2:] if parts[1] == "startpos" else parts[8:]
            if rest and rest[0] == "moves":
                for m in rest[1:]:
                    board.push_uci(m)
        elif cmd == "go":
            print("bestmove " + sorted(board.legal_moves, key=lambda m: m.uci())[0].uci(), flush=True)
        elif cmd == "quit":
            break
    """
)


class Fake:
    def __init__(self, tmp_path: Path) -> None:
        self.script = tmp_path / "fake_uci_options.py"
        self.script.write_text(FAKE)
        self.log = tmp_path / "setoptions.log"

    @property
    def command(self) -> str:
        return shlex.join([sys.executable, str(self.script), str(self.log)])

    def sent(self) -> list[str]:
        """The ``setoption`` lines the engine received, without the command word."""
        if not self.log.exists():
            return []
        return [line.strip().removeprefix("setoption name ") for line in self.log.read_text().splitlines()]

    def player(self, **options) -> UciPlayer:
        return UciPlayer(self.command, options, chess.engine.Limit(depth=1))


def sent_for(fake: Fake, value) -> list[str]:
    player = fake.player(UCI_LimitStrength=value)
    try:
        player.start_engine()
    finally:
        player.close()
    return fake.sent()


# -- what the engine receives for a check option ------------------------------


@pytest.mark.parametrize(
    "value, expected",
    [
        (True, ["UCI_LimitStrength value true"]),
        ("true", ["UCI_LimitStrength value true"]),
        ("True", ["UCI_LimitStrength value true"]),
        ("TRUE", ["UCI_LimitStrength value true"]),
        ("  true ", ["UCI_LimitStrength value true"]),
        # false equals the engine's default, so the library sends nothing; the point
        # is that it is not switched on.
        (False, []),
        ("false", []),
        ("False", []),
        ("FALSE", []),
        ("false ", []),
    ],
)
def test_check_option_reaches_the_engine_as_its_real_boolean(tmp_path, value, expected):
    assert sent_for(Fake(tmp_path), value) == expected


@pytest.mark.parametrize("value", ["0", "1", "no", "yes", "on", "off", "", "maybe", "false x", "tru", 0, 1, 2, None])
def test_check_option_with_any_other_value_stops_the_run(tmp_path, value):
    fake = Fake(tmp_path)
    player = fake.player(UCI_LimitStrength=value)
    with pytest.raises(EngineStartError) as info:
        player.check_ready()
    assert "UCI_LimitStrength" in str(info.value) and repr(value) in str(info.value)
    assert fake.sent() == []  # nothing was configured: the engine was not touched
    assert player._engine is None


def test_a_bad_check_value_stops_a_match_before_any_game(tmp_path):
    fake = Fake(tmp_path)
    spec = f"uci:{fake.command}@depth=1@UCI_LimitStrength=no"
    with pytest.raises(EngineStartError, match="UCI_LimitStrength.*'no'"):
        play_match(spec, "random", games=2)


def test_good_spec_plays_a_game_with_the_option_on(tmp_path):
    fake = Fake(tmp_path)
    result = play_match(f"uci:{fake.command}@depth=1@UCI_LimitStrength=True", "random", games=2)
    assert len(result.games) == 2
    assert set(fake.sent()) == {"UCI_LimitStrength value true"}  # one engine launch per game and for the pre-flight


# -- the name shows the value that is applied ---------------------------------


@pytest.mark.parametrize("value", [False, "False", "false", "FALSE", " false "])
def test_the_name_of_every_spelling_of_false_is_the_same(value):
    assert UciPlayer("sf", {"UCI_LimitStrength": value}, chess.engine.Limit(depth=1)).name == "uci:sf@depth=1@UCI_LimitStrength=false"


@pytest.mark.parametrize("value", [True, "True", "true", "TRUE"])
def test_the_name_of_every_spelling_of_true_is_the_same(value):
    assert UciPlayer("sf", {"UCI_LimitStrength": value}, chess.engine.Limit(depth=1)).name == "uci:sf@depth=1@UCI_LimitStrength=true"


def test_specs_differing_only_in_the_spelling_of_a_boolean_are_the_same_player():
    assert build_player("uci:sf@depth=1@UCI_LimitStrength=False").name == build_player("uci:sf@depth=1@UCI_LimitStrength=false").name


def test_spellings_of_one_boolean_count_as_a_duplicate_player(tmp_path):
    # Same engine twice, differing only in the spelling: refused as a duplicate name.
    fake = Fake(tmp_path)
    with pytest.raises(ValueError, match="both players are called"):
        play_match(f"uci:{fake.command}@depth=1@UCI_LimitStrength=False", f"uci:{fake.command}@depth=1@UCI_LimitStrength=false", games=2)


@pytest.mark.parametrize("value", ["0", "no", "1", "yes", "false x"])
def test_ambiguous_spellings_keep_their_text_in_the_name(value):
    # They are refused at start-up (above); the name does not guess for them.
    assert build_player(f"uci:sf@depth=1@UCI_LimitStrength={value}").name == f"uci:sf@depth=1@UCI_LimitStrength={value}"


def test_an_explicit_name_is_never_changed():
    assert UciPlayer("sf", {"UCI_LimitStrength": "False"}, chess.engine.Limit(depth=1), name="mine").name == "mine"


# -- options that are not of type check keep their value exactly ---------------


def test_a_string_option_with_ordinary_text_is_sent_unchanged(tmp_path):
    fake = Fake(tmp_path)
    player = fake.player(Label="no")
    player.start_engine()
    player.close()
    assert fake.sent() == ["Label value no"]
    assert player.name.endswith("@Label=no")


@pytest.mark.parametrize("value", ["true", "false"])
def test_a_non_check_option_given_exactly_true_or_false_is_allowed(tmp_path, value):
    # Already in the canonical form, so the name equals what is sent.
    fake = Fake(tmp_path)
    player = fake.player(Label=value)
    player.start_engine()
    player.close()
    assert fake.sent() == [f"Label value {value}"]
    assert player.name.endswith(f"@Label={value}")


def test_a_spin_option_is_still_an_integer_option(tmp_path):
    fake = Fake(tmp_path)
    player = fake.player(Threads="4")
    player.start_engine()
    player.close()
    assert fake.sent() == ["Threads value 4"]


# -- other option types: today's behaviour, pinned ------------------------------


@pytest.mark.parametrize(
    "options, needle",
    [
        ({"Threads": "four"}, "Threads"),  # not an integer
        ({"Threads": "1.5"}, "Threads"),
        ({"Threads": "0"}, "at least 1"),  # below the declared minimum
        ({"UCI_Elo": "9999"}, "at most 3190"),  # above the declared maximum
        ({"NoSuchOption": "1"}, "NoSuchOption"),  # the engine has no such option
    ],
)
def test_bad_non_check_options_stop_the_run(tmp_path, options, needle):
    fake = Fake(tmp_path)
    player = fake.player(**options)
    with pytest.raises(EngineStartError, match=needle):
        player.check_ready()
    assert player._engine is None


def test_combo_and_spin_keep_their_exact_value_and_name(tmp_path):
    fake = Fake(tmp_path)
    player = fake.player(Threads="1", Style="Aggressive")
    player.start_engine()
    player.close()
    assert fake.sent() == ["Style value Aggressive"]  # Threads=1 is the default, so not sent
    assert player.name.endswith("@Threads=1@Style=Aggressive")


# -- a name can never disagree with what a non-check option receives ----------


@pytest.mark.parametrize("option", ["Threads", "Label", "Style", "UCI_Elo"])
@pytest.mark.parametrize("value", [True, False])
def test_a_real_bool_for_a_non_check_option_is_refused(tmp_path, option, value):
    fake = Fake(tmp_path)
    player = fake.player(**{option: value})
    with pytest.raises(EngineStartError, match=rf"{option}.*{value}"):
        player.check_ready()
    assert fake.sent() == [] and player._engine is None


@pytest.mark.parametrize("option", ["Label", "Style"])
@pytest.mark.parametrize("value", ["True", "FALSE", "TRUE", " true", "false "])
def test_a_non_canonical_boolean_text_for_a_non_check_option_is_refused(tmp_path, option, value):
    fake = Fake(tmp_path)
    player = fake.player(**{option: value})
    with pytest.raises(EngineStartError, match=rf"{option}.*{value!r}"):
        player.check_ready()
    assert fake.sent() == [] and player._engine is None


# -- the same player object is started again and again, as the arena does -----


@pytest.mark.parametrize(
    "value, expected",
    [
        ("False", []),  # the bug sent "value true" from the second start on
        ("false", []),
        ("FALSE", []),
        (False, []),
        ("True", ["UCI_LimitStrength value true"]),
        (True, ["UCI_LimitStrength value true"]),
    ],
)
def test_every_start_of_the_same_player_applies_the_option_again(tmp_path, value, expected):
    fake = Fake(tmp_path)
    player = fake.player(UCI_LimitStrength=value)
    for _ in range(3):  # pre-flight, then one start per game
        before = len(fake.sent())
        player.check_ready()
        assert fake.sent()[before:] == expected
    player.close()


# -- a check option that is on by default -------------------------------------
# python-chess sends nothing when the value equals the engine's default, so
# `true` sends nothing here (the engine is already on) and `false` must be sent.


@pytest.mark.parametrize("value", [False, "false", "False", "FALSE", " false "])
def test_false_is_sent_for_a_check_option_that_defaults_to_true(tmp_path, value):
    fake = Fake(tmp_path)
    player = fake.player(OnByDefault=value)
    for _ in range(2):
        before = len(fake.sent())
        player.check_ready()
        assert fake.sent()[before:] == ["OnByDefault value false"]


@pytest.mark.parametrize("value", [True, "true", "True", "TRUE"])
def test_true_sends_nothing_for_a_check_option_that_defaults_to_true(tmp_path, value):
    fake = Fake(tmp_path)
    fake.player(OnByDefault=value).check_ready()
    assert fake.sent() == []


@pytest.mark.parametrize("value", ["0", "no", "off"])
def test_a_default_true_check_option_still_refuses_ambiguous_values(tmp_path, value):
    with pytest.raises(EngineStartError, match="OnByDefault"):
        Fake(tmp_path).player(OnByDefault=value).check_ready()
