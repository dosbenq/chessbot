"""Start positions for matches.

Two deterministic players that always start from the initial position would
replay the same game over and over, and "100 games" would really be one game
counted 100 times. So every game starts after a short, hand-picked opening line
(6-10 plies) and the arena plays each line twice, once with each colour.

The lines are written in SAN for readability and converted to UCI move lists
on first use. They are ordinary, roughly balanced opening positions: no
gambits that lose material by force, nothing already won for one side. The
test-suite replays every line and checks that all final positions differ.
"""

from __future__ import annotations

import random
from functools import lru_cache

import chess

_LINES = """
e4 e5 Nf3 Nc6 Bb5 a6 Ba4 Nf6
e4 e5 Nf3 Nc6 Bb5 Nf6 O-O Nxe4
e4 e5 Nf3 Nc6 Bc4 Bc5 c3 Nf6
e4 e5 Nf3 Nc6 Bc4 Nf6 Ng5 d5
e4 e5 Nf3 Nc6 d4 exd4 Nxd4 Nf6
e4 e5 Nf3 Nc6 d4 exd4 Bc4 Bc5
e4 e5 Nf3 Nc6 Nc3 Nf6 Bb5 Bb4
e4 e5 Nf3 Nc6 Nc3 Nf6 d4 exd4
e4 e5 Nf3 Nf6 Nxe5 d6 Nf3 Nxe4
e4 e5 Nf3 Nf6 d4 Nxe4 Bd3 d5
e4 e5 Nf3 d6 d4 Nf6 Nc3 Be7
e4 e5 Nf3 d6 d4 exd4 Nxd4 Nf6
e4 e5 Nc3 Nf6 f4 d5 fxe5 Nxe4
e4 e5 Nc3 Nc6 Bc4 Nf6 d3 Bb4
e4 e5 f4 exf4 Nf3 g5 h4 g4
e4 e5 f4 d5 exd5 exf4 Nf3 Nf6
e4 e5 Bc4 Nf6 d3 c6 Nf3 d5
e4 e5 d4 exd4 Qxd4 Nc6 Qe3 Nf6
e4 e5 Nf3 Nc6 Bb5 f5 Nc3 fxe4
e4 e5 Nf3 Nc6 Bb5 Nd4 Nxd4 exd4
e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3 a6
e4 c5 Nf3 Nc6 d4 cxd4 Nxd4 g6 Nc3 Bg7
e4 c5 Nf3 e6 d4 cxd4 Nxd4 Nc6 Nc3 Qc7
e4 c5 Nf3 e6 d4 cxd4 Nxd4 a6 Bd3 Nf6
e4 c5 Nc3 Nc6 g3 g6 Bg2 Bg7
e4 c5 c3 Nf6 e5 Nd5 d4 cxd4
e4 c5 Nf3 Nc6 Bb5 g6 O-O Bg7
e4 c5 d4 cxd4 c3 dxc3 Nxc3 Nc6
e4 c5 f4 Nc6 Nf3 g6 Bc4 Bg7
e4 c5 Nf3 d6 Bb5+ Bd7 Bxd7+ Qxd7
e4 c5 Nf3 Nf6 e5 Nd5 Nc3 e6
e4 c5 b4 cxb4 a3 d5 exd5 Qxd5
e4 e6 d4 d5 Nc3 Nf6 Bg5 Be7
e4 e6 d4 d5 Nc3 Bb4 e5 c5
e4 e6 d4 d5 Nd2 Nf6 e5 Nfd7
e4 e6 d4 d5 exd5 exd5 Nf3 Nf6
e4 e6 d4 d5 e5 c5 c3 Nc6
e4 c6 d4 d5 Nc3 dxe4 Nxe4 Bf5
e4 c6 d4 d5 e5 Bf5 Nf3 e6
e4 c6 d4 d5 exd5 cxd5 c4 Nf6
e4 c6 Nc3 d5 Nf3 Bg4 h3 Bxf3
e4 d6 d4 Nf6 Nc3 g6 f4 Bg7
e4 d6 d4 Nf6 Nc3 g6 Nf3 Bg7
e4 g6 d4 Bg7 Nc3 c6 Nf3 d5
e4 d5 exd5 Qxd5 Nc3 Qa5 d4 Nf6
e4 d5 exd5 Nf6 d4 Nxd5 Nf3 g6
e4 Nf6 e5 Nd5 d4 d6 Nf3 Bg4
e4 Nf6 e5 Nd5 c4 Nb6 d4 d6
e4 Nc6 Nf3 d6 d4 Nf6 Nc3 Bg4
e4 b6 d4 Bb7 Bd3 Nf6 Qe2 e6
d4 d5 c4 e6 Nc3 Nf6 Bg5 Be7
d4 d5 c4 e6 Nc3 c6 Nf3 Nf6
d4 d5 c4 c6 Nf3 Nf6 Nc3 dxc4
d4 d5 c4 dxc4 Nf3 Nf6 e3 e6
d4 d5 c4 dxc4 e4 e5 Nf3 exd4
d4 d5 Nf3 Nf6 Bf4 e6 e3 c5
d4 d5 Bf4 Nf6 e3 c5 c3 Nc6
d4 d5 Nc3 Nf6 Bg5 Nbd7 e3 e6
d4 Nf6 c4 e6 Nc3 Bb4 e3 O-O
d4 Nf6 c4 e6 Nf3 b6 g3 Bb7
d4 Nf6 c4 e6 Nf3 d5 Nc3 Be7
d4 Nf6 c4 g6 Nc3 Bg7 e4 d6
d4 Nf6 c4 g6 Nc3 d5 cxd5 Nxd5
d4 Nf6 c4 g6 Nf3 Bg7 g3 O-O
d4 Nf6 c4 c5 d5 e6 Nc3 exd5
d4 Nf6 c4 c5 d5 b5 cxb5 a6
d4 Nf6 Nf3 g6 Bf4 Bg7 e3 O-O
d4 Nf6 Bg5 Ne4 Bf4 c5 f3 Qa5
d4 Nf6 Nf3 e6 Bg5 h6 Bh4 d5
d4 Nf6 Nf3 e6 e3 b6 Bd3 Bb7
d4 f5 g3 Nf6 Bg2 e6 Nf3 Be7
d4 e6 e4 d5 Nc3 Nf6 e5 Nfd7
d4 d6 Nf3 Nf6 c4 Nbd7 Nc3 e5
d4 Nf6 c4 e5 dxe5 Ng4 Bf4 Nc6
d4 d5 e3 Nf6 Bd3 c5 b3 Nc6
d4 Nf6 Nc3 d5 Bf4 e6 e3 c5
d4 Nf6 Nf3 d5 Bf4 c5 e3 Nc6
d4 Nf6 Nf3 d5 g3 e6 Bg2 Be7
d4 d5 c4 e5 dxe5 d4 Nf3 Nc6
d4 Nf6 c4 e6 g3 d5 Bg2 Be7
c4 e5 Nc3 Nf6 Nf3 Nc6 g3 d5
c4 e5 Nc3 Nc6 g3 g6 Bg2 Bg7
c4 c5 Nf3 Nf6 Nc3 Nc6 g3 g6
c4 Nf6 Nc3 e6 e4 d5 e5 d4
c4 e6 Nf3 d5 g3 Nf6 Bg2 Be7
c4 c6 e4 d5 exd5 cxd5 Nc3 Nf6
c4 Nf6 g3 c6 Bg2 d5 Nf3 Bf5
Nf3 d5 g3 Nf6 Bg2 e6 O-O Be7
Nf3 Nf6 c4 g6 Nc3 Bg7 e4 d6
Nf3 Nf6 g3 g6 Bg2 Bg7 O-O O-O
Nf3 c5 c4 Nc6 Nc3 Nf6 d4 cxd4
Nf3 d5 c4 c6 e3 Nf6 Nc3 e6
Nf3 g6 e4 Bg7 d4 d6 c4 Nf6
g3 d5 Bg2 Nf6 Nf3 c6 O-O Bg4
b3 e5 Bb2 Nc6 e3 d5 Bb5 Bd6
f4 d5 Nf3 Nf6 e3 g6 Be2 Bg7
b4 e5 Bb2 Bxb4 Bxe5 Nf6 Nf3 Nc6
e3 e5 c4 d6 Nc3 Nf6 Nf3 Nc6
d3 e5 Nf3 Nc6 g3 d5 Nbd2 Nf6
Nc3 d5 e4 d4 Nce2 e5 d3 Nc6
e4 e5 Nf3 Nc6 Bb5 Nf6 d3 Bc5
e4 e5 Nf3 Nc6 Bb5 a6 Bxc6 dxc6 O-O Bg4
e4 e5 Nf3 Nc6 Bb5 a6 Ba4 Nf6 O-O Be7
e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3 g6
e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3 Nc6
e4 c5 Nf3 Nc6 d4 cxd4 Nxd4 e5 Nb5 d6
e4 e6 d3 d5 Nd2 Nf6 Ngf3 c5
e4 e6 Nf3 d5 e5 c5 b4 cxb4
e4 d5 exd5 Qxd5 Nc3 Qd6 d4 Nf6
e4 c6 d4 d5 Nd2 dxe4 Nxe4 Nd7
e4 c6 d4 d5 Nc3 dxe4 Nxe4 Nf6
e4 e5 Nf3 Nc6 Bc4 Nf6 d3 Be7
e4 e5 Nf3 Nc6 Bc4 Nf6 d4 exd4
d4 Nf6 Bf4 e6 e3 c5 c3 Nc6
d4 d5 c4 e6 Nf3 Nf6 g3 Be7
d4 d5 c4 e6 Nc3 Nf6 cxd5 exd5 Bg5 Be7
d4 Nf6 c4 e6 Nc3 d5 Bg5 Be7 e3 O-O
d4 Nf6 c4 d6 Nc3 Nbd7 e4 e5
d4 Nf6 c4 g6 Nc3 Bg7 e4 d6 Nf3 O-O
e4 g6 d4 Bg7 Nf3 d6 Be2 Nf6
e4 e5 Nf3 Nc6 d4 exd4 Nxd4 Bc5 Be3 Qf6
e4 e5 Nf3 Nc6 Bb5 Nge7 c3 a6
e4 c5 Nf3 e6 d3 Nc6 g3 g6
e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3 a6 Be2 e5
e4 e6 d4 d5 Nc3 Nf6 e5 Nfd7 f4 c5
d4 d5 c4 e6 Nc3 Nf6 Nf3 Nbd7 e3 c6
c4 e5 g3 Nf6 Bg2 d5 cxd5 Nxd5
Nf3 Nf6 c4 e6 g3 b6 Bg2 Bb7
"""


