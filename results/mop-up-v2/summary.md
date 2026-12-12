# Mop-up term, mating-material gate (issue #53)

Issue #53. Elo is relative to these matches only. Both sides use the same search; only the evaluation differs. 'v1' is the first version of the term (issue #43), 'fixed' the term in this branch, 'classic' the default evaluation.

## Never-worse suite

cell = (position, depth, defender); strong side plays the whole game; score 1/0.5/0; worse = lower score than classic from the same cell; a position is worse if any cell is.

Depths [2, 3, 4], defenders ['engine2', 'engineD', 'random', 'edge', 'mobility']. Counts are worse / better / same.

### first version (before)

| set | cells | cells worse / better / same | positions | positions worse / better / same |
|---|---|---|---|---|
| **all** | 8220 | 95 / 407 / 7718 | 548 | 48 / 145 / 355 |
| KNNP v KP | 600 | 28 / 19 / 553 | 40 | 16 / 6 / 18 |
| KBBP v KP, same-coloured bishops | 600 | 15 / 11 / 574 | 40 | 8 / 7 / 25 |
| KBBP v KP, opposite-coloured bishops | 600 | 6 / 11 / 583 | 40 | 3 / 4 / 33 |
| KNNP v K | 600 | 10 / 13 / 577 | 40 | 3 / 11 / 26 |
| KBBP v K, same-coloured bishops | 450 | 7 / 12 / 431 | 30 | 4 / 5 / 21 |
| KBBP v K, opposite-coloured bishops | 450 | 0 / 2 / 448 | 30 | 0 / 1 / 29 |
| KBNP v KP | 450 | 16 / 9 / 425 | 30 | 7 / 4 / 19 |
| KBNP v K | 450 | 0 / 7 / 443 | 30 | 0 / 4 / 26 |
| KRP v KP | 600 | 0 / 23 / 577 | 40 | 0 / 12 / 28 |
| KRBP v KBP | 450 | 3 / 16 / 431 | 30 | 2 / 8 / 20 |
| KQ v K | 360 | 0 / 75 / 285 | 24 | 0 / 20 / 4 |
| KR v K | 360 | 0 / 121 / 239 | 24 | 0 / 24 / 0 |
| KQP v K | 450 | 0 / 6 / 444 | 30 | 0 / 3 / 27 |
| KRP v K | 450 | 0 / 25 / 425 | 30 | 0 / 11 / 19 |
| KRRP v KR | 450 | 0 / 14 / 436 | 30 | 0 / 6 / 24 |
| KQP v KR | 450 | 7 / 28 / 415 | 30 | 4 / 11 / 15 |
| KRNP v KN | 450 | 3 / 15 / 432 | 30 | 1 / 8 / 21 |
| depth 2 | 2740 | 44 / 318 / 2378 | 548 | 23 / 127 / 398 |
| depth 3 | 2740 | 30 / 24 / 2686 | 548 | 21 / 19 / 508 |
| depth 4 | 2740 | 21 / 65 / 2654 | 548 | 17 / 46 / 485 |
| defender engine2 | 1644 | 37 / 108 / 1499 | 548 | 33 / 93 / 422 |
| defender engineD | 1644 | 44 / 133 / 1467 | 548 | 38 / 107 / 403 |
| defender random | 1644 | 9 / 47 / 1588 | 548 | 5 / 43 / 500 |
| defender edge | 1644 | 5 / 63 / 1576 | 548 | 5 / 59 / 484 |
| defender mobility | 1644 | 0 / 56 / 1588 | 548 | 0 / 49 / 499 |

Cells where the first version (before) scored lower than classic (95):

