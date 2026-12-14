# Network v2 experiment (issue #57, stage 1)

**Verdict: ships.**

Ratings are relative to version 1 (`eval_net.npz`) under identical engine search. Ship rule: wider of the arena and paired 95% intervals entirely above 0.

## Diagnosis (v1 on held-out `val`, n=880,086)

- STM offset `pred(us, them) + pred(them, us)`: mean `+105.81` cp, median `+64.20` cp.
- `pred >= +500` while behind (`mat < 0`): `6,202` (`down >= 3 pawns`: `2,730`).
- Overconfidence & loss concentrate in compensation positions (`behind_huge_comp`, 2.02% of val: `loss=0.100470`, `pred>=500`=28.26%) vs `behind_no_comp` (`loss=0.010865`, `pred>=500`=0.08%).

| Slice (`eval_net.npz`) | Share | Loss | MAE cp | Bias cp | `pred>=500` |
|---|---:|---:|---:|---:|---:|
| `overall` | 100.00% | 0.011551 | 229.2 | +1.8 | 10.52% |
| `level` | 46.66% | 0.006410 | 104.0 | -4.4 | 0.97% |
| `ahead_all` | 26.54% | 0.013124 | 345.7 | -37.4 | 35.29% |
| `behind_all` | 26.81% | 0.018941 | 331.5 | +51.3 | 2.63% |
| `behind_3to5` | 5.07% | 0.027089 | 470.1 | +106.7 | 4.36% |
| `behind_6plus` | 3.50% | 0.020497 | 570.1 | +90.5 | 2.54% |
| `behind_no_comp` | 17.01% | 0.010865 | 323.9 | +225.2 | 0.08% |
| `behind_huge_comp` | 2.02% | 0.100470 | 1040.4 | -988.7 | 28.26% |

## Full-data candidate remedies (15.87M train rows)

| Candidate | Seed | Overall loss | `behind_all` loss | `behind_no_comp` loss | `level` loss | `pred>=500` behind | STM offset mean | 64g `n=5000` vs v1 |
|---|---:|---:|---:|---:|---:|---:|---:|---|
| `cand1-comp-dw` | 1 | 0.012365 | 0.022414 | 0.007348 | 0.006264 | 1,784 | +77.65 cp | 50.8% (+5.4 Elo) |
| `cand2-mat-blend` | 2 | 0.011776 | 0.019468 | 0.010388 | 0.006371 | 4,359 | +97.30 cp | 60.2% (+71.6 Elo) |
| `cand3-comp-dw-reg` | 3 | 0.012478 | 0.022647 | 0.007477 | 0.006291 | 1,739 | +53.10 cp | 68.8% (+137.0 Elo) |

- **`cand1-comp-dw`** (hypothesis: Down-weighting compensation outliers when behind in material (mat < 0, y - mat > 250) removes deep-sacrifice bias, though without weight decay output weights grow unconstrained over 80 epochs.): `uv run --group train python scripts/train_nn.py --data-dir data --hidden 256 --epochs 80 --batch-size 16384 --lr 0.002 --k 400.0 --seed 1 --mode dense --comp-downweight 300 --comp-margin 250 --comp-min-weight 0.05 --name cand1-comp-dw`
- **`cand2-mat-blend`** (hypothesis: Blending deep search labels with 0.20 * 1.1 * material_diff_cp + AdamW weight decay 0.005 anchors extreme compensation scores toward material reality.): `uv run --group train python scripts/train_nn.py --data-dir data --hidden 256 --epochs 60 --batch-size 16384 --lr 0.002 --k 400.0 --seed 2 --mode dense --mat-blend 0.20 --mat-scale 1.1 --weight-decay 0.005 --name cand2-mat-blend`
- **`cand3-comp-dw-reg`** (hypothesis: Combining compensation down-weighting (comp_downweight=300, margin=250, min_weight=0.05) with AdamW weight_decay=0.008 keeps output weights well-conditioned while eliminating compensation hallucinations.): `uv run --group train python scripts/train_nn.py --data-dir data --hidden 256 --epochs 60 --batch-size 16384 --lr 0.002 --k 400.0 --seed 3 --mode dense --comp-downweight 300 --comp-margin 250 --comp-min-weight 0.05 --weight-decay 0.008 --name cand3-comp-dw-reg`

