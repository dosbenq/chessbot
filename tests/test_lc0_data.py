"""Leela Chess Zero data: the record reader (chessbot/nn/lc0_format.py) and the converter
(scripts/build_lc0_data.py).

Everything runs on ``tests/lc0_fixture/fixture.tar``: a few real games cut from an official file
(see ``tests/lc0_fixture/LICENSE.txt``).  No download, no data directory.  Set ``LC0_SAMPLE_TAR`` to the
path of a full official file to also run the move-chain proof on a sample of its games.
"""

import gzip
import io
import json
import math
import os
import subprocess
import sys
import tarfile
from pathlib import Path

import chess
import numpy as np
import pytest

from chessbot.nn import features as F
from chessbot.nn import lc0_format as L

ROOT = Path(__file__).resolve().parents[1]
FIXTURE = ROOT / "tests" / "lc0_fixture" / "fixture.tar"
SCRIPT = ROOT / "scripts" / "build_lc0_data.py"
sys.path.insert(0, str(SCRIPT.parent))  # worker processes (spawn) must be able to import the script by name
import build_lc0_data as B  # noqa: E402


@pytest.fixture(scope="module")
def games():
    with open(FIXTURE, "rb") as f:
        return [(name, L.parse_records(data)) for name, data in L.iter_games(f)]


def all_records(games):
    return np.concatenate([recs for _, recs in games])


def make_tar(path: Path, members: list[tuple[str, bytes]]) -> None:
    with tarfile.open(path, "w", format=tarfile.USTAR_FORMAT) as tf:
        for name, data in members:
            info = tarfile.TarInfo(name)
            info.size, info.mtime = len(data), 0
            tf.addfile(info, io.BytesIO(data))


def fixture_members() -> list[tuple[str, bytes]]:
    with open(FIXTURE, "rb") as f:
        return [(name, reader.read()) for name, _, reader in L.iter_tar_members(f)]


# --------------------------------------------------------------------------- the record layout


def test_record_layout_matches_the_published_sizes():
    assert L.RECORD_DTYPE.itemsize == L.RECORD_SIZE == 8356
    fields = L.RECORD_DTYPE.fields
    assert fields["probabilities"][1] == 8
    assert fields["planes"][1] == 8 + 1858 * 4
    assert fields["castling_us_ooo"][1] == 8 + 1858 * 4 + 104 * 8
    assert fields["root_q"][1] == 8 + 1858 * 4 + 104 * 8 + 8
    assert fields["visits"][1] == 8356 - 16
    assert fields["q_st"][1] == 8356 - 4


def test_every_fixture_record_is_version_6_format_1_and_structurally_valid(games):
    recs = all_records(games)
    assert len(recs) > 100
    assert set(recs["version"]) == {6} and set(recs["input_format"]) == {1}
    assert L.validate_records(recs).all()


def test_fixture_licence_notice_is_beside_it():
    text = (FIXTURE.parent / "LICENSE.txt").read_text()
    assert "Open Database License" in text and "Database Contents License" in text


# --------------------------------------------------------------------------- square order, flip, castling, en passant


def test_plane_bit_order_is_pinned_to_documented_constants(games):
    """Written out by hand, not computed with the decoder: the start position's planes."""
    start = games[0][1][0]["planes"]
    expected = [
        0xFF00, 0x42, 0x24, 0x81, 0x10, 0x08,  # ours: pawns (rank 2), knights b1 g1, bishops c1 f1, rooks a1 h1, queen d1, king e1
        0xFF << 48, 0x42 << 56, 0x24 << 56, 0x81 << 56, 0x10 << 56, 0x08 << 56,  # theirs
    ]
    assert [int(v) for v in start[:12]] == expected
    # The queen on d1 is bit 4 and the king on e1 bit 3: files run backwards inside a rank.
    board = L.decode_board(games[0][1][0])
    assert board.piece_at(chess.D1) == chess.Piece(chess.QUEEN, chess.WHITE)
    assert board.piece_at(chess.E1) == chess.Piece(chess.KING, chess.WHITE)
    assert board.piece_at(chess.D8) == chess.Piece(chess.QUEEN, chess.BLACK)


