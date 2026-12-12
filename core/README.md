# chessbot-core

Stage 1 ports the classical Python engine to a standalone C++17 program.
Build from the repository root with a C++17 compiler on the path.

```sh
sh core/build.sh
```

The default executable is `core/chessbot-core`. Set `CXX` to select the compiler,
or give the build script a path as its first argument to change the output file.

Use `uci:core/chessbot-core@depth=3` or `uci:core/chessbot-core@nodes=5000`
in the Python arena. The engine has no runtime dependency on Python. We chose
an original move generator to preserve the reference generation order and keep
the build self-contained. The Python implementation remains the test oracle.