| family | FEN | strong | depth | defender | classic | term | classic ended | term ended |
|---|---|---|---|---|---|---|---|---|
| KNNP v KP | `5n2/8/8/3p2n1/8/2K5/1P6/5k2 b - - 0 1` | black | 3 | engine2 | 1.0 | 0.5 | checkmate | fifty_moves |
| KNNP v KP | `5n2/8/8/3p2n1/8/2K5/1P6/5k2 b - - 0 1` | black | 3 | engineD | 1.0 | 0.5 | checkmate | fifty_moves |
| KNNP v KP | `1K6/5k2/2P5/6N1/4N1p1/8/8/8 b - - 0 1` | white | 2 | engine2 | 1.0 | 0.5 | checkmate | fifty_moves |
| KNNP v KP | `1K6/5k2/2P5/6N1/4N1p1/8/8/8 b - - 0 1` | white | 2 | engineD | 1.0 | 0.5 | checkmate | fifty_moves |
| KNNP v KP | `8/3K4/3n4/2P5/3p3k/8/8/4n3 w - - 0 1` | black | 2 | engine2 | 0.5 | 0.0 | fifty_moves | checkmate |
| KNNP v KP | `8/3K4/3n4/2P5/3p3k/8/8/4n3 w - - 0 1` | black | 2 | engineD | 0.5 | 0.0 | fifty_moves | checkmate |
| KNNP v KP | `8/3K4/3n4/2P5/3p3k/8/8/4n3 w - - 0 1` | black | 3 | edge | 1.0 | 0.5 | checkmate | fifty_moves |
| KNNP v KP | `2K2N2/8/5N2/5p2/1k6/8/4P3/8 w - - 0 1` | white | 2 | engine2 | 1.0 | 0.5 | checkmate | fifty_moves |
| KNNP v KP | `2K2N2/8/5N2/5p2/1k6/8/4P3/8 w - - 0 1` | white | 2 | engineD | 1.0 | 0.5 | checkmate | fifty_moves |
| KNNP v KP | `2K2N2/8/5N2/5p2/1k6/8/4P3/8 w - - 0 1` | white | 3 | engine2 | 1.0 | 0.5 | checkmate | fifty_moves |
| KNNP v KP | `2K2N2/8/5N2/5p2/1k6/8/4P3/8 w - - 0 1` | white | 4 | engineD | 1.0 | 0.5 | checkmate | fifty_moves |
| KNNP v KP | `8/5n2/1K6/8/6p1/1P6/k7/6n1 b - - 0 1` | black | 2 | engine2 | 1.0 | 0.5 | checkmate | fifty_moves |
| KNNP v KP | `8/5n2/1K6/8/6p1/1P6/k7/6n1 b - - 0 1` | black | 2 | engineD | 1.0 | 0.5 | checkmate | fifty_moves |
| KNNP v KP | `8/8/8/p7/P7/8/1K1Nk3/5N2 w - - 0 1` | white | 4 | engineD | 1.0 | 0.5 | checkmate | fifty_moves |
| KNNP v KP | `nk6/p7/8/1n4K1/8/1P6/8/8 b - - 0 1` | black | 3 | engineD | 1.0 | 0.5 | checkmate | fifty_moves |
| KNNP v KP | `8/6Kp/2N5/2N5/8/2k4P/8/8 b - - 0 1` | white | 3 | engineD | 1.0 | 0.5 | checkmate | fifty_moves |
| KNNP v KP | `8/6Kp/2N5/2N5/8/2k4P/8/8 b - - 0 1` | white | 4 | engine2 | 1.0 | 0.5 | checkmate | fifty_moves |
| KNNP v KP | `8/6Kp/2N5/2N5/8/2k4P/8/8 b - - 0 1` | white | 4 | engineD | 1.0 | 0.5 | checkmate | fifty_moves |
| KNNP v KP | `n7/p7/6P1/4n3/8/8/5k2/1K6 w - - 0 1` | black | 2 | engine2 | 0.5 | 0.0 | fifty_moves | checkmate |
| KNNP v KP | `n7/p7/6P1/4n3/8/8/5k2/1K6 w - - 0 1` | black | 2 | engineD | 0.5 | 0.0 | fifty_moves | checkmate |
| KNNP v KP | `7N/3k3p/5P2/8/K7/8/5N2/8 w - - 0 1` | white | 3 | engine2 | 1.0 | 0.5 | checkmate | fifty_moves |
| KNNP v KP | `1n6/3n4/6k1/2p5/8/2K5/3P4/8 b - - 0 1` | black | 3 | engine2 | 1.0 | 0.5 | checkmate | fifty_moves |
| KNNP v KP | `8/8/3K4/5N2/k5N1/p5P1/8/8 b - - 0 1` | white | 4 | engineD | 1.0 | 0.5 | checkmate | fifty_moves |
| KNNP v KP | `8/8/5PN1/1k4N1/8/2p5/8/4K3 b - - 0 1` | white | 3 | engineD | 1.0 | 0.5 | checkmate | fifty_moves |
| KNNP v KP | `8/4k1K1/4P3/1N6/8/2p5/8/5N2 w - - 0 1` | white | 4 | edge | 1.0 | 0.5 | checkmate | fifty_moves |
| KNNP v KP | `3K4/3n4/8/7p/1k3P2/8/1n6/8 b - - 0 1` | black | 3 | engine2 | 1.0 | 0.5 | checkmate | fifty_moves |
| KNNP v KP | `8/NN5p/8/6KP/8/7k/8/8 w - - 0 1` | white | 3 | engine2 | 1.0 | 0.5 | checkmate | fifty_moves |
| KNNP v KP | `8/NN5p/8/6KP/8/7k/8/8 w - - 0 1` | white | 3 | engineD | 1.0 | 0.5 | checkmate | fifty_moves |
| KBBP v KP, same-coloured bishops | `8/4b3/7p/8/8/8/1P3b1k/2K5 b - - 0 1` | black | 4 | engineD | 1.0 | 0.5 | checkmate | insufficient_material |
| KBBP v KP, same-coloured bishops | `8/3k4/7b/7p/7K/3P4/8/6b1 b - - 0 1` | black | 2 | random | 1.0 | 0.5 | checkmate | insufficient_material |
| KBBP v KP, same-coloured bishops | `8/3K1b2/8/2P5/4k1p1/8/8/7b w - - 0 1` | black | 3 | engine2 | 1.0 | 0.5 | checkmate | insufficient_material |
| KBBP v KP, same-coloured bishops | `8/3K1b2/8/2P5/4k1p1/8/8/7b w - - 0 1` | black | 3 | engineD | 1.0 | 0.5 | checkmate | insufficient_material |
| KBBP v KP, same-coloured bishops | `8/4B2p/8/8/5KP1/6B1/8/5k2 w - - 0 1` | white | 4 | engine2 | 1.0 | 0.5 | checkmate | insufficient_material |
| KBBP v KP, same-coloured bishops | `8/4B2p/8/8/5KP1/6B1/8/5k2 w - - 0 1` | white | 4 | engineD | 1.0 | 0.5 | checkmate | insufficient_material |
| KBBP v KP, same-coloured bishops | `5K2/8/1P6/8/3k3p/8/2b5/1b6 b - - 0 1` | black | 3 | engine2 | 1.0 | 0.5 | checkmate | insufficient_material |
| KBBP v KP, same-coloured bishops | `5K2/8/1P6/8/3k3p/8/2b5/1b6 b - - 0 1` | black | 3 | engineD | 1.0 | 0.5 | checkmate | insufficient_material |
| KBBP v KP, same-coloured bishops | `1K6/8/5p2/8/2B3P1/8/2B5/6k1 w - - 0 1` | white | 3 | engine2 | 1.0 | 0.5 | checkmate | insufficient_material |
| KBBP v KP, same-coloured bishops | `1K6/8/5p2/8/2B3P1/8/2B5/6k1 w - - 0 1` | white | 3 | engineD | 1.0 | 0.5 | checkmate | insufficient_material |
| KBBP v KP, same-coloured bishops | `1K6/8/5p2/8/2B3P1/8/2B5/6k1 w - - 0 1` | white | 4 | engineD | 1.0 | 0.5 | checkmate | insufficient_material |
| KBBP v KP, same-coloured bishops | `6K1/4B3/8/6p1/6P1/8/1B6/5k2 b - - 0 1` | white | 3 | random | 1.0 | 0.5 | checkmate | insufficient_material |
| KBBP v KP, same-coloured bishops | `6K1/4B3/8/6p1/6P1/8/1B6/5k2 b - - 0 1` | white | 4 | random | 1.0 | 0.5 | checkmate | insufficient_material |
| KBBP v KP, same-coloured bishops | `3b1b2/8/1k6/P7/3K4/1p6/8/8 b - - 0 1` | black | 2 | engine2 | 1.0 | 0.5 | checkmate | insufficient_material |
| KBBP v KP, same-coloured bishops | `3b1b2/8/1k6/P7/3K4/1p6/8/8 b - - 0 1` | black | 2 | engineD | 1.0 | 0.5 | checkmate | insufficient_material |
| KBBP v KP, opposite-coloured bishops | `3B4/2K5/8/8/pkP5/1B6/8/8 w - - 0 1` | white | 3 | engineD | 1.0 | 0.5 | checkmate | fifty_moves |
| KBBP v KP, opposite-coloured bishops | `8/5B2/3K3B/p7/8/8/6P1/6k1 w - - 0 1` | white | 4 | engine2 | 1.0 | 0.5 | checkmate | fifty_moves |
| KBBP v KP, opposite-coloured bishops | `8/5B2/3K3B/p7/8/8/6P1/6k1 w - - 0 1` | white | 4 | engineD | 1.0 | 0.5 | checkmate | fifty_moves |
| KBBP v KP, opposite-coloured bishops | `6k1/8/8/8/7p/7K/7P/2b4b b - - 0 1` | black | 2 | engine2 | 1.0 | 0.5 | checkmate | fifty_moves |
| KBBP v KP, opposite-coloured bishops | `6k1/8/8/8/7p/7K/7P/2b4b b - - 0 1` | black | 2 | engineD | 1.0 | 0.5 | checkmate | fifty_moves |
| KBBP v KP, opposite-coloured bishops | `6k1/8/8/8/7p/7K/7P/2b4b b - - 0 1` | black | 2 | random | 1.0 | 0.5 | checkmate | fifty_moves |
| KNNP v K | `8/5k2/1N6/8/8/8/K1P5/7N b - - 0 1` | white | 2 | engine2 | 1.0 | 0.5 | checkmate | fifty_moves |
| KNNP v K | `8/5k2/1N6/8/8/8/K1P5/7N b - - 0 1` | white | 2 | engineD | 1.0 | 0.5 | checkmate | fifty_moves |
| KNNP v K | `8/5k2/1N6/8/8/8/K1P5/7N b - - 0 1` | white | 3 | engine2 | 1.0 | 0.5 | checkmate | fifty_moves |
| KNNP v K | `8/5k2/1N6/8/8/8/K1P5/7N b - - 0 1` | white | 3 | engineD | 1.0 | 0.5 | checkmate | fifty_moves |
| KNNP v K | `8/5k2/1N6/8/8/8/K1P5/7N b - - 0 1` | white | 4 | engine2 | 1.0 | 0.5 | checkmate | fifty_moves |
| KNNP v K | `8/5k2/1N6/8/8/8/K1P5/7N b - - 0 1` | white | 4 | engineD | 1.0 | 0.5 | checkmate | fifty_moves |
| KNNP v K | `6k1/8/2N5/7K/P7/6N1/8/8 b - - 0 1` | white | 2 | engine2 | 1.0 | 0.5 | checkmate | fifty_moves |
| KNNP v K | `6k1/8/2N5/7K/P7/6N1/8/8 b - - 0 1` | white | 2 | engineD | 1.0 | 0.5 | checkmate | fifty_moves |
| KNNP v K | `6k1/8/2N5/7K/P7/6N1/8/8 b - - 0 1` | white | 3 | engineD | 1.0 | 0.5 | checkmate | fifty_moves |
| KNNP v K | `7N/8/k7/8/8/8/7P/2K1N3 w - - 0 1` | white | 4 | engineD | 1.0 | 0.5 | checkmate | fifty_moves |
| KBBP v K, same-coloured bishops | `1B1k4/6K1/8/8/8/B7/2P5/8 b - - 0 1` | white | 2 | edge | 1.0 | 0.5 | checkmate | fifty_moves |
| KBBP v K, same-coloured bishops | `4b3/6k1/p3K3/1b6/8/8/8/8 w - - 0 1` | black | 4 | engineD | 1.0 | 0.5 | checkmate | insufficient_material |
| KBBP v K, same-coloured bishops | `2B5/3B4/8/8/K7/6kP/8/8 b - - 0 1` | white | 2 | engine2 | 1.0 | 0.5 | checkmate | insufficient_material |
| KBBP v K, same-coloured bishops | `2B5/3B4/8/8/K7/6kP/8/8 b - - 0 1` | white | 2 | engineD | 1.0 | 0.5 | checkmate | insufficient_material |
| KBBP v K, same-coloured bishops | `2B5/3B4/8/8/K7/6kP/8/8 b - - 0 1` | white | 4 | engine2 | 1.0 | 0.5 | checkmate | insufficient_material |
| KBBP v K, same-coloured bishops | `b7/3b1K2/8/8/5p1k/8/8/8 b - - 0 1` | black | 2 | engine2 | 1.0 | 0.5 | checkmate | insufficient_material |
| KBBP v K, same-coloured bishops | `b7/3b1K2/8/8/5p1k/8/8/8 b - - 0 1` | black | 2 | engineD | 1.0 | 0.5 | checkmate | insufficient_material |
| KBNP v KP | `8/7K/8/Pp6/k7/6b1/2n5/8 b - - 0 1` | black | 2 | engine2 | 1.0 | 0.5 | checkmate | fifty_moves |
| KBNP v KP | `8/7K/8/Pp6/k7/6b1/2n5/8 b - - 0 1` | black | 2 | engineD | 1.0 | 0.5 | checkmate | fifty_moves |
| KBNP v KP | `8/4k1b1/8/8/3n4/1p6/6P1/7K w - - 0 1` | black | 2 | engine2 | 1.0 | 0.5 | checkmate | fifty_moves |
| KBNP v KP | `8/4k1b1/8/8/3n4/1p6/6P1/7K w - - 0 1` | black | 2 | engineD | 1.0 | 0.5 | checkmate | fifty_moves |
| KBNP v KP | `8/7p/3Pk3/5n2/8/3K4/5b2/8 b - - 0 1` | black | 2 | engine2 | 1.0 | 0.5 | checkmate | fifty_moves |
| KBNP v KP | `8/7p/3Pk3/5n2/8/3K4/5b2/8 b - - 0 1` | black | 2 | engineD | 1.0 | 0.5 | checkmate | fifty_moves |
| KBNP v KP | `8/1p6/1bn5/8/P1K5/8/8/5k2 w - - 0 1` | black | 2 | random | 1.0 | 0.5 | checkmate | fifty_moves |
| KBNP v KP | `8/1p6/1bn5/8/P1K5/8/8/5k2 w - - 0 1` | black | 3 | engine2 | 1.0 | 0.5 | checkmate | fifty_moves |
| KBNP v KP | `8/1p6/1bn5/8/P1K5/8/8/5k2 w - - 0 1` | black | 3 | engineD | 1.0 | 0.5 | checkmate | fifty_moves |
| KBNP v KP | `8/1p6/1bn5/8/P1K5/8/8/5k2 w - - 0 1` | black | 3 | random | 1.0 | 0.5 | checkmate | fifty_moves |
| KBNP v KP | `8/2B4p/5k2/8/8/1K2P3/6N1/8 w - - 0 1` | white | 3 | engine2 | 1.0 | 0.5 | checkmate | fifty_moves |
| KBNP v KP | `1b6/8/3p4/P6k/8/K7/7n/8 b - - 0 1` | black | 3 | engine2 | 1.0 | 0.5 | checkmate | fifty_moves |
| KBNP v KP | `8/8/3N4/p2Pk3/8/B5K1/8/8 w - - 0 1` | white | 2 | random | 1.0 | 0.5 | checkmate | fifty_moves |
| KBNP v KP | `8/8/3N4/p2Pk3/8/B5K1/8/8 w - - 0 1` | white | 3 | random | 1.0 | 0.5 | checkmate | fifty_moves |
| KBNP v KP | `8/8/3N4/p2Pk3/8/B5K1/8/8 w - - 0 1` | white | 3 | edge | 1.0 | 0.5 | checkmate | fifty_moves |
| KBNP v KP | `8/8/3N4/p2Pk3/8/B5K1/8/8 w - - 0 1` | white | 4 | random | 1.0 | 0.5 | checkmate | fifty_moves |
| KRBP v KBP | `4R3/5p2/7B/3b4/8/P7/8/1K5k w - - 0 1` | white | 4 | engineD | 1.0 | 0.5 | checkmate | fifty_moves |
| KRBP v KBP | `8/7k/1B6/6Pb/3p2r1/8/8/6K1 w - - 0 1` | black | 2 | engine2 | 1.0 | 0.5 | checkmate | fifty_moves |
| KRBP v KBP | `8/7k/1B6/6Pb/3p2r1/8/8/6K1 w - - 0 1` | black | 2 | engineD | 1.0 | 0.5 | checkmate | fifty_moves |
| KQP v KR | `8/8/8/2K5/6R1/2p5/qk6/8 w - - 0 1` | black | 2 | engine2 | 1.0 | 0.5 | checkmate | fifty_moves |
| KQP v KR | `8/8/8/2K5/6R1/2p5/qk6/8 w - - 0 1` | black | 2 | engineD | 1.0 | 0.5 | checkmate | fifty_moves |
| KQP v KR | `8/4R3/8/3p4/6q1/8/8/2k2K2 b - - 0 1` | black | 4 | engineD | 1.0 | 0.5 | checkmate | stalemate |
| KQP v KR | `8/3p4/8/8/1R6/8/5k2/Kq6 w - - 0 1` | black | 2 | engine2 | 0.5 | 0.0 | fifty_moves | checkmate |
| KQP v KR | `8/3p4/8/8/1R6/8/5k2/Kq6 w - - 0 1` | black | 2 | engineD | 0.5 | 0.0 | fifty_moves | checkmate |
| KQP v KR | `8/1r6/1PkQ4/8/8/8/8/3K4 b - - 0 1` | white | 2 | engine2 | 0.5 | 0.0 | fifty_moves | checkmate |
| KQP v KR | `8/1r6/1PkQ4/8/8/8/8/3K4 b - - 0 1` | white | 2 | engineD | 0.5 | 0.0 | fifty_moves | checkmate |
| KRNP v KN | `8/4K3/8/8/3R3N/8/4Pk2/7n b - - 0 1` | white | 2 | engine2 | 1.0 | 0.5 | checkmate | fifty_moves |
| KRNP v KN | `8/4K3/8/8/3R3N/8/4Pk2/7n b - - 0 1` | white | 2 | engineD | 1.0 | 0.5 | checkmate | fifty_moves |
| KRNP v KN | `8/4K3/8/8/3R3N/8/4Pk2/7n b - - 0 1` | white | 2 | edge | 1.0 | 0.5 | checkmate | fifty_moves |

