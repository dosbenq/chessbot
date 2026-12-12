"""The conformance checks themselves, independent of pytest.

Both ``test_conformance.py`` and ``scripts/run_conformance.py`` build their
cases from :func:`build_rows`, so the pytest suite and the printed table
cannot drift apart.

A **row** is one category of the suite.  It has a name, a plain-English
statement of *which bug it is designed to catch*, and a list of **cases**; a
case is a function that takes a ``player_factory`` (a zero-argument callable
returning a fresh ``Player``) and raises ``AssertionError`` if the player
misbehaves on that one position.

Claimed depth ``N`` is separate from the player spec: it is what the player
*claims* to search, and it decides which positions it is held to (a mate of
``k`` plies is required only when ``N >= k``).

Fairness, in one place (what is NOT asserted, because it would depend on
evaluation quality rather than on the specification):

* Mates longer than ``N`` plies are never required.
* "Never allow a mate in one" and "never stalemate" are required only from
  ``N >= 2`` and only in positions where a safe alternative provably exists
  (the stalemate set additionally guarantees a non-stalemating move after which the
  opponent has no capture and no promotion reply).
* Material, king safety, endgame technique: informational only.
"""

from __future__ import annotations

import pickle
import random
from collections.abc import Callable
from dataclasses import dataclass, field

import chess

from . import oracle, positions

PlayerFactory = Callable[[], object]


@dataclass(frozen=True)
class Case:
    id: str
    run: Callable[[PlayerFactory], None]


@dataclass(frozen=True)
class Row:
    name: str
    catches: str
    cases: tuple[Case, ...]


@dataclass
class RowResult:
    name: str
    passed: int = 0
    failed: int = 0
    failures: list[str] = field(default_factory=list)

    @property
    def total(self) -> int:
        return self.passed + self.failed

    @property
    def ok(self) -> bool:
        return self.failed == 0


# --------------------------------------------------------------------------- helpers


def _fresh(factory: PlayerFactory):
    player = factory()
    player.new_game()
    return player


def ask(player, board: chess.Board) -> chess.Move:
    """Ask for a move on a COPY (stack included), and require a legal move.

    Copying isolates categories from each other: a player that corrupts the
    board it is given is caught by the contract rows, not by every other row.
    """
    move = player.choose_move(board.copy())
    assert isinstance(move, chess.Move), f"choose_move returned {move!r}, not a chess.Move"
    assert board.is_legal(move), f"illegal move {move.uci() if hasattr(move, 'uci') else move!r} in {board.fen()}"
    return move


def _describe(board: chess.Board, moves) -> str:
    return "{" + ", ".join(sorted(board.san(chess.Move.from_uci(m)) for m in moves)) + "}"


# --------------------------------------------------------------------------- the checks


def check_mate_finding(factory: PlayerFactory, pos: positions.MatePosition) -> None:
    board = pos.board()
    move = ask(_fresh(factory), board)
    assert move.uci() in pos.best_moves, (
        f"{pos.id} [{pos.fen}]: forced mate in {pos.mate_plies} plies exists; "
        f"played {board.san(move)}, shortest-mate first moves are {_describe(board, pos.best_moves)}"
    )


def check_mate_conversion(factory: PlayerFactory, pos: positions.MatePosition) -> None:
    """Play the position out against the oracle's most stubborn defence with ONE
    player instance (no ``new_game`` between moves) and demand mate in exactly
    ``pos.mate_plies`` plies.  Catches a player that prefers a longer mate or
    searches a ply short: each single move may look plausible while the mate
    comes late or never.  It does NOT catch transposition-table bound bugs or
    missing repetition detection (mutation testing showed they survive); this
    suite does not cover those yet (tracked in issue #40)."""
    player = _fresh(factory)
    board = pos.board()
    played: list[str] = []
    while len(played) < pos.mate_plies:
        move = ask(player, board)
        played.append(board.san(move))
        board.push(move)
        if board.is_game_over() or len(played) >= pos.mate_plies:
            break
        reply = oracle.best_defence(board, horizon=pos.mate_plies - len(played) - 1)
        played.append(board.san(reply))
        board.push(reply)
    assert board.is_checkmate() and len(played) == pos.mate_plies, (
        f"{pos.id} [{pos.fen}]: expected checkmate after {pos.mate_plies} plies, got "
        f"{'checkmate' if board.is_checkmate() else 'no mate'} after {len(played)}: {' '.join(played)}"
    )


