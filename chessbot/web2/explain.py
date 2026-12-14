"""Game review in plain language: what a move did, what the engine prefers, and why.

Everything here is computed on the server from two sources only:

* the engine's analysis of the game (``chessbot.web2.analysis``): its score
  before and after each move, its preferred move with the moves it expects
  next (the *better line*), and its best answer to the move played with the
  moves it expects next (the *punishing line*);
* the positions themselves, read with the ``chess`` library: what attacks
  what, what is defended, pins, forks, material along a line, passed pawns,
  the king's shelter.

The rule is **say only what has been checked**. Every sentence is built from a
``Fact`` that a function below has verified on the board it refers to; a piece
"on f3" is named only if it is on f3 in that position, and a loss of material is
claimed only if the engine's own line loses it. Where nothing has been verified
the text says less rather than guess. Wording is assembled from the facts, with
a few phrasings for each kind chosen by the game and the move, so a review does
not read like a form and is the same every time it is drawn.

No engine is run here and nothing here ever chooses a move for anyone.
"""

from __future__ import annotations

import zlib
from dataclasses import dataclass, field

import chess

VALUE = {chess.PAWN: 1, chess.KNIGHT: 3, chess.BISHOP: 3, chess.ROOK: 5, chess.QUEEN: 9, chess.KING: 0}
NAME = {chess.PAWN: "pawn", chess.KNIGHT: "knight", chess.BISHOP: "bishop", chess.ROOK: "rook",
        chess.QUEEN: "queen", chess.KING: "king"}
CENTRE = (chess.D4, chess.E4, chess.D5, chess.E5)
FLAGGED = ("inaccuracy", "mistake", "blunder")


# ------------------------------------------------------------------ board facts


def material(board: chess.Board, color: chess.Color) -> int:
    return sum(VALUE[p.piece_type] for p in board.piece_map().values() if p.color == color)


def balance(board: chess.Board, color: chess.Color) -> int:
    """``color``'s material minus the other side's, in pawns."""
    return material(board, color) - material(board, not color)


def _captured_value(board: chess.Board, move: chess.Move) -> int:
    if board.is_en_passant(move):
        return 1
    victim = board.piece_at(move.to_square)
    gain = VALUE[victim.piece_type] if victim else 0
    if move.promotion:
        gain += VALUE[move.promotion] - 1
    return gain


def _exchange_on(board: chess.Board, square: int) -> int:
    """What the side to move gains by starting (or continuing) captures on ``square``,
    always taking with its cheapest piece and stopping when that is better: a static
    exchange evaluation, with legal captures only."""
    captures = [m for m in board.legal_moves if m.to_square == square and board.piece_at(square) is not None]
    if not captures:
        return 0
    move = min(captures, key=lambda m: VALUE[board.piece_type_at(m.from_square)] or 100)
    gain = _captured_value(board, move)
    board.push(move)
    try:
        return max(0, gain - _exchange_on(board, square))
    finally:
        board.pop()


def exchange_gain(board: chess.Board, move: chess.Move) -> int:
    """Material the side to move wins with the capture ``move``, after the best replies on that square."""
    gain = _captured_value(board, move)
    board.push(move)
    try:
        return gain - _exchange_on(board, move.to_square)
    finally:
        board.pop()


def threats(board: chess.Board, victim: chess.Color) -> dict[int, int]:
    """Squares of ``victim``'s pieces that the other side could win material on if it were
    its move, with what it would win: {square: gain}. ``victim`` must not be the side to
    move unless the position is turned with a null move (see ``with_turn``)."""
    found: dict[int, int] = {}
    if board.turn == victim:
        return found
    for move in board.legal_moves:
        piece = board.piece_at(move.to_square)
        if piece is None or piece.color != victim or piece.piece_type == chess.KING:
            continue
        gain = exchange_gain(board, move)
        if gain > 0 and gain > found.get(move.to_square, 0):
            found[move.to_square] = gain
    return found


def with_turn(board: chess.Board, color: chess.Color) -> chess.Board | None:
    """A copy with ``color`` to move (a null move if needed); None if that is impossible (check)."""
    work = board.copy(stack=False)
    if work.turn != color:
        if work.is_check():
            return None
        work.push(chess.Move.null())
    return work


def defended(board: chess.Board, square: int) -> bool:
    piece = board.piece_at(square)
    return piece is not None and bool(board.attackers(piece.color, square))


def attacked_targets(board: chess.Board, square: int) -> list[int]:
    """Enemy pieces the piece on ``square`` attacks."""
    piece = board.piece_at(square)
    if piece is None:
        return []
    return [t for t in board.attacks(square) if board.piece_at(t) is not None and board.piece_at(t).color != piece.color]


def is_passed(board: chess.Board, square: int) -> bool:
    piece = board.piece_at(square)
    if piece is None or piece.piece_type != chess.PAWN:
        return False
    file, rank = chess.square_file(square), chess.square_rank(square)
    ahead = range(rank + 1, 8) if piece.color == chess.WHITE else range(rank - 1, -1, -1)
    for r in ahead:
        for f in (file - 1, file, file + 1):
            if 0 <= f < 8:
                other = board.piece_at(chess.square(f, r))
                if other is not None and other.piece_type == chess.PAWN and other.color != piece.color:
                    return False
    return True


def file_pawns(board: chess.Board, file: int) -> tuple[int, int]:
    """(white pawns, black pawns) on ``file``."""
    w = sum(1 for r in range(8) if board.piece_at(chess.square(file, r)) == chess.Piece(chess.PAWN, chess.WHITE))
    b = sum(1 for r in range(8) if board.piece_at(chess.square(file, r)) == chess.Piece(chess.PAWN, chess.BLACK))
    return w, b


def _ray_beyond(board: chess.Board, origin: int, target: int) -> int | None:
    """The first occupied square beyond ``target`` on the line from ``origin`` through it."""
    df = chess.square_file(target) - chess.square_file(origin)
    dr = chess.square_rank(target) - chess.square_rank(origin)
    step_f = (df > 0) - (df < 0)
    step_r = (dr > 0) - (dr < 0)
    if df and dr and abs(df) != abs(dr):
        return None
    f, r = chess.square_file(target) + step_f, chess.square_rank(target) + step_r
    while 0 <= f < 8 and 0 <= r < 8:
        sq = chess.square(f, r)
        if board.piece_at(sq) is not None:
            return sq
        f += step_f
        r += step_r
    return None


def _slides_along(piece: chess.Piece, origin: int, target: int) -> bool:
    df = abs(chess.square_file(target) - chess.square_file(origin))
    dr = abs(chess.square_rank(target) - chess.square_rank(origin))
    if piece.piece_type == chess.QUEEN:
        return df == 0 or dr == 0 or df == dr
    if piece.piece_type == chess.ROOK:
        return df == 0 or dr == 0
    if piece.piece_type == chess.BISHOP:
        return df == dr
    return False


# ------------------------------------------------------------------ facts


@dataclass
class Fact:
    """One verified statement. ``refs`` are the pieces it names, as (color, piece type,
    square, board key), so a test can check each against the position it refers to."""

    kind: str
    side: str  # "played" (what the move did) or "better" (what the engine's move does)
    data: dict = field(default_factory=dict)
    refs: list = field(default_factory=list)

    def public(self) -> dict:
        return {"kind": self.kind, "side": self.side, **{k: v for k, v in self.data.items() if not k.startswith("_")}}


