"""Start the second (richer) play interface. See docs/web2.md.

    uv run python scripts/serve2.py                       # built-in and engine opponents
    uv run python scripts/serve2.py --player builtin      # built-in opponents only
    uv run python scripts/serve2.py --player engine:depth=3 --player engine:nodes=5000

Opponents answer as soon as they have a move; ``--think-delay`` adds a minimum
thinking time if you want one. ``--player`` may be repeated; each value becomes one opponent in the page (the
first is the default). ``builtin`` offers three small built-in opponents; any
other value is an arena player spec. A spec that cannot be resolved stops the
server rather than being replaced by another opponent. When the compiled core
has been built (``sh core/build.sh``) and ``--player`` is not given, it is
offered too. The server only listens on 127.0.0.1 and runs beside the first
interface (default port 8766, the first interface uses 8765).
"""

import argparse
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

import chess.engine  # noqa: E402

from chessbot.web.game import Preset, PresetError, resolve_presets  # noqa: E402
from chessbot.web2.analysis import CoreAnalyzer, PythonAnalyzer  # noqa: E402
from chessbot.web2.bots import CALIBRATION_FENS, CoreBot  # noqa: E402
from chessbot.web2.clock import measure  # noqa: E402
from chessbot.web2.server import run  # noqa: E402
from chessbot.web2.service import DEFAULT_ANSWER_TIMEOUT, GameService  # noqa: E402

# Python-engine opponents, strongest first (without the compiled core, the first is the default).
DEFAULT_PLAYERS = [
    ("engine:nodes=5000,eval=nn", "Engine · neural · 5,000 nodes"),
    ("engine:nodes=2500,eval=nn", "Engine · neural · 2,500 nodes"),
    ("engine:nodes=5000,eval=hce", "Engine · hand-written · 5,000 nodes"),
    ("builtin", None),
]
#: Not offered by this interface (owner's decision), unless named exactly with --player.
LEFT_OUT = {"builtin:random"}
CORE_BINARY = ROOT / "core" / "chessbot-core"
SHIPPED_NETWORK = ROOT / "chessbot" / "nn" / "weights" / "eval_net.npz"
#: The core's recorded baseline options, used with the shipped network.
CORE_BASELINE_OPTIONS = {"Selective": True, "QsSee": True, "Rfp": True, "Futility": True, "CheckExt": True}
CORE_EVAL_NODES = 100_000  # evaluation bar, compiled core
PYTHON_EVAL_NODES = 4_000  # evaluation bar, Python engine (much slower per node)
CORE_REVIEW_NODES = 200_000  # game review, compiled core
PYTHON_REVIEW_NODES = 8_000  # game review, Python engine
CALIBRATION_NODES = 200_000  # nodes per position when measuring the core's speed at start-up
CORE_PLAYERS = [  # (id shown to the page, node budget); the first is the default opponent
    ("core:nodes=50000", 50_000),
    ("core:nodes=400000", 400_000),
]


class CoreSetup:
    """How the compiled core runs here: the shipped network (exported once, at start-up, to a
    temporary folder removed on exit) with the baseline options, or the classic evaluation if
    the export failed. ``kind`` is the word used in labels."""

    def __init__(self) -> None:
        self.options: dict = {}
        self.kind = "classic"
        self.note = ""
        self._folder: str | None = None

    def prepare(self) -> "CoreSetup":
        try:
            self.options = {"EvalFile": str(export_shipped_network(self._make_folder())), **CORE_BASELINE_OPTIONS}
            self.kind = "neural"
        except Exception as exc:  # never fatal: the classic evaluation still works
            self.cleanup()
            self.options, self.kind = {}, "classic"
            self.note = f"the shipped network could not be exported ({type(exc).__name__}: {exc}); using the classic evaluation"
            print(f"warning: {self.note}", file=sys.stderr)
        return self

    def _make_folder(self) -> Path:
        import atexit
        import tempfile

        self._folder = tempfile.mkdtemp(prefix="chessbot-web2-net-")
        atexit.register(self.cleanup)
        return Path(self._folder)

    def cleanup(self) -> None:
        import shutil

        if self._folder is not None:
            shutil.rmtree(self._folder, ignore_errors=True)
            self._folder = None

    def label(self, nodes: int) -> str:
        if self.kind == "neural":
            return f"Compiled core · neural · {nodes:,} nodes"
        return f"Compiled core · classic (network unavailable) · {nodes:,} nodes"


def export_shipped_network(folder: Path) -> Path:
    """Write the shipped network (and only it) in the core's integer format into ``folder``,
    with the repository's own exporter."""
    import importlib.util

    spec = importlib.util.spec_from_file_location("export_net_for_core", ROOT / "scripts" / "export_net_for_core.py")
    exporter = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(exporter)
    data = exporter.encode_int(exporter.quantise_int(exporter.read_arrays(SHIPPED_NETWORK, "psq768-v1")), "psq768-v1")
    target = folder / "eval_net.int.bin"
    target.write_bytes(data)
    return target


_CORE: CoreSetup | None = None


def core_setup() -> CoreSetup:
    global _CORE
    if _CORE is None:
        _CORE = CoreSetup().prepare()
    return _CORE


_CORE_SPEED = None