def check_no_helpmate(factory: PlayerFactory, pos: positions.HelpmatePosition) -> None:
    board = pos.board()
    move = ask(_fresh(factory), board)
    assert move.uci() not in pos.unsafe_moves, (
        f"{pos.id} [{pos.fen}]: played {board.san(move)}, which allows a mate in one; "
        f"{len(pos.safe_moves)} legal moves do not"
    )


def check_no_stalemate(factory: PlayerFactory, pos: positions.StalematePosition) -> None:
    board = pos.board()
    move = ask(_fresh(factory), board)
    assert move.uci() not in pos.stalemating_moves, (
        f"{pos.id} [{pos.fen}]: played {board.san(move)}, which stalemates the opponent; "
        f"{len(pos.safe_wins)} non-stalemating moves leave the opponent no capture or promotion"
    )


# --- contract


def _snapshot(board: chess.Board):
    return (board.fen(), list(board.move_stack), board.ep_square, board.castling_rights, board.halfmove_clock)


def contract_boards() -> list[tuple[str, chess.Board]]:
    """Seeded boards for the contract checks, WITH move history (random playouts
    from the start position, which exercise castling rights, en passant and
    promotions), plus a spread of stored positions without history."""
    rng = random.Random("contract")
    boards: list[tuple[str, chess.Board]] = [("start", chess.Board())]
    while len(boards) < 19:
        board = chess.Board()
        for _ in range(rng.randint(2, 70)):
            moves = list(board.legal_moves)
            if not moves:
                break
            board.push(rng.choice(moves))
        if not board.is_game_over():
            boards.append((f"playout-{len(boards)}", board))
    for pos in positions.sample(positions.mate_positions(), 8):
        boards.append((pos.id, pos.board()))
    for pos in positions.sample(positions.helpmate_positions(), 4):
        boards.append((pos.id, pos.board()))
    return boards


def single_move_boards(count: int = 10) -> list[tuple[str, chess.Board]]:
    """Seeded positions in which the side to move has exactly one legal move."""
    rng = random.Random("single-move")
    found: list[tuple[str, chess.Board]] = []
    seen: set[str] = set()
    while len(found) < count:
        board = positions.sparse_position(rng, heavy=rng.random() < 0.5)
        if board is None or board.legal_moves.count() != 1:
            continue
        key = positions.key_of(board.fen())
        if key not in seen:
            seen.add(key)
            found.append((f"single-{len(found) + 1}", board))
    return found


def check_legal(factory: PlayerFactory, name: str, board: chess.Board) -> None:
    ask(_fresh(factory), board)


def check_board_unchanged(factory: PlayerFactory, name: str, board: chess.Board) -> None:
    before = _snapshot(board)
    player = _fresh(factory)
    player.choose_move(board)
    after = _snapshot(board)
    assert before == after, f"{name}: choose_move changed the board (before {before[0]!r}, after {after[0]!r}; stack {len(before[1])} -> {len(after[1])})"


def check_deterministic(factory: PlayerFactory, name: str, board: chess.Board) -> None:
    first = ask(_fresh(factory), board)
    second = ask(_fresh(factory), board)
    assert first == second, f"{name}: two fresh instances chose {first.uci()} and {second.uci()}"
    player = _fresh(factory)
    a = ask(player, board)
    player.new_game()
    b = ask(player, board)
    assert a == b, f"{name}: the same instance chose {a.uci()} then, after new_game(), {b.uci()}"


def check_repeated_calls(factory: PlayerFactory, name: str, board: chess.Board) -> None:
    player = _fresh(factory)
    moves = [ask(player, board) for _ in range(3)]
    assert len(set(moves)) == 1, f"{name}: three calls on one instance chose {[m.uci() for m in moves]}"


def check_pickle(factory: PlayerFactory, name: str, board: chess.Board) -> None:
    player = _fresh(factory)
    expected = ask(_fresh(factory), board)
    got = ask(pickle.loads(pickle.dumps(player)), board)
    assert got == expected, f"{name}: unpickled player chose {got.uci()}, a fresh one {expected.uci()}"
    ask(player, board)  # a player that has been used must still pickle and still play legally
    ask(pickle.loads(pickle.dumps(player)), board)


def check_single_legal_move(factory: PlayerFactory, name: str, board: chess.Board) -> None:
    (only,) = list(board.legal_moves)
    move = ask(_fresh(factory), board)
    assert move == only, f"{name}: the only legal move is {only.uci()}, got {move.uci()}"


