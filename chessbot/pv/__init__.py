"""An experimental second engine design: a policy-and-value network searched by batched PUCT.

A pilot (issue #98).  Nothing here is imported by ``chessbot.engine``, ``chessbot.nn.infer`` or the
arena's default paths.  ``encoding`` and ``search`` need only NumPy and python-chess; ``network``,
``player`` and the training script need PyTorch (the ``train`` dependency group) and are imported
explicitly by whoever wants them.
"""