## 15-epoch / 4M screening pilots

| Candidate | Seed | Overall loss | `behind_all` loss | `behind_no_comp` loss | `level` loss | `pred>=500` behind | STM offset mean | 64g `n=5000` vs v1 |
|---|---:|---:|---:|---:|---:|---:|---:|---|
| `pilot-base` | 0 | 0.014460 | 0.023577 | 0.014996 | 0.007788 | 5,105 | +81.19 cp | 25.0% (-190.8 Elo) |
| `pilot-comp-dw` | 0 | 0.015138 | 0.026805 | 0.009998 | 0.007531 | 896 | +40.79 cp | 47.7% (-16.3 Elo) |
| `pilot-mat-blend` | 0 | 0.014570 | 0.023998 | 0.014217 | 0.007632 | 3,127 | +72.44 cp | 44.5% (-38.2 Elo) |
| `pilot-comp-blend-stm` | 0 | 0.015494 | 0.027776 | 0.010050 | 0.007504 | 506 | +37.04 cp | 43.0% (-49.2 Elo) |
| `pilot-calib-sym` | 0 | 0.015700 | 0.027871 | 0.008983 | 0.007553 | 900 | +37.57 cp | 40.6% (-65.9 Elo) |
| `pilot-disagree-sym` | 0 | 0.015755 | 0.027884 | 0.009880 | 0.007564 | 589 | +39.66 cp | 35.9% (-100.4 Elo) |

