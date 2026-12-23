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

## The address

The site's address is `https://gapfinderchess.com`, bought through Vercel and attached to the project;
`www.gapfinderchess.com` redirects to it. The first address, `gapfinder-murex.vercel.app`, sends every page to
the same page there (307, `redirects` in `vercel.json`). Preview links are not affected.

A browser keeps saved data under the address it was saved at, so the old address still serves one page itself,
`move.html`. A visitor sent on from there is offered to bring their data over (`site/js/app/moved.js`).

**The domain is bought for one year, to December 2027.** The redirect is a temporary one on purpose: browsers do not
remember it, so the old address can take over again. Before the domain lapses, or the old address sends visitors to
whoever owns the domain next, remove `redirects` from `vercel.json`, delete `site/move.html` and
`site/js/app/moved.js` with their lines in `site/js/nav/nav.js`, and put the old address back wherever
`gapfinderchess.com` stands. If the domain is renewed to be kept, set `permanent` to `true`: search engines then
move everything to the new address for certain.

## Why a real address

Importing by username fetches games from the chess.com and Lichess public APIs in the
visitor's browser. Sandboxed previews (for example a page inside another app) block
requests to outside sites, so there only the PGN upload works.

## Building locally

`sh scripts/vercel_build.sh` gives the same `_site/` folder. Serve it with any static
server, for example `python3 -m http.server -d _site`.

## Visitor counts

Vercel Web Analytics is on for the `gapfinder` project (#390). `site/js/app/measure.js` loads its
script from the shared header, on the live site and previews only, and cuts every address to its
path before it is sent. See the numbers under **Analytics** in the project's Vercel dashboard.

On the free plan it counts page views only, up to 50,000 a month, and shows the last month. Views of
`report.html` are the nearest thing to "finished an import": they also include returning visits and
visits without results. Visitors are told apart for 24 hours, so returning visitors are not known.
What visitors are told is in `site/privacy.html`; change both together.
