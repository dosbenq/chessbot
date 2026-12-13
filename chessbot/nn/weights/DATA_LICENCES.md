# Data licences for trained weights

This file covers networks trained on **Leela Chess Zero's open training data**, converted
by `scripts/build_lc0_data.py` (issue #80). The weights shipped before that data was used
(`eval_net.npz`) were trained on the Lichess evaluation database; their source is recorded
in `PROVENANCE.json`, not here.

## Source

- Project: Leela Chess Zero (`https://lczero.org`).
- Files: the self-play training data published at
  `https://storage.lczero.org/files/training_data/` (for example the `test80` directory).
  Each file is a tar of gzip members, one game each, in Leela's record format version 6.
- What this repository does with it: it reads the files in memory, derives the position
  (piece placement, side to move) and Leela's search value and game result for that
  position, and writes them as training rows. It does not redistribute the original
  files. The only original records in the repository are a few real positions in
  `tests/lc0_fixture/`, kept for the tests together with the licence notice.

## Licence

The server states, in the `LICENSE.txt` that sits next to the files (quoted verbatim, and
copied beside the test fixture):

> This collection of training data for Leela Chess Zero is made available under the Open
> Database License: http://opendatacommons.org/licenses/odbl/1.0/. Any rights in
> individual contents of the database are licensed under the Database Contents License:
> http://opendatacommons.org/licenses/dbcl/1.0/

So:

- the collection (the database) is under the **Open Database License (ODbL) 1.0**, and
- the individual contents are under the **Database Contents License (DbCL) 1.0**.

The licence texts are at the two addresses above and are not repeated here. This file
does not interpret them: which of their conditions (attribution, share-alike, keeping the
licence open) reach a trained network, and what a release has to do about them, is a
decision for the humans who publish the network, taken from the licence texts themselves.

## Attribution text

Any network trained on this data, and any page or file that presents it, should carry:

> Trained with data derived from Leela Chess Zero's open training data
> (https://lczero.org), which is made available under the Open Database License
> (http://opendatacommons.org/licenses/odbl/1.0/); rights in its individual contents are
> licensed under the Database Contents License
> (http://opendatacommons.org/licenses/dbcl/1.0/).

## What a weights file must record

Weights trained on this data **must name it in their provenance** (the `PROVENANCE.json`
that sits beside the weights): the source (Leela Chess Zero training data, the file names
or the directory and date range used), this licence notice, the converter command with
its flags, and the number of positions used. A network that mixes this data with the
Lichess data names both.