@lru_cache(maxsize=1)
def get_openings() -> tuple[tuple[str, ...], ...]:
    """All opening lines as tuples of UCI moves, in a fixed order.

    Raises ``ValueError`` (naming the line) if any line is not legal, so a typo
    cannot silently shrink the pool.
    """
    lines: list[tuple[str, ...]] = []
    for text in _LINES.strip().splitlines():
        board = chess.Board()
        ucis = []
        for san in text.split():
            try:
                move = board.parse_san(san)
                if not move:
                    raise ValueError(f"null move {san!r}")
            except ValueError as exc:
                raise ValueError(f"bad opening line {text!r}: {exc}") from exc
            ucis.append(move.uci())
            board.push(move)
        lines.append(tuple(ucis))
    return tuple(lines)


def select_openings(count: int, seed: int = 0) -> list[tuple[str, ...]]:
    """Pick ``count`` distinct openings, reproducibly.

    The pool is shuffled with a seeded generator so that a small ``count`` is
    spread over many opening families instead of being the first few lines.
    Asking for more openings than exist is an error: repeating a line would
    make deterministic players replay an identical game and fake the sample size.
    """
    pool = get_openings()
    if count < 1:
        raise ValueError("need at least one opening")
    if count > len(pool):
        raise ValueError(
            f"{count} openings requested but only {len(pool)} exist "
            f"(at most {2 * len(pool)} games per pairing)"
        )
    order = list(range(len(pool)))
    random.Random(seed).shuffle(order)
    return [pool[i] for i in order[:count]]
