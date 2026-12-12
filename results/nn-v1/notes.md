## Evaluation range versus mate scores

The engine's mate constant is 30000 and a score counts as a forced mate above 30000 - 128 = 29872. The network's output cannot exceed about +-20000 even in theory, and the largest absolute evaluation seen on any position of the 1280 games played here (the position after every move, about 125,000 positions; search-leaf positions were not logged) was 5288 cp. So the network cannot collide with the mate threshold, and no clamp was used.

## Qualitative look (own runs)

Every neural win and every neural loss was a checkmate; draws are a small share (about 8% of games) and come from repetition, the fifty-move rule or the ply cap. Games last about 93 to 103 plies on average. The neural player scores about as well or better as Black than as White (equal nodes: 0.664 as White, 0.680 as Black). At N = 20000 neural losses are longer than neural wins (113 against 90 plies on average), i.e. when it loses, it usually loses a long game. Individual lost games were not inspected move by move in these runs, so a tempo artefact (the network gives the side to move a larger bonus than its pull request states) was not looked for beyond these statistics; the reviewer looked further, see below.
