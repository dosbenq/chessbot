"""Alpha-beta search: the part of the engine that looks ahead.

The big picture
---------------
Chess is a game tree: positions are nodes, legal moves are edges. We cannot
walk the whole tree, so we walk it to a fixed depth and score the leaves with
the evaluation function. Everything in this file is either (a) a way to get
the *same answer* as plain minimax while visiting far fewer nodes, or (b) a
guard that keeps that answer correct in awkward situations (draws, mates).

Techniques, and why each one is here
------------------------------------
* **Negamax.** In a zero-sum game "my best score" is "minus the opponent's
  best score", so one function serves both sides. The evaluation is always
  from the side to move's perspective, which makes this work directly.
* **Alpha-beta pruning.** ``alpha`` is the best score the side to move is
  already guaranteed, ``beta`` the best the opponent will allow. Once a move
  scores >= ``beta`` the opponent would never let us reach this position, so
  the remaining moves are skipped. It returns the same value as minus-max,
  just faster, and it is fastest when the best moves are tried first.
* **Iterative deepening.** Search depth 1, then 2, then 3 ... Each shallow
  pass leaves the transposition table and ordering heuristics primed for the
  next, which makes the deep pass cheaper than searching it cold. It also
  gives a complete answer to fall back on when a node budget runs out.
* **Quiescence search.** A fixed-depth search can stop in the middle of a
  capture sequence and misjudge the position ("I just took a queen" - but the
  recapture is next move). At depth 0 we keep searching captures and
  promotions until the position is quiet, and the side to move may "stand
  pat" (decline to capture) because it is never forced to. When the side to
  move is in check, standing pat would be wrong (check is not optional), so
  there we search every legal evasion instead, which also detects checkmate
  at the horizon.
* **Transposition table.** Different move orders reach the same position. We
  cache each result keyed by a hash of the position, tagged EXACT, LOWER
  bound (we failed high) or UPPER bound (we failed low), because alpha-beta
  often only proves a bound rather than a value.
* **Move ordering.** Try the table move first, then captures ordered by
  MVV-LVA (most valuable victim, least valuable attacker), then killer moves
  (quiet moves that caused a cutoff at the same ply in a sibling branch), then
  quiet moves by the history heuristic (how often a from->to move caused
  cutoffs anywhere in the search).
* **Mate scores.** A mate is scored ``MATE - ply`` so a faster mate is a
  bigger number and the engine prefers it. Because a table entry is reused at
  a different ply than where it was stored, mate scores are stored relative to
  the node ("mate in k from here") and converted back when read.
* **Draws inside the search.** Repetition (a position already seen on the
  current line, including the game played before the root) and the fifty-move
  rule score 0, and so does insufficient material. Without this a side that
  is winning can shuffle into a repetition, and a side that is losing cannot
  find the perpetual. Draw checks run *before* the table probe: table scores
  do not know about the path that led to a position, so they must not be
  allowed to hide a repetition.

Selective search (optional, off by default)
-------------------------------------------
``Searcher(selective=True)`` adds two classic techniques. Both trade the
guarantee "depth N looks at every line N plies deep" for the chance to look
deeper where it matters, so both are heuristics that can be wrong:

* **Null-move pruning.** If we are already doing well enough (static score >=
  beta), hand the opponent a free move ("pass") and search the result shallower
  by ``_NULL_REDUCTION`` extra plies. If even that still scores >= beta, a real
  move would too, so the node is cut off. *Buys:* whole subtrees skipped.
  *Risks:* zugzwang (positions where passing would be best, so every real move
  is worse), which is why it is never tried in check or when the side to move
  has only pawns and a king, and never twice in a row.
* **Late-move reductions (LMR).** Moves are ordered best-first, so quiet moves
  late in the list are usually bad. They are searched one or two plies shallower
  and only searched again at full depth if they unexpectedly beat alpha. *Buys:*
  depth for the first moves. *Risks:* a good quiet move hidden late in the list
  is seen later, or not at all if the reduced search misjudges it.

Neither touches quiescence. A reduced or null-move child is stored in the
transposition table under the (shallower) depth it was really searched to, so it
cannot answer a request for a deeper search. A node cut off by the null move
stores nothing. A parent whose children were partly reduced is stored under its
own nominal depth: in selective mode a table score means "the selective search
to this nominal depth said so", which is what the mode promises. With
``selective=False`` none of this code runs and every search is move-for-move
what it was before.

Fair-play notes
---------------
The search limit is a depth or a node count, never the clock, and nothing
here is randomised, so the same position and limits always give the same
move. The table, killers and history are cleared at the start of every
``search`` call for exactly that reason: reusing them across moves would make
the answer depend on which moves were searched earlier.
"""