def _ref(board: chess.Board, square: int, key: str) -> tuple:
    piece = board.piece_at(square)
    return (piece.color, piece.piece_type, square, key)


def motif_after(board: chess.Board, move: chess.Move, side: str, key: str) -> list[Fact]:
    """Tactical motifs the side to move in ``board`` creates with ``move``: a fork, a pin,
    a skewer, a discovered attack, a check. ``key`` names the board after ``move`` (for refs)."""
    facts: list[Fact] = []
    mover = board.turn
    piece = board.piece_at(move.from_square)
    if piece is None:
        return facts
    after = board.copy(stack=False)
    after.push(move)
    to = move.to_square
    moved = after.piece_at(to)
    check = after.is_check()
    # Fork: the moved piece attacks two or more enemy pieces it could win (king counts by check).
    targets = []
    for t in attacked_targets(after, to):
        victim = after.piece_at(t)
        if victim.piece_type == chess.KING:
            targets.append(t)
        elif victim.piece_type != chess.PAWN and (VALUE[victim.piece_type] > VALUE[moved.piece_type]
                                                   or not after.attackers(victim.color, t)):
            targets.append(t)
    non_king = [t for t in targets if after.piece_type_at(t) != chess.KING]
    if len(targets) >= 2 and non_king:
        facts.append(Fact("fork", side, {"piece": NAME[moved.piece_type], "square": chess.square_name(to),
                                         "targets": [chess.square_name(t) for t in targets],
                                         "check": check},
                          [_ref(after, to, key)] + [_ref(after, t, key) for t in targets]))
    # Pin and skewer along the moved piece's lines.
    if moved.piece_type in (chess.BISHOP, chess.ROOK, chess.QUEEN):
        for t in attacked_targets(after, to):
            front = after.piece_at(t)
            behind_sq = _ray_beyond(after, to, t)
            if behind_sq is None:
                continue
            behind = after.piece_at(behind_sq)
            if behind.color == mover:
                continue
            if front.piece_type == chess.KING:
                # A skewer through the king: the king must step aside and the piece behind it is
                # left to be taken (it is undefended, or worth more than the attacker).
                if behind.piece_type != chess.PAWN and (not after.attackers(behind.color, behind_sq)
                                                        or VALUE[behind.piece_type] > VALUE[moved.piece_type]):
                    facts.append(Fact("skewer", side, {"piece": NAME[moved.piece_type], "square": chess.square_name(to),
                                                       "front": chess.square_name(t), "behind": chess.square_name(behind_sq)},
                                      [_ref(after, to, key), _ref(after, t, key), _ref(after, behind_sq, key)]))
                continue
            if behind.piece_type == chess.KING or VALUE[behind.piece_type] > VALUE[front.piece_type]:
                if front.piece_type == chess.PAWN:
                    continue  # a pinned pawn is rarely worth a sentence
                if after.turn == front.color and after.is_legal(chess.Move(t, to)):
                    continue  # it can simply take the pinning piece: no real pin
                facts.append(Fact("pin", side, {"piece": NAME[moved.piece_type], "square": chess.square_name(to),
                                                "pinned": chess.square_name(t), "behind": chess.square_name(behind_sq),
                                                "absolute": behind.piece_type == chess.KING},
                                  [_ref(after, to, key), _ref(after, t, key), _ref(after, behind_sq, key)]))
            elif VALUE[front.piece_type] > VALUE[behind.piece_type] and VALUE[front.piece_type] >= 5 \
                    and behind.piece_type != chess.PAWN and not after.attackers(behind.color, behind_sq):
                facts.append(Fact("skewer", side, {"piece": NAME[moved.piece_type], "square": chess.square_name(to),
                                                   "front": chess.square_name(t), "behind": chess.square_name(behind_sq)},
                                  [_ref(after, to, key), _ref(after, t, key), _ref(after, behind_sq, key)]))
    # Discovered attack: another of the mover's long-range pieces now attacks something it did not.
    for sq in after.pieces(chess.BISHOP, mover) | after.pieces(chess.ROOK, mover) | after.pieces(chess.QUEEN, mover):
        if sq == to:
            continue
        before_targets = set(attacked_targets(board, sq))
        for t in attacked_targets(after, sq):
            if t in before_targets:
                continue
            victim = after.piece_at(t)
            if not _slides_along(after.piece_at(sq), sq, t):
                continue
            if victim.piece_type == chess.KING or (victim.piece_type != chess.PAWN and (
                    VALUE[victim.piece_type] > VALUE[after.piece_type_at(sq)] or not after.attackers(victim.color, t))):
                facts.append(Fact("discovered", side, {"piece": NAME[after.piece_type_at(sq)], "square": chess.square_name(sq),
                                                       "target": chess.square_name(t), "check": victim.piece_type == chess.KING,
                                                       "moved": chess.square_name(to)},
                                  [_ref(after, sq, key), _ref(after, t, key), _ref(after, to, key)]))
                break
    if check and not any(f.kind in ("fork", "discovered", "skewer") for f in facts):
        facts.append(Fact("check", side, {"square": chess.square_name(to)}, [_ref(after, to, key)]))
    return facts


# ------------------------------------------------------------------ lines


@dataclass
class Line:
    """A line of moves played out from ``start``: the boards, the moves and SAN."""

    start: chess.Board
    moves: list
    boards: list  # boards[i] is the position before moves[i]; boards[-1] the end
    sans: list

    @classmethod
    def from_ucis(cls, start: chess.Board, ucis) -> "Line":
        board = start.copy(stack=False)
        moves, boards, sans = [], [board.copy(stack=False)], []
        for uci in ucis or ():
            try:
                move = chess.Move.from_uci(uci) if isinstance(uci, str) else uci
            except ValueError:
                break
            if move not in board.legal_moves:
                break
            sans.append(board.san(move))
            board.push(move)
            moves.append(move)
            boards.append(board.copy(stack=False))
        return cls(start, moves, boards, sans)

    @property
    def end(self) -> chess.Board:
        return self.boards[-1]

    def settled_balance(self, color: chess.Color) -> int:
        """``color``'s material balance at the end of the line. If the line stops in the middle
        of an exchange (its last move a capture), the exchange on that square is played out."""
        if not self.moves:
            return balance(self.end, color)
        last_board, last = self.boards[-2], self.moves[-1]
        if not last_board.is_capture(last):
            return balance(self.end, color)
        return settled(self.end, color, last.to_square)

    def gain(self, color: chess.Color) -> int:
        """What the line wins for ``color``: its settled balance at the end minus the balance now."""
        return self.settled_balance(color) - balance(self.start, color)

    def numbered(self) -> str:
        """The line in notation with move numbers: "15. Nd5 Qd8 16. Nxe7+" or "15... Nd5 16. Qd2"."""
        out = []
        for board, san in zip(self.boards, self.sans):
            if board.turn == chess.WHITE:
                out.append(f"{board.fullmove_number}. {san}")
            elif not out:
                out.append(f"{board.fullmove_number}... {san}")
            else:
                out.append(san)
        return " ".join(out)


def settled(board: chess.Board, color: chess.Color, square: int | None = None) -> int:
    """``color``'s material balance once the best capture now available to the side to move
    (on ``square`` only, if given) has been played out by exchange."""
    best = 0
    for move in board.legal_moves:
        if board.is_capture(move) and (square is None or move.to_square == square):
            best = max(best, exchange_gain(board, move))
    return balance(board, color) + (best if board.turn == color else -best)