### fixed term (after)

| set | cells | cells worse / better / same | positions | positions worse / better / same |
|---|---|---|---|---|
| **all** | 8220 | 19 / 360 / 7841 | 548 | 10 / 127 / 411 |
| KNNP v KP | 600 | 4 / 13 / 583 | 40 | 2 / 6 / 32 |
| KBBP v KP, same-coloured bishops | 600 | 0 / 3 / 597 | 40 | 0 / 3 / 37 |
| KBBP v KP, opposite-coloured bishops | 600 | 0 / 0 / 600 | 40 | 0 / 0 / 40 |
| KNNP v K | 600 | 0 / 8 / 592 | 40 | 0 / 7 / 33 |
| KBBP v K, same-coloured bishops | 450 | 0 / 5 / 445 | 30 | 0 / 3 / 27 |
| KBBP v K, opposite-coloured bishops | 450 | 0 / 0 / 450 | 30 | 0 / 0 / 30 |
| KBNP v KP | 450 | 2 / 5 / 443 | 30 | 1 / 3 / 26 |
| KBNP v K | 450 | 0 / 3 / 447 | 30 | 0 / 2 / 28 |
| KRP v KP | 600 | 0 / 23 / 577 | 40 | 0 / 12 / 28 |
| KRBP v KBP | 450 | 3 / 16 / 431 | 30 | 2 / 8 / 20 |
| KQ v K | 360 | 0 / 75 / 285 | 24 | 0 / 20 / 4 |
| KR v K | 360 | 0 / 121 / 239 | 24 | 0 / 24 / 0 |
| KQP v K | 450 | 0 / 6 / 444 | 30 | 0 / 3 / 27 |
| KRP v K | 450 | 0 / 25 / 425 | 30 | 0 / 11 / 19 |
| KRRP v KR | 450 | 0 / 14 / 436 | 30 | 0 / 6 / 24 |
| KQP v KR | 450 | 7 / 28 / 415 | 30 | 4 / 11 / 15 |
| KRNP v KN | 450 | 3 / 15 / 432 | 30 | 1 / 8 / 21 |
| depth 2 | 2740 | 17 / 301 / 2422 | 548 | 8 / 118 / 422 |
| depth 3 | 2740 | 0 / 11 / 2729 | 548 | 0 / 9 / 539 |
| depth 4 | 2740 | 2 / 48 / 2690 | 548 | 2 / 36 / 510 |
| defender engine2 | 1644 | 8 / 96 / 1540 | 548 | 8 / 84 / 456 |
| defender engineD | 1644 | 10 / 113 / 1521 | 548 | 10 / 94 / 444 |
| defender random | 1644 | 0 / 42 / 1602 | 548 | 0 / 38 / 510 |
| defender edge | 1644 | 1 / 59 / 1584 | 548 | 1 / 55 / 492 |
| defender mobility | 1644 | 0 / 50 / 1594 | 548 | 0 / 43 / 505 |

