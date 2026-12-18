#!/bin/sh
# Build the site for Vercel (#268): install Emscripten and uv if missing, build the engine
# into site/engine, and copy site/ without the review screenshots to _site/ (vercel.json's
# outputDirectory). Run by Vercel on every deploy; also works locally.
set -eu
root=$(cd "$(dirname "$0")/.." && pwd)
cd "$root"

if ! command -v em++ >/dev/null 2>&1 && [ -z "${EMSDK:-}" ]; then
    # Vercel restores .emsdk from its build cache, sometimes only in part (#282): reuse it
    # when it holds the emsdk script, otherwise start again from a fresh clone.
    if [ ! -f .emsdk/emsdk ] || [ ! -f .emsdk/emsdk.py ]; then
        rm -rf .emsdk
        git clone --depth 1 https://github.com/emscripten-core/emsdk.git .emsdk
    fi
    sh ./.emsdk/emsdk install latest
    sh ./.emsdk/emsdk activate latest
    EMSDK="$root/.emsdk"
    export EMSDK
fi

if ! command -v uv >/dev/null 2>&1; then
    curl -LsSf https://astral.sh/uv/install.sh | sh
    PATH="$HOME/.local/bin:$HOME/.cargo/bin:$PATH"
    export PATH
fi
uv sync --no-dev

sh scripts/build_wasm.sh site/engine

rm -rf _site
mkdir -p _site
cp -r site/. _site/
find _site -maxdepth 1 -type d -name '*-shots' -exec rm -rf {} +
ls _site/engine