def test_black_to_move_planes_are_flipped_vertically_not_horizontally(games):
    standard = [recs for _, recs in games if L.starts_from_standard_position(recs[0])][0]
    black = [r for r in standard[:6] if r["side_to_move"] == 1][0]
    board = L.decode_board(black)
    assert board.turn == chess.BLACK
    # In the stored frame Black's own pawns and king sit where White's do at the start...
    assert int(black["planes"][5]) == 0x08 and int(black["planes"][11]) == 0x08 << 56
    # ...and the decoder puts them on Black's real squares.
    assert board.piece_at(chess.E8) == chess.Piece(chess.KING, chess.BLACK)
    assert board.piece_at(chess.E1) == chess.Piece(chess.KING, chess.WHITE)
    assert board.piece_at(chess.D8) == chess.Piece(chess.QUEEN, chess.BLACK)


def test_features_from_planes_equal_features_of_the_decoded_board(games):
    for _, recs in games:
        chess960 = not L.starts_from_standard_position(recs[0])
        x = L.encode_features(recs["planes"])
        for i in range(len(recs)):
            board = L.decode_board(recs[i], chess960=chess960)
            assert np.array_equal(x[i], F.encode(board)), i
            ours, theirs = F.features_reference(board)
            assert x[i, 0, : len(ours)].tolist() == ours and x[i, 1, : len(theirs)].tolist() == theirs


def test_in_check_and_best_move_capture_agree_with_python_chess(games):
    for _, recs in games:
        chess960 = not L.starts_from_standard_position(recs[0])
        cap = L.best_move_is_capture_or_promotion(recs)
        for i in range(len(recs)):
            board = L.decode_board(recs[i], chess960=chess960)
            assert L.in_check(recs[i]["planes"]) == board.is_check()
            move = L.move_from_index(int(recs[i]["best_idx"]), board)
            assert move in board.legal_moves
            assert cap[i] == (board.is_capture(move) or move.promotion is not None), (i, move)


# --------------------------------------------------------------------------- the proof


def test_move_chain_proof_on_every_fixture_game(games):
    total = L.GameCheck()
    for _, recs in games:
        check = L.verify_game(recs)
        assert check.failures == []
        total.add(check)
    assert total.chain_links > 100
    assert total.chain_ok == total.chain_links  # every position is one legal move from the last
    assert total.chain_ambiguous == total.chain_unreachable == 0
    assert total.played_move_mismatch == total.played_move_illegal == 0
    assert total.castling_mismatch == total.rule50_mismatch == total.side_to_move_failed == 0
    assert total.policy_set_mismatch == 0  # probabilities >= 0 are exactly the legal moves
    assert total.history_mismatch == 0 and total.history_checked > 0
    assert total.history_other_before_start == 0 and total.history_empty_before_start > 0
    assert total.repetition_plane_mismatch == 0
    assert total.value_flip_failed == 0 and total.value_flip_checked == total.chain_links
    assert total.final_result_failed == 0
    assert total.starts_at_standard_position + total.chess960_game == len(games)


def test_fixture_covers_the_awkward_cases(games):
    """The fixture must exercise en passant, castling, a promotion, a Chess960 game and a decided ending."""
    total = L.GameCheck()
    for _, recs in games:
        total.add(L.verify_game(recs))
    assert total.chess960_game >= 1
    assert total.en_passant_legal >= 1
    assert total.final_result_checked >= 1
    castles = promos = 0
    for _, recs in games:
        boards = [L.decode_board(recs[i], chess960=not L.starts_from_standard_position(recs[0])) for i in range(len(recs))]
        for i in range(len(recs) - 1):
            move = L.move_from_index(int(recs[i]["played_idx"]), boards[i])
            castles += boards[i].is_castling(move)
            promos += move.promotion is not None
    assert castles >= 1 and promos >= 1


