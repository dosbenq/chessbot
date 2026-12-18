#!/bin/sh
# Fetch the Stockfish the website analyses with (#285) into site/engine-sf/ (git-ignored).
#
#   sh scripts/fetch_stockfish.sh [OUT_DIR]        (default site/engine-sf)
#
# The official `stockfish` npm package (nmrugg/stockfish.js, GPL-3.0), lite single-threaded
# WebAssembly build. The version and the tarball's checksum are pinned below; a download that
# does not match is refused and nothing is written. Skips the download when OUT_DIR already
# holds this version. Needs curl, tar and sha512sum (or shasum). See docs/site/stockfish.md.
set -eu
root=$(cd "$(dirname "$0")/.." && pwd)
out=${1:-$root/site/engine-sf}

VERSION=19.0.2
# npm's "integrity" of the tarball (sha512, hex). To bump: change both lines, then run this script.
SHA512=d3b4bc292e35bbb2db865237720765fffcde26d064f7fba5dd0d8521df605973515c2a0d9f70fe894469f03c580c466d5e1af1f2593a31e651fe3838ebf78a20
FILES="stockfish-19-lite-single.js stockfish-19-lite-single.wasm"
URL="https://registry.npmjs.org/stockfish/-/stockfish-$VERSION.tgz"

if [ -f "$out/VERSION" ] && [ "$(cat "$out/VERSION")" = "$VERSION" ] \
    && [ -f "$out/stockfish.js" ] && [ -f "$out/stockfish.wasm" ] && [ -f "$out/Copying.txt" ]; then
    echo "fetch_stockfish.sh: Stockfish $VERSION already in $out"
    exit 0
fi

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
echo "fetch_stockfish.sh: downloading stockfish@$VERSION"
curl -fsSL --retry 3 -o "$work/sf.tgz" "$URL"

if command -v sha512sum >/dev/null 2>&1; then got=$(sha512sum "$work/sf.tgz" | cut -d' ' -f1)
else got=$(shasum -a 512 "$work/sf.tgz" | cut -d' ' -f1); fi
if [ "$got" != "$SHA512" ]; then
    echo "fetch_stockfish.sh: checksum mismatch for stockfish-$VERSION.tgz" >&2
    echo "  expected $SHA512" >&2
    echo "  got      $got" >&2
    exit 1
fi

mkdir -p "$work/x"
tar -xzf "$work/sf.tgz" -C "$work/x" $(for f in $FILES; do printf 'package/bin/%s ' "$f"; done) package/Copying.txt

mkdir -p "$out"
# The loader finds its .wasm by its own file name, so both files keep matching names.
cp "$work/x/package/bin/stockfish-19-lite-single.js" "$out/stockfish.js"
cp "$work/x/package/bin/stockfish-19-lite-single.wasm" "$out/stockfish.wasm"
cp "$work/x/package/Copying.txt" "$out/Copying.txt"
printf '*\n!.gitignore\n' > "$out/.gitignore"
echo "$VERSION" > "$out/VERSION"
echo "fetch_stockfish.sh: wrote $(ls "$out" | tr '\n' ' ')"