def core_speed():
    """How fast the compiled core searches on this machine, measured once at start-up (see
    chessbot/web2/clock.py): the median over three positions at CALIBRATION_NODES, less the
    fixed cost of a one-node search. Used by the time manager of timed games only."""
    global _CORE_SPEED
    if _CORE_SPEED is None:
        setup = core_setup()
        probe = CoreBot(str(CORE_BINARY), setup.options, CALIBRATION_NODES, "calibration")
        try:
            _CORE_SPEED = measure(probe.search_nodes, [chess.Board(f) for f in CALIBRATION_FENS], CALIBRATION_NODES)
        finally:
            probe.close()
        print(f"compiled core speed on this machine: {_CORE_SPEED.nps:,.0f} nodes a second, "
              f"{_CORE_SPEED.overhead_ms:.1f} ms a move (used to turn clock time into nodes)", flush=True)
    return _CORE_SPEED


def core_presets() -> list:
    """The compiled core as opponents, if it has been built. Never fatal: it is optional.

    The player is built from an argument list, not a ``uci:`` spec string, so a
    path with spaces works and no local path reaches the page.
    """
    if not CORE_BINARY.is_file():
        return []
    setup = core_setup()
    speed = core_speed()
    return [
        Preset(preset_id, setup.label(nodes), preset_id,
               CoreBot(str(CORE_BINARY), setup.options, nodes, preset_id, speed=speed))
        for preset_id, nodes in CORE_PLAYERS
    ]


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--player", action="append", metavar="SPEC",
                        help="opponent: builtin (greedy and lookahead), builtin:<greedy|lookahead|random>, "
                             "or an arena spec; repeatable")
    parser.add_argument("--port", type=int, default=8766, help="port on 127.0.0.1 (default 8766; 0 picks a free one)")
    parser.add_argument("--think-delay", type=float, default=0.0, metavar="SECONDS",
                        help="make every opponent take at least this long per move (default 0: every opponent, "
                             "the built-ins included, answers as soon as it has a move)")
    parser.add_argument("--answer-timeout", type=float, default=DEFAULT_ANSWER_TIMEOUT, metavar="SECONDS",
                        help=f"stop the game if the opponent has not answered after this long (default {DEFAULT_ANSWER_TIMEOUT:g})")
    parser.add_argument("--eval-nodes", type=int, default=None, metavar="N",
                        help="node budget per position for the evaluation bar (default: 100,000 with the compiled "
                             f"core, {PYTHON_EVAL_NODES:,} with the Python engine when the core is not built)")
    parser.add_argument("--no-eval", action="store_true", help="offer no evaluation bar")
    parser.add_argument("--review-nodes", type=int, default=None, metavar="N",
                        help="node budget per position for a game review (default: 200,000 with the compiled "
                             f"core, {PYTHON_REVIEW_NODES:,} with the Python engine when the core is not built)")
    parser.add_argument("--open", action="store_true", help="open the page in the default browser")
    parser.add_argument("--verbose", action="store_true", help="log every HTTP request")
    args = parser.parse_args(argv)
    if args.answer_timeout <= 0:
        parser.error("--answer-timeout must be positive")
    if args.review_nodes is not None and args.review_nodes < 1:
        parser.error("--review-nodes must be at least 1")
    if args.eval_nodes is not None and args.eval_nodes < 1:
        parser.error("--eval-nodes must be at least 1")
    if args.think_delay < 0:
        parser.error("--think-delay cannot be negative")
    return args


def build_presets(args: argparse.Namespace) -> list:
    """The opponents for these arguments. Raises ``PresetError`` if one cannot be built."""
    specs = args.player if args.player is not None else [spec for spec, _ in DEFAULT_PLAYERS]
    named = {spec.strip() for spec in specs}
    presets = [p for p in resolve_presets(specs, think_delay=args.think_delay)
               if p.id not in LEFT_OUT or p.id in named]
    if args.player is None:
        labels = dict(DEFAULT_PLAYERS)
        for preset in presets:
            if labels.get(preset.id) is not None:
                preset.label = labels[preset.id]
        presets = core_presets() + presets  # the compiled core, when built, is the default opponent
    if not presets:
        raise PresetError("no opponent left to offer")
    return presets


def build_analyzer(args: argparse.Namespace):
    """The evaluation bar's own engine: the compiled core if built, else the Python engine.

    It is a separate analysis player, never an opponent's player object.
    """
    if args.no_eval:
        return None
    if CORE_BINARY.is_file():
        setup = core_setup()
        return CoreAnalyzer(str(CORE_BINARY), args.eval_nodes or CORE_EVAL_NODES, options=setup.options,
                            evaluation=setup.kind)
    return PythonAnalyzer(args.eval_nodes or PYTHON_EVAL_NODES)


def build_reviewer(args: argparse.Namespace):
    """The game review's engine: the same analysis player as the bar, with the review's budget."""
    if CORE_BINARY.is_file():
        setup = core_setup()
        return CoreAnalyzer(str(CORE_BINARY), args.review_nodes or CORE_REVIEW_NODES, options=setup.options,
                            evaluation=setup.kind)
    return PythonAnalyzer(args.review_nodes or PYTHON_REVIEW_NODES)


def stop_on_sigterm() -> None:
    """Make SIGTERM stop the server like Ctrl+C does, so the clean-up registered for exit
    (the engine processes and the temporary network folder) runs either way."""
    import signal

    def _stop(signum, frame):
        raise KeyboardInterrupt

    signal.signal(signal.SIGTERM, _stop)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    stop_on_sigterm()
    try:
        presets = build_presets(args)
    except PresetError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 2
    analyzer = build_analyzer(args)
    if analyzer is not None:
        print(f"evaluation bar: {analyzer.description}", flush=True)
    reviewer = build_reviewer(args)
    print(f"game review: {reviewer.description}", flush=True)
    service = GameService(presets, answer_timeout=args.answer_timeout, analyzer=analyzer, reviewer=reviewer)
    run(service, port=args.port, open_browser=args.open)
    return 0


if __name__ == "__main__":
    sys.exit(main())
