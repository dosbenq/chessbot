"""Learned evaluation: the feature and target contract, and the training-data reader.

``features`` is imported at play time and needs only NumPy and python-chess.
``dataset`` reads the prepared arrays with NumPy; PyTorch is only imported lazily.
"""