def capture_forced(line: "Line", index: int, square: int) -> bool:
    """Is the capture on ``square`` at ``index`` of the line forced on its victim? Yes if it is
    the first move of the line; otherwise only if after every legal reply of the victim in
    between (one move, index 2) the same piece is still there and still lost by exchange."""
    if index == 0:
        return True
    if index != 2:
        return False
    board = line.boards[1]
    piece = board.piece_at(square)
    for reply in board.legal_moves:
        board.push(reply)
        try:
            if board.piece_at(square) != piece:
                return False
            if not any(m.to_square == square and exchange_gain(board, m) > 0 for m in board.legal_moves):
                return False
        finally:
            board.pop()
    return True


def consequential(fact: "Fact", line: "Line", taker: chess.Color) -> bool:
    """A fork, skewer or discovered attack is named only if the line then takes one of the
    pieces it names (``taker`` is the side making the tactic)."""
    d = fact.data
    if fact.kind == "fork":
        targets = d["targets"]
    elif fact.kind == "skewer":
        targets = [d["behind"], d["front"]]
    elif fact.kind == "discovered":
        if d["check"]:
            return True  # a discovered check wins its tempo; the caller still needs the win confirmed
        targets = [d["target"]]
    else:
        return True
    squares = {chess.parse_square(t) for t in targets}
    return any(b.turn == taker and b.is_capture(m) and m.to_square in squares
               for b, m in zip(line.boards, line.moves))


def first_capture_of(line: Line, victim: chess.Color) -> tuple[int, chess.Move, int] | None:
    """The first move in the line that takes one of ``victim``'s pieces: (index, move, square)."""
    for i, (board, move) in enumerate(zip(line.boards, line.moves)):
        if board.turn != victim and board.is_capture(move):
            square = move.to_square
            if board.is_en_passant(move):
                square = chess.square(chess.square_file(move.to_square), chess.square_rank(move.from_square))
            return i, move, square
    return None


# ------------------------------------------------------------------ scores in words

def mover_share(evaluation, mover: chess.Color) -> float | None:
    if evaluation is None:
        return None
    share = evaluation.public()["share"]
    return share if mover == chess.WHITE else 1.0 - share


def mate_for(evaluation, mover: chess.Color) -> int | None:
    """Moves to mate for ``mover`` (positive) or against it (negative), from the engine's score."""
    if evaluation is None:
        return None
    if evaluation.winner is not None:
        return 0 if (evaluation.winner == "white") == (mover == chess.WHITE) else None
    if evaluation.mate is None:
        return None
    return evaluation.mate if mover == chess.WHITE else -evaluation.mate


def eval_cp(evaluation, mover: chess.Color) -> int | None:
    """The engine's score in centipawns for ``mover`` (a mate counts as 10,000)."""
    if evaluation is None:
        return None
    if evaluation.winner is not None:
        return 10_000 if (evaluation.winner == "white") == (mover == chess.WHITE) else -10_000
    if evaluation.mate is not None:
        value = 10_000 if evaluation.mate > 0 else -10_000
    else:
        value = evaluation.cp or 0
    return value if mover == chess.WHITE else -value


def engine_agrees(evaluation, mover: chess.Color, board: chess.Board, pawns: int) -> bool:
    """Does the engine's score back a change of ``pawns`` of material for ``mover`` (positive:
    a gain, negative: a loss) from the material on ``board``? At least half of it must show
    in the score, so a line that wins material only for a moment is not called a win."""
    cp = eval_cp(evaluation, mover)
    if cp is None:
        return False
    surplus = cp - 100 * balance(board, mover)
    return surplus >= 50 * pawns if pawns > 0 else surplus <= 50 * pawns


def standing(share: float | None) -> str:
    """The mover's chances in words, from the bar's share (see analysis.share)."""
    if share is None:
        return "unclear"
    if share >= 0.995:
        return "winning by force"
    if share <= 0.005:
        return "lost by force"
    for limit, words in ((0.85, "winning"), (0.68, "clearly better"), (0.56, "slightly better"),
                         (0.44, "about equal"), (0.32, "slightly worse"), (0.15, "clearly worse")):
        if share >= limit:
            return words
    return "losing"


# ------------------------------------------------------------------ voices


@dataclass(frozen=True)
class Voice:
    """Who moved: "you" (the human) or the bot by name."""

    human: bool
    bot: str = "the bot"

    @property
    def sub(self) -> str:
        return "you" if self.human else self.bot

    @property
    def Sub(self) -> str:
        return "You" if self.human else self.bot

    @property
    def pos(self) -> str:
        return "your" if self.human else f"{self.bot}'s"

    @property
    def Pos(self) -> str:
        return "Your" if self.human else f"{self.bot}'s"

    def verb(self, base: str, third: str | None = None) -> str:
        return base if self.human else (third or base + "s")

    @property
    def obj(self) -> str:
        return "you" if self.human else self.bot

    @property
    def other(self) -> str:
        return self.bot if self.human else "you"


def _pick(options: list[str], seed: str) -> str:
    return options[zlib.crc32(seed.encode()) % len(options)]


def san_of(board: chess.Board, move: chess.Move) -> str:
    """A move in notation, with "..." in front of a black move."""
    san = board.san(move)
    return san if board.turn == chess.WHITE else f"...{san}"


def piece_words(board: chess.Board, square: int, owner_voice: Voice | None = None, mover: chess.Color | None = None) -> str:
    """ "your knight on f3", "Atlas's rook on a8" or "the queen on d8"."""
    piece = board.piece_at(square)
    name = f"{NAME[piece.piece_type]} on {chess.square_name(square)}"
    if owner_voice is not None and mover is not None and piece.color == mover:
        return f"{owner_voice.pos} {name}"
    return f"the {name}"


def amount_words(pawns: int, types=None) -> str:
    """Material in words. ``types`` are the names of the pieces actually taken along the line:
    "the queen" or "a rook" is said only if that piece was taken."""
    order = [t for t in (types or ()) if t != "pawn"]
    listed = " and the ".join(dict.fromkeys(order))
    types = set(types or ())
    if pawns >= 8:
        return "the queen" if "queen" in types else (f"the {listed}" if listed else "a lot of material")
    if pawns >= 5:
        return "a rook" if "rook" in types and len(order) == 1 else (f"the {listed}" if listed else "a lot of material")
    if pawns >= 3:
        return "a piece" if types & {"knight", "bishop"} else "material worth a piece"
    if pawns == 2:
        return "two pawns"
    return "a pawn"


def _count_words(names: list[str]) -> str:
    """["rook", "rook"] -> "two rooks"; ["queen"] -> "the queen"; ["knight", "pawn"] -> "a knight and a pawn"."""
    counts: dict[str, int] = {}
    for n in names:
        counts[n] = counts.get(n, 0) + 1
    words = {2: "two", 3: "three", 4: "four"}
    out = []
    for n, k in counts.items():
        if k == 1:
            out.append("the queen" if n == "queen" else f"a {n}")
        else:
            out.append(f"{words.get(k, str(k))} {n}s")
    return " and ".join(out)


def exchange_words(lost: list[str], gained: list[str], pawns: int) -> str:
    """What changes hands along a line, for the side that comes out behind by ``pawns``:
    "a knight for a pawn", "two rooks for the queen", or plain "a piece" when nothing comes back."""
    if not gained:
        return amount_words(pawns, lost)
    return f"{_count_words(lost)} for {_count_words(gained)}"