Cells where the fixed term (after) scored lower than classic (19):

| family | FEN | strong | depth | defender | classic | term | classic ended | term ended |
|---|---|---|---|---|---|---|---|---|
| KNNP v KP | `8/3K4/3n4/2P5/3p3k/8/8/4n3 w - - 0 1` | black | 2 | engine2 | 0.5 | 0.0 | fifty_moves | checkmate |
| KNNP v KP | `8/3K4/3n4/2P5/3p3k/8/8/4n3 w - - 0 1` | black | 2 | engineD | 0.5 | 0.0 | fifty_moves | checkmate |
| KNNP v KP | `n7/p7/6P1/4n3/8/8/5k2/1K6 w - - 0 1` | black | 2 | engine2 | 0.5 | 0.0 | fifty_moves | checkmate |
| KNNP v KP | `n7/p7/6P1/4n3/8/8/5k2/1K6 w - - 0 1` | black | 2 | engineD | 0.5 | 0.0 | fifty_moves | checkmate |
| KBNP v KP | `8/4k1b1/8/8/3n4/1p6/6P1/7K w - - 0 1` | black | 2 | engine2 | 1.0 | 0.5 | checkmate | fifty_moves |
| KBNP v KP | `8/4k1b1/8/8/3n4/1p6/6P1/7K w - - 0 1` | black | 2 | engineD | 1.0 | 0.5 | checkmate | fifty_moves |
| KRBP v KBP | `4R3/5p2/7B/3b4/8/P7/8/1K5k w - - 0 1` | white | 4 | engineD | 1.0 | 0.5 | checkmate | fifty_moves |
| KRBP v KBP | `8/7k/1B6/6Pb/3p2r1/8/8/6K1 w - - 0 1` | black | 2 | engine2 | 1.0 | 0.5 | checkmate | fifty_moves |
| KRBP v KBP | `8/7k/1B6/6Pb/3p2r1/8/8/6K1 w - - 0 1` | black | 2 | engineD | 1.0 | 0.5 | checkmate | fifty_moves |
| KQP v KR | `8/8/8/2K5/6R1/2p5/qk6/8 w - - 0 1` | black | 2 | engine2 | 1.0 | 0.5 | checkmate | fifty_moves |
| KQP v KR | `8/8/8/2K5/6R1/2p5/qk6/8 w - - 0 1` | black | 2 | engineD | 1.0 | 0.5 | checkmate | fifty_moves |
| KQP v KR | `8/4R3/8/3p4/6q1/8/8/2k2K2 b - - 0 1` | black | 4 | engineD | 1.0 | 0.5 | checkmate | stalemate |
| KQP v KR | `8/3p4/8/8/1R6/8/5k2/Kq6 w - - 0 1` | black | 2 | engine2 | 0.5 | 0.0 | fifty_moves | checkmate |
| KQP v KR | `8/3p4/8/8/1R6/8/5k2/Kq6 w - - 0 1` | black | 2 | engineD | 0.5 | 0.0 | fifty_moves | checkmate |
| KQP v KR | `8/1r6/1PkQ4/8/8/8/8/3K4 b - - 0 1` | white | 2 | engine2 | 0.5 | 0.0 | fifty_moves | checkmate |
| KQP v KR | `8/1r6/1PkQ4/8/8/8/8/3K4 b - - 0 1` | white | 2 | engineD | 0.5 | 0.0 | fifty_moves | checkmate |
| KRNP v KN | `8/4K3/8/8/3R3N/8/4Pk2/7n b - - 0 1` | white | 2 | engine2 | 1.0 | 0.5 | checkmate | fifty_moves |
| KRNP v KN | `8/4K3/8/8/3R3N/8/4Pk2/7n b - - 0 1` | white | 2 | engineD | 1.0 | 0.5 | checkmate | fifty_moves |
| KRNP v KN | `8/4K3/8/8/3R3N/8/4Pk2/7n b - - 0 1` | white | 2 | edge | 1.0 | 0.5 | checkmate | fifty_moves |

