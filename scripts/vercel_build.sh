#!/bin/sh
# Build the site for Vercel (#268): fetch Stockfish (pinned, checksummed) into site/engine-sf for
# the analysis (#285), install Emscripten and uv if missing, build our own engine into site/engine
# (the Play page's opponent), and copy site/ without the review screenshots to _site/
# (vercel.json's outputDirectory). Run by Vercel on every deploy; also works locally.
set -eu
root=$(cd "$(dirname "$0")/.." && pwd)
cd "$root"

# First, and cheap: a checksum mismatch or an unreachable registry fails the deploy before the long build.
sh scripts/fetch_stockfish.sh site/engine-sf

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
# Internal pages (#364): the style guide and the board test page are for developers, not visitors.
rm -f _site/styleguide.html _site/board.html
# The lessons as plain pages, linked and in the sitemap (#394).
node scripts/build_lesson_pages.mjs _site
# What search engines and link previews read (#393).
node scripts/check_pages.mjs _site
ls _site/engine _site/engine-sf