def captured_types(line: "Line", victim: chess.Color) -> list[str]:
    """Names of ``victim``'s pieces taken along the line."""
    names = []
    for board, move in zip(line.boards, line.moves):
        if board.turn != victim and board.is_capture(move):
            names.append("pawn" if board.is_en_passant(move) else NAME[board.piece_type_at(move.to_square)])
    return names


def lead_words(pawns: int) -> str:
    if pawns >= 9:
        return "a queen up"
    if pawns >= 5:
        return "a rook up"
    if pawns >= 3:
        return "a piece up"
    if pawns >= 2:
        return "two pawns up"
    return "a pawn up"


# ------------------------------------------------------------------ explaining one move


@dataclass
class Explanation:
    gist: str  # a few words for the game's turning points: "lost the queen"
    label: str
    played: str
    better: str | None
    line: str | None
    reply_line: str | None
    swing: str | None
    facts: list
    boards: dict  # key -> board, for the checks of the tests

    def public(self) -> dict:
        return {"gist": self.gist, "label": self.label, "played": self.played, "better": self.better, "line": self.line,
                "reply_line": self.reply_line, "swing": self.swing, "facts": [f.public() for f in self.facts]}


def explain_move(board: chess.Board, move: chess.Move, label: str, before, after, best_line=(),
                 reply_line=(), voice: Voice = Voice(True), seed: str = "") -> Explanation | None:
    """Explain one move.

    ``board`` is the position before ``move``; ``before``/``after`` the engine's
    evaluations of the positions before and after it (``analysis.Evaluation``,
    white's point of view); ``best_line`` the engine's preferred line from ``board``
    (UCI, its first move the engine's choice); ``reply_line`` the engine's line from the
    position after ``move`` (its first move the best answer to it). ``label`` is the
    review's label for the move. Returns None when there is nothing to say: a move
    that is neither flagged nor praised for a verified reason.
    """
    mover = board.turn
    after_board = board.copy(stack=False)
    after_board.push(move)
    better = Line.from_ucis(board, best_line)
    reply = Line.from_ucis(after_board, reply_line)
    boards = {"before": board, "after": after_board}
    for i, b in enumerate(better.boards):
        boards[f"better{i}"] = b
    for i, b in enumerate(reply.boards):
        boards[f"reply{i}"] = b
    seed = f"{seed}|{board.fen()}|{move.uci()}"
    played_san = san_of(board, move)

    if label in FLAGGED:
        played_facts = _played_facts(board, move, after_board, reply, before, after, better)
        better_facts = _better_facts(board, better, before) if better.moves and better.moves[0] != move else []
        played_text = _played_text(played_facts, voice, board, move, after_board, reply, label, seed, played_san,
                                   before, after, better_facts)
        better_text = _better_text(better_facts, voice, board, better, before, seed) if better_facts or better.moves else None
        if better.moves and better.moves[0] == move:
            better_text = None
        swing = f"{standing(mover_share(before, mover))} → {standing(mover_share(after, mover))}"
        return Explanation(_gist(played_facts, better_facts, swing), label, played_text, better_text, better.numbered() if better.moves else None,
                           reply.numbered() if reply.moves else None, swing, played_facts + better_facts, boards)
    recapture = bool(board.move_stack) and board.move_stack[-1].to_square == move.to_square
    if label == "best" and voice.human and not recapture:
        # Praise only when there is something concrete to say about the move itself.
        own = Line.from_ucis(board, [move.uci()] + [m.uci() for m in reply.moves])
        facts = _better_facts(board, own, before, praise=True)
        if not facts:
            return None
        for i, b in enumerate(own.boards):
            boards[f"better{i}"] = b
        text = _praise_text(facts, voice, board, move, seed, played_san)
        return Explanation("", label, text, None, None, reply.numbered() if reply.moves else None, None, facts, boards)
    return None


def _gist(played, better, swing: str) -> str:
    kinds = {f.kind: f for f in played}
    better_kinds = {f.kind: f for f in better}
    if "allows_mate" in kinds:
        return "allowed mate" if kinds["allows_mate"].data["in"] == 1 else "allowed a forced mate"
    if "loses_material" in kinds:
        f = kinds["loses_material"]
        if "took" in f.data:
            return f"gave up the {f.data['piece']} for a {f.data['took']}"
        lost = amount_words(f.data["loss"], f.data.get("_types"))
        if f.data["piece"] == "pawn" or lost.startswith("the "):
            return f"lost {lost}"
        return f"lost {lost} (the {f.data['piece']} on {f.data['square']})"
    for k, words in (("fork", "allowed a fork"), ("pin", "allowed a pin"), ("skewer", "allowed a skewer"),
                     ("discovered", "allowed a discovered attack")):
        if k in kinds:
            return words
    if "mates" in better_kinds or "forces_mate" in better_kinds:
        return "missed a mate"
    if "wins_material" in better_kinds:
        return f"missed a chance to win {amount_words(better_kinds['wins_material'].data['gain'], better_kinds['wins_material'].data.get('_types'))}"
    if "early_queen" in kinds:
        return "brought the queen out early"
    if "knight_rim" in kinds:
        return "put a knight on the edge"
    if "same_piece_twice" in kinds:
        return "moved the same piece twice in the opening"
    return f"the position went from {swing.replace(' → ', ' to ')}"