def test_value_fields_are_from_the_side_to_move(games):
    for _, recs in games:
        q = recs["result_q"]
        assert np.all(q[1:] == -q[:-1])
        # Search values agree in sign with the final result far more often than not (a sanity check, not a proof).
    wins = np.concatenate([r["root_q"] * r["result_q"] for _, r in games])
    assert wins.mean() > 0.1


def test_en_passant_is_derived_from_the_history_planes(games):
    rec = None
    for _, recs in games:
        for i in range(len(recs)):
            board = L.decode_board(recs[i], chess960=not L.starts_from_standard_position(recs[0]))
            if board.ep_square is not None and board.has_legal_en_passant():
                rec, found = recs[i], board
                break
        if rec is not None:
            break
    assert rec is not None
    assert found.ep_square in {m.to_square for m in found.legal_moves if found.is_en_passant(m)}
    # The very first record of a game has no history: no en-passant square.
    assert L.derive_en_passant(games[0][1][0]["planes"], False) is None


# --------------------------------------------------------------------------- the 1858 moves


def test_policy_table_shape_and_castling_and_promotions():
    assert len(L.POLICY_MOVES) == 1858
    assert L.POLICY_MOVES[0] == (chess.A1, chess.B1, None)  # square order, then target order
    assert sum(p is not None for _, _, p in L.POLICY_MOVES) == 66
    assert len(set(L.POLICY_MOVES)) == 1858
    board = chess.Board("r3k2r/pPpp1ppp/8/8/8/8/PP1PPPPP/R3K2R w KQkq - 0 1")
    for move in board.legal_moves:
        idx = L.move_to_index(move, board)
        assert L.move_from_index(idx, board) == move, move
    # Castling is the king capturing its own rook; the knight promotion is the plain entry.
    assert L.POLICY_MOVES[L.move_to_index(chess.Move.from_uci("e1g1"), board)][:2] == (chess.E1, chess.H1)
    assert L.POLICY_MOVES[L.move_to_index(chess.Move.from_uci("b7b8n"), board)] == (chess.B7, chess.B8, None)
    assert L.POLICY_MOVES[L.move_to_index(chess.Move.from_uci("b7b8q"), board)][2] == chess.QUEEN
    # For Black the frame is flipped.
    black = chess.Board("r3k2r/pppp1ppp/8/8/8/8/PPPPPPpP/R3K2R b KQkq - 0 1")
    for move in black.legal_moves:
        assert L.move_from_index(L.move_to_index(move, black), black) == move, move
    assert L.POLICY_MOVES[L.move_to_index(chess.Move.from_uci("e8c8"), black)][:2] == (chess.E1, chess.A1)
    assert L.move_from_index(1858, board) is None


# --------------------------------------------------------------------------- value conversion


def sigmoid(cp):
    return 1.0 / (1.0 + np.exp(-np.asarray(cp, dtype=float) / 400.0))


def test_q_to_cp_is_the_logit_of_the_expected_score():
    assert int(L.q_to_cp(0.0)) == 0
    assert int(L.q_to_cp(0.5)) == round(400 * math.log(3))  # score 0.75
    assert L.q_to_cp(np.array([0.3])).dtype == np.int16
    q = np.linspace(-0.98, 0.98, 2001)
    cp = L.q_to_cp(q)
    assert np.all(np.abs(sigmoid(cp) - (q + 1) / 2) <= 0.5 / 1600 + 1e-9)  # within half a centipawn
    assert np.array_equal(L.q_to_cp(-q), -cp)  # odd
    assert np.all(np.diff(cp.astype(int)) >= 0)  # monotone


def test_q_to_cp_clips_to_the_target_contract():
    assert L.q_to_cp(np.array([1.0, -1.0, 0.999, -0.999])).tolist() == [2000, -2000, 2000, -2000]
    edge = 2 * float(sigmoid(2000)) - 1  # the q whose score is the clip
    assert int(L.q_to_cp(edge - 1e-3)) < 2000 <= int(L.q_to_cp(edge + 1e-3)) + 1
    assert int(L.q_to_cp(np.float32(1.0))) == F.TARGET_CLIP