## Match equal_depth_2: mopup-d2 vs classic-d2 (256 games)

| W | D | L | score | Elo (arena) | arena 95% | Elo (paired) | paired 95% | illegal/exceptions |
|---|---|---|---|---|---|---|---|---|
| 114 | 34 | 108 | 0.5117 | +8.1 | [-31.5, +48.0] | +8.1 | [+0.7, +15.6] | 0 |

Terminations: {'checkmate': 222, 'threefold_repetition': 18, 'insufficient_material': 5, 'fifty_moves': 9, 'stalemate': 2}

Reach of the term: {'games_where_term_was_active_at_some_ply': 112, 'opening_pairs_with_different_move_lists': 71, 'opening_pairs_where_a_scored_other_than_1_of_2': 8}

Opening pairs whose result changed: 8 (7 favour the fixed term, 1 favour classic).

| opening | fixed as White | classic as White | pair score of fixed (of 2) | favours |
|---|---|---|---|---|
| 10 | 1-0 checkmate (133 plies) | 1/2-1/2 insufficient_material (222 plies) | 1.5 | mopup |
| 15 | 1/2-1/2 fifty_moves (218 plies) | 0-1 checkmate (130 plies) | 1.5 | mopup |
| 43 | 1-0 checkmate (141 plies) | 1/2-1/2 fifty_moves (215 plies) | 1.5 | mopup |
| 46 | 1/2-1/2 fifty_moves (197 plies) | 1-0 checkmate (149 plies) | 0.5 | classic |
| 61 | 1-0 checkmate (131 plies) | 1/2-1/2 fifty_moves (288 plies) | 1.5 | mopup |
| 69 | 1/2-1/2 fifty_moves (191 plies) | 0-1 checkmate (94 plies) | 1.5 | mopup |
| 86 | 1-0 checkmate (169 plies) | 1/2-1/2 fifty_moves (243 plies) | 1.5 | mopup |
| 101 | 1/2-1/2 fifty_moves (250 plies) | 0-1 checkmate (154 plies) | 1.5 | mopup |

