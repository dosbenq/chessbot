# Being found in search

What search engines and link previews read is in the head of each page, `site/sitemap.xml` and
`site/robots.txt`. `node scripts/check_pages.mjs` checks all of it, and the test suite and every
deploy run that.

## The rules

- **Public pages** (the start page, practice, openings, middlegame, endgames, game review, analysis board, play,
  privacy) each have their own title and description, name their main address with `canonical`, and are in the
  sitemap. The title begins with the name the page has in the menu.
- **Pages that show only the player's own data** (report, plan, find the move) and the live view, a demonstration
  with made-up games, say `noindex` and are not in the sitemap: a visitor from a search would find them empty. They
  still have social tags, so a shared link shows a preview.
- **`lessons.html` and `move.html`** only pass a visitor on. They say `noindex` and need no social tags.
- Say only what the page does. Some pages add " · Gapfinder" to their title when they load; the others have it in
  the file.

- **The lessons as pages to read** (`openings/<id>.html`, `endgames/<id>.html`) are written at build time by
  `scripts/build_lesson_pages.mjs` from the same files as the interactive lessons, linked from the openings and
  endgames pages and added to the sitemap. They are not in `site/`; a new lesson gets its page by itself. To look at
  them, copy `site/` to a folder outside the repository and run the script on that folder.

A new page fails the check until it has these tags and is either in the sitemap or marked `noindex`.

## Google and Bing

The product owner does this once, signed in to their own accounts.

1. [Google Search Console](https://search.google.com/search-console): add a property of the type **Domain** for
   `gapfinderchess.com`. Google shows a TXT record. Add it in Vercel under the domain's DNS records (name `@`,
   type `TXT`), then press Verify.
2. In Search Console, open **Sitemaps** and submit `https://gapfinderchess.com/sitemap.xml`.
3. [Bing Webmaster Tools](https://www.bing.com/webmasters): choose **Import from Google Search Console**. It takes
   the verified site and its sitemap along.