# --------------------------------------------------------------------------- reading files safely


def test_gunzip_refuses_bombs_truncation_and_trailing_data():
    good = gzip.compress(b"x" * 1000)
    assert L.gunzip_game(good) == b"x" * 1000
    with pytest.raises(L.Lc0FormatError):
        L.gunzip_game(good, limit=999)
    with pytest.raises(L.Lc0FormatError):
        L.gunzip_game(good[:-8])
    with pytest.raises(L.Lc0FormatError):
        L.gunzip_game(good + b"junk")
    with pytest.raises(L.Lc0FormatError):
        L.gunzip_game(b"not gzip at all")


def test_records_must_be_whole():
    with pytest.raises(L.Lc0FormatError):
        L.parse_records(b"\0" * (L.RECORD_SIZE + 1))
    with pytest.raises(L.Lc0FormatError):
        L.parse_records(b"")


def test_tar_members_are_read_in_memory_and_size_limited(tmp_path):
    path = tmp_path / "t.tar"
    make_tar(path, [("a.gz", b"1234"), ("b.gz", b"x" * 100)])
    with open(path, "rb") as f:
        assert [(n, r.read()) for n, _, r in L.iter_tar_members(f)] == [("a.gz", b"1234"), ("b.gz", b"x" * 100)]
    with open(path, "rb") as f, pytest.raises(L.Lc0FormatError):
        list(L.iter_tar_members(f, max_member=50))
    assert [p.name for p in tmp_path.iterdir()] == ["t.tar"]  # nothing extracted


def test_invalid_records_are_flagged(games):
    recs = all_records(games).copy()
    n = len(recs)
    recs["version"][0] = 5
    recs["side_to_move"][1] = 2
    recs["planes"][2, 5] = 0  # no king
    recs["planes"][3, 0] |= recs["planes"][3, 1]  # overlapping pieces
    recs["root_q"][4] = np.nan
    recs["best_idx"][5] = 5000
    recs["result_q"][6] = 0.5
    ok = L.validate_records(recs)
    assert not ok[:7].any() and ok[7:].all() and n > 7


# --------------------------------------------------------------------------- the converter


def convert(tmp_path, name="out", workers=1, **overrides):
    cfg = {**B.DEFAULTS, "every": 1, "dedup_plies": 0, "keep_chess960": False, "games_per_shard": 2, **overrides}
    out = tmp_path / name
    timing = B.convert_tar(FIXTURE, out, cfg, workers=workers)
    return out, cfg, timing


def load_all(out):
    parts = {}
    for path in sorted(out.glob("s*-*.npz")):
        with np.load(path) as z:
            for name in B.ARRAY_NAMES:
                parts.setdefault(name, []).append(z[name])
    return {k: np.concatenate(v) for k, v in parts.items()}


def totals(out):
    t = {name: 0 for name in B.COUNT_NAMES}
    for path in sorted(out.glob("s*-*.npz")):
        _, counts = B.read_shard_meta(path)
        for k, v in counts.items():
            t[k] += v
    return t


def test_counts_reconcile_exactly_and_every_drop_is_reported(tmp_path, games):
    out, _, _ = convert(tmp_path, every=3, dedup_plies=8)
    t = totals(out)
    assert t["records_read"] == sum(len(r) for _, r in games)
    assert t["records_read"] == t["kept"] + sum(t[f] for f in B.FILTERS)
    assert t["games_read"] == len(games) and t["games_malformed"] == 0
    assert t["subsample"] > 0 and t["in_check"] + t["capture_or_promotion"] > 0 and t["chess960"] > 0
    assert len(load_all(out)["y"]) == t["kept"]