- **`pilot-base`** (hypothesis: Equal-budget 15-epoch / 4M baseline control reproducing v1's unweighted loss.): `uv run --group train python scripts/train_nn.py --data-dir data --hidden 256 --epochs 15 --batch-size 16384 --lr 0.002 --seed 0 --train-limit 4000000 --name pilot-base`
- **`pilot-comp-dw`** (hypothesis: Compensation down-weighting only (15 epochs / 4M rows).): `uv run --group train python scripts/train_nn.py --data-dir data --hidden 256 --epochs 15 --batch-size 16384 --lr 0.002 --seed 0 --train-limit 4000000 --comp-downweight 300 --comp-margin 250 --comp-min-weight 0.05 --name pilot-comp-dw`
- **`pilot-mat-blend`** (hypothesis: 25% target blend toward 1.1x material balance (15 epochs / 4M rows).): `uv run --group train python scripts/train_nn.py --data-dir data --hidden 256 --epochs 15 --batch-size 16384 --lr 0.002 --seed 0 --train-limit 4000000 --mat-blend 0.25 --mat-scale 1.1 --name pilot-mat-blend`
- **`pilot-comp-blend-stm`** (hypothesis: Combined compensation down-weight + 10% material blend + STM symmetry regularization without centipawn loss.): `uv run --group train python scripts/train_nn.py --data-dir data --hidden 256 --epochs 15 --batch-size 16384 --lr 0.002 --seed 0 --train-limit 4000000 --comp-downweight 300 --comp-margin 250 --comp-min-weight 0.05 --mat-blend 0.10 --mat-scale 1.1 --stm-sym-weight 0.02 --stm-target-cp 35.0 --name pilot-comp-blend-stm`
- **`pilot-calib-sym`** (hypothesis: Compensation down-weight + 10% material blend + STM symmetry + SmoothL1 centipawn loss (0.05) + weight decay 1e-4.): `uv run --group train python scripts/train_nn.py --data-dir data --hidden 256 --epochs 15 --batch-size 16384 --lr 0.002 --seed 0 --train-limit 4000000 --comp-downweight 300 --comp-margin 250 --comp-min-weight 0.05 --mat-blend 0.10 --mat-scale 1.1 --stm-sym-weight 0.05 --stm-target-cp 35.0 --cp-loss-weight 0.05 --weight-decay 1e-4 --name pilot-calib-sym`
- **`pilot-disagree-sym`** (hypothesis: Symmetric |y - mat| disagreement down-weighting + STM symmetry + SmoothL1 centipawn loss.): `uv run --group train python scripts/train_nn.py --data-dir data --hidden 256 --epochs 15 --batch-size 16384 --lr 0.002 --seed 0 --train-limit 4000000 --disagree-downweight 400 --disagree-margin 350 --comp-min-weight 0.05 --stm-sym-weight 0.05 --stm-target-cp 35.0 --cp-loss-weight 0.05 --weight-decay 1e-4 --name pilot-disagree-sym`

## Speed & sanity

40 positions, 2000 nodes/pos, 10 interleaved rounds (CPU time): v1 24232 nps vs v2 24324 nps (ratio 1.0027, range 0.9796..1.0584; equal-time budget for N=20,000 is 20055 nodes).

Sanity: 8 games completed (0 illegal/exceptions), deterministic replay identical: `True`, different moves on `18 of 40` test positions.

## Deciding match (v2 first, equal thinking time)

| Match | W/D/L | Score | Arena Elo [95%] | Paired Elo [95%] | Wider 95% | Illegal/exc. |
|---|---|---:|---|---|---|---:|
| decide-n20000-m20055 | 155/40/61 | 68.4% | +133.8 [+94.0, +177.4] | +133.8 [+92.2, +179.4] | [+92.2, +179.4] | 0 |

**Selection bias caveat:** `cand3-comp-dw-reg` (`eval_net_v2.npz`) was chosen as the best of three candidates evaluated on 64-game pilots (`5,000` nodes, `seed=0`) that share openings with the 128-opening pool used for `decide-n20000-m20055`. Because candidate selection and the 256-game match overlap on that pool, the `+133.8` Elo figure is flattered by selection.

### Independent confirmation (5,120-opening set, reviewer run)

Run by Claude Sonnet 5.5 on the held-out 5,120-opening set with parameters fixed beforehand ([review comment](https://github.com/dosbenq/chessbot/pull/65#issuecomment-7663923289)): `seed=6501`, `--elo0 0 --elo1 30`, `5,000` nodes/move for both `eval_net_v2.npz` and `eval_net.npz`, `alpha = beta = 0.025`, `2` workers.

| Verdict | Pairs (games) | W/D/L (`v2`) | Score | Elo (`v2 - v1`) | Anytime-valid 95% | Forfeits |
|---|---:|---|---:|---|---|---|
| `gain` | 37 (74) | 47/4/23 | 66.2% | +116.9 | [+3.4, +332.7] | none |

The confirmation agrees in direction (`v2` stronger than `v1`) and meets the ship rule, while the wide interval and early stopping at 37 pairs support the direction of the gain rather than the `+133.8` point magnitude.

## Overconfidence in lost games (`>= +500 cp` self-eval)

| Match | Player | Losses | `>= +500 cp` | Behind at peak | Behind within 4 plies | Down >=6 pawns within 4 plies |
|---|---|---:|---:|---:|---:|---:|
| decide-n20000-m20055 | v2-n20055 | 61 | 4 (6.6%) | 0 | 0 | 0 |
| decide-n20000-m20055 | v1-n20000 | 155 | 2 (1.3%) | 1 | 0 | 0 |

## Held-out test confirmation & verification (`eval_net_v2.npz`)

- Weights SHA-256: `fa12a5095cf79db38eea1f1113a07e94828734f8f09d57a874edc142b0359cd8` (layer arrays only; input is current position only).
- `test` (`n=880,602`): `overall loss=0.012503` (`mae=237.44 cp`), `behind_all loss=0.022892`, `behind_no_comp loss=0.007532`, `pred>=500 behind=1,776` (`>=3 pawns`: `411`), `STM offset mean=+53.06 cp`.
