#include "board.hpp"

#include <algorithm>
#include <cstdlib>
#include <limits>
#include <sstream>
#include <stdexcept>
#include <utility>

namespace core {
namespace {

constexpr Bits rank(int n) { return Bits{0xff} << (n * 8); }
constexpr Bits BACK_RANKS = rank(0) | rank(7);
constexpr Bits ALL = ~Bits{0};
constexpr int highest(Bits bits) { return 63 - __builtin_clzll(bits); }

int take_highest(Bits& bits) {
    const int sq = highest(bits);
    bits ^= bit(sq);
    return sq;
}

enum Axis { RANK, FILE, DIAGONAL, ANTIDIAGONAL };
constexpr std::array<int, 4> FILE_STEPS{1, 0, 1, -1};
constexpr std::array<int, 4> RANK_STEPS{0, 1, 1, 1};

bool on_board(int file, int row) {
    return file >= 0 && file < 8 && row >= 0 && row < 8;
}

// An endpoint blocker is always reachable, so only the inner six positions
// along a line are needed as a lookup index. For a diagonal, use file order.
int line_index(Axis axis, int sq, Bits line, Bits occupied) {
    if (axis == RANK) return (occupied >> ((sq & ~7) + 1)) & 63;
    if (axis == FILE) {
        const Bits a_file = (occupied & line) >> (sq % 8);
        // Multiplication packs bits spaced eight apart into consecutive bits.
        return ((a_file * Bits{0x0102040810204080}) >> 57) & 63;
    }
    // Each diagonal contains at most one square per file. Fold its ranks together.
    return (((occupied & line) * Bits{0x0101010101010101}) >> 57) & 63;
}

struct Attacks {
    std::array<Bits, 64> knight{}, king{};
    std::array<std::array<Bits, 64>, 2> pawn{};
    std::array<std::array<Bits, 64>, 64> aligned{};
    std::array<std::array<Bits, 4>, 64> lines{};
    std::array<std::array<std::array<Bits, 64>, 4>, 64> sliding{};

    Attacks() {
        for (int sq = 0; sq < 64; ++sq) {
            const int file = sq % 8, row = sq / 8;
            for (int df = -2; df <= 2; ++df) {
                for (int dr = -2; dr <= 2; ++dr) {
                    if (!(df || dr) || !on_board(file + df, row + dr)) continue;
                    const Bits target = bit((row + dr) * 8 + file + df);
                    if (std::abs(df * dr) == 2) knight[sq] |= target;
                    if (std::abs(df) <= 1 && std::abs(dr) <= 1) king[sq] |= target;
                    if (std::abs(df) == 1 && std::abs(dr) == 1) pawn[dr > 0][sq] |= target;
                }
            }
            for (int axis = RANK; axis <= ANTIDIAGONAL; ++axis) {
                const int df = FILE_STEPS[axis], dr = RANK_STEPS[axis];
                Bits line = bit(sq);
                for (const int dir : {-1, 1}) {
                    for (int f = file + dir * df, r = row + dir * dr;
                         on_board(f, r); f += dir * df, r += dir * dr) {
                        line |= bit(r * 8 + f);
                    }
                }
                lines[sq][axis] = line;
                for (Bits remaining = line & ~bit(sq); remaining;) {
                    aligned[sq][take_highest(remaining)] = line;
                }
                for (int i = 0; i < 64; ++i) {
                    Bits reachable = 0;
                    for (const int dir : {-1, 1}) {
                        for (int f = file + dir * df, r = row + dir * dr;
                             on_board(f, r); f += dir * df, r += dir * dr) {
                            reachable |= bit(r * 8 + f);
                            const int along = axis == FILE ? r : f;
                            if ((i << 1) & (1 << along)) break;
                        }
                    }
                    sliding[sq][axis][i] = reachable;
                }
            }
        }
    }

    Bits slide(Axis axis, int sq, Bits occupied) const {
        return sliding[sq][axis][line_index(axis, sq, lines[sq][axis], occupied)];
    }

