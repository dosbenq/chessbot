"""The bot ladder of the second play interface: named opponents with a level number.

Every level is one of this repository's own engines at a fixed setting:

* levels 1 and 2 are the built-in players of the first interface
  (``chessbot.web.game``): the greedy capturer and the two-ply lookahead;
* levels 3 to 9 are the compiled core with the shipped network at rising node
  budgets, the last one limited only by the clock in a timed game. Without the
  compiled core they are the Python engine with the network, at budgets scaled
  to its speed.

Strength is described in words only. No rating is shown: the repository's own
ladder is relative (AGENTS.md, "Reporting Elo") and these levels have not been
rated against anything outside it. The exact configuration of each level is
shown in a details tooltip, so nothing is hidden. A level never changes during a
game, and nothing weakens a bot except its stated budget (and, in a timed game,
the clock: see ``chessbot/web2/clock.py``).
"""

from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True)
class Level:
    number: int
    name: str
    strength: str  # in words: beginner ... maximum
    description: str  # one line: how it plays
    kind: str  # "greedy", "lookahead" or "engine"
    nodes: int | None = None  # the engine's budget per move without a clock
    timed_nodes: int | None = None  # its cap in a timed game (the clock decides below that)

    @property
    def id(self) -> str:
        return f"level:{self.number}"


# Budgets for the compiled core (nodes per move). Each step is four to six times the one
# below; the short matches recorded in docs/web2.md put them in this order.
CORE_LADDER = [
    Level(1, "Sprout", "Beginner", "Takes any piece it can; otherwise moves at random.", "greedy"),
    Level(2, "Pip", "Novice", "Looks one move ahead for both sides: grabs free pieces and avoids losing its own "
          "to a direct capture, but sees nothing further.", "lookahead"),
    Level(3, "Bramble", "Casual", "Plays with our engine but only glances at the position: sound moves, "
          "frequent oversights.", "engine", 100),
    Level(4, "Finch", "Improving", "Sees simple tactics a move or two deep; still drops material to anything longer.",
          "engine", 600),
    Level(5, "Quill", "Club player", "Calculates short combinations and keeps its pieces safe most of the time.",
          "engine", 3_000),
    Level(6, "Harbor", "Strong club player", "Solid and patient; punishes loose pieces and weak kings.",
          "engine", 15_000),
    Level(7, "Atlas", "Expert", "Deep enough to find most tactics and to convert an advantage cleanly.",
          "engine", 60_000),
    Level(8, "Vega", "Master", "Thinks several moves ahead on every move; mistakes against it are rarely forgiven.",
          "engine", 250_000),
    Level(9, "Titan", "Maximum", "Our engine at full stretch: without a clock it searches two million positions a "
          "move; on a clock it uses all the time it can safely spend.", "engine", 2_000_000, 30_000_000),
]

# Without the compiled core: the Python engine, about a hundred times slower per node, so
# its budgets are smaller. The same names and words; the details tooltip gives the numbers.
_PYTHON_NODES = {3: 30, 4: 120, 5: 500, 6: 1_500, 7: 4_000, 8: 10_000}
PYTHON_LADDER = [
    level if level.kind != "engine" or level.number == 9 else
    Level(level.number, level.name, level.strength, level.description, level.kind, _PYTHON_NODES[level.number])
    for level in CORE_LADDER
]
PYTHON_LADDER[-1] = Level(9, "Titan", "Maximum", "Our engine at full stretch: without a clock it searches 25,000 "
                          "positions a move; on a clock it uses all the time it can safely spend.", "engine",
                          25_000, 200_000)

DEFAULT_LEVEL = 7

#: Opponents a browser may still have stored from before the ladder, and the level each becomes.
ALIASES = {
    "builtin:random": "level:1",
    "builtin:greedy": "level:1",
    "builtin:lookahead": "level:2",
    "engine:nodes=2500,eval=nn": "level:4",
    "engine:nodes=5000,eval=hce": "level:4",
    "engine:nodes=5000,eval=nn": "level:5",
    "core:nodes=50000": "level:7",
    "core:nodes=400000": "level:8",
}


def details(level: Level, engine: str) -> str:
    """The exact configuration, for the details tooltip. ``engine`` names the engine and
    evaluation used for the engine levels (for example "compiled core, shipped network")."""
    if level.kind == "greedy":
        return "Built-in greedy player (chessbot/web/game.py): the most valuable capture, else a random move."
    if level.kind == "lookahead":
        return ("Built-in lookahead player (chessbot/web/game.py): a two-ply material search that takes "
                "mate in one; ties broken at random.")
    text = f"{engine}. Without a clock: {level.nodes:,} nodes per move."
    if level.timed_nodes:
        return text + f" On a clock: as many as its time allows, up to {level.timed_nodes:,}."
    return text + " On a clock: at most that, fewer when its time runs low."


def public(level: Level, engine: str) -> dict:
    return {
        "name": level.name,
        "level": level.number,
        "strength": level.strength,
        "description": level.description,
        "details": details(level, engine),
    }
