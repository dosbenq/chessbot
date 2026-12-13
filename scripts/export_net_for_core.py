"""Turn a weights ``.npz`` into the flat little-endian file the compiled core loads.

    uv run python scripts/export_net_for_core.py OUT.bin [--weights chessbot/nn/weights/eval_net.npz]

Layout (everything little endian; ``core/nnue.cpp`` is the reader)::

    offset  0   b"CBNN"
            4   u32  format version (1)
            8   16 bytes  feature contract name, NUL padded ("psq768-v1")
           24   u32  inputs (768)
           28   u32  hidden size
           32   u32  output length (2 * hidden)
           36   u32  reserved, 0
           40   float32  ft_weight[inputs][hidden]   (row per input, as in the .npz)
                float32  ft_bias[hidden]
                float32  out_weight[2 * hidden]      (side to move's view first)
                float32  out_bias
          end   u64  FNV-1a (64 bit) of every byte before it

The contract name says how a piece becomes an input.  ``psq768-v1`` is
``chessbot/nn/features.py``; a king-bucketed network would use another name and would be
refused by a reader that does not know it.  Arrays are loaded with ``allow_pickle=False``.
The output is deterministic: the same weights always give the same bytes.
"""

from __future__ import annotations

import argparse
import struct
import sys
from pathlib import Path

import numpy as np

REPO_ROOT = Path(__file__).resolve().parents[1]
DEFAULT_WEIGHTS = REPO_ROOT / "chessbot" / "nn" / "weights" / "eval_net.npz"
MAGIC = b"CBNN"
FORMAT_VERSION = 1
WEIGHT_KEYS = ("ft_weight", "ft_bias", "out_weight", "out_bias")
HIDDEN_SIZES = (64, 128, 256)
OUTPUT_LIMIT = 2.0**30  # bound on |centipawns| the core accepts: 400 * (sum|out_weight| + |out_bias|)
MAX_ABS_WEIGHT = 64.0  # the core keeps sums in fixed point and refuses anything larger
CONTRACTS = {"psq768-v1": 768}  # contract name -> number of first-layer inputs
HEADER_BYTES = 40
FNV_OFFSET, FNV_PRIME, MASK64 = 0xCBF29CE484222325, 0x100000001B3, (1 << 64) - 1


def fnv1a64(data: bytes) -> int:
    value = FNV_OFFSET
    for byte in data:
        value = ((value ^ byte) * FNV_PRIME) & MASK64
    return value


def read_arrays(path: Path, contract: str) -> dict[str, np.ndarray]:
    inputs = CONTRACTS[contract]
    with np.load(path, allow_pickle=False) as data:
        if tuple(data.files) != WEIGHT_KEYS:
            raise ValueError(f"{path}: expected arrays {WEIGHT_KEYS}, found {tuple(data.files)}")
        arrays = {key: np.ascontiguousarray(data[key], dtype="<f4") for key in WEIGHT_KEYS}
    hidden = arrays["ft_bias"].shape[0]
    expected = {
        "ft_weight": (inputs, hidden),
        "ft_bias": (hidden,),
        "out_weight": (2 * hidden,),
        "out_bias": (1,),
    }
    for key, shape in expected.items():
        if arrays[key].shape != shape:
            raise ValueError(f"{path}: {key} has shape {arrays[key].shape}, expected {shape}")
    if hidden not in HIDDEN_SIZES:
        raise ValueError(f"{path}: hidden size {hidden} not in {HIDDEN_SIZES}")
    for key, array in arrays.items():
        if not np.isfinite(array).all():
            raise ValueError(f"{path}: {key} has non-finite values")
    for key in ("ft_weight", "ft_bias"):
        if np.abs(arrays[key]).max() > MAX_ABS_WEIGHT:
            raise ValueError(f"{path}: {key} has a value above {MAX_ABS_WEIGHT} in magnitude")
    bound = 400.0 * (np.abs(arrays["out_weight"].astype(np.float64)).sum() + abs(float(arrays["out_bias"][0])))
    if bound > OUTPUT_LIMIT:
        raise ValueError(f"{path}: output layer too large: 400 * (sum|out_weight| + |out_bias|) = {bound:.6g} "
                         f"exceeds 2^30 (the core keeps centipawns far from int overflow)")
    return arrays


def encode(arrays: dict[str, np.ndarray], contract: str = "psq768-v1") -> bytes:
    """The whole file as bytes (header, float32 arrays, checksum)."""
    hidden = arrays["ft_bias"].shape[0]
    name = contract.encode("ascii")
    if len(name) > 16:
        raise ValueError("contract name longer than 16 bytes")
    header = MAGIC + struct.pack("<I", FORMAT_VERSION) + name.ljust(16, b"\0")
    header += struct.pack("<IIII", CONTRACTS[contract], hidden, 2 * hidden, 0)
    assert len(header) == HEADER_BYTES
    body = header + b"".join(arrays[key].astype("<f4").tobytes() for key in WEIGHT_KEYS)
    return body + struct.pack("<Q", fnv1a64(body))


def decode(data: bytes) -> dict:
    """Read a file back (used by the tests); raises ValueError when it is not valid."""
    if len(data) < HEADER_BYTES + 8 or data[:4] != MAGIC:
        raise ValueError("not a network file")
    (stored,) = struct.unpack("<Q", data[-8:])
    if stored != fnv1a64(data[:-8]):
        raise ValueError("checksum mismatch")
    version, = struct.unpack("<I", data[4:8])
    contract = data[8:24].rstrip(b"\0").decode("ascii")
    inputs, hidden, out_len, reserved = struct.unpack("<IIII", data[24:40])
    sizes = [inputs * hidden, hidden, out_len, 1]
    if version != FORMAT_VERSION or reserved or len(data) != HEADER_BYTES + 4 * sum(sizes) + 8:
        raise ValueError("inconsistent header")
    flat = np.frombuffer(data, dtype="<f4", count=sum(sizes), offset=HEADER_BYTES)
    arrays, start = {}, 0
    for key, size in zip(WEIGHT_KEYS, sizes):
        arrays[key] = flat[start : start + size]
        start += size
    arrays["ft_weight"] = arrays["ft_weight"].reshape(inputs, hidden)
    return {"contract": contract, "inputs": inputs, "hidden": hidden, "checksum": stored, "arrays": arrays}


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("output", type=Path, help="file to write")
    parser.add_argument("--weights", type=Path, default=DEFAULT_WEIGHTS, help="input .npz (default: shipped network)")
    parser.add_argument("--contract", default="psq768-v1", choices=sorted(CONTRACTS), help="feature contract")
    args = parser.parse_args(argv)
    data = encode(read_arrays(args.weights, args.contract), args.contract)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_bytes(data)
    info = decode(data)
    print(f"{args.output}: contract {info['contract']}, hidden {info['hidden']}, {len(data)} bytes, "
          f"fnv1a64 {info['checksum']:016x}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