def test_rows_are_exactly_the_contract(tmp_path, games):
    out, _, _ = convert(tmp_path, every=1, keep_in_check=True, keep_captures=True, keep_chess960=True)
    data = load_all(out)
    recs = all_records(games)
    assert len(data["y"]) == len(recs)  # nothing dropped when every filter is off
    assert data["x"].dtype == np.uint16 and data["x"].shape == (len(recs), 2, 32)
    assert data["y"].dtype == np.int16 and np.abs(data["y"]).max() <= F.TARGET_CLIP
    assert np.array_equal(data["y"], L.q_to_cp(recs["root_q"]))
    assert np.array_equal(data["root_q"], recs["root_q"]) and np.array_equal(data["best_q"], recs["best_q"])
    assert np.array_equal(data["root_d"], recs["root_d"])
    assert np.array_equal(data["result"], recs["result_q"].astype(np.int8))
    assert np.array_equal(data["white_to_move"], (recs["side_to_move"] == 0).astype(np.uint8))
    assert np.array_equal(data["visits"], recs["visits"])
    plies = np.concatenate([np.arange(len(r)) for _, r in games])
    assert np.array_equal(data["ply"], plies)
    assert set(data["src"].tolist()) == {0}
    # And the features are those of the decoded boards.
    i = 0
    for _, r in games:
        for j in range(len(r)):
            board = L.decode_board(r[j], chess960=not L.starts_from_standard_position(r[0]))
            assert np.array_equal(data["x"][i], F.encode(board))
            i += 1


def test_filters_do_what_they_say(tmp_path, games):
    out, _, _ = convert(tmp_path, name="default", every=1)
    data = load_all(out)
    recs = all_records(games)
    standard = np.concatenate([np.full(len(r), L.starts_from_standard_position(r[0])) for _, r in games])
    check = np.array([L.in_check(p) for p in recs["planes"]])
    cap = L.best_move_is_capture_or_promotion(recs)
    expected = standard & ~check & ~cap
    assert len(data["y"]) == int(expected.sum())
    assert np.array_equal(data["root_q"], recs["root_q"][expected])
    out2, _, _ = convert(tmp_path, name="every4", every=4)
    d4 = load_all(out2)
    assert 0 < len(d4["y"]) < len(data["y"])
    assert set(d4["game"].tolist()) <= set(data["game"].tolist())
    # Exactly one position in four of each game (before the other filters) is kept.
    t = totals(out2)
    assert abs(t["subsample"] - 0.75 * (t["records_read"] - t["chess960"])) <= 3 * len(games)


def test_opening_duplicates_are_dropped_once_per_shard(tmp_path):
    members = fixture_members()
    path = tmp_path / "twice.tar"
    # The same game twice (the second under another name): every position of its opening repeats.
    standard = [m for m in members if L.starts_from_standard_position(L.parse_records(L.gunzip_game(m[1]))[0])][0]
    make_tar(path, [("one.gz", standard[1]), ("two.gz", standard[1])])
    cfg = {**B.DEFAULTS, "every": 1, "dedup_plies": 6, "games_per_shard": 2, "keep_in_check": True, "keep_captures": True}
    B.convert_tar(path, tmp_path / "o", cfg)
    t = totals(tmp_path / "o")
    assert t["opening_duplicate"] == 6
    assert t["records_read"] == t["kept"] + sum(t[f] for f in B.FILTERS)
    # With dedup per shard, putting the games in different shards keeps both copies.
    B.convert_tar(path, tmp_path / "o2", {**cfg, "games_per_shard": 1})
    assert totals(tmp_path / "o2")["opening_duplicate"] == 0


def test_split_is_per_game(tmp_path):
    out, _, _ = convert(tmp_path, every=1)
    data = load_all(out)
    for game in set(data["game"].tolist()):
        assert len(set(data["split"][data["game"] == game].tolist())) == 1