Cross-check (sum over changed pairs of pair score - 1 equals points - games/2): {'sum_over_changed_pairs_of_pair_score_minus_1': 3.0, 'points_minus_half_games': 3.0, 'holds': True}

Openings where the fixed term and the first version scored differently against classic: 0

## Match equal_depth_3: mopup-d3 vs classic-d3 (256 games)

| W | D | L | score | Elo (arena) | arena 95% | Elo (paired) | paired 95% | illegal/exceptions |
|---|---|---|---|---|---|---|---|---|
| 103 | 51 | 102 | 0.502 | +1.4 | [-36.8, +39.6] | +1.4 | [-1.3, +4.0] | 0 |

Terminations: {'checkmate': 205, 'threefold_repetition': 36, 'fifty_moves': 7, 'insufficient_material': 8}

Reach of the term: {'games_where_term_was_active_at_some_ply': 97, 'opening_pairs_with_different_move_lists': 46, 'opening_pairs_where_a_scored_other_than_1_of_2': 1}

Opening pairs whose result changed: 1 (1 favour the fixed term, 0 favour classic).

| opening | fixed as White | classic as White | pair score of fixed (of 2) | favours |
|---|---|---|---|---|
| 44 | 1/2-1/2 fifty_moves (243 plies) | 0-1 checkmate (162 plies) | 1.5 | mopup |

Cross-check (sum over changed pairs of pair score - 1 equals points - games/2): {'sum_over_changed_pairs_of_pair_score_minus_1': 0.5, 'points_minus_half_games': 0.5, 'holds': True}

Openings where the fixed term and the first version scored differently against classic: 0

## Match nodes_5000: mopup-n5000 vs classic-n5000 (256 games)

| W | D | L | score | Elo (arena) | arena 95% | Elo (paired) | paired 95% | illegal/exceptions |
|---|---|---|---|---|---|---|---|---|
| 109 | 38 | 109 | 0.5 | +0.0 | [-39.4, +39.4] | +0.0 | [+0.0, +0.0] | 0 |

Terminations: {'fifty_moves': 10, 'insufficient_material': 14, 'checkmate': 218, 'threefold_repetition': 12, 'ply_cap': 2}

