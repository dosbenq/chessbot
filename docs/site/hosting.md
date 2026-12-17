# Hosting the site

The site is plain files under `site/` plus the engine, which is built, not committed
(`site/engine/` is git-ignored). `.github/workflows/pages.yml` builds the engine with
`sh scripts/build_wasm.sh site/engine` and publishes `site/` on GitHub Pages on every
push to `main`. The review screenshot folders (`site/*-shots/`) are left out.

## One-time setup

In the repository on GitHub: **Settings > Pages > Build and deployment > Source:
GitHub Actions**. Then run the workflow once (Actions > Deploy site to GitHub Pages >
Run workflow) or merge anything to `main`.

The site then lives at `https://<owner>.github.io/<repository>/`.

## Why a real address

Importing by username fetches games from the chess.com and Lichess public APIs in the
visitor's browser. Sandboxed previews (for example a page inside another app) block
requests to outside sites, so there only the PGN upload works.