def _played_facts(board, move, after_board, reply: Line, before, after, better: Line) -> list[Fact]:
    mover = board.turn
    facts: list[Fact] = []
    mate = mate_for(after, mover)
    if mate is not None and mate < 0:
        data = {"in": -mate}
        if reply.moves and reply.end.is_checkmate():
            data["line_mates"] = True
            last_board, last_move = reply.boards[-2], reply.moves[-1]
            king = reply.end.king(mover)
            back = chess.square_rank(king) == (0 if mover == chess.WHITE else 7) if king is not None else False
            if back and last_board.piece_type_at(last_move.from_square) in (chess.ROOK, chess.QUEEN) \
                    and chess.square_rank(last_move.to_square) == chess.square_rank(king):
                data["back_rank"] = True
        facts.append(Fact("allows_mate", "played", data))
        return facts
    # Material the engine's punishing line wins from the mover.
    if reply.moves:
        # Counted from before the move, so a capture the move itself made is set against the loss.
        loss = balance(board, mover) - reply.settled_balance(mover)
        if len(better.moves) >= 2:
            # Only what this move costs compared with the engine's line: material that is
            # lost either way was not lost by this move.
            loss = min(loss, better.settled_balance(mover) - reply.settled_balance(mover))
        capture = first_capture_of(reply, mover)
        if loss >= 1 and capture is not None and capture_forced(reply, capture[0], capture[2]) \
                and engine_agrees(after, mover, board, -loss):
            index, cap_move, square = capture
            cap_board = reply.boards[index]
            victim = cap_board.piece_at(square)
            data = {"square": chess.square_name(square), "piece": NAME[victim.piece_type], "loss": loss,
                    "by": san_of(cap_board, cap_move), "_index": index, "_types": captured_types(reply, mover),
                    "_gained": captured_types(reply, not mover)}
            if board.is_capture(move) and square == move.to_square:
                data["took"] = NAME[board.piece_type_at(move.to_square)] if not board.is_en_passant(move) else "pawn"
            refs = [_ref(cap_board, square, f"reply{index}")]
            how = None
            if index == 0 and square in after_board.piece_map():
                if square == move.to_square:
                    how = "moved_piece"
                elif board.piece_at(square) is not None and move.from_square in board.attackers(mover, square) \
                        and not after_board.attackers(mover, square):
                    how = "defender_moved"  # the piece that moved was its only guard
                elif not after_board.attackers(mover, square):
                    how = "undefended"
                else:
                    how = "outnumbered"
                turned = with_turn(board, not mover)
                if how != "moved_piece" and turned is not None and square in threats(turned, mover) \
                        and board.piece_at(square) == after_board.piece_at(square):
                    how = "ignored_threat"
            data["how"] = how
            facts.append(Fact("loses_material", "played", data, refs))
        # The punishing move's own tactic, if it has one.
        for fact in motif_after(after_board, reply.moves[0], "played", "reply1"):
            if fact.kind == "discovered" and fact.data["check"] and not any(f.kind == "loses_material" for f in facts):
                continue
            if fact.kind in ("fork", "pin", "skewer", "discovered") and consequential(fact, reply, not mover):
                fact.data["by"] = san_of(after_board, reply.moves[0])
                facts.append(fact)
                break
        for i, (b, m) in enumerate(zip(reply.boards, reply.moves)):
            if m.promotion and b.turn != mover:
                facts.append(Fact("allows_promotion", "played", {"square": chess.square_name(m.from_square),
                                                                  "by": san_of(b, m)}, [_ref(b, m.from_square, f"reply{i}")]))
                break
    # Opening habits, stated only with the engine's better move as the contrast.
    piece = board.piece_at(move.from_square)
    home = 0 if mover == chess.WHITE else 7
    best = better.moves[0] if better.moves else None
    best_piece = board.piece_at(best.from_square) if best is not None else None
    best_develops = (best is not None and best_piece.piece_type in (chess.KNIGHT, chess.BISHOP)
                     and chess.square_rank(best.from_square) == home)
    if piece.piece_type == chess.KNIGHT and chess.square_file(move.to_square) in (0, 7) and not board.is_capture(move):
        reach = len(after_board.attacks(move.to_square))
        if best is not None and best_piece.piece_type == chess.KNIGHT and chess.square_file(best.to_square) not in (0, 7):
            other = board.copy(stack=False)
            other.push(best)
            better_reach = len(other.attacks(best.to_square))
            if better_reach > reach:
                facts.append(Fact("knight_rim", "played", {"square": chess.square_name(move.to_square), "reach": reach,
                                                           "better_square": chess.square_name(best.to_square),
                                                           "better_reach": better_reach},
                                  [_ref(after_board, move.to_square, "after")]))
    if board.fullmove_number <= 10 and piece.piece_type == chess.QUEEN and not board.is_capture(move) and best_develops:
        data = {"square": chess.square_name(move.to_square)}
        if reply.moves and move.to_square in reply.boards[1].attacks(reply.moves[0].to_square):
            data["chased_by"] = san_of(reply.boards[0], reply.moves[0])
        facts.append(Fact("early_queen", "played", data, [_ref(after_board, move.to_square, "after")]))
    elif board.fullmove_number <= 10 and piece.piece_type in (chess.KNIGHT, chess.BISHOP) \
            and chess.square_rank(move.from_square) != home and not board.is_capture(move) and best_develops:
        facts.append(Fact("same_piece_twice", "played", {"piece": NAME[piece.piece_type],
                                                         "square": chess.square_name(move.to_square)},
                          [_ref(after_board, move.to_square, "after")]))
    # Giving up castling with a king move while castling was possible.
    if board.piece_type_at(move.from_square) == chess.KING and not board.is_castling(move) \
            and board.has_castling_rights(mover) and better.moves and board.is_castling(better.moves[0]):
        facts.append(Fact("gives_up_castling", "played", {}))
    return facts


def _better_facts(board: chess.Board, line: Line, before, praise: bool = False) -> list[Fact]:
    """What the line's first move achieves, verified on the board."""
    facts: list[Fact] = []
    if not line.moves:
        return facts
    mover = board.turn
    move = line.moves[0]
    after = line.boards[1]
    mate = mate_for(before, mover)
    if after.is_checkmate():
        return [Fact("mates", "better", {"in": 1})]
    if mate is not None and mate > 0 and not praise:
        data = {"in": mate}
        if line.end.is_checkmate():
            data["line_mates"] = True
        facts.append(Fact("forces_mate", "better", data))
    motifs = motif_after(board, move, "better", "better1")
    gain = line.gain(mover)
    if gain >= 1 and captured_types(line, not mover) and engine_agrees(before, mover, board, gain):
        data = {"gain": gain, "_types": captured_types(line, not mover), "_given": captured_types(line, mover)}
        if board.is_capture(move):
            square = move.to_square
            if board.is_en_passant(move):
                square = chess.square(chess.square_file(move.to_square), chess.square_rank(move.from_square))
            data["takes"] = chess.square_name(square)
            data["taken"] = NAME[board.piece_type_at(square)]
            facts.append(Fact("wins_material", "better", data, [_ref(board, square, "before")]))
        else:
            facts.append(Fact("wins_material", "better", data))
    confirmed = any(f.kind == "wins_material" for f in facts)
    for fact in motifs:
        if fact.kind == "check" and facts:
            continue
        if fact.kind in ("fork", "skewer", "discovered") and not (confirmed and consequential(fact, line, mover)):
            continue  # named only when the line takes a piece it names and the win shows in the score
        facts.append(fact)
    # A piece that was under attack and is now safe.
    turned = with_turn(board, not mover)
    if turned is not None:
        danger = threats(turned, mover)
        if move.from_square in danger and not praise and board.piece_type_at(move.from_square) != chess.PAWN:
            turned_after = with_turn(after, not mover)
            taken = board.piece_type_at(move.to_square)
            if board.is_capture(move) and taken is not None and VALUE[taken] == VALUE[board.piece_type_at(move.from_square)] \
                    and len(line.moves) >= 2 and line.moves[1].to_square == move.to_square:
                facts.append(Fact("trades_instead", "better", {"piece": NAME[board.piece_type_at(move.from_square)],
                                                               "for": NAME[taken], "square": chess.square_name(move.to_square)},
                                  [_ref(board, move.from_square, "before"), _ref(board, move.to_square, "before")]))
            elif turned_after is not None and move.to_square not in threats(turned_after, mover):
                facts.append(Fact("saves_piece", "better", {"square": chess.square_name(move.from_square),
                                                            "piece": NAME[board.piece_type_at(move.from_square)],
                                                            "to": chess.square_name(move.to_square)},
                                  [_ref(board, move.from_square, "before")]))
    if praise:
        # Praise needs a real point: mate, a tactic, or winning at least a piece.
        return [f for f in facts if f.kind in ("mates", "fork", "pin", "skewer", "discovered")
                or (f.kind == "wins_material" and f.data["gain"] >= 3)]
    # Quieter reasons, only when no tactic was found.
    if not any(f.kind in ("forces_mate", "wins_material", "fork", "pin", "skewer", "discovered", "saves_piece") for f in facts):
        facts.extend(_quiet_facts(board, move, after))
    # Trading down when ahead.
    lead = balance(board, mover)
    if lead >= 3 and board.is_capture(move) and len(line.moves) >= 2 and line.moves[1].to_square == move.to_square:
        taken = board.piece_type_at(move.to_square)
        if taken is not None and taken != chess.PAWN:
            facts.append(Fact("trade_when_ahead", "better", {"lead": lead, "piece": NAME[taken],
                                                             "square": chess.square_name(move.to_square)},
                              [_ref(board, move.to_square, "before")]))
    return facts


