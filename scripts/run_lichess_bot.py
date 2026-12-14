"""Play the compiled core on Lichess as a bot account. See docs/lichess.md.

    uv run python scripts/run_lichess_bot.py check
    uv run python scripts/run_lichess_bot.py upgrade                 # prints what it would do; changes nothing
    uv run python scripts/run_lichess_bot.py run
    uv run python scripts/run_lichess_bot.py challenge SOMEBODY --time 180 --increment 2

The token comes from LICHESS_BOT_TOKEN or from the token file, never from an argument.
"""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from chessbot.lichess.cli import main  # noqa: E402

if __name__ == "__main__":
    sys.exit(main())