Reach of the term: {'games_where_term_was_active_at_some_ply': 100, 'opening_pairs_with_different_move_lists': 58, 'opening_pairs_where_a_scored_other_than_1_of_2': 0}

Opening pairs whose result changed: 0 (0 favour the fixed term, 0 favour classic).

Cross-check (sum over changed pairs of pair score - 1 equals points - games/2): {'sum_over_changed_pairs_of_pair_score_minus_1': 0, 'points_minus_half_games': 0.0, 'holds': True}

Openings where the fixed term and the first version scored differently against classic: 0

## Endgame conversion (strong side mates within the fifty-move rule)

| endgame | depth | defender | evaluation | mated | mean half-moves | failures |
|---|---|---|---|---|---|---|
| KQ vs K | 2 | random | classic | 13/24 | 51.8 | {'fifty_moves': 11} |
| KQ vs K | 2 | random | mopup_v1 | 24/24 | 19.5 | {} |
| KQ vs K | 2 | random | mopup | 24/24 | 19.5 | {} |
| KQ vs K | 2 | edge | classic | 7/24 | 39.9 | {'fifty_moves': 17} |
| KQ vs K | 2 | edge | mopup_v1 | 24/24 | 21.9 | {} |
| KQ vs K | 2 | edge | mopup | 24/24 | 21.9 | {} |
| KQ vs K | 2 | mobility | classic | 4/24 | 49.5 | {'fifty_moves': 20} |
| KQ vs K | 2 | mobility | mopup_v1 | 24/24 | 22 | {} |
| KQ vs K | 2 | mobility | mopup | 24/24 | 22 | {} |
| KQ vs K | 2 | engine2 | classic | 4/24 | 36.5 | {'fifty_moves': 20} |
| KQ vs K | 2 | engine2 | mopup_v1 | 24/24 | 22 | {} |
| KQ vs K | 2 | engine2 | mopup | 24/24 | 22 | {} |
| KQ vs K | 2 | engineD | classic | 4/24 | 36.5 | {'fifty_moves': 20} |
| KQ vs K | 2 | engineD | mopup_v1 | 24/24 | 22 | {} |
| KQ vs K | 2 | engineD | mopup | 24/24 | 22 | {} |
| KQ vs K | 3 | random | classic | 24/24 | 15.3 | {} |
| KQ vs K | 3 | random | mopup_v1 | 24/24 | 12.4 | {} |
| KQ vs K | 3 | random | mopup | 24/24 | 12.4 | {} |
| KQ vs K | 3 | edge | classic | 24/24 | 18.8 | {} |
| KQ vs K | 3 | edge | mopup_v1 | 24/24 | 13.3 | {} |
| KQ vs K | 3 | edge | mopup | 24/24 | 13.3 | {} |
| KQ vs K | 3 | mobility | classic | 24/24 | 16.6 | {} |
| KQ vs K | 3 | mobility | mopup_v1 | 24/24 | 13.2 | {} |
| KQ vs K | 3 | mobility | mopup | 24/24 | 13.2 | {} |
| KQ vs K | 3 | engine2 | classic | 24/24 | 16.6 | {} |
| KQ vs K | 3 | engine2 | mopup_v1 | 24/24 | 13.4 | {} |
| KQ vs K | 3 | engine2 | mopup | 24/24 | 13.4 | {} |
| KQ vs K | 3 | engineD | classic | 24/24 | 16.3 | {} |
| KQ vs K | 3 | engineD | mopup_v1 | 24/24 | 13.7 | {} |
| KQ vs K | 3 | engineD | mopup | 24/24 | 13.7 | {} |
| KR vs K | 2 | random | classic | 9/24 | 45.2 | {'fifty_moves': 15} |
| KR vs K | 2 | random | mopup_v1 | 24/24 | 21.2 | {} |
| KR vs K | 2 | random | mopup | 24/24 | 21.2 | {} |
| KR vs K | 2 | edge | classic | 2/24 | 3 | {'fifty_moves': 22} |
| KR vs K | 2 | edge | mopup_v1 | 24/24 | 37.2 | {} |
| KR vs K | 2 | edge | mopup | 24/24 | 37.2 | {} |
| KR vs K | 2 | mobility | classic | 5/24 | 9.4 | {'fifty_moves': 19} |
| KR vs K | 2 | mobility | mopup_v1 | 23/24 | 38.3 | {'fifty_moves': 1} |
| KR vs K | 2 | mobility | mopup | 23/24 | 38.3 | {'fifty_moves': 1} |
| KR vs K | 2 | engine2 | classic | 2/24 | 3 | {'fifty_moves': 22} |
| KR vs K | 2 | engine2 | mopup_v1 | 21/24 | 43 | {'fifty_moves': 3} |
| KR vs K | 2 | engine2 | mopup | 21/24 | 43 | {'fifty_moves': 3} |
| KR vs K | 2 | engineD | classic | 2/24 | 3 | {'fifty_moves': 22} |
| KR vs K | 2 | engineD | mopup_v1 | 21/24 | 43 | {'fifty_moves': 3} |
| KR vs K | 2 | engineD | mopup | 21/24 | 43 | {'fifty_moves': 3} |
| KR vs K | 3 | random | classic | 23/24 | 25.8 | {'fifty_moves': 1} |
| KR vs K | 3 | random | mopup_v1 | 24/24 | 13.3 | {} |
| KR vs K | 3 | random | mopup | 24/24 | 13.3 | {} |
| KR vs K | 3 | edge | classic | 24/24 | 34.7 | {} |
| KR vs K | 3 | edge | mopup_v1 | 24/24 | 19.8 | {} |
| KR vs K | 3 | edge | mopup | 24/24 | 19.8 | {} |
| KR vs K | 3 | mobility | classic | 24/24 | 32.5 | {} |
| KR vs K | 3 | mobility | mopup_v1 | 24/24 | 13.7 | {} |
| KR vs K | 3 | mobility | mopup | 24/24 | 13.7 | {} |
| KR vs K | 3 | engine2 | classic | 24/24 | 25.9 | {} |
| KR vs K | 3 | engine2 | mopup_v1 | 24/24 | 19.5 | {} |
| KR vs K | 3 | engine2 | mopup | 24/24 | 19.5 | {} |
| KR vs K | 3 | engineD | classic | 24/24 | 31 | {} |
| KR vs K | 3 | engineD | mopup_v1 | 24/24 | 16.7 | {} |
| KR vs K | 3 | engineD | mopup | 24/24 | 16.7 | {} |

