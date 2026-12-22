# More games, analysed on request

Nothing on the site analyses or fetches games by itself. The always-on background
runner of CB-34 (#245) is gone, and with it the header pill. The Replay page lists
the player's other recent games and analyses one only when the player clicks it
(#273). Code: `site/js/app/background.js`, used by `site/js/replay/replay.js`.

## The list ("Not checked yet", under "Practise another game")

- Shown for an account import (chess.com or Lichess), taken from `report.player.site`
  and `.username` in the stored results. A PGN upload shows nothing and fetches nothing.
- The newest games up to the deep depth (200), fetched with the start page's importers,
  minus the games already stored. Each card shows how the game ended, opponent, date and
  colour (`site/js/gamelist/cards.js`, shared with the game review). A game whose tags do not
  say how it ended is read from its last position (`site/js/gamelist/result.js`), else it is "Unfinished".
- Cached in `localStorage["gapfinder.more.v1"]` as `{version, site, username, fetchedAt, pgns}`.
  A list younger than one hour is used as it is; an older one, or the Refresh button,
  fetches again. If a refresh fails the older list is shown with a note. If the browser
  has no room for the cache, the list still shows and is fetched again next visit.
- The cache holds every fetched game; the games already stored are subtracted each time
  the list is read, so it stays right after a game is analysed.

## Click to analyse

- One click analyses that one game in the engine worker at the foreground node count
  (`NODES_PER_POSITION` in `depth.js`; a node count, never time), with "Move n of m" and
  a bar on the row. The other rows are disabled while it runs; `createAnalyser().analyse`
  rejects with code `busy` if called anyway.
- When it finishes the game is merged with `mergeResults` and the results are written
  with one `saveResults`. If the browser cannot keep all stored games, the previous
  results are put back and the row says so (code `space`).
- A game with flagged moments opens in the replay view; one without stays in the list,
  marked "Analysed", with a note.

## Old keys

The header removes `gapfinder.background.v1`, `gapfinder.background.lock` and
`gapfinder.background.paused` on every page load (`removeStaleKeys` in `nav.js`).
