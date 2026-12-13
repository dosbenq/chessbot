"""The shard reader (chessbot/nn/shard_data.py) on small synthetic shards.  NumPy only, no data directory."""

import json

import numpy as np
import pytest

from chessbot.nn import shard_data as S

PER_SHARD = 37


def write_dir(path, layout, completed):
    """``layout``: {source id: number of shards}.  Row ids run 0.. across the directory and are kept in ``y``.

    Rows of one game (4 consecutive rows) share a split, as in the converter.
    """
    path.mkdir()
    sources = [{"id": i, "name": f"src-{i}.tar"} for i in sorted(layout)]
    (path / S.SOURCES_NAME).write_text(json.dumps({"sources": sources}))
    (path / S.COMPLETED_NAME).write_text(json.dumps([f"src-{i}.tar" for i in completed]))
    rid = 0
    rows = {}
    for src, shards in sorted(layout.items()):
        for sh in range(shards):
            ids = np.arange(rid, rid + PER_SHARD)
            split = ((ids // 4) % 5 > 2).astype(np.uint8) + ((ids // 4) % 5 == 4).astype(np.uint8)  # 0,0,0,1,2
            x = np.zeros((PER_SHARD, 2, 32), np.uint16)
            x[:, 0, 0] = ids % 768
            np.savez(path / f"s{src:04d}-{sh:05d}.npz", x=x, y=ids.astype(np.int16), result=(ids % 3 - 1).astype(np.int8),
                     split=split, src=np.full(PER_SHARD, src, np.uint16))
            for i, s in zip(ids, split):
                rows[int(i)] = (src, int(s))
            rid += PER_SHARD
    return rows


@pytest.fixture()
def data(tmp_path):
    d = tmp_path / "lc0"
    rows = write_dir(d, {0: 3, 1: 2, 2: 4}, completed=[0, 1])  # source 2 is still running
    # a half-written temporary file and a stray file must be ignored
    (d / "s0001-00009.npz.tmp").write_bytes(b"junk")
    (d / "report.json").write_text("{}")
    return d, rows


def collect(reader, epoch=0, batch=16):
    return np.concatenate([b.y for b in reader.batches(epoch, batch)])


def test_every_row_of_a_split_once_per_epoch(data):
    d, rows = data
    shards = S.ShardSet(d)
    for name, code in S.SPLIT_CODES.items():
        reader = S.open_reader([shards], name, seed=3, window_rows=50)
        expected = sorted(i for i, (src, s) in rows.items() if s == code and src in (0, 1))
        assert len(reader) == len(expected)
        for epoch in (0, 1):
            got = collect(reader, epoch)
            assert sorted(got.tolist()) == expected  # each exactly once; no row of another split
            assert len(set(got.tolist())) == len(got)


def test_same_seed_same_order_other_seed_or_epoch_differs(data):
    d, _ = data
    shards = S.ShardSet(d)
    a = collect(S.open_reader([shards], "train", 5, 40))
    again = collect(S.open_reader([S.ShardSet(d)], "train", 5, 40))
    assert a.tolist() == again.tolist()
    assert collect(S.open_reader([shards], "train", 6, 40)).tolist() != a.tolist()
    assert collect(S.open_reader([shards], "train", 5, 40), epoch=1).tolist() != a.tolist()
    assert a.tolist() != sorted(a.tolist())  # actually shuffled


def test_shuffle_crosses_shards(data):
    d, _ = data
    reader = S.open_reader([S.ShardSet(d)], "train", 1, window_rows=10**6)  # one window: everything mixes
    first = next(iter(reader.batches(0, 64))).y
    shard_of = np.array([v // PER_SHARD for v in first])
    assert len(set(shard_of.tolist())) > 2


def test_splits_never_mix_and_games_stay_whole(data):
    d, rows = data
    shards = S.ShardSet(d)
    seen = {}
    for name in ("train", "val", "test"):
        for i in collect(S.open_reader([shards], name, 0, 30)).tolist():
            assert i not in seen
            seen[i] = name
    for i, name in seen.items():
        assert S.SPLIT_CODES[name] == rows[i][1]
    for game in {i // 4 for i in seen}:
        assert len({seen.get(i) for i in range(4 * game, 4 * game + 4) if i in seen}) <= 1


def test_incomplete_sources_are_skipped_and_recorded(data):
    d, rows = data
    shards = S.ShardSet(d)
    assert shards.sources_used == ["src-0.tar", "src-1.tar"]
    assert len(shards.skipped) == 4 and all(n.startswith("s0002-") for n in shards.skipped)
    got = set()
    for name in ("train", "val", "test"):
        got |= set(collect(S.open_reader([shards], name, 0, 30)).tolist())
    assert got == {i for i, (src, _) in rows.items() if src in (0, 1)}


def test_snapshot_freezes_what_is_read(data):
    d, _ = data
    frozen = S.snapshot_completed(d)
    (d / S.COMPLETED_NAME).write_text(json.dumps(["src-0.tar", "src-1.tar", "src-2.tar"]))  # the converter moves on
    assert S.ShardSet(d, completed=frozen).sources_used == ["src-0.tar", "src-1.tar"]
    assert S.ShardSet(d).sources_used == ["src-0.tar", "src-1.tar", "src-2.tar"]


def test_unknown_completed_source_and_wrong_src_column_are_errors(data):
    d, _ = data
    with pytest.raises(ValueError):
        S.ShardSet(d, completed=["nope.tar"])
    bad = np.load(d / "s0000-00000.npz")
    arrays = {k: bad[k] for k in bad.files}
    arrays["src"] = np.full(PER_SHARD, 1, np.uint16)
    np.savez(d / "s0000-00000.npz", **arrays)
    with pytest.raises(ValueError):
        S.open_reader([S.ShardSet(d)], "train", 0)


def test_batches_and_drop_last(data):
    d, _ = data
    reader = S.open_reader([S.ShardSet(d)], "train", 0, window_rows=40)
    sizes = [len(b.y) for b in reader.batches(0, 16)]
    assert sum(sizes) == len(reader) and all(s == 16 for s in sizes[:-1]) and sizes[-1] <= 16
    full = [len(b.y) for b in reader.batches(0, 16, drop_last=True)]
    assert full == [16] * (len(reader) // 16)


def test_prefetch_gives_the_same_batches(data):
    d, _ = data
    reader = S.open_reader([S.ShardSet(d)], "val", 2, 40)
    plain = [b.y.tolist() for b in reader.batches(0, 8)]
    ahead = [b.y.tolist() for b in reader.batches(0, 8, prefetch=3)]
    assert plain == ahead


def test_mixed_sources_give_unknown_results(data, tmp_path):
    d, _ = data
    arrays = type("A", (), {})()
    n = 100
    arrays.x = np.zeros((n, 2, 32), np.uint16)
    arrays.y = np.arange(n, dtype=np.int16) + 1000
    chunks = [S._ArrayChunk(f"a{i}", arrays, 0, i * 25, (i + 1) * 25) for i in range(4)]
    reader = S.ShardReader(list(S.ShardSet(d).chunks) + chunks, "train", 0, window_rows=60)
    rows = [r for b in reader.batches(0, 10) for r in zip(b.y.tolist(), b.result.tolist())]
    lichess = [r for r in rows if r[0] >= 1000]
    assert len(lichess) == n and all(res == S.RESULT_UNKNOWN for _, res in lichess)
    assert all(res != S.RESULT_UNKNOWN for y, res in rows if y < 1000)