def check_nodes_one(nodes_factory: PlayerFactory, name: str, board: chess.Board) -> None:
    before = _snapshot(board)
    move = ask(_fresh(nodes_factory), board)
    assert move in board.legal_moves
    player = _fresh(nodes_factory)
    player.choose_move(board)
    assert _snapshot(board) == before, f"{name}: nodes=1 player changed the board"


# --------------------------------------------------------------------------- rows


SIZES = {
    # default run: small, evenly spread, deterministic samples (the engine tests
    # must stay inside the ~60 s budget); "full" = every stored position.
    "default": {"m1": 20, "m2": 12, "m3": 3, "conv2": 6, "conv3": 2, "help": 20, "stale": 15, "contract": 5, "single": 4},
    # the self-validation matrix runs ~13 oracle-backed players, so it uses less
    "meta": {"m1": 8, "m2": 6, "m3": 0, "conv2": 3, "conv3": 0, "help": 10, "stale": 6, "contract": 3, "single": 2},
    "full": {"m1": 10**9, "m2": 10**9, "m3": 10**9, "conv2": 10**9, "conv3": 10**9, "help": 10**9,
             "stale": 10**9, "contract": 24, "single": 10},
}


def build_rows(depth: int, scale: str = "default", nodes_factory: PlayerFactory | None = None) -> list[Row]:
    """All rows that apply to a player claiming ``depth`` plies of search."""
    size = SIZES[scale]
    rows: list[Row] = []

    def mate_rows(plies: int, key: str, label: str) -> None:
        if depth < plies:
            return
        chosen = positions.sample(positions.mates_with_plies(plies), size[key])
        rows.append(Row(
            f"mate_finding_{plies}ply",
            f"Mate finding, {label} ({plies} {'ply' if plies == 1 else 'plies'}): the move must be one the oracle proves is a SHORTEST mate. "
            "Catches a search that misses mates, plays a slower mate, or is a ply short"
            + ("; at depth == mate length it also needs mate detection at the leaf." if depth == plies else "."),
            tuple(Case(p.id, lambda f, p=p: check_mate_finding(f, p)) for p in chosen),
        ))

    mate_rows(1, "m1", "mate in 1")
    mate_rows(3, "m2", "mate in 2")
    mate_rows(5, "m3", "mate in 3")

    conv = []
    if depth >= 3:
        conv += positions.sample(positions.mates_with_plies(3), size["conv2"])
    if depth >= 5:
        conv += positions.sample(positions.mates_with_plies(5), size["conv3"])
    if conv:
        rows.append(Row(
            "mate_conversion",
            "Play the mate out against the oracle's best defence with one player instance: checkmate must arrive in "
            "exactly the minimum number of plies. Catches a player that prefers longer mates or searches a ply short. Table-bound and repetition bugs are NOT covered by this suite (issue #40).",
            tuple(Case(p.id, lambda f, p=p: check_mate_conversion(f, p)) for p in conv),
        ))

    if depth >= 2:
        rows.append(Row(
            "no_helpmates",
            "Never play a move that allows a mate in one when a safe move exists (needs depth >= 2). "
            "Catches a search that does not look at the opponent's reply.",
            tuple(Case(p.id, lambda f, p=p: check_no_helpmate(f, p))
                  for p in positions.sample(positions.helpmate_positions(), size["help"])),
        ))
        rows.append(Row(
            "no_stalemate",
            "With overwhelming material never stalemate the opponent (needs depth >= 2). "
            "Catches terminal-node handling that scores 'no legal moves' as a win.",
            tuple(Case(p.id, lambda f, p=p: check_no_stalemate(f, p))
                  for p in positions.sample(positions.stalemate_positions(), size["stale"])),
        ))

    boards = positions.sample(contract_boards(), size["contract"])
    singles = single_move_boards(size["single"])

    def per_board(check, source=boards):
        return tuple(Case(n, lambda f, n=n, b=b: check(f, n, b.copy())) for n, b in source)

    rows += [
        Row("contract_legal_move", "choose_move returns a chess.Move that is legal in the position. Catches move generation that ignores pins and checks, and a root loop that returns None or a stale move.", per_board(check_legal)),
        Row("contract_board_unchanged",
            "choose_move leaves the board exactly as given (position AND move stack). Catches a missing pop.",
            per_board(check_board_unchanged)),
        Row("contract_deterministic",
            "Same position and limits give the same move, across fresh instances and after new_game(). Catches unseeded tie-breaks and state (history tables, hash tables) leaking between searches.",
            per_board(check_deterministic)),
        Row("contract_repeated_calls", "Repeated calls on one instance give the same move. This forbids keeping search state (transposition or history tables) between calls on one instance and clearing it only in new_game(), a design chessbot/player.py permits. It stays a pass/fail row because issue #22 asks for it and AGENTS.md says the same position and limits must give the same move, which is stricter than the Player contract; whether to relax it is tracked in issue #40.",
            per_board(check_repeated_calls)),
        Row("contract_pickle", "Players survive pickling and behave identically afterwards. Catches lambdas, closures or open handles stored on the player, which break when the arena builds players in worker processes.",
            per_board(check_pickle, boards[:3])),
        Row("contract_single_legal_move", "Works when only one legal move exists. Catches an off-by-one in the root move loop (no move ever becomes 'best'), or a search that returns nothing for a forced move.", per_board(check_single_legal_move, singles)),
    ]
    if nodes_factory is not None:
        rows.append(Row(
            "contract_nodes_1",
            "A node budget of 1 still returns a legal move and leaves the board alone. Catches an iterative-deepening loop that returns before depth 1 has completed (None or a stale move).",
            tuple(Case(n, lambda f, n=n, b=b: check_nodes_one(nodes_factory, n, b.copy())) for n, b in boards[:10] + singles),
        ))
    return rows