def _quiet_facts(board: chess.Board, move: chess.Move, after: chess.Board) -> list[Fact]:
    mover = board.turn
    facts: list[Fact] = []
    piece = board.piece_at(move.from_square)
    if board.is_castling(move):
        king = board.king(mover)
        w, b = file_pawns(board, chess.square_file(king))
        own = w if mover == chess.WHITE else b
        data = {"file": "abcdefgh"[chess.square_file(king)]}
        if own == 0:
            data["open"] = (w + b) == 0
        facts.append(Fact("castles", "better", data))
        return facts
    advanced = chess.square_rank(move.to_square) >= 4 if mover == chess.WHITE else chess.square_rank(move.to_square) <= 3
    if piece.piece_type == chess.PAWN and (move.promotion or (advanced and is_passed(after, move.to_square))):
        rank = chess.square_rank(move.to_square)
        seventh = rank == (6 if mover == chess.WHITE else 1)
        facts.append(Fact("passed_pawn", "better", {"square": chess.square_name(move.to_square),
                                                    "promotes": bool(move.promotion), "seventh": seventh},
                          [_ref(after, move.to_square, "better1")]))
        return facts
    home = 0 if mover == chess.WHITE else 7
    if board.fullmove_number <= 12 and piece.piece_type in (chess.KNIGHT, chess.BISHOP) \
            and chess.square_rank(move.from_square) == home:
        facts.append(Fact("develops", "better", {"piece": NAME[piece.piece_type], "to": chess.square_name(move.to_square)},
                          [_ref(after, move.to_square, "better1")]))
    if board.fullmove_number <= 15 and piece.piece_type == chess.PAWN and move.to_square in CENTRE:
        facts.append(Fact("centre", "better", {"square": chess.square_name(move.to_square)},
                          [_ref(after, move.to_square, "better1")]))
    return facts


# ------------------------------------------------------------------ wording


def _played_text(facts, voice: Voice, board, move, after_board, reply: Line, label, seed, played_san, before, after,
                 better_facts=()) -> str:
    mover = board.turn
    kinds = {f.kind: f for f in facts}
    parts: list[str] = []
    if "allows_mate" in kinds:
        f = kinds["allows_mate"]
        n = f.data["in"]
        if f.data.get("back_rank"):
            parts.append(_pick([
                f"This lets {voice.other} mate on the back rank: {voice.pos} king has no escape square behind its own pawns.",
                f"{voice.Pos} king is stuck on the back rank, and this move lets {voice.other} use it for mate.",
            ], seed + "br"))
        elif n == 1 and reply.moves and reply.boards[1].is_checkmate():
            mate_move = san_of(reply.boards[0], reply.moves[0])
            parts.append(_pick([f"This allows mate in one: {mate_move}.",
                                f"After this, {voice.other} mates at once with {mate_move}."], seed + "m1"))
        elif n == 1:
            parts.append(f"After this, {voice.other} has mate in one.")
        else:
            parts.append(_pick([f"This allows a forced mate in {n}.",
                                f"After this the engine finds a forced mate in {n} for {voice.other}."], seed + "mn"))
        if reply.moves and f.data.get("line_mates") and n > 1:
            parts.append(f"The mating line is {reply.numbered()}.")
        return " ".join(parts)
    if "loses_material" in kinds:
        f = kinds["loses_material"]
        idx = f.data["_index"]
        cap_board = reply.boards[idx]
        square = chess.parse_square(f.data["square"])
        what = piece_words(cap_board, square, voice, mover)
        lost = exchange_words(f.data.get("_types") or [], f.data.get("_gained") or [], f.data["loss"])
        by = f.data["by"]
        how = f.data["how"]
        lose = voice.verb("lose")
        if how == "moved_piece" and "took" in f.data:
            parts.append(_pick([
                f"This takes the {f.data['took']}, but {what} is then lost to {by}: the {f.data['piece']} for a "
                f"{f.data['took']}.",
                f"The {f.data['piece']} grabs the {f.data['took']} and is taken by {by}, so {voice.sub} "
                f"{voice.verb('give')} up the {f.data['piece']} for a {f.data['took']}.",
            ], seed + "mc"))
        elif how == "moved_piece":
            parts.append(_pick([
                f"This puts {what} where it can simply be taken: after {by} {voice.sub} {lose} {lost}.",
                f"{what[0].upper() + what[1:]} is not safe there; {by} wins {lost}.",
            ], seed + "mp"))
        elif how == "undefended":
            parts.append(_pick([
                f"This leaves {what} undefended; after {by} {voice.sub} {lose} {lost}.",
                f"Nothing protects {what} any more, and {by} wins {lost}.",
            ], seed + "ud"))
        elif how == "defender_moved":
            parts.append(_pick([
                f"The piece that moved was guarding {what}; now {by} wins {lost}.",
                f"This takes away the defence of {what}, and after {by} {voice.sub} {lose} {lost}.",
            ], seed + "dm"))
        elif how == "ignored_threat":
            parts.append(_pick([
                f"{what[0].upper() + what[1:]} was already under attack, and this move does nothing about it: after {by} {voice.sub} {lose} {lost}.",
                f"This ignores the threat to {what}; {by} wins {lost}.",
            ], seed + "it"))
        else:
            motif = next((kinds[k] for k in ("fork", "skewer", "discovered", "pin") if k in kinds), None)
            if motif is not None:
                parts.append(_motif_sentence(motif, reply.boards[1], voice, mover, seed, against=True))
                parts.append(f"{voice.Sub} {lose} {lost}." if " for " not in lost else f"In the end {voice.sub} {lose} {lost}.")
            elif " for " in lost:
                parts.append(f"After {by} {voice.sub} {voice.verb('come')} out behind: {lost}.")
            else:
                parts.append(_pick([
                    f"After this, {by} wins {lost}.",
                    f"This lets {voice.other} win {lost}, starting with {by}.",
                ], seed + "lm"))
        return " ".join(p for p in parts if p)
    for k in ("fork", "pin", "skewer", "discovered"):
        if k in kinds:
            parts.append(_motif_sentence(kinds[k], reply.boards[1], voice, mover, seed, against=True))
            break
    if "early_queen" in kinds and not parts:
        f = kinds["early_queen"]
        if "chased_by" in f.data:
            parts.append(_pick([f"Bringing the queen out this early lets {voice.other} gain time by attacking it with {f.data['chased_by']}.",
                                f"The queen comes out too soon: {f.data['chased_by']} attacks it and {voice.other} develops with tempo."],
                               seed + "eq"))
        else:
            parts.append("The queen comes out early while the knights and bishops are still at home.")
    if "same_piece_twice" in kinds and not parts:
        f = kinds["same_piece_twice"]
        parts.append(_pick([f"This moves the {f.data['piece']} a second time while other pieces are still undeveloped.",
                            f"Moving the {f.data['piece']} again costs time in the opening."], seed + "st"))
    if "knight_rim" in kinds and not parts:
        f = kinds["knight_rim"]
        parts.append(_pick([f"A knight on {f.data['square']}, on the edge of the board, reaches only {f.data['reach']} squares; "
                            f"on {f.data['better_square']} it would reach {f.data['better_reach']}.",
                            f"The knight on {f.data['square']} is out of play at the edge ({f.data['reach']} squares, "
                            f"against {f.data['better_reach']} from {f.data['better_square']})."], seed + "kr"))
    if "allows_promotion" in kinds:
        f = kinds["allows_promotion"]
        parts.append(f"It lets the pawn on {f.data['square']} through to promote ({f.data['by']}).")
    if "gives_up_castling" in kinds:
        parts.append(_pick([f"Moving the king gives up the right to castle, and {voice.pos} king stays in the middle.",
                            f"After this king move {voice.sub} can no longer castle."], seed + "gc"))
    if parts:
        return " ".join(parts)
    better_kinds = {f.kind: f for f in better_facts}
    if "mates" in better_kinds or "forces_mate" in better_kinds:
        return _pick([f"This misses a forced mate.", f"{voice.Sub} had a mate here and let it go."], seed + "mm")
    if "trade_when_ahead" in better_kinds and not any(k in better_kinds for k in ("wins_material", "fork", "pin", "skewer", "discovered")):
        return f"This misses a chance to simplify while {lead_words(better_kinds['trade_when_ahead'].data['lead'])}."
    if "wins_material" in better_kinds:
        won = amount_words(better_kinds["wins_material"].data["gain"], better_kinds["wins_material"].data.get("_types"))
        return _pick([f"This misses a chance to win {won}.", f"This lets a win of {won} slip."], seed + "mw")
    if any(k in better_kinds for k in ("fork", "pin", "skewer", "discovered")):
        return "This misses a tactic."
    # Nothing verified beyond the engine's opinion: say only that, with its answer.
    words = {"inaccuracy": "a small inaccuracy", "mistake": "a mistake", "blunder": "a serious mistake"}[label]
    was, now = standing(mover_share(before, mover)), standing(mover_share(after, mover))
    if was == now:
        text = f"The engine counts this as {words}, though {voice.sub} {voice.verb('stay')} {now}."
    else:
        text = _pick([
            f"The engine counts this as {words}: {voice.sub} {voice.verb('go', 'goes')} from {was} to {now}.",
            f"By the engine's judgement this is {words}: {was} before it, {now} after.",
        ], seed + "gen")
    if reply.moves:
        text += f" Its main answer is {san_of(reply.boards[0], reply.moves[0])}."
    return text