    Bits rook(int sq, Bits occupied) const {
        return slide(RANK, sq, occupied) | slide(FILE, sq, occupied);
    }

    Bits bishop(int sq, Bits occupied) const {
        return slide(DIAGONAL, sq, occupied) | slide(ANTIDIAGONAL, sq, occupied);
    }

    Bits between(int a, int b) const {
        if (a == b) return 0;
        const int low = std::min(a, b), high = std::max(a, b);
        return aligned[a][b] & (bit(high) - bit(low + 1));
    }
};

const Attacks attacks;

Bits attackers(const Board& board, int sq, Bits occupied, Bits opposing) {
    const auto& pieces = board.pieces;
    const Bits orthogonal = (pieces[ROOK] | pieces[QUEEN]) & opposing;
    const Bits diagonal = (pieces[BISHOP] | pieces[QUEEN]) & opposing;
    Bits found = (attacks.knight[sq] & pieces[KNIGHT]) |
                 (attacks.king[sq] & pieces[KING]) |
                 (attacks.pawn[board.turn][sq] & pieces[PAWN]);
    if (orthogonal) found |= attacks.rook(sq, occupied) & orthogonal;
    if (diagonal) found |= attacks.bishop(sq, occupied) & diagonal;
    return found & opposing;
}

Bits en_passant_sources(const Board& board) {
    const int ep = board.ep;
    if (ep < 0 || ep / 8 != (board.turn ? 5 : 2) || (board.all() & bit(ep))) return 0;
    const int captured = ep + (board.turn ? -8 : 8);
    if (!(board.pieces[PAWN] & board.occupied[!board.turn] & bit(captured))) return 0;
    return attacks.pawn[!board.turn][ep] & board.pieces[PAWN] & board.occupied[board.turn];
}

bool safe_en_passant(const Board& board, int king, int from) {
    if (king < 0) return true;
    // Removing both pawns can expose a sliding attack missed by single-piece pins.
    const Bits captured = bit(board.ep + (board.turn ? -8 : 8));
    const Bits occupied = (board.all() & ~(captured | bit(from))) | bit(board.ep);
    return !attackers(board, king, occupied, board.occupied[!board.turn] & ~captured);
}

struct MoveGenerator {
    const Board& board;
    const Bits friends, enemies, occupied;
    const int king;
    Bits checkers = 0, pinned = 0;

    explicit MoveGenerator(const Board& b)
        : board(b), friends(b.occupied[b.turn]), enemies(b.occupied[!b.turn]),
          occupied(b.all()), king(friends & b.pieces[KING] ? highest(friends & b.pieces[KING]) : -1) {
        if (king < 0) return;
        checkers = attackers(board, king, occupied, enemies);
        const auto& lines = attacks.lines[king];
        const Bits queens = b.pieces[QUEEN];
        Bits snipers = enemies & (((lines[RANK] | lines[FILE]) & (b.pieces[ROOK] | queens)) |
                              ((lines[DIAGONAL] | lines[ANTIDIAGONAL]) & (b.pieces[BISHOP] | queens)));
        while (snipers) {
            const Bits blockers = occupied & attacks.between(king, take_highest(snipers));
            if (!(blockers & (blockers - 1))) pinned |= blockers;
        }
        pinned &= friends;
    }

    Bits piece_targets(int from) const {
        const Bits square = bit(from);
        if (board.pieces[KNIGHT] & square) return attacks.knight[from];
        if (board.pieces[BISHOP] & square) return attacks.bishop(from, occupied);
        if (board.pieces[ROOK] & square) return attacks.rook(from, occupied);
        if (board.pieces[QUEEN] & square) return attacks.bishop(from, occupied) | attacks.rook(from, occupied);
        return attacks.king[from];
    }

    Bits pin_targets(int from) const {
        return pinned & bit(from) ? attacks.aligned[king][from] : ALL;
    }

    bool safe_king_target(int to) const {
        return !attackers(board, to, occupied & ~bit(king), enemies);
    }

