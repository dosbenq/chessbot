"""Pytest wiring local to this package (pyproject.toml is off limits).

* Registers the ``slow`` marker.
* Tests marked ``slow`` are skipped unless ``CONFORMANCE_FULL=1`` is set, so the
  default ``uv run pytest -q`` stays fast.  (A marker alone excludes nothing.)

Environment knobs, read by ``test_conformance.py``:

``CONFORMANCE_PLAYER``  player spec to judge (default ``engine:depth=3``)
``CONFORMANCE_DEPTH``   claimed search depth when the spec has no ``depth=``
``CONFORMANCE_FULL=1``  run the slow checks and every stored position
"""

from __future__ import annotations

import os

import pytest


def pytest_configure(config):
    config.addinivalue_line("markers", "slow: deep conformance checks, only run with CONFORMANCE_FULL=1")


def pytest_collection_modifyitems(config, items):
    if os.environ.get("CONFORMANCE_FULL") == "1":
        return
    skip = pytest.mark.skip(reason="slow conformance check: set CONFORMANCE_FULL=1 to run")
    for item in items:
        if "slow" in item.keywords:
            item.add_marker(skip)