def test_malformed_games_are_counted_not_dropped_silently(tmp_path):
    members = fixture_members()
    path = tmp_path / "bad.tar"
    bad_size = gzip.compress(b"\0" * (L.RECORD_SIZE + 5))
    make_tar(path, members + [("garbage.gz", b"hello"), ("short.gz", bad_size)])
    cfg = {**B.DEFAULTS, "every": 1, "dedup_plies": 0, "games_per_shard": 100}
    B.convert_tar(path, tmp_path / "o", cfg)
    t = totals(tmp_path / "o")
    assert t["games_malformed"] == 2 and t["games_read"] == len(members)
    assert t["records_read"] == t["kept"] + sum(t[f] for f in B.FILTERS)


def test_deterministic_across_runs_and_worker_counts(tmp_path):
    a, _, _ = convert(tmp_path, name="a", every=2, dedup_plies=10)
    b, _, _ = convert(tmp_path, name="b", every=2, dedup_plies=10, workers=2)
    names = sorted(p.name for p in a.glob("s*.npz"))
    assert names and names == sorted(p.name for p in b.glob("s*.npz"))
    for name in names:
        assert (a / name).read_bytes() == (b / name).read_bytes()


def test_resume_continues_without_duplicating_rows(tmp_path):
    full, cfg, _ = convert(tmp_path, name="full", every=1)
    shards = sorted(full.glob("s*.npz"))
    assert len(shards) >= 2
    resumed = tmp_path / "resumed"
    resumed.mkdir()
    # A run interrupted after the first shard: only that shard (and no temporary file) is on disk.
    (resumed / shards[0].name).write_bytes(shards[0].read_bytes())
    (resumed / "sources.json").write_bytes((full / "sources.json").read_bytes())
    (resumed / (shards[1].name + ".tmp")).write_bytes(b"half written")
    mtime = (resumed / shards[0].name).stat().st_mtime_ns
    timing = B.convert_tar(FIXTURE, resumed, cfg)
    assert timing["shards_skipped"] == 1 and timing["shards_written"] == len(shards) - 1
    assert (resumed / shards[0].name).stat().st_mtime_ns == mtime  # not rewritten
    for p in shards:
        assert (resumed / p.name).read_bytes() == p.read_bytes()
    assert totals(resumed) == totals(full)
    # A rerun with nothing left to do writes nothing.
    assert B.convert_tar(FIXTURE, resumed, cfg)["shards_written"] == 0


def test_resume_refuses_different_flags(tmp_path):
    out, cfg, _ = convert(tmp_path, every=1)
    with pytest.raises(SystemExit):
        B.convert_tar(FIXTURE, out, {**cfg, "every": 2})


def test_shards_are_standard_npz_with_fixed_timestamps(tmp_path):
    out, _, _ = convert(tmp_path)
    path = sorted(out.glob("s*.npz"))[0]
    import zipfile

    with zipfile.ZipFile(path) as z:
        assert {i.date_time for i in z.infolist()} == {(1980, 1, 1, 0, 0, 0)}
    with np.load(path, allow_pickle=False) as z:
        assert set(z.files) == set(B.ARRAY_NAMES) | {"config", "counts"}


def test_summary_and_bytes_per_row(tmp_path):
    out, _, _ = convert(tmp_path, every=2)
    report = B.summarize(out)
    assert report["reconciles"] and report["kept"] == totals(out)["kept"]
    assert 100 < report["bytes_per_kept_row"] < 400
    assert sum(report["split_rows"].values()) == report["kept"]


# --------------------------------------------------------------------------- download mode (no network)


def test_download_lists_files_and_refuses_odd_names(tmp_path, monkeypatch, capsys):
    listing = tmp_path / "names.txt"
    listing.write_text("# a comment\ntraining-run1-test80-20240401-0017.tar\n")

    def no_network(*a, **k):
        raise AssertionError("a dry run must not touch the network")

    monkeypatch.setattr(B.urllib.request, "urlopen", no_network)
    rc = B.main(["download", "--list", str(listing), "--base-url", "https://example.invalid/files/", "--scratch", str(tmp_path / "s"), "--out", str(tmp_path / "o"), "--dry-run"])
    assert rc == 0
    text = capsys.readouterr().out
    assert "would fetch https://example.invalid/files/training-run1-test80-20240401-0017.tar" in text
    assert not (tmp_path / "s").exists() and not (tmp_path / "o").exists()
    for bad in ("../evil.tar", "a/b.tar", "x.zip", "-rf.tar"):
        listing.write_text(bad + "\n")
        with pytest.raises(SystemExit):
            B.read_list(listing)
    with pytest.raises(SystemExit):
        B.source_url("ftp://example.invalid/", "a.tar")