    template<class Emit>
    bool castling(Emit& emit) const {
        if (king < 0 || checkers) return false;
        const int base = board.turn ? 0 : 56;
        if (king != base + 4) return false;
        Bits rooks = board.rights & rank(base / 8);
        while (rooks) {
            const int rook = take_highest(rooks);
            const int step = rook > king ? 1 : -1;
            if (attacks.between(king, rook) & occupied) continue;
            const int middle = king + step, to = middle + step;
            const Bits without_king = occupied & ~bit(king);
            const Bits final_rook = (without_king & ~bit(rook)) | bit(middle);
            if (!attackers(board, middle, without_king, enemies) &&
                !attackers(board, to, final_rook, enemies) && emit({king, to})) return true;
        }
        return false;
    }

    template<class Emit>
    bool pawn_move(int from, int to, Emit& emit) const {
        if (!(pin_targets(from) & bit(to))) return false;
        if (!(bit(to) & BACK_RANKS)) return emit({from, to});
        for (const int promoted : {QUEEN, ROOK, BISHOP, KNIGHT}) {
            if (emit({from, to, promoted})) return true;
        }
        return false;
    }

    template<class Emit>
    bool generate(Bits from_mask, Bits targets, bool allow_castling, bool allow_ep, Emit&& emit) const {
        targets &= ~friends;
        if (checkers) {
            // The reference visits king evasions before captures and blocks.
            if (from_mask & bit(king)) {
                Bits steps = attacks.king[king] & targets;
                while (steps) {
                    const int to = take_highest(steps);
                    if (safe_king_target(to) && emit({king, to})) return true;
                }
            }
            if (checkers & (checkers - 1)) return false;
            targets &= checkers | attacks.between(king, highest(checkers));
            from_mask &= ~board.pieces[KING];
        }

        const Bits sources = friends & from_mask;
        const Bits pawns = sources & board.pieces[PAWN];
        Bits pieces = sources & ~pawns;
        while (pieces) {
            const int from = take_highest(pieces);
            Bits steps = piece_targets(from) & targets & pin_targets(from);
            while (steps) {
                const int to = take_highest(steps);
                if ((from != king || safe_king_target(to)) && emit({from, to})) return true;
            }
        }
        if (allow_castling && board.rights && castling(emit)) return true;
        if (!pawns) return false;

        const Bits capture_targets = enemies & targets;
        if (capture_targets) {
            for (Bits remaining = pawns; remaining;) {
                const int from = take_highest(remaining);
                Bits captures = attacks.pawn[board.turn][from] & capture_targets;
                while (captures) {
                    if (pawn_move(from, take_highest(captures), emit)) return true;
                }
            }
        }

        if (targets & ~occupied) {
            const int forward = board.turn ? 8 : -8;
            const Bits single = (board.turn ? pawns << 8 : pawns >> 8) & ~occupied;
            const Bits twice = board.turn ? (single & rank(2)) << 8 : (single & rank(5)) >> 8;
            for (Bits advances = single & targets; advances;) {
                const int to = take_highest(advances);
                if (pawn_move(to - forward, to, emit)) return true;
            }
            for (Bits advances = twice & targets & ~occupied; advances;) {
                const int to = take_highest(advances);
                if (pawn_move(to - 2 * forward, to, emit)) return true;
            }
        }
        if (allow_ep) {
            for (Bits remaining = pawns & en_passant_sources(board); remaining;) {
                const int from = take_highest(remaining);
                if (safe_en_passant(board, king, from) && emit({from, board.ep})) return true;
            }
        }
        return false;
    }
};

[[noreturn]] void invalid_fen() { throw std::invalid_argument("invalid fen"); }

int parse_counter(const std::string& text) {
    const std::size_t start = !text.empty() && text.front() == '+' ? 1 : 0;
    if (start == text.size()) invalid_fen();
    int value = 0;
    constexpr int max = std::numeric_limits<int>::max();
    for (std::size_t i = start; i < text.size(); ++i) {
        const int digit = text[i] - '0';
        if (digit < 0 || digit > 9) invalid_fen();
        value = value > (max - digit) / 10 ? max : value * 10 + digit;
    }
    return value;
}

} // namespace

std::string Move::uci() const {
    if (from == to) return "0000";
    std::string text{char('a' + from % 8), char('1' + from / 8),
                     char('a' + to % 8), char('1' + to / 8)};
    if (promotion) text += " pnbrqk"[promotion];
    return text;
}

Board Board::from_fen(const std::string& fen) {
    Board board;
    std::istringstream stream(fen);
    std::array<std::string, 6> fields{"", "w", "-", "-", "0", "1"};
    for (auto& field : fields) {
        std::string text;
        if (!(stream >> text)) break;
        field = std::move(text);
    }
    std::string extra;
    if (stream >> extra) invalid_fen();

    int row = 7, file = 0;
    bool previous_digit = false;
    const std::string symbols = " pnbrqkPNBRQK";
    for (char ch : fields[0]) {
        if (ch == '/') {
            if (file != 8 || row == 0) invalid_fen();
            --row;
            file = 0;
        } else if (ch >= '1' && ch <= '8') {
            if (previous_digit) invalid_fen();
            file += ch - '0';
        } else {
            const std::size_t index = symbols.find(ch);
            if (index == std::string::npos || index == 0 || file >= 8) invalid_fen();
            const bool color = index > 6;
            const Bits square = bit(row * 8 + file++);
            board.pieces[index - (color ? 6 : 0)] |= square;
            board.occupied[color] |= square;
        }
        if (file > 8) invalid_fen();
        previous_digit = ch >= '1' && ch <= '8';
    }
    if (row != 0 || file != 8 || (fields[1] != "w" && fields[1] != "b")) invalid_fen();
    board.turn = fields[1] == "w";

    // Keep only rights that can still exist on the orthodox starting squares.
    if (fields[2] != "-") {
        std::array<int, 2> flags{};
        for (char ch : fields[2]) {
            const bool color = ch >= 'A' && ch <= 'Z';
            if (++flags[color] > 2 || (color && flags[BLACK])) invalid_fen();
            const char flag = color ? char(ch - 'A' + 'a') : ch;
            int rook_file = flag - 'a';
            if (flag == 'q') rook_file = 0;
            else if (flag == 'k') rook_file = 7;
            else if (rook_file < 0 || rook_file > 7) invalid_fen();
            const int base = color ? 0 : 56;
            if ((rook_file == 0 || rook_file == 7) &&
                (board.pieces[KING] & board.occupied[color] & bit(base + 4))) {
                board.rights |= bit(base + rook_file) & board.pieces[ROOK] & board.occupied[color];
            }
        }
    }
    const auto& ep = fields[3];
    if (ep != "-") {
        if (ep.size() != 2 || !on_board(ep[0] - 'a', ep[1] - '1')) invalid_fen();
        board.ep = (ep[1] - '1') * 8 + ep[0] - 'a';
    }
    board.halfmove = parse_counter(fields[4]);
    parse_counter(fields[5]);
    return board;
}

int Board::piece_at(int square) const {
    const Bits mask = bit(square);
    for (int piece = PAWN; piece <= KING; ++piece) {
        if (pieces[piece] & mask) return piece;
    }
    return EMPTY;
}

bool Board::in_check() const {
    const Bits kings = pieces[KING] & occupied[turn];
    return kings && attackers(*this, highest(kings), all(), occupied[!turn]);
}

Key Board::key() const {
    Key key{pieces, occupied[WHITE], rights, -1, turn};
    if (ep < 0) return key;
    const Bits kings = pieces[KING] & occupied[turn];
    const int king = kings ? highest(kings) : -1;
    for (Bits remaining = en_passant_sources(*this); remaining;) {
        if (safe_en_passant(*this, king, take_highest(remaining))) {
            key.ep = ep;
            break;
        }
    }
    return key;
}

void Board::put(int piece, bool colour, int square, PieceChanges* log) {
    pieces[piece] |= bit(square);
    occupied[colour] |= bit(square);
    if (log) log->add({piece, square, colour, true});
}

void Board::remove(int piece, bool colour, int square, PieceChanges* log) {
    pieces[piece] &= ~bit(square);
    occupied[colour] &= ~bit(square);
    if (log) log->add({piece, square, colour, false});
}

void Board::move_piece(int piece, bool colour, int from, int to, PieceChanges* log) {
    remove(piece, colour, from, log);
    put(piece, colour, to, log);
}

Board Board::after(Move move) const { return after(move, nullptr); }

Board Board::after(Move move, PieceChanges* changes) const {
    if (changes) changes->count = 0;
    Board next = *this;
    const Bits to = bit(move.to);
    const int moving = piece_at(move.from);
    const int stride = move.to - move.from;
    const bool passant = moving == PAWN && move.to == ep && !(to & all()) && move.to % 8 != move.from % 8;
    const int taken = passant ? move.to + (turn ? -8 : 8) : move.to;
    const bool capture = occupied[!turn] & bit(taken);
    if (capture) next.remove(piece_at(taken), !turn, taken, changes);
    if (move.promotion) {
        next.remove(moving, turn, move.from, changes);
        next.put(move.promotion, turn, move.to, changes);
    } else {
        next.move_piece(moving, turn, move.from, move.to, changes);
    }

    next.rights &= ~(bit(move.from) | to);
    if (moving == KING) {
        next.rights &= ~rank(turn ? 0 : 7);
        if (std::abs(stride) == 2) {
            const int rook_from = stride > 0 ? move.from + 3 : move.from - 4;
            const int rook_to = move.from + stride / 2;
            next.move_piece(ROOK, turn, rook_from, rook_to, changes);
        }
    }
    next.ep = moving == PAWN && std::abs(stride) == 16 ? move.from + stride / 2 : -1;
    if (capture || moving == PAWN) next.halfmove = 0;
    else if (next.halfmove < std::numeric_limits<int>::max()) ++next.halfmove;
    next.turn = !turn;
    return next;
}

void Board::legal_moves(std::vector<Move>& moves) const {
    moves.clear();
    MoveGenerator(*this).generate(ALL, ALL, true, true, [&](Move move) {
        moves.push_back(move);
        return false;
    });
}

std::vector<Move> Board::legal_moves() const {
    std::vector<Move> moves;
    moves.reserve(32);
    legal_moves(moves);
    return moves;
}

bool Board::has_legal_move() const {
    return MoveGenerator(*this).generate(ALL, ALL, true, true, [](Move) { return true; });
}

void Board::tactical_moves(std::vector<Move>& moves) const {
    const MoveGenerator generator(*this);
    moves.clear();
    auto collect = [&](Move move) {
        moves.push_back(move);
        return false;
    };
    generator.generate(ALL, occupied[!turn], false, true, collect);
    const Bits promoters = rank(turn ? 6 : 1) & pieces[PAWN] & occupied[turn];
    if (promoters) generator.generate(promoters, rank(turn ? 7 : 0) & ~all(), false, false, collect);
}

std::vector<Move> Board::tactical_moves() const {
    std::vector<Move> moves;
    tactical_moves(moves);
    return moves;
}

Bits Board::slider_attackers(int square, Bits occupied) const {
    const Bits orthogonal = (pieces[ROOK] | pieces[QUEEN]) & occupied;
    const Bits diagonal = (pieces[BISHOP] | pieces[QUEEN]) & occupied;
    Bits found = 0;
    if (orthogonal & (attacks.lines[square][RANK] | attacks.lines[square][FILE])) {
        found |= attacks.rook(square, occupied) & orthogonal;
    }
    if (diagonal & (attacks.lines[square][DIAGONAL] | attacks.lines[square][ANTIDIAGONAL])) {
        found |= attacks.bishop(square, occupied) & diagonal;
    }
    return found;
}

} // namespace core