def _motif_sentence(f: Fact, board: chess.Board, voice: Voice, mover: chess.Color, seed: str, against: bool) -> str:
    """A fork, pin, skewer or discovered attack in words. ``against``: made by the other side
    (after the move played), else by the mover (the engine's move)."""
    d = f.data
    if against:
        def name(sq):
            return piece_words(board, chess.parse_square(sq), voice, mover)
        by = d.get("by", "")
        if f.kind == "fork":
            targets = [name(t) for t in d["targets"]]
            return _pick([f"{by} attacks {_join(targets)} at once (a fork).",
                          f"It allows the fork {by}, hitting {_join(targets)}."], seed + "fa")
        if f.kind == "pin":
            return _pick([f"{by} pins {name(d['pinned'])} to {name(d['behind'])}.",
                          f"It allows {by}, pinning {name(d['pinned'])} against {name(d['behind'])}."], seed + "pa")
        if f.kind == "skewer":
            return f"{by} skewers {name(d['front'])} and {name(d['behind'])} behind it."
        if f.kind == "discovered":
            what = "a discovered check" if d["check"] else f"a discovered attack on {name(d['target'])}"
            return f"{by} opens {what}."
        return ""
    def name(sq):
        return piece_words(board, chess.parse_square(sq))
    if f.kind == "fork":
        targets = [name(t) for t in d["targets"] if board.piece_type_at(chess.parse_square(t)) != chess.KING]
        if d["check"]:
            return _pick([f"it gives check and attacks {_join(targets)} at the same time (a fork)",
                          f"the {d['piece']} checks the king and hits {_join(targets)} (a fork)"], seed + "fc")
        return _pick([f"it attacks {_join(targets)} at once (a fork)",
                      f"the {d['piece']} forks {_join(targets)}"], seed + "fb")
    if f.kind == "pin":
        kind = "to the king" if d["absolute"] else f"against {name(d['behind'])}"
        return _pick([f"it pins {name(d['pinned'])} {kind}", f"{name(d['pinned'])} is pinned {kind}"], seed + "pb")
    if f.kind == "skewer":
        return f"it skewers {name(d['front'])}, and {name(d['behind'])} behind it falls"
    if f.kind == "discovered":
        moved = NAME[board.piece_type_at(chess.parse_square(d["moved"]))]
        if d["check"]:
            return f"moving the {moved} uncovers check from the {d['piece']} on {d['square']}"
        extra = " and gives check" if board.is_check() else ""
        return f"moving the {moved} uncovers an attack by the {d['piece']} on {d['square']} on {name(d['target'])}{extra}"
    if f.kind == "check":
        return "it comes with check"
    return ""


def _join(items: list[str]) -> str:
    if len(items) <= 1:
        return "".join(items)
    return ", ".join(items[:-1]) + " and " + items[-1]