def test_download_converts_one_file_at_a_time_and_deletes_it(tmp_path):
    served = tmp_path / "served"
    served.mkdir()
    (served / "one.tar").write_bytes(FIXTURE.read_bytes())
    (served / "two.tar").write_bytes(FIXTURE.read_bytes())
    listing = tmp_path / "names.txt"
    listing.write_text("one.tar\ntwo.tar\n")
    args = ["download", "--list", str(listing), "--base-url", served.as_uri(), "--scratch", str(tmp_path / "scratch"), "--out", str(tmp_path / "out"), "--games-per-shard", "2", "--every", "1"]
    assert B.main(args) == 0
    assert list((tmp_path / "scratch").iterdir()) == []  # every file deleted after conversion
    sources = json.loads((tmp_path / "out" / "sources.json").read_text())["sources"]
    assert [s["name"] for s in sources] == ["one.tar", "two.tar"] and sources[0]["id"] == 0 and sources[1]["id"] == 1
    n = len(list((tmp_path / "out").glob("s*.npz")))
    assert n >= 4
    assert B.main(args) == 0  # nothing left to fetch
    assert len(list((tmp_path / "out").glob("s*.npz"))) == n
    assert set(load_all(tmp_path / "out")["src"].tolist()) == {0, 1}


# --------------------------------------------------------------------------- isolation and hygiene


def test_the_engine_never_imports_the_lc0_reader():
    code = (
        "import sys, chessbot.player, chessbot.nn.infer, chessbot.nn.features, chessbot.engine, chessbot.uci;"
        "bad = [m for m in ('chessbot.nn.lc0_format', 'torch', 'zstandard') if m in sys.modules];"
        "assert not bad, bad"
    )
    result = subprocess.run([sys.executable, "-c", code], cwd=ROOT, capture_output=True, text=True)
    assert result.returncode == 0, result.stderr


def test_licence_notice_for_weights_is_complete():
    text = (ROOT / "chessbot" / "nn" / "weights" / "DATA_LICENCES.md").read_text()
    for needle in ("Open Database License", "Database Contents License", "odbl/1.0", "dbcl/1.0", "storage.lczero.org", "provenance"):
        assert needle in text, needle
    assert "Attribution text" in text


def test_new_files_hold_no_machine_specific_strings():
    files = [
        ROOT / "chessbot" / "nn" / "lc0_format.py",
        SCRIPT,
        Path(__file__),
        ROOT / "chessbot" / "nn" / "weights" / "DATA_LICENCES.md",
        *sorted((ROOT / "results" / "lc0-data").glob("*.json")),
    ]
    needles = ["/Us" + "ers/", "/ho" + "me/", "C:" + "\\\\", "gh" + "p_", "@" + "gmail", "@" + "users.noreply"]
    for path in files:
        text = path.read_text()
        for needle in needles:
            assert needle not in text, (path.name, needle)


@pytest.mark.skipif(not os.environ.get("LC0_SAMPLE_TAR"), reason="set LC0_SAMPLE_TAR to an official file to run the sample proof")
def test_move_chain_proof_on_a_sample_of_an_official_file():
    total = L.GameCheck()
    games_checked = 0
    with open(os.environ["LC0_SAMPLE_TAR"], "rb") as f:
        for index, (_, _, reader) in enumerate(L.iter_tar_members(f)):
            if index % 25:
                continue
            total.add(L.verify_game(L.parse_records(L.gunzip_game(reader.read()))))
            games_checked += 1
            if games_checked >= 200:
                break
    assert total.failures == []
    assert total.chain_ok == total.chain_links