from __future__ import annotations

import sys
from dataclasses import dataclass
from typing import Callable

import chess

from chessbot.engine.evaluate import evaluate as default_evaluate

INF = 1_000_000
MATE = 30_000
# Node limit meaning "no node limit". Deliberately not INF (the score bound):
# reusing that capped every depth-limited search at a million nodes.
UNLIMITED_NODES = sys.maxsize
# Anything with |score| above this is a forced mate (MATE minus at most
# MAX_PLY plies).
MAX_PLY = 128
MATE_BOUND = MATE - MAX_PLY
# Iterative deepening never goes deeper than this, which leaves room below
# MAX_PLY for quiescence plies so mate scores always stay above MATE_BOUND.
MAX_DEPTH = 64

# Transposition table entry kinds.
EXACT = 0
LOWER = 1  # score is a lower bound (search failed high: score >= beta)
UPPER = 2  # score is an upper bound (search failed low: score <= alpha)

# Table size cap. When full it is simply emptied, which keeps memory bounded
# and the behaviour deterministic.
TT_MAX_ENTRIES = 500_000

# Selective search tuning. The null move is searched ``_NULL_REDUCTION`` plies
# shallower than a real move would be (on top of the one ply the pass uses) and
# only where there are at least ``_NULL_MIN_DEPTH`` plies left. LMR starts at
# the ``_LMR_FIRST``-th move (0-based) of a node with ``_LMR_MIN_DEPTH`` plies
# left, reducing by one ply, or two for the very late moves of deeper nodes.
_NULL_REDUCTION = 2
_NULL_MIN_DEPTH = 3
_LMR_MIN_DEPTH = 3
_LMR_FIRST = 3
_LMR_DEEP_FIRST = 6
_LMR_DEEP_MIN_DEPTH = 4

# Most plies the quiescence search will spend answering checks in a row. This
# only exists to make endless check/evasion cycles impossible.
_MAX_QCHECK_PLIES = 6

# Piece values used only for ordering (index = piece type, 0 unused).
_ORDER_VALUE = (0, 1, 3, 3, 5, 9, 100)

_RANK_8 = chess.BB_RANK_8
_RANK_1 = chess.BB_RANK_1
_RANK_7 = chess.BB_RANK_7
_RANK_2 = chess.BB_RANK_2

# Ordering score bands (higher is tried first).
_TT_MOVE_SCORE = 10_000_000
_CAPTURE_BASE = 1_000_000
_KILLER_1 = 900_000
_KILLER_2 = 800_000
_HISTORY_CAP = 700_000
_HISTORY_LIMIT = 1_000_000  # halve the table once an entry passes this


class _Abort(Exception):
    """Raised inside the search to unwind when the node budget is spent."""