def _better_text(facts, voice: Voice, board, line: Line, before, seed) -> str:
    mover = board.turn
    first = san_of(board, line.moves[0])
    after1 = line.boards[1]
    kinds = {}
    for f in facts:
        kinds.setdefault(f.kind, f)
    if "mates" in kinds:
        return _pick([f"{first} was checkmate.", f"{voice.Sub} had mate in one: {first}."], seed + "b1")
    if "forces_mate" in kinds:
        f = kinds["forces_mate"]
        text = _pick([f"{first} starts a forced mate in {f.data['in']}.",
                      f"{voice.Sub} had a forced mate in {f.data['in']}, starting with {first}."], seed + "bm")
        if f.data.get("line_mates"):
            text += f" ({line.numbered()})"
        return text
    reasons: list[str] = []
    motif = next((kinds[k] for k in ("fork", "skewer", "discovered", "pin") if k in kinds), None)
    saves = kinds.get("saves_piece")
    wins = kinds.get("wins_material")
    main = ""
    if motif is not None:
        main = _motif_sentence(motif, after1, voice, mover, seed, against=False)
    elif saves is not None:
        main = _pick([f"it moves the {saves.data['piece']} out of danger",
                      f"it gets the {saves.data['piece']} away from the attack"], seed + "sp")
    if "trades_instead" in kinds and not main:
        f = kinds["trades_instead"]
        main = f"it trades {f.data['piece']}s on {f.data['square']} instead of losing {voice.pos} {f.data['piece']}" \
            if f.data["piece"] == f.data["for"] else ""
        main = main or _pick([f"it swaps the {f.data['piece']} for the {f.data['for']} on {f.data['square']} instead of losing it",
                      f"the threatened {f.data['piece']} is traded for the {f.data['for']} on {f.data['square']} rather than lost"],
                     seed + "ti")
    if wins is not None:
        gain = amount_words(wins.data["gain"], wins.data.get("_types"))
        if wins.data.get("_given"):
            gain = f"{_count_words(wins.data['_types'])} for {_count_words(wins.data['_given'])}"
        taken = wins.data.get("taken")
        free = taken is not None and VALUE[chess.PIECE_NAMES.index(taken)] == wins.data["gain"]
        if main and motif is not None:
            main += f", winning {gain}"
        elif main:
            main += f" and takes the {taken} on {wins.data['takes']} as well" if free else f" and wins {gain}"
        elif free:
            main = _pick([f"it takes the {taken} on {wins.data['takes']} for free",
                          f"the {taken} on {wins.data['takes']} can simply be taken"], seed + "wt")
        else:
            main = f"it wins {gain}"
    if main:
        reasons.append(main)
    if "trade_when_ahead" in kinds:
        f = kinds["trade_when_ahead"]
        reasons.append(_pick([f"trading {f.data['piece']}s when {lead_words(f.data['lead'])} makes the win simpler",
                              f"swapping off the {f.data['piece']} while {lead_words(f.data['lead'])} brings a won "
                              f"ending closer"], seed + "tw"))
    if not reasons and "castles" in kinds:
        f = kinds["castles"]
        if "open" in f.data:
            where = "open" if f.data["open"] else "half-open"
            reasons.append(f"it gets {voice.pos} king off the {where} {f.data['file']}-file and into safety")
        else:
            reasons.append(_pick([f"it gets {voice.pos} king to safety and brings a rook towards the centre",
                                  f"castling tucks {voice.pos} king away and connects the rooks"], seed + "ca"))
    if not reasons and "passed_pawn" in kinds:
        f = kinds["passed_pawn"]
        if f.data["promotes"]:
            reasons.append("the pawn promotes")
        elif f.data["seventh"]:
            reasons.append(f"the passed pawn reaches {f.data['square']}, one step from promoting")
        else:
            reasons.append(f"it pushes the passed pawn to {f.data['square']}; no pawn can stop it")
    if not reasons and "develops" in kinds:
        f = kinds["develops"]
        reasons.append(_pick([f"it develops the {f.data['piece']} to {f.data['to']}, getting another piece into play",
                              f"it brings the {f.data['piece']} out to {f.data['to']}"], seed + "dv"))
    if "centre" in kinds and len(reasons) < 2 and not motif:
        reasons.append(f"it claims the centre with a pawn on {kinds['centre'].data['square']}")
    if not reasons and "check" in kinds:
        reasons.append("it gives check")
    standing_now = standing(mover_share(before, mover))
    if not reasons:
        return _pick([f"The engine prefers {first}, which keeps {voice.sub} {standing_now}.",
                      f"Better was {first}; with it {voice.sub} would stay {standing_now}."], seed + "bn")
    lead = _pick([f"Better was {first}: ", f"The engine prefers {first}: ", f"{first} was stronger: "], seed + "bl")
    return lead + "; ".join(reasons) + "."


def _praise_text(facts, voice: Voice, board, move, seed, played_san) -> str:
    kinds = {f.kind: f for f in facts}
    if "mates" in kinds:
        return f"{played_san} is checkmate."
    for k in ("fork", "pin", "skewer", "discovered"):
        if k in kinds:
            after = board.copy(stack=False)
            after.push(move)
            return _pick(["The engine's choice: ", "Well found: ", "Exactly right: "], seed + "pr") + \
                _motif_sentence(kinds[k], after, voice, board.turn, seed, against=False) + "."
    if "wins_material" in kinds:
        return f"The engine's choice: it wins {amount_words(kinds['wins_material'].data['gain'], kinds['wins_material'].data.get('_types'))}."
    return ""


# ------------------------------------------------------------------ the whole game


ADVICE = {
    "loses_material": "Before each move, look at every piece of yours that is attacked and check that it is "
                      "defended at least as many times, and that no cheaper piece attacks it.",
    "allows_mate": "Check what your opponent's forcing moves (checks first) would do after your move, especially "
                   "near your king.",
    "back_rank": "Give your king a square to breathe (a pawn move such as h3 or g6) before the back rank becomes a target.",
    "fork": "Watch for squares from which an enemy knight or queen could attack two of your pieces at once.",
    "pin": "Avoid lining up your king or queen behind another piece on a file or diagonal an enemy piece can reach.",
    "missed_tactic": "On every move, look first for checks, captures and threats: there were wins you did not take.",
    "missed_mate": "When the opponent's king is exposed, look for checks that lead to mate before anything else.",
    "king_safety": "Castle early and keep pawns in front of your king.",
    "development": "In the opening, bring the knights and bishops out towards the centre before moving the queen "
                   "or the same piece twice.",
}


def summarise(moves: list[dict], human: str, bot: str) -> dict:
    """A short summary of the whole game from the explained moves: the turning points and
    one or two things for the human to work on. ``moves`` are the review's move entries
    (with ``label``, ``loss``, ``color``, ``san``, ``ply`` and ``explain``)."""
    flagged = [m for m in moves if m.get("label") in FLAGGED and m.get("explain")]
    turning = sorted([m for m in flagged if m["label"] in ("mistake", "blunder")], key=lambda m: -m.get("loss", 0))[:3]
    turning = sorted(turning, key=lambda m: m["ply"])
    points = []
    for m in turning:
        number = f"{(m['ply'] + 1) // 2}{'.' if m['color'] == 'white' else '...'}"
        who = "you" if m["color"] == human else bot
        points.append({"ply": m["ply"], "text": f"{number} {m['san']} ({who}, {m['label']}): {m['explain']['gist']}."})
    tally: dict[str, int] = {}
    for m in flagged:
        if m["color"] != human:
            continue
        kinds = {f["kind"] for f in m["explain"]["facts"]}
        sides = {(f["kind"], f["side"]) for f in m["explain"]["facts"]}
        for f in m["explain"]["facts"]:
            if f["kind"] == "allows_mate" and f.get("back_rank"):
                tally["back_rank"] = tally.get("back_rank", 0) + 2
        if "allows_mate" in kinds:
            tally["allows_mate"] = tally.get("allows_mate", 0) + 2
        if "loses_material" in kinds:
            tally["loses_material"] = tally.get("loses_material", 0) + 2
        if ("fork", "played") in sides:
            tally["fork"] = tally.get("fork", 0) + 1
        if ("pin", "played") in sides:
            tally["pin"] = tally.get("pin", 0) + 1
        if ("forces_mate", "better") in sides or ("mates", "better") in sides:
            tally["missed_mate"] = tally.get("missed_mate", 0) + 2
        elif ("wins_material", "better") in sides:
            tally["missed_tactic"] = tally.get("missed_tactic", 0) + 1
        if "gives_up_castling" in kinds or ("castles", "better") in sides:
            tally["king_safety"] = tally.get("king_safety", 0) + 1
        if kinds & {"early_queen", "same_piece_twice", "knight_rim"}:
            tally["development"] = tally.get("development", 0) + 1
    work_on = [ADVICE[k] for k, _ in sorted(tally.items(), key=lambda kv: -kv[1])[:2]]
    mine = [m for m in flagged if m["color"] == human]
    if not mine:
        overview = "You made no move the engine counts as an inaccuracy or worse. Well played."
    else:
        counts = {lab: sum(1 for m in mine if m["label"] == lab) for lab in FLAGGED}
        plural = {"inaccuracy": "inaccuracies", "mistake": "mistakes", "blunder": "blunders"}
        bits = [f"{n} {lab if n == 1 else plural[lab]}" for lab, n in counts.items() if n]
        overview = f"The engine flagged {_join(bits)} in your moves."
    return {"overview": overview, "turning_points": points, "work_on": work_on}
