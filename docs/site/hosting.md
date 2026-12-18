# Hosting the site

The site is plain files under `site/` plus the engine, which is built, not committed
(`site/engine/` is git-ignored). It is hosted on Vercel (Hobby plan, static files only,
no server code). On every deploy Vercel runs `sh scripts/vercel_build.sh`, set in
`vercel.json`: it installs Emscripten and uv if they are missing, builds the engine with
`sh scripts/build_wasm.sh site/engine`, and copies `site/` without the review screenshot
folders (`site/*-shots/`) to `_site/`, which Vercel serves.

## One-time setup

In Vercel: **Add New > Project**, import this GitHub repository, keep the root directory
as the repository root and leave the framework preset as "Other". `vercel.json` supplies
the build command and output folder. Every push to `main` then deploys to production,
and every pull request gets its own preview link.

The first build takes a few minutes longer while Emscripten installs.

## Why a real address

Importing by username fetches games from the chess.com and Lichess public APIs in the
visitor's browser. Sandboxed previews (for example a page inside another app) block
requests to outside sites, so there only the PGN upload works.

## Building locally

`sh scripts/vercel_build.sh` gives the same `_site/` folder. Serve it with any static
server, for example `python3 -m http.server -d _site`.