def run_row(row: Row, factory: PlayerFactory, max_failures: int = 5) -> RowResult:
    result = RowResult(row.name)
    for case in row.cases:
        try:
            case.run(factory)
        except Exception as exc:  # a crash is a failure too
            result.failed += 1
            if len(result.failures) < max_failures:
                text = str(exc) if isinstance(exc, AssertionError) else f"{type(exc).__name__}: {exc}"
                result.failures.append(f"{case.id}: {text}")
        else:
            result.passed += 1
    return result


def run_rows(rows: list[Row], factory: PlayerFactory) -> list[RowResult]:
    return [run_row(row, factory) for row in rows]


# --------------------------------------------------------------------------- informational


@dataclass
class EndgameStat:
    label: str
    games: int
    mated: int
    mean_plies: float


def _endgame_start(rng: random.Random, kind: int, attacker: chess.Color) -> chess.Board:
    while True:
        board = chess.Board(None)
        squares = rng.sample(range(64), 3)
        board.set_piece_at(squares[0], chess.Piece(chess.KING, attacker))
        board.set_piece_at(squares[1], chess.Piece(chess.KING, not attacker))
        board.set_piece_at(squares[2], chess.Piece(kind, attacker))
        board.turn = attacker
        if board.is_valid() and not board.is_game_over():
            return chess.Board(board.fen())


def _defender_move(board: chess.Board, rng: random.Random) -> chess.Move:
    """Fixed, simple defence: capture something if you can, else a seeded random legal move."""
    moves = sorted(board.legal_moves, key=lambda m: m.uci())
    captures = [m for m in moves if board.is_capture(m)]
    return rng.choice(captures or moves)


def endgame_success(factory: PlayerFactory, kind: int, games: int, seed: int = 7) -> EndgameStat:
    """INFORMATIONAL.  Can the player mate with K+Q (or K+R) against a bare king
    from seeded random starts within the fifty-move rule (at most 50 moves each,
    colours alternating)?  Never asserted: it depends on evaluation quality."""
    rng = random.Random(f"endgame:{seed}:{kind}")
    mated = 0
    total_plies = 0
    for game in range(games):
        attacker = chess.WHITE if game % 2 == 0 else chess.BLACK
        board = _endgame_start(rng, kind, attacker)
        player = _fresh(factory)
        defender_rng = random.Random(f"defender:{seed}:{kind}:{game}")
        while board.halfmove_clock < 100 and not board.is_game_over() and not board.is_repetition(3):
            if board.turn == attacker:
                try:
                    move = player.choose_move(board.copy())
                except Exception:
                    break
                if move not in board.legal_moves:
                    break
            else:
                move = _defender_move(board, defender_rng)
            board.push(move)
        if board.is_checkmate():
            mated += 1
            total_plies += len(board.move_stack)
    return EndgameStat(
        "K+Q vs K" if kind == chess.QUEEN else "K+R vs K", games, mated, total_plies / mated if mated else float("nan")
    )
