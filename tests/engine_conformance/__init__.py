"""Independent, black-box conformance suite for any ``Player`` that claims to
search ``N`` plies.

Written from the specification only (issues #22 and #1, and
``chessbot/player.py``), never from the engine's code.  Every expected answer
is proven by the brute-force solver in :mod:`.oracle`, never taken from memory
or from another engine.
"""
