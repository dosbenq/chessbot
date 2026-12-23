#include "fast_position.hpp"

#include <algorithm>
#include <cstdlib>
#include <utility>

namespace core::fast {
namespace attacks {

std::array<Magic, 64> rook_magic, bishop_magic;
std::array<Bits, 64> knight_table, king_table;
std::array<std::array<Bits, 64>, 2> pawn_table;
std::array<std::array<Bits, 64>, 64> line_table, between_table;

namespace {

// Multipliers found by random search (a sparse 64-bit number that maps every blocker set of its square to a table
// index without a harmful collision). init() checks each one again while it fills the tables.
constexpr std::array<Bits, 64> rook_multipliers{
    0x8080102040008000ULL, 0x5440041000200048ULL, 0x008020008010000aULL, 0x0200084200100420ULL,
    0x0200081020040200ULL, 0x0600019002002824ULL, 0x040050811008020cULL, 0x0100004881000126ULL,
    0x0005800440008020ULL, 0x2882002042090880ULL, 0x0002802000801004ULL, 0x0240808010000800ULL,
    0x4480800800040082ULL, 0x0408808004000200ULL, 0x00ba0004a8020001ULL, 0x1106000042040091ULL,
    0x0020208010400080ULL, 0x0022060045028020ULL, 0x0020008020100080ULL, 0x0202020008102041ULL,
    0x0c50808008000400ULL, 0x0068808002000400ULL, 0x00510400c8100201ULL, 0x400006000100a444ULL,
    0x483424818008400aULL, 0x8840008080200040ULL, 0x0800100080802000ULL, 0x0440100080800800ULL,
    0x4000080080040080ULL, 0x9124040080020080ULL, 0x0089000300040e00ULL, 0x080001020020488cULL,
    0x9040002040800080ULL, 0x80d0002001400242ULL, 0x0000401901002002ULL, 0x0030220901001000ULL,
    0x0080580005003100ULL, 0x0022006c0a001008ULL, 0x0802301144001248ULL, 0x0020010042000084ULL,
    0x4ac0400084228004ULL, 0x0010004020004000ULL, 0x3110004020010100ULL, 0x0598100009050020ULL,
    0x4200080011010004ULL, 0x0818020004008080ULL, 0x02a0708102040008ULL, 0x5201010080420004ULL,
    0x100b124063800100ULL, 0x7808200240048980ULL, 0x8800200010008080ULL, 0x1099201001000900ULL,
    0x0100050010080100ULL, 0x0400800200040080ULL, 0x2040280190020400ULL, 0x00100c0100608200ULL,
    0x0000201241088202ULL, 0x1040002042801b01ULL, 0x0124090010200041ULL, 0x0831002004081001ULL,
    0x2003000800021005ULL, 0x80010002040008c1ULL, 0x0208008122081004ULL, 0x4000008844002102ULL,
};
constexpr std::array<Bits, 64> bishop_multipliers{
    0x0020011019010028ULL, 0x0122100912208000ULL, 0x1498082308200080ULL, 0x0004106600000000ULL,
    0x2082021000405600ULL, 0x68508804c0820201ULL, 0xa004140422080010ULL, 0x0120402084202004ULL,
    0x0000f0101014c080ULL, 0x014002300a022041ULL, 0x000084080a004020ULL, 0x2061949202010083ULL,
    0x0407820210050008ULL, 0x00500101084008a2ULL, 0x2000040404420880ULL, 0x00090044041c0710ULL,
    0x0804004030841140ULL, 0x002580a001240100ULL, 0x2081000214090200ULL, 0x0812022c01220050ULL,
    0x0602001012100010ULL, 0x0003004080454024ULL, 0x0000400088084800ULL, 0x8000800040480850ULL,
    0x1010040110602230ULL, 0x8428204002044d32ULL, 0x0340240028880200ULL, 0x1804080018220040ULL,
    0x0c10101041004001ULL, 0x0422208008080100ULL, 0x0010810610941000ULL, 0x0302122002050140ULL,
    0x8304104008054400ULL, 0x1000ac5003a45026ULL, 0x0202402080100508ULL, 0xc801042008040100ULL,
    0x00400020210a0080ULL, 0x4010404200004104ULL, 0x0401180120008c00ULL, 0x0811450200110052ULL,
    0xb10110825000a020ULL, 0x8104008405001050ULL, 0x0908094050030803ULL, 0x000414c204800804ULL,
    0x2000202414004042ULL, 0x044001040020a100ULL, 0x0008100400440082ULL, 0x210101050a040102ULL,
    0x8004442420080000ULL, 0x0906008421080000ULL, 0x0220208048081004ULL, 0x0000004084240800ULL,
    0x00080020a0864200ULL, 0x40010484880e0000ULL, 0x9040100440808008ULL, 0x0010028089020002ULL,
    0x100082004202c000ULL, 0x4049051042022000ULL, 0x010100010c110400ULL, 0x8200000b02208810ULL,
    0x0000001008210100ULL, 0x0000180410241840ULL, 0x0880100401680a01ULL, 0x04021a0809040081ULL,
};

std::array<Bits, 102'400> rook_store;
std::array<Bits, 5'248> bishop_store;

bool inside(int file, int rank) { return file >= 0 && file < 8 && rank >= 0 && rank < 8; }

// The squares reached from `square` in four directions, up to and including the first blocker. `mask`: leave out the
// last square of each ray, which is reached whatever stands on it.
Bits walk(int square, Bits occupied, bool rook, bool mask) {
    static constexpr int steps[2][4][2] = {{{1, 1}, {1, -1}, {-1, 1}, {-1, -1}}, {{0, 1}, {0, -1}, {1, 0}, {-1, 0}}};
    Bits found = 0;
    for (const auto& step : steps[rook]) {
        int file = square % 8 + step[0], rank = square / 8 + step[1];
        while (inside(file, rank)) {
            if (mask && !inside(file + step[0], rank + step[1])) break;
            const Bits here = bit(rank * 8 + file);
            found |= here;
            if (occupied & here) break;
            file += step[0];
            rank += step[1];
        }
    }
    return found;
}

void fill(std::array<Magic, 64>& magics, const std::array<Bits, 64>& multipliers, Bits* store, bool rook) {
    for (int square = 0; square < 64; ++square) {
        Magic& m = magics[square];
        m.mask = walk(square, 0, rook, true);
        const int bits = __builtin_popcountll(m.mask);
        m.magic = multipliers[square];
        m.shift = 64 - bits;
        m.table = store;
        Bits blockers = 0;
        do {
            Bits& slot = store[m.index(blockers)];
            const Bits reached = walk(square, blockers, rook, false);
            if (slot && slot != reached) std::abort(); // a wrong multiplier in the table above
            slot = reached;
            blockers = (blockers - m.mask) & m.mask;
        } while (blockers);
        store += std::size_t{1} << bits;
    }
}

struct Init {
    Init() {
        fill(rook_magic, rook_multipliers, rook_store.data(), true);
        fill(bishop_magic, bishop_multipliers, bishop_store.data(), false);
        for (int a = 0; a < 64; ++a) {
            for (int df = -2; df <= 2; ++df) {
                for (int dr = -2; dr <= 2; ++dr) {
                    if (!inside(a % 8 + df, a / 8 + dr)) continue;
                    const Bits target = bit(a + dr * 8 + df);
                    if (df * dr == 2 || df * dr == -2) knight_table[a] |= target;
                    if ((df || dr) && std::abs(df) <= 1 && std::abs(dr) <= 1) king_table[a] |= target;
                    if (std::abs(df) == 1 && std::abs(dr) == 1) pawn_table[dr > 0][a] |= target;
                }
            }
            for (int b = 0; b < 64; ++b) {
                if (a == b) continue;
                for (const bool rook : {false, true}) {
                    if (!(walk(a, 0, rook, false) & bit(b))) continue;
                    line_table[a][b] = (walk(a, 0, rook, false) & walk(b, 0, rook, false)) | bit(a) | bit(b);
                    between_table[a][b] = walk(a, bit(b), rook, false) & walk(b, bit(a), rook, false);
                }
            }
        }
    }
} init;

} // namespace
} // namespace attacks

namespace {

constexpr Bits file_a = 0x0101010101010101ULL, file_h = file_a << 7;
constexpr Bits rank_bits(int r) { return Bits{0xff} << (8 * r); }

// Splitmix64: a fixed sequence, so keys are the same on every machine.
struct Random {
    std::uint64_t state = 0x3c6ef372fe94f82bULL;
    std::uint64_t next() {
        std::uint64_t z = (state += 0x9e3779b97f4a7c15ULL);
        z = (z ^ (z >> 30)) * 0xbf58476d1ce4e5b9ULL;
        z = (z ^ (z >> 27)) * 0x94d049bb133111ebULL;
        return z ^ (z >> 31);
    }
};

struct Zobrist {
    std::array<std::array<std::uint64_t, 64>, piece_codes> piece{};
    std::array<std::uint64_t, 64> right{}, ep{};
    std::uint64_t side = 0;
    Zobrist() {
        Random random;
        for (int code = 1; code < piece_codes; ++code) {
            for (std::uint64_t& value : piece[code]) value = random.next();
        }
        for (std::uint64_t& value : right) value = random.next();
        for (std::uint64_t& value : ep) value = random.next();
        side = random.next();
    }
    std::uint64_t rights(Bits rooks) const {
        std::uint64_t value = 0;
        while (rooks) value ^= right[pop_lowest(rooks)];
        return value;
    }
};
const Zobrist zobrist;

void toggle(Keys& keys, int code, int square) {
    const std::uint64_t value = zobrist.piece[code][square];
    keys.all ^= value;
    const int type = type_of(code);
    if (type == PAWN) {
        keys.pawns ^= value;
    } else {
        keys.pieces[code > 6] ^= value;
        if (type != ROOK && type != QUEEN) keys.minors ^= value;
    }
}

} // namespace

const std::uint64_t side_key = zobrist.side;

namespace {
// Every reversible move of every piece on an empty board, by its effect on the key, in a cuckoo hash table: an entry is
// in one of two places. (Marcel van Kervinck's method.)
struct Steps {
    static constexpr std::size_t size = 8'192;
    std::array<Step, size> table{};
    static std::size_t first(std::uint64_t key) { return key & (size - 1); }
    static std::size_t second(std::uint64_t key) { return (key >> 16) & (size - 1); }
    Steps() {
        for (int code = 1; code < piece_codes; ++code) {
            if (type_of(code) == PAWN) continue;
            for (int a = 0; a < 64; ++a) {
                for (int b = a + 1; b < 64; ++b) {
                    if (!(attacks::piece(type_of(code), a, 0) & bit(b))) continue;
                    Step step{zobrist.piece[code][a] ^ zobrist.piece[code][b] ^ zobrist.side, static_cast<std::uint8_t>(a), static_cast<std::uint8_t>(b)};
                    std::size_t place = first(step.key);
                    for (;;) {
                        std::swap(table[place], step);
                        if (step.key == 0) break;
                        place = place == first(step.key) ? second(step.key) : first(step.key);
                    }
                }
            }
        }
    }
};
const Steps steps;
} // namespace

bool find_step(std::uint64_t difference, Step& step) {
    step = steps.table[Steps::first(difference)];
    if (step.key == difference) return difference != 0;
    step = steps.table[Steps::second(difference)];
    return step.key == difference && difference != 0;
}

std::uint64_t key_of(const Key& key) {
    std::uint64_t value = key.turn ? 0 : zobrist.side;
    for (int type = PAWN; type <= KING; ++type) {
        for (Bits b = key.pieces[type]; b;) {
            const int square = pop_lowest(b);
            value ^= zobrist.piece[code_of((key.white & bit(square)) != 0, type)][square];
        }
    }
    value ^= zobrist.rights(key.rights);
    return key.ep >= 0 ? value ^ zobrist.ep[key.ep] : value;
}

void Position::rebuild_keys() {
    keys = Keys{};
    for (int square = 0; square < 64; ++square) {
        if (at[square]) toggle(keys, at[square], square);
    }
    keys.all ^= zobrist.rights(board.rights);
    if (board.ep >= 0) keys.all ^= zobrist.ep[board.ep];
    if (!board.turn) keys.all ^= zobrist.side;
}

bool playable(const Board& board) {
    constexpr Bits outer_ranks = 0xff000000000000ffULL;
    if (board.pieces[PAWN] & outer_ranks) return false;
    for (const bool colour : {WHITE, BLACK}) {
        const auto count = [&](int type) {
            return __builtin_popcountll(board.occupied[colour] & board.pieces[static_cast<std::size_t>(type)]);
        };
        if (count(KING) != 1) return false;
        const int promoted = std::max(0, count(KNIGHT) - 2) + std::max(0, count(BISHOP) - 2) + std::max(0, count(ROOK) - 2)
            + std::max(0, count(QUEEN) - 1);
        if (count(PAWN) + promoted > 8) return false;
    }
    Board other = board;
    other.turn = !board.turn;
    return !other.in_check();
}

Position Position::from_board(const Board& source) {
    Position p;
    p.board = source;
    p.board.ep = source.key().ep; // only if it can be captured
    for (int type = PAWN; type <= KING; ++type) {
        for (Bits b = source.pieces[type]; b;) {
            const int square = pop_lowest(b);
            p.at[square] = static_cast<std::uint8_t>(code_of((source.occupied[WHITE] & bit(square)) != 0, type));
        }
    }
    p.checkers = p.attackers(p.king_square(p.turn()), p.all()) & p.enemy();
    p.rebuild_keys();
    p.prepare();
    return p;
}

Bits Position::attackers(int square, Bits occupied) const {
    const auto& p = board.pieces;
    return (attacks::knight(square) & p[KNIGHT]) | (attacks::king(square) & p[KING])
        | (attacks::pawn(WHITE, square) & p[PAWN] & board.occupied[BLACK])
        | (attacks::pawn(BLACK, square) & p[PAWN] & board.occupied[WHITE])
        | (attacks::rook(square, occupied) & (p[ROOK] | p[QUEEN]))
        | (attacks::bishop(square, occupied) & (p[BISHOP] | p[QUEEN]));
}

void Position::prepare() {
    const bool us = turn();
    const Bits occupied = all(), ours = own(), theirs = enemy();
    const auto& p = board.pieces;
    const Bits straight = p[ROOK] | p[QUEEN], diagonal = p[BISHOP] | p[QUEEN];
    const int king = king_square(us), target = king_square(!us);

    pinned = 0;
    for (Bits b = theirs & ((attacks::rook(king, theirs) & straight) | (attacks::bishop(king, theirs) & diagonal)); b;) {
        const Bits blockers = attacks::between(king, pop_lowest(b)) & occupied;
        if (blockers && !several(blockers)) pinned |= blockers;
    }
    discoverers = 0;
    for (Bits b = ours & ((attacks::rook(target, theirs) & straight) | (attacks::bishop(target, theirs) & diagonal)); b;) {
        const Bits blockers = attacks::between(target, pop_lowest(b)) & occupied;
        if (blockers && !several(blockers)) discoverers |= blockers;
    }
    check_squares[PAWN] = attacks::pawn(!us, target);
    check_squares[KNIGHT] = attacks::knight(target);
    check_squares[BISHOP] = attacks::bishop(target, occupied);
    check_squares[ROOK] = attacks::rook(target, occupied);
    check_squares[QUEEN] = check_squares[BISHOP] | check_squares[ROOK];

    const Bits pawns = theirs & p[PAWN];
    by_pawn = us ? ((pawns & ~file_a) >> 9) | ((pawns & ~file_h) >> 7) : ((pawns & ~file_a) << 7) | ((pawns & ~file_h) << 9);
    const Bits seen_through = occupied ^ bit(king);
    by_minor = by_pawn;
    for (Bits b = theirs & p[KNIGHT]; b;) by_minor |= attacks::knight(pop_lowest(b));
    for (Bits b = theirs & p[BISHOP]; b;) by_minor |= attacks::bishop(pop_lowest(b), seen_through);
    by_rook = by_minor;
    for (Bits b = theirs & p[ROOK]; b;) by_rook |= attacks::rook(pop_lowest(b), seen_through);
    attacked = by_rook | attacks::king(target);
    for (Bits b = theirs & p[QUEEN]; b;) {
        const int s = pop_lowest(b);
        attacked |= attacks::rook(s, seen_through) | attacks::bishop(s, seen_through);
    }
}

namespace {
// The squares the king crosses and lands on, and the squares that must be empty, by the rook's square.
struct Castling {
    Bits safe, empty;
    int king_from, king_to, rook_to;
};
Castling castling_of(int rook) {
    const int base = rook & 56;
    if (rook & 7) return {bit(base + 5) | bit(base + 6), bit(base + 5) | bit(base + 6), base + 4, base + 6, base + 5};
    return {bit(base + 2) | bit(base + 3), bit(base + 1) | bit(base + 2) | bit(base + 3), base + 4, base + 2, base + 3};
}
} // namespace

template <bool Noisy>
void Position::generate(MoveList& list) const {
    const bool us = turn();
    const Bits occupied = all(), ours = own(), theirs = enemy();
    const auto& p = board.pieces;
    const int king = king_square(us);
    const Bits wanted = Noisy ? theirs : ~occupied;

    for (Bits b = attacks::king(king) & wanted & ~attacked; b;) list.add(make_code(king, pop_lowest(b)));
    if (several(checkers)) return;
    // In check: capture the piece that gives it, or step in between.
    const Bits mask = checkers ? checkers | attacks::between(king, lowest(checkers)) : ~Bits{0};
    const Bits targets = wanted & mask;

    for (Bits b = ours & p[KNIGHT] & ~pinned; b;) {
        const int from = pop_lowest(b);
        for (Bits t = attacks::knight(from) & targets; t;) list.add(make_code(from, pop_lowest(t)));
    }
    for (Bits b = ours & (p[BISHOP] | p[QUEEN]); b;) {
        const int from = pop_lowest(b);
        Bits t = attacks::bishop(from, occupied) & targets;
        if (pinned & bit(from)) t &= attacks::line(king, from);
        while (t) list.add(make_code(from, pop_lowest(t)));
    }
    for (Bits b = ours & (p[ROOK] | p[QUEEN]); b;) {
        const int from = pop_lowest(b);
        Bits t = attacks::rook(from, occupied) & targets;
        if (pinned & bit(from)) t &= attacks::line(king, from);
        while (t) list.add(make_code(from, pop_lowest(t)));
    }

    const int up = us ? 8 : -8;
    const Bits last = us ? rank_bits(7) : rank_bits(0);
    const Bits pawns = ours & p[PAWN];
    const auto pin_allows = [&](int from, int to) {
        return !(pinned & bit(from)) || (attacks::line(king, from) & bit(to));
    };
    // Pushes.
    const Bits single = (us ? pawns << 8 : pawns >> 8) & ~occupied;
    if constexpr (Noisy) {
        for (Bits b = single & last & mask; b;) {
            const int to = pop_lowest(b);
            if (pin_allows(to - up, to)) list.add(make_code(to - up, to, QUEEN));
        }
    } else {
        for (Bits b = single & last & mask; b;) {
            const int to = pop_lowest(b);
            if (!pin_allows(to - up, to)) continue;
            for (const int piece : {KNIGHT, ROOK, BISHOP}) list.add(make_code(to - up, to, piece));
        }
        for (Bits b = single & ~last & mask; b;) {
            const int to = pop_lowest(b);
            if (pin_allows(to - up, to)) list.add(make_code(to - up, to));
        }
        const Bits third = single & (us ? rank_bits(2) : rank_bits(5));
        for (Bits b = (us ? third << 8 : third >> 8) & ~occupied & mask; b;) {
            const int to = pop_lowest(b);
            if (pin_allows(to - 2 * up, to)) list.add(make_code(to - 2 * up, to));
        }
    }
    // Captures: toward the a-file, then toward the h-file.
    const Bits prey = theirs & mask;
    for (const int side : {-1, 1}) {
        const Bits movers = pawns & ~(side < 0 ? file_a : file_h);
        const int step = up + side;
        Bits t = (step > 0 ? movers << step : movers >> -step) & prey;
        if constexpr (!Noisy) t &= last;
        while (t) {
            const int to = pop_lowest(t), from = to - step;
            if (!pin_allows(from, to)) continue;
            if constexpr (Noisy) {
                list.add(make_code(from, to, last & bit(to) ? QUEEN : 0));
            } else {
                for (const int piece : {KNIGHT, ROOK, BISHOP}) list.add(make_code(from, to, piece));
            }
        }
    }
    if constexpr (Noisy) {
        if (board.ep >= 0) {
            for (Bits b = attacks::pawn(!us, board.ep) & pawns; b;) {
                const Code m = make_code(pop_lowest(b), board.ep);
                if (legal(m)) list.add(m);
            }
        }
    } else if (!checkers) {
        for (Bits b = board.rights & (us ? rank_bits(0) : rank_bits(7)); b;) {
            const Castling c = castling_of(pop_lowest(b));
            if (!(c.empty & occupied) && !(c.safe & attacked)) list.add(make_code(c.king_from, c.king_to));
        }
    }
}

void Position::noisy_moves(MoveList& list) const { generate<true>(list); }
void Position::quiet_moves(MoveList& list) const { generate<false>(list); }

bool Position::legal(Code m) const {
    const int from = from_of(m), to = to_of(m), promotion = promotion_of(m);
    const bool us = turn();
    const int code = at[from];
    if (m == no_code || code == 0 || (code > 6) != us || (own() & bit(to))) return false;
    const int type = type_of(code);
    const Bits occupied = all();
    const Bits last = us ? rank_bits(7) : rank_bits(0);
    if (type == PAWN) {
        if (((last & bit(to)) != 0) != (promotion >= KNIGHT && promotion <= QUEEN) || promotion == PAWN || promotion > QUEEN) return false;
        const int up = us ? 8 : -8;
        if (attacks::pawn(us, from) & bit(to)) {
            if (to == board.ep) {
                // Both pawns leave their rank at once, so look at the king again. The checking pawn may be the captured one.
                const Bits victim = bit(to - up);
                const Bits after = (occupied ^ bit(from) ^ victim) | bit(to);
                return !(attackers(king_square(us), after) & enemy() & ~victim);
            }
            if (!(enemy() & bit(to))) return false;
        } else if (to == from + up) {
            if (occupied & bit(to)) return false;
        } else if (to == from + 2 * up && (bit(from) & (us ? rank_bits(1) : rank_bits(6)))) {
            if (occupied & (bit(to) | bit(from + up))) return false;
        } else {
            return false;
        }
    } else {
        if (promotion) return false;
        if (type == KING) {
            if (attacks::king(from) & bit(to)) return !(attacked & bit(to));
            const int base = us ? 0 : 56;
            if (checkers || from != base + 4 || (to != base + 6 && to != base + 2)) return false;
            const int rook = to == base + 6 ? base + 7 : base;
            if (!(board.rights & bit(rook))) return false;
            const Castling c = castling_of(rook);
            return !(c.empty & occupied) && !(c.safe & attacked);
        }
        if (!(attacks::piece(type, from, occupied) & bit(to))) return false;
    }
    if (checkers) {
        const int king = king_square(us);
        if (several(checkers) || !((checkers | attacks::between(king, lowest(checkers))) & bit(to))) return false;
    }
    return !(pinned & bit(from)) || (attacks::line(king_square(us), from) & bit(to));
}

bool Position::gives_check(Code m) const {
    const int from = from_of(m), to = to_of(m), promotion = promotion_of(m);
    const int type = type_of(at[from]);
    const int target = king_square(!turn());
    if (promotion) {
        const Bits occupied = all() ^ bit(from);
        if (attacks::piece(promotion, to, occupied) & bit(target)) return true;
    } else if (check_squares[type] & bit(to)) { // [KING] is always empty
        return true;
    }
    if ((discoverers & bit(from)) && !(attacks::line(from, target) & bit(to))) return true;
    if (type == PAWN && to == board.ep) {
        const Bits occupied = (all() ^ bit(from) ^ bit(to + (turn() ? -8 : 8))) | bit(to);
        return ((attacks::rook(target, occupied) & (board.pieces[ROOK] | board.pieces[QUEEN]))
                | (attacks::bishop(target, occupied) & (board.pieces[BISHOP] | board.pieces[QUEEN]))) & own();
    }
    if (type == KING && (to - from == 2 || from - to == 2)) {
        const Castling c = castling_of(to > from ? from + 3 : from - 4);
        const Bits occupied = (all() ^ bit(from) ^ bit(to > from ? from + 3 : from - 4)) | bit(to) | bit(c.rook_to);
        return (attacks::rook(c.rook_to, occupied) & bit(target)) != 0;
    }
    return false;
}

bool Position::exchange_at_least(Code m, int threshold) const {
    const int from = from_of(m), to = to_of(m), promotion = promotion_of(m);
    const int mover = type_of(at[from]);
    int balance = exchange_value[captured(m)] - threshold;
    int risk = exchange_value[mover];
    if (promotion) {
        balance += exchange_value[promotion] - exchange_value[PAWN];
        risk = exchange_value[promotion];
    }
    if (balance < 0) return false;
    balance -= risk;
    if (balance >= 0) return true;

    const auto& p = board.pieces;
    const Bits straight = p[ROOK] | p[QUEEN], diagonal = p[BISHOP] | p[QUEEN];
    Bits occupied = all() ^ bit(from);
    if (mover == PAWN && to == board.ep) occupied ^= bit(to + (turn() ? -8 : 8));
    occupied |= bit(to);
    Bits reaching = attackers(to, occupied);
    bool side = !turn(); // the side to recapture
    for (;;) {
        reaching &= occupied;
        const Bits mine = reaching & board.occupied[side];
        if (!mine) break;
        int type = PAWN;
        while (!(mine & p[type])) ++type;
        side = !side;
        // `balance` is from the side that has just moved; stop as soon as the exchange is decided.
        balance = -balance - 1 - exchange_value[type];
        if (balance >= 0) {
            // A king may not take on a square that is still attacked.
            if (type == KING && (reaching & board.occupied[side])) side = !side;
            break;
        }
        occupied ^= bit(lowest(mine & p[type]));
        if (type == PAWN || type == BISHOP || type == QUEEN) reaching |= attacks::bishop(to, occupied) & diagonal;
        if (type == ROOK || type == QUEEN) reaching |= attacks::rook(to, occupied) & straight;
    }
    return side != turn();
}

std::uint64_t Position::key_after(Code m) const {
    const int from = from_of(m), to = to_of(m);
    const int code = at[from];
    const int placed = promotion_of(m) ? code_of(turn(), promotion_of(m)) : code;
    std::uint64_t value = keys.all ^ zobrist.side ^ zobrist.piece[code][from] ^ zobrist.piece[placed][to];
    if (at[to]) value ^= zobrist.piece[at[to]][to];
    if (board.ep >= 0) value ^= zobrist.ep[board.ep];
    return value;
}

void Position::make(Code m, bool check, Position& next, PieceChanges& changes) const {
    static_cast<PositionCore&>(next) = *this;
    const int from = from_of(m), to = to_of(m), promotion = promotion_of(m);
    const bool us = turn();
    const int code = at[from], type = type_of(code);
    Board& b = next.board;
    changes.count = 0;

    const auto take = [&](int piece, int square) {
        const int t = type_of(piece);
        const bool colour = piece > 6;
        b.pieces[t] ^= bit(square);
        b.occupied[colour] ^= bit(square);
        next.at[square] = 0;
        toggle(next.keys, piece, square);
        changes.add({t, square, colour, false});
    };
    const auto place = [&](int piece, int square) {
        const int t = type_of(piece);
        const bool colour = piece > 6;
        b.pieces[t] ^= bit(square);
        b.occupied[colour] ^= bit(square);
        next.at[square] = static_cast<std::uint8_t>(piece);
        toggle(next.keys, piece, square);
        changes.add({t, square, colour, true});
    };

    ++b.halfmove;
    ++next.since_pass;
    if (at[to]) {
        take(at[to], to);
        b.halfmove = 0;
    } else if (type == PAWN && to == board.ep) {
        const int victim = to + (us ? -8 : 8);
        take(at[victim], victim);
    }
    take(code, from);
    place(promotion ? code_of(us, promotion) : code, to);
    if (b.ep >= 0) {
        next.keys.all ^= zobrist.ep[b.ep];
        b.ep = -1;
    }
    if (type == KING && (to - from == 2 || from - to == 2)) {
        const int rook = to > from ? from + 3 : from - 4;
        const int rook_code = at[rook];
        take(rook_code, rook);
        place(rook_code, castling_of(rook).rook_to);
    }
    if (b.rights) {
        Bits lost = b.rights & (bit(from) | bit(to));
        if (type == KING) lost |= b.rights & (us ? rank_bits(0) : rank_bits(7));
        if (lost) {
            b.rights ^= lost;
            next.keys.all ^= zobrist.rights(lost);
        }
    }
    b.turn = !us;
    next.keys.all ^= zobrist.side;
    next.checkers = check ? next.attackers(next.king_square(!us), next.all()) & b.occupied[us] : 0;
    if (type == PAWN) {
        b.halfmove = 0;
        if (to - from == 16 || from - to == 16) {
            const int square = (from + to) / 2;
            const int king = next.king_square(!us);
            for (Bits c = attacks::pawn(us, square) & next.of(!us, PAWN); c;) {
                const Bits occupied = (next.all() ^ bit(pop_lowest(c)) ^ bit(to)) | bit(square);
                if (!(next.attackers(king, occupied) & b.occupied[us] & ~bit(to))) {
                    b.ep = square;
                    next.keys.all ^= zobrist.ep[square];
                    break;
                }
            }
        }
    }
}

void Position::make_null(Position& next) const {
    static_cast<PositionCore&>(next) = *this;
    Board& b = next.board;
    b.turn = !b.turn;
    ++b.halfmove;
    next.since_pass = 0;
    next.keys.all ^= zobrist.side;
    if (b.ep >= 0) {
        next.keys.all ^= zobrist.ep[b.ep];
        b.ep = -1;
    }
    next.checkers = 0;
}

} // namespace core::fast
