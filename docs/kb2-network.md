# The "kb2" evaluation network: contract

This page is binding for three pieces of code that must agree bit for bit:

* the trainer and exporter (`chessbot/nn/kb2_model.py`, `scripts/train_kb2.py`, `scripts/export_kb2.py`),
* the Python integer reference (`chessbot/nn/kb2_reference.py`), which defines the arithmetic,
* the compiled core (`core/nnue_kb2.*`), behind the UCI option `EvalFile` (a file whose first four
  bytes are `CBK2`), so the network is off unless that file is given.

## 1. Shape

| Part | Value |
|---|---|
| Inputs per view | 8 king buckets x 768 = 6,144 (the `kb` contract of `chessbot/nn/kb_features.py`, `NUM_BUCKETS = 8`, with left-right mirroring) |
| First layer | 1,024 units per view, weights shared by both views, one bias vector |
| Activation | SCReLU: `screlu(x) = clamp(x, 0, 1)^2` |
| Output | 8 heads; head `k = min((n - 2) // 4, 7)`, `n` = pieces on the board including kings |
| Output of head `k` | `cp = 400 * (OUTW[k] . concat(screlu(acc_us), screlu(acc_them)) + OUTB[k])`, side to move's view |

No layers between the first layer and the output (unlike section 3 of `kb_features.py`, which has 16
and 32 unit layers; kb2 drops them for speed).

Inputs, buckets, mirroring, `us`/`them` and the incremental update rules are exactly sections 1 and 2 of
`chessbot/nn/kb_features.py` with 8 buckets. Use its functions (`kb_features`, `move_deltas`,
`output_head`); do not re-derive them.

## 2. Integer format

Constants: `QA = 255`, `QB = 64`, `H = 1024`, `B = 8` buckets, `K = 8` heads.

Quantisation of the trained float weights (round half away from zero):

* `W1q[i][j] = round(W1[i][j] * QA)` as int16, for input `i < B*768`, unit `j < H`.
* `b1q[j] = round(b1[j] * QA)` as int16.
* `OWq[k][t] = round(OUTW[k][t] * QB)` as int16, `t < 2H` (`t < H`: side to move's units, `t >= H`: the other side's).
* `OBq[k] = round(OUTB[k] * QA * QB)` as int32.

Training must keep every float weight of `W1`, `b1` and `OUTW` inside `[-1.98, 1.98]` (clip after each
step), so `|W1q|, |b1q| <= 505` and `|OWq| <= 127`. The exporter and the core's loader refuse a file
that breaks these bounds.

Forward pass (all integer, exact):

1. `acc_v[j] = b1q[j] + sum over active inputs i of view v of W1q[i][j]`, int16 (at most 33 terms of
   magnitude <= 505: below 2^15, cannot overflow).
2. `c_v[j] = clamp(acc_v[j], 0, QA)`.
3. `S = sum_j c_us[j]^2 * OWq[k][j] + sum_j c_them[j]^2 * OWq[k][H + j]`, computed in int64.
   Each term is at most 255 * 255 * 127 = 8,258,175 in magnitude. A vectorised version may keep int32
   lane sums if it widens them to int64 at least every 256 terms per lane (256 * 8,258,175 < 2^31).
4. `y = floor(S / QA) + OBq[k]` (mathematical floor, also for negative `S`). `y` is in units of `QA * QB`.
5. `cp = floor((400 * y + 8160) / 16320)` (16,320 = QA * QB; 8,160 is half of it: round half up).
6. The engine clamps `cp` to its static-score bound as for the other networks.

`chessbot/nn/kb2_reference.py` implements exactly this and is the oracle for the core's tests.

## 3. File layout (`.bin`, little endian)

| Offset | Field |
|---|---|
| 0 | magic `CBK2` |
| 4 | u32 format version = 1 |
| 8 | u32 buckets = 8 |
| 12 | u32 hidden = 1024 |
| 16 | u32 heads = 8 |
| 20 | u32 QA = 255 |
| 24 | u32 QB = 64 |
| 28 | int16 `b1q[H]` |
| ... | int16 `W1q[B*768][H]`, row by row (row = input index) |
| ... | int16 `OWq[K][2H]` |
| ... | int32 `OBq[K]` |
| end - 8 | u64 FNV-1a 64 of every byte before it |

## 4. Training

Rows are the stored dataset rows (`us` view, 768 layout, padded with 768) and an integer target, as
read by `scripts/train_kb.py`; the other view, buckets and head are derived (`kb_model.derive_inputs`).
Loss: MSE of `sigmoid(pred / 400)` against `lambda * sigmoid(score / 400) + (1 - lambda) * result`,
`lambda` per data source. The trainer records data sources, Stockfish version and settings where used.