@dataclass(frozen=True)
class SearchResult:
    """What a finished search reports.

    ``score`` is in centipawns from the side to move's perspective. Mates are
    large values: use ``mate_in`` to read them. ``depth`` is the last fully
    completed iteration and ``nodes`` counts every node visited, including
    quiescence nodes and any partly finished iteration that was abandoned.
    """

    move: chess.Move
    score: int
    depth: int
    nodes: int

    @property
    def mate_in(self) -> int | None:
        """Signed full moves to mate (positive: we mate), or ``None``."""
        if self.score > MATE_BOUND:
            return (MATE - self.score + 1) // 2
        if self.score < -MATE_BOUND:
            return -((MATE + self.score + 1) // 2)
        return None


def position_key(board: chess.Board) -> int:
    """An exact, collision-free integer key for the position.

    It packs the same facts python-chess uses to decide that two positions are
    "the same" for repetition: piece placement, side to move, castling rights
    and the en-passant square (only when an en-passant capture is actually
    legal). Each field gets its own fixed-width slot of one big integer, so
    two different positions can never share a key, and the dictionary's own
    hash does the fast lookup. (Hashing the bitboards with Python's ``hash``
    would not be safe: ints are hashed modulo 2**61 - 1, so squares f8/g8/h8
    alias a1/b1/c1.) Building it by hand is about 10x faster than
    ``chess.polyglot.zobrist_hash``, which rebuilds a Zobrist hash from
    scratch on every call.
    """
    ep = board.ep_square
    ep = ep + 1 if ep is not None and board.has_legal_en_passant() else 0
    key = board.pawns
    key = (key << 64) | board.knights
    key = (key << 64) | board.bishops
    key = (key << 64) | board.rooks
    key = (key << 64) | board.queens
    key = (key << 64) | board.kings
    key = (key << 64) | board.occupied_co[chess.WHITE]
    key = (key << 64) | board.occupied_co[chess.BLACK]
    key = (key << 64) | board.clean_castling_rights()
    return (((key << 7) | ep) << 1) | board.turn


class Searcher:
    """Iterative-deepening alpha-beta searcher.

    One instance owns the transposition table and ordering tables, but they
    are reset by every call to :meth:`search`, so a ``Searcher`` carries no
    information from one move to the next.
    """

    def __init__(
        self,
        evaluate: Callable[[chess.Board], int] | None = None,
        selective: bool = False,
    ):
        self.evaluate = evaluate if evaluate is not None else default_evaluate
        self.selective = selective
        # The two techniques are separate switches so the experiment script can
        # ablate them; ``selective`` turns both on. They are internals, not API.
        self._use_null_move = selective
        self._use_lmr = selective
        self.stop_requested = False
        self._reset()
        self._clear_counters()

    # ------------------------------------------------------------------ setup
    def _reset(self) -> None:
        self.tt: dict[int, tuple[int, int, int, chess.Move | None]] = {}
        self.killers: list[list[chess.Move | None]] = [
            [None, None] for _ in range(MAX_PLY + 2)
        ]
        self.history = [[0] * 4096, [0] * 4096]
        self.keys: list[int] = []  # hashes of positions on the current line
        self.nodes = 0
        self.node_limit = 0
        self.can_abort = False
        self.board = chess.Board()
        # Repetitions are only looked for at or after this index of ``keys``:
        # positions before a null move are not part of the line being searched.
        self._rep_floor = 0

    def _clear_counters(self) -> None:
        """Zero the statistics of the selective techniques. They are read by
        tests and the experiment and never influence a search."""
        self.null_tries = 0
        self.null_cutoffs = 0
        self.lmr_reductions = 0
        self.lmr_researches = 0

    def request_stop(self) -> None:
        """Ask a running search to finish (used by the UCI ``stop`` command).

        The current iteration is abandoned; the result of the last completed
        one is returned. Depth 1 always completes first.
        """
        self.stop_requested = True
        self.node_limit = 0

    # ------------------------------------------------------------------ driver
    def search(
        self,
        board: chess.Board,
        depth: int | None = None,
        nodes: int | None = None,
    ) -> SearchResult:
        """Search ``board`` and return the best move found.

        ``depth``: stop after completing this many plies. ``nodes``: stop when
        this many nodes have been visited, returning the last completed
        iteration (depth 1 always completes, so a move is always available).
        If both are given the first limit reached wins. ``board`` is not
        modified.
        """
        if depth is None and nodes is None:
            raise ValueError("search needs a depth limit or a node limit")
        max_depth = min(depth if depth is not None else MAX_DEPTH, MAX_DEPTH)

        history_keys = self._game_history_keys(board)
        self._reset()
        self._clear_counters()
        # Work on a stackless copy so the caller's board is never touched,
        # even if an abort unwinds the recursion half way through.
        self.board = board.copy(stack=False)
        self.keys = history_keys
        self.node_limit = 0 if self.stop_requested else (nodes if nodes is not None else UNLIMITED_NODES)
        root_moves = list(self.board.legal_moves)
        if not root_moves:
            raise ValueError("no legal moves: the game is over")

        best_move = root_moves[0]
        best_score = 0
        completed = 0
        for d in range(1, max_depth + 1):
            # Depth 1 is never aborted so there is always a real answer.
            self.can_abort = d > 1
            try:
                move, score = self._search_root(d, root_moves, best_move if d > 1 else None)
            except _Abort:
                break
            best_move, best_score, completed = move, score, d
            if self.nodes >= self.node_limit:
                break
        nodes_used = self.nodes
        self._reset()  # drop the working copy and tables (keeps pickles small)
        return SearchResult(best_move, best_score, completed, nodes_used)

    @staticmethod
    def _game_history_keys(board: chess.Board) -> list[int]:
        """Hashes of the positions that can still repeat, oldest first.

        Only positions since the last capture or pawn move can recur, so we
        look back at most ``halfmove_clock`` plies. The root position itself is
        the last element.
        """
        probe = board.copy(stack=True)
        keys = [position_key(probe)]
        for _ in range(min(board.halfmove_clock, len(probe.move_stack))):
            probe.pop()
            keys.append(position_key(probe))
        keys.reverse()
        return keys

    # -------------------------------------------------------------------- root
    def _search_root(
        self,
        depth: int,
        root_moves: list[chess.Move],
        pv_move: chess.Move | None,
    ) -> tuple[chess.Move, int]:
        """Search every root move to ``depth`` and return (best move, score).

        The root never takes a transposition-table cutoff (we must actually
        choose a move) and its scores are never trusted from the table.
        """
        board = self.board
        ordered = self._order_moves(board, root_moves, pv_move, 0)
        alpha = -INF
        best_score = -INF
        best_move = ordered[0]
        for move in ordered:
            board.push(move)
            score = -self._search(depth - 1, -INF, -alpha, 1)
            board.pop()
            if score > best_score:
                best_score = score
                best_move = move
                if score > alpha:
                    alpha = score
        return best_move, best_score

    # ------------------------------------------------------------- main search
    def _search(
        self, depth: int, alpha: int, beta: int, ply: int, allow_null: bool = True
    ) -> int:
        if self.can_abort and self.nodes >= self.node_limit:
            raise _Abort
        self.nodes += 1

        board = self.board
        keys = self.keys
        clock = board.halfmove_clock
        key = None

        # --- Draws. These come before the horizon hand-off and the table
        # probe on purpose: a stored (or static) score does not know which
        # positions came before, so it could hide a repetition that this
        # particular line has just walked into, even at depth 1.
        if clock >= 4:
            key = position_key(board)
            n = len(keys)
            if key in keys[max(0, n - clock, self._rep_floor) : n - 3]:
                return 0
            if clock >= 100:
                return -(MATE - ply) if board.is_checkmate() else 0
        if board.occupied.bit_count() <= 3 and not (
            board.pawns or board.rooks or board.queens
        ):
            return 0  # bare kings, or one minor piece: nobody can mate

        if depth <= 0:
            return self._quiesce(alpha, beta, ply, 0, True)
        if key is None:
            key = position_key(board)

        # --- Transposition table probe.
        tt_move = None
        entry = self.tt.get(key)
        if entry is not None:
            e_depth, e_kind, e_score, tt_move = entry
            if e_depth >= depth:
                if e_score > MATE_BOUND:
                    e_score -= ply
                elif e_score < -MATE_BOUND:
                    e_score += ply
                if e_kind == EXACT:
                    return e_score
                if e_kind == LOWER:
                    if e_score >= beta:
                        return e_score
                elif e_score <= alpha:
                    return e_score

        # Checkmate and stalemate are scored before any pass is tried: a side
        # with no legal move must not be judged by what its static score says
        # about a position in which it could pass.
        moves = list(board.legal_moves)
        if not moves:
            return -(MATE - ply) if board.is_check() else 0  # mated / stalemate

        # --- Null-move pruning (selective mode only).
        in_check = board.is_check() if (self._use_null_move or self._use_lmr) else False
        if (
            self._use_null_move
            and allow_null
            and depth >= _NULL_MIN_DEPTH
            and not in_check
            and -MATE_BOUND < beta < MATE_BOUND
            and self._has_pieces(board)
            and self.evaluate(board) >= beta
        ):
            self.null_tries += 1
            keys.append(key)
            saved_floor = self._rep_floor
            self._rep_floor = len(keys)  # a pass is not part of any repetition
            # (A pass also advances the fifty-move counter by one ply, like any
            # quiet move. That is intended: the reduced search is a hypothetical
            # line, and the counter only matters within 1 ply of the 100 limit.)
            board.push(chess.Move.null())
            score = -self._search(
                depth - 1 - _NULL_REDUCTION, -beta, -beta + 1, ply + 1, False
            )
            board.pop()
            self._rep_floor = saved_floor
            keys.pop()
            if score >= beta:
                self.null_cutoffs += 1
                # A mate found after a pass is not a mate we can claim at this
                # distance, so report only that beta is beaten. Nothing is
                # stored: this is a bound from a reduced search, and the table
                # must not hold it as if it were a full-depth result.
                return beta if score > MATE_BOUND else score

        keys.append(key)
        original_alpha = alpha
        best_score = -INF
        best_move = None
        color = board.turn
        use_lmr = self._use_lmr and depth >= _LMR_MIN_DEPTH and not in_check
        killers = self.killers[ply]
        for index, move in enumerate(self._order_moves(board, moves, tt_move, ply)):
            quiet = not board.is_capture(move)
            reduction = 0
            if (
                use_lmr
                and index >= _LMR_FIRST
                and quiet
                and not move.promotion
                and move != killers[0]
                and move != killers[1]
                and not board.gives_check(move)
            ):
                reduction = 2 if (depth >= _LMR_DEEP_MIN_DEPTH and index >= _LMR_DEEP_FIRST) else 1
            board.push(move)
            if reduction:
                # Reduced probe with a null window: "does this beat alpha?"
                self.lmr_reductions += 1
                score = -self._search(depth - 1 - reduction, -alpha - 1, -alpha, ply + 1)
                if score > alpha:
                    # Unexpectedly good: look again at full depth, full window.
                    self.lmr_researches += 1
                    score = -self._search(depth - 1, -beta, -alpha, ply + 1)
            else:
                score = -self._search(depth - 1, -beta, -alpha, ply + 1)
            board.pop()
            if score > best_score:
                best_score = score
                best_move = move
                if score > alpha:
                    alpha = score
                    if alpha >= beta:
                        if quiet and not move.promotion:
                            self._reward_quiet(color, move, depth, ply)
                        break
        keys.pop()

        # --- Store. Mate scores become "distance from this node".
        if best_score <= original_alpha:
            kind = UPPER
            best_move = None  # nothing here beat alpha: no real best move
        elif best_score >= beta:
            kind = LOWER
        else:
            kind = EXACT
        stored = best_score
        if stored > MATE_BOUND:
            stored += ply
        elif stored < -MATE_BOUND:
            stored -= ply
        tt = self.tt
        old = tt.get(key)
        if old is None or depth >= old[0]:
            if len(tt) >= TT_MAX_ENTRIES:
                tt.clear()
            tt[key] = (depth, kind, stored, best_move)
        return best_score

    @staticmethod
    def _has_pieces(board: chess.Board) -> bool:
        """Does the side to move have any knight, bishop, rook or queen?

        The zugzwang guard of null-move pruning: with only pawns and a king,
        passing may be the best move, so a pass proves nothing.
        """
        return bool(board.occupied_co[board.turn] & ~(board.pawns | board.kings))

    # ------------------------------------------------------------- quiescence
    def _qsearch(self, alpha: int, beta: int, ply: int, checks: int) -> int:
        if self.can_abort and self.nodes >= self.node_limit:
            raise _Abort
        self.nodes += 1
        return self._quiesce(alpha, beta, ply, checks, False)

    def _quiesce(
        self, alpha: int, beta: int, ply: int, checks: int, horizon: bool
    ) -> int:
        """Resolve captures/promotions (or check evasions) at the horizon.

        Stalemate is looked for at the horizon node itself (``horizon`` is
        True: the main search would have caught it one ply later had it kept
        going) and at the node right after a check evasion (``checks > 0``),
        because a forcing check followed by an evasion is exactly how a
        stalemate trap is sprung. Quiescence nodes reached by captures are not
        checked for stalemate (too costly for how rarely it matters), so a
        stalemate created by a capture inside quiescence is still invisible.
        """
        board = self.board

        if board.is_check() and checks < _MAX_QCHECK_PLIES:
            # In check we may not stand pat. Every legal move is an evasion.
            moves = list(board.legal_moves)
            if not moves:
                return -(MATE - ply)
            best_score = -INF
            checks += 1
        else:
            if (horizon or checks > 0) and not any(board.legal_moves) and not board.is_check():
                # Stalemate: the side to move is not in check but has no move.
                # Also looked for right after a check evasion (checks > 0).
                return 0
            if ply >= MAX_PLY:
                return self.evaluate(board)
            best_score = self.evaluate(board)  # "stand pat"
            if best_score >= beta:
                return best_score
            if best_score > alpha:
                alpha = best_score
            moves = list(board.generate_legal_captures())
            # Quiet promotions change the material balance as much as a
            # capture does, so they belong in the quiescence search too.
            if board.turn == chess.WHITE:
                promoters = board.pawns & board.occupied_co[chess.WHITE] & _RANK_7
                targets = _RANK_8 & ~board.occupied
            else:
                promoters = board.pawns & board.occupied_co[chess.BLACK] & _RANK_2
                targets = _RANK_1 & ~board.occupied
            if promoters:
                moves.extend(board.generate_legal_moves(promoters, targets))
            if not moves:
                return best_score
            checks = 0

        for move in self._order_moves(board, moves, None, -1):
            board.push(move)
            score = -self._qsearch(-beta, -alpha, ply + 1, checks)
            board.pop()
            if score > best_score:
                best_score = score
                if score > alpha:
                    alpha = score
                    if alpha >= beta:
                        break
        return best_score

    # ----------------------------------------------------------- move ordering
    def _order_moves(
        self,
        board: chess.Board,
        moves: list[chess.Move],
        tt_move: chess.Move | None,
        ply: int,
    ) -> list[chess.Move]:
        """Sort moves so the most likely cutoffs come first (stable, so ties
        keep python-chess's deterministic generation order)."""
        killers = self.killers[ply] if ply >= 0 else ()
        history = self.history[board.turn]
        scored = []
        for move in moves:
            if move == tt_move:
                score = _TT_MOVE_SCORE
            elif board.is_capture(move):
                victim = chess.PAWN if board.is_en_passant(move) else (
                    board.piece_type_at(move.to_square)
                )
                attacker = board.piece_type_at(move.from_square)
                # MVV-LVA: prefer big victims, and among those, small attackers.
                score = _CAPTURE_BASE + _ORDER_VALUE[victim] * 100 - _ORDER_VALUE[attacker]
                if move.promotion:
                    score += _ORDER_VALUE[move.promotion] * 100
            elif move.promotion:
                score = _CAPTURE_BASE + _ORDER_VALUE[move.promotion] * 100
            elif move == (killers[0] if killers else None):
                score = _KILLER_1
            elif killers and move == killers[1]:
                score = _KILLER_2
            else:
                score = min(history[move.from_square * 64 + move.to_square], _HISTORY_CAP)
            scored.append((-score, len(scored), move))
        scored.sort()
        return [item[2] for item in scored]

    def _reward_quiet(self, color: bool, move: chess.Move, depth: int, ply: int) -> None:
        """Remember a quiet move that caused a beta cutoff.

        Killer: a sibling position at the same ply often has the same refuting
        move. History: moves that cut off often, anywhere, are tried earlier.
        """
        killers = self.killers[ply]
        if killers[0] != move:
            killers[1] = killers[0]
            killers[0] = move
        table = self.history[color]
        index = move.from_square * 64 + move.to_square
        table[index] += depth * depth
        if table[index] > _HISTORY_LIMIT:
            for i in range(4096):
                table[i] >>= 1