Pooled over the defenders:

| endgame | depth | evaluation | mated |
|---|---|---|---|
| KQ vs K | 2 | classic | 32/120 |
| KQ vs K | 2 | mopup_v1 | 120/120 |
| KQ vs K | 2 | mopup | 120/120 |
| KQ vs K | 3 | classic | 120/120 |
| KQ vs K | 3 | mopup_v1 | 120/120 |
| KQ vs K | 3 | mopup | 120/120 |
| KR vs K | 2 | classic | 20/120 |
| KR vs K | 2 | mopup_v1 | 113/120 |
| KR vs K | 2 | mopup | 113/120 |
| KR vs K | 3 | classic | 119/120 |
| KR vs K | 3 | mopup_v1 | 120/120 |
| KR vs K | 3 | mopup | 120/120 |

## Speed

```
{
 "positions": 1500,
 "positions_with_active_term": 0,
 "microseconds_per_call_best_of_repeats": {
  "classic": 12.04,
  "mopup": 25.58
 },
 "evaluation_overhead_percent": 112.4,
 "search_nodes_per_second_mixed_positions": {
  "classic": 29647,
  "mopup": 29160,
  "mopup_vs_classic_percent": -1.6
 },
 "search_nodes_per_second_won_endgames": {
  "classic": 36859,
  "mopup": 32805,
  "mopup_vs_classic_percent": -11.0
 }
}
```

## Known limitations

- The acceptance criterion 'zero positions worse than classic on the suite' is NOT met. After the fix 19 of 8,220 cells are worse (10 of 548 positions), against 95 cells (48 positions) for the first version; 360 cells are better (127 positions). Depth 2: 17 worse; depth 3: 0; depth 4: 2. The worse cells are listed with their FENs in the suite section.
- Every remaining worse cell was traced to its first divergence from the classic game (script output, not read off a table). None is the original defect (giving up the last pawn into a drawn minor-piece ending): that defect is gone, and the five positions of the issue now mate at the stated depths. KNNP v KP (2 positions): both games reach a position where the defender has promoted and the 'strong' side is already lost; the term is active for the opponent there and the two versions then defend differently (classic drew, the fixed term was mated). KBNP v KP, KRBP v KBP, KQP v KR, KRNP v KN (8 positions): the games diverge in positions where the strong side is far ahead and the root term is zero or small, and the fixed version fails to convert within the fifty-move rule (or stalemates once, KQP v KR at depth 4) where classic happened to mate. Any change of evaluation anywhere in the tree can change which of two roughly equal moves a depth-2 search plays, so a gate cannot remove this entirely; only weights or a different term could, which is out of scope here.
- A cap on the minor-piece bonus (below a pawn) was tried on the five positions before choosing the gate: four of the five still drew, so the gate was closed for minor pieces instead.
- With a queen or rook the term is unchanged from the first version, so its known weaknesses remain: king and rook against king at depth 2 is not fully converted against the engine defender (21/24 against engine2 and against the engine at the same depth, 23/24 against the mobility defender), and the term makes capturing the loser's last pawn attractive (the gate opens when it goes).
- Minor-piece-only endings (two bishops, bishop and knight) are now left to the classic evaluation, so the first version's gain with king, bishop and knight against king at depth 3 (reported by the reviewer of #50, 0/12 to 9/12) is given up; it was not re-measured here.
- The suite is a seeded sample (17 families, 548 positions), not exhaustive; its random placements include many positions that are drawn or lost for the strong side with either evaluation, which count as 'same'.
- The first version of the term is not re-run in the matches: its stored per-opening scores in results/mop-up-v1 are compared with the fixed term's by the script. In all three matches the per-opening scores are identical to the stored ones (the script reports 0 differing openings), so these matches measure no difference between the two versions; the suite and the five positions are what separate them.

## Provenance

```
{
 "term_commit": "5652b96",
 "first_version_commit": "10dd6c5",
 "workers": 3,
 "commands": [
  "run_mopup_experiment.py suite --versions classic,mopup_v1",
  "run_mopup_experiment.py suite --versions mopup",
  "run_mopup_experiment.py match --depth 2 --games 256 --workers 3",
  "run_mopup_experiment.py match --depth 3 --games 256 --workers 3",
  "run_mopup_experiment.py match --nodes 5000 --games 256 --workers 3",
  "run_mopup_experiment.py conversion-defenders --kinds classic,mopup_v1,mopup",
  "run_mopup_experiment.py speed"
 ],
 "default_unchanged_proof": "3000 seeded positions (1500 playouts, 1500 endgames incl. minor-piece, rook and queen endings): default evaluate and evaluate_classic identical to the tree at 10dd6c5, all ints; default engine move, score and node count identical at depth 1, 2, 3 and 3000 nodes on 600 of them; 40-game default-engine match (depth 2 vs 4000 nodes, 20 openings, both colours, 5044 plies) identical game for game. evaluate.py differs from 10dd6c5 only inside the mop-up section.",
 "speed_note": "measured on a loaded machine; nodes per second use CPU time; evaluation_overhead_percent is a micro-timing and noisy under load"
}
```

