# Design language

Stage 1 of #179 (story CB-1). This is the design foundation for the gap-finding
site. Every later UI story (board, arrows, report, drills) uses only the tokens in
`site/css/tokens.css` and follows the rules below literally. If a rule here is
missing or wrong, change this document and the tokens first, in their own pull
request; do not add a local value.

* Tokens: `site/css/tokens.css` (custom properties, light and dark, reduced motion).
* Base styles and primitives: `site/css/base.css`.
* Living reference: `site/styleguide.html`. Open it straight from disk; there is no
  build step. It reads every value from the tokens at run time, so it cannot drift.
* Assets: `site/assets/fonts/`, `site/assets/pieces/chessnut/`, each with its licence.

## Principles

1. **Calm.** Neutral surfaces, one accent, no decoration. Nothing blinks, bounces,
   pulses or asks for attention it has not earned. A screen at rest is quiet.
2. **Precise.** Every size is on the 4 px grid, every colour is a token with a role,
   every number is tabular. Arrows meet square centres exactly. Nothing is "about
   right".
3. **Fast.** Input is answered on the next frame. Animation never delays input and
   any animation can be interrupted by the next action without a jump.
4. **Motion explains, never decorates.** A move slides so you can see where it went;
   a mark fades so you can see that it left. If a motion explains nothing, there is
   none. No entrance animations on page load, no parallax, no spring overshoot.
5. **The board is the hero.** It gets the most space, the richest colour and the
   finest detail. The chrome around it is low-contrast and steps back.

What we avoid on purpose: purple gradients, neon on black, cream paper with serif
and rust, generic blue-grey dashboards, and anything that looks like a copy of
Lichess (brown board). The default board is a green and cream one, by the product owner's choice (#317), with Cburnett pieces; the art is free, not chess.com's.

## Colour

Warm graphite neutrals (very low chroma, hue near 90°) and one **signal orange**
accent. The accent is used in small doses only: the primary button, the active
control, focus rings, progress, the current item in a list. Never as a large fill
and never for decoration.

Components use **role tokens only**. The raw values live in `tokens.css` and are
shown, both themes side by side, in the style guide.

| Role | Tokens | Rule |
|---|---|---|
| Surfaces | `--surface`, `--surface-raised`, `--surface-sunken`, `--surface-hover`, `--surface-pressed`, `--surface-inverse`, `--scrim` | Page is `--surface`. Anything that floats or groups is `--surface-raised` with a `--border`. Wells and tracks are `--surface-sunken`. Hover and press are translucent washes laid over whatever is underneath, never a new solid colour. |
| Ink | `--ink`, `--ink-muted`, `--ink-subtle`, `--ink-inverse` | Three levels only. Body text `--ink`; secondary text `--ink-muted`; captions, placeholders and metadata `--ink-subtle`. Never lower the opacity of text to make it lighter. |
| Lines | `--border`, `--border-strong`, `--divider` | 1 px. `--border` around cards and controls, `--border-strong` for inputs and kbd, `--divider` between rows inside a card. |
| Accent | `--accent`, `--accent-hover`, `--accent-ink`, `--on-accent`, `--accent-soft` | `--accent` is a fill, `--accent-ink` is the same idea used as text or an icon on a surface (it is darker in light mode so it passes 4.5:1). Text on an accent fill is `--on-accent`. |
| Status | `--success`, `--danger`, `--warning` and their `-soft` backgrounds | Text-safe on `--surface-raised` and on their own `-soft` background. Danger is crimson, deliberately a different hue from the orange accent. |
| Focus | `--focus` | The keyboard focus ring. |
| Board | `--board-light`, `--board-dark`, `--board-coord-on-light`, `--board-coord-on-dark` | Set by the board theme and dimmed in the dark UI. |
| Board highlights | `--hl-last-move`, `--hl-selected`, `--hl-check`, `--hl-hint`, `--hl-hover`, `--piece-shadow` | Translucent; laid over the square colour so they work on both squares and both themes. |
| Marks | `--mark-green`, `--mark-red`, `--mark-amber`, `--mark-blue`, `--mark-violet` | Arrows and rings. The same in both UI themes and both boards. |

### Themes

* **UI:** light is the default. `data-theme="dark"` on `<html>` forces dark;
  `data-theme="light"` forces light; with no attribute the system preference
  decides. A user's choice is stored by the app and written to `<html>` before first
  paint (see the inline script at the top of `styleguide.html`).
* **Board:** `green` (default, defined in `board.css`), `stone` and `tide`. Set `data-board="tide"` on the board or any
  ancestor; with no attribute the board is green. In the dark UI both board themes are dimmed by about 10% lightness so a
  bright board does not glare; the swap is automatic.

| Board | Light UI: light / dark square | Dark UI: light / dark square | Character |
|---|---|---|---|
| Green | `#eeeed2` / `#769656` | `#d4d4bb` / `#69864d` | The default: classic cream and green, with its own last-move tint and arrow green. |
| Stone | `#e8e4db` / `#a89d88` | `#cfcac0` / `#958a75` | Warm, neutral, quiet under every colour of mark. |
| Tide | `#dde6e4` / `#7a9c99` | `#c6d1cf` / `#6a8a87` | Cool sea-glass; for people who prefer a cool board. |

## Type

* **Instrument Sans** (variable, weight 400 to 700, width 75 to 100%) for all
  interface text. Display sizes (36 px and up) use `font-stretch: 88%` and tight
  tracking, which gives headings a precise, slightly condensed look.
* **JetBrains Mono** (variable) for everything compared digit by digit: moves in
  SAN, evaluations, ratings, clocks, FEN, square names in running text, token
  names. Always with `font-variant-numeric: tabular-nums slashed-zero` (the
  `.t-mono` class and `code` do this).

Both are self-hosted woff2 files (Latin, plus Latin Extended for Instrument Sans)
under `site/assets/fonts/`, so the site works offline from disk.

| Token | Size / line height (px) | Weight | Tracking | Use |
|---|---|---|---|---|
| `--text-5xl` | 64 / 64 | 600, width 88% | -0.03em | One display line per page at most |
| `--text-4xl` | 48 / 52 | 600, width 88% | -0.03em | Page title (`h1`) |
| `--text-3xl` | 36 / 40 | 600, width 88% | -0.03em | Big numbers (a rating, a score) |
| `--text-2xl` | 28 / 36 | 600 | -0.015em | Section title (`h2`) |
| `--text-xl` | 22 / 28 | 600 | -0.015em | Card title (`h3`) |
| `--text-lg` | 18 / 28 | 400 | 0 | Lead paragraph |
| `--text-md` | 16 / 24 | 400 | 0 | Body, inputs (16 px so phones do not zoom) |
| `--text-sm` | 14 / 20 | 400 or 500 | 0 | Secondary text, buttons, controls, tables |
| `--text-xs` | 12 / 16 | 400 to 600 | 0; 0.08em for upper-case labels | Captions, labels, overlines |

Rules: nothing smaller than 12 px; weights are 400, 500 and 600 only (700 is
reserved); upper case only for 12 px overline labels; line length for prose at most
68 characters (`--prose-max`); no italics in the interface.

## Space

A 4 px grid. Tokens are named by their multiple of 4:

| Token | `--space-1` | `-2` | `-3` | `-4` | `-5` | `-6` | `-8` | `-10` | `-12` | `-16` | `-20` | `-24` |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| px | 4 | 8 | 12 | 16 | 20 | 24 | 32 | 40 | 48 | 64 | 80 | 96 |

* Inside a control: 4 to 16. Between related items: 8 to 16. Card padding: 24
  (16 on phones). Between sections: 80 (64 on phones).
* Fixed heights are multiples of 4 as well: controls 32 (dense desktop only), 40
  (default), 48 (primary action on touch).

## Board pages

Added by #331. The board is the hero (principle 5), so on every page with a board it is as
large as the window allows, and the page uses the width of the screen instead of a 1200 px
column with empty margins. The tokens are in `tokens.css`; the classes are in `board.css`
(the header's part in `nav.css`). A page adopts them; it does not compute its own sizes.

| Token | Value | Meaning |
|---|---|---|
| `--header-h` | 64 px | The site header's row. |
| `--page-max` | 2400 px | How wide a board page gets. |
| `--gutter` | 16 px to 64 px (2.5vw) | The page's side margin, and the header's. |
| `--stage-gap` | 24 px to 48 px | Between the board and its side panel. |
| `--stage-pad-y` | 16 px to 32 px | Above and below the board. |
| `--board-min` | 288 px | The board stops shrinking with the window's height here. |
| `--board-max` | 1280 px | The largest a board ever gets. |
| `--panel-min` | 340 px | The side panel beside a board is never narrower. |
| `--panel-max` | 400 px to 960 px (40vw) | ...and grows with the screen up to this. |

* **`.page-wide`** on `<body>`: `--content-max` becomes `--page-max`, so the page's own
  container, the header and the footer all widen together, with `--gutter` at the sides.
* **`--board-fit`** is the window's height less the header, `--stage-pad-y` above and below,
  and `--board-chrome`: whatever the page puts above or below the board in the same column
  (the buttons under it, a caption, a page title that sits above it). It is defined on
  `.board-stage` and on `.board-fit`; set `--board-chrome` on that same element (an ancestor
  is too late, because the value is worked out where `--board-fit` is defined).
* **`.board-stage`** is the usual layout: the board on the left, its panel on the right.
  The board's side is `--board-size`, the smallest of `--board-fit`, `--board-max` and the
  width that still leaves the panel `--panel-min`. The panel takes the rest, up to
  `--panel-max`, and the pair is centred. Something beside the board in its column (an
  evaluation bar) is `--board-aside` wide. Under 900 px the two stack, and the board runs
  edge to edge with 8 px each side; what follows it keeps a 16 px margin.
* **Other layouts** (a list on the left, cards with a board each) put `.board-fit` on the
  element that holds the board and size the board column with
  `min(var(--board-fit), var(--board-max), calc(100% - ...))`.
* **Whole squares.** `.cb-board` rounds its own width down to a multiple of 8 px. Do not set
  `width` on the element that becomes the board; size its column instead. To let a board
  reach past its container's padding on a phone, put the negative margin on a wrapper.
* **Phones.** A board is the width of the screen less 8 px each side; the words around it
  keep the page's margin.
* **Large screens.** On a board page the text grows with the board, so the words beside it
  keep their proportion and its panel does not look empty. From 1700 x 960 (a 1920 x 1080
  screen) the sizes `sm` to `5xl` step up one notch (body text 16 to 17 px); from 2200 x 1200
  (2560 x 1440) two notches (body text 20 px, captions 14 px). Line heights stay on the 4 px grid.
* **The first screen.** Where a page has a heading above its first board (the report, the
  middlegame page), the first board still fits the first screen: the page's script measures
  where that board's column starts and sets `--first-fit`, the height left under it (never
  less than 320 px), and the page's CSS caps that one board with it. In windows up to 1100 px
  tall the heading above it is also set a size smaller.
* **Small laptops and tablets.** From 1000 px wide a page with a list beside its board
  (openings, endgames) keeps the list as a left column and puts the panel under the board, so
  the board is on the first screen.

Check a board page at 1280 x 800, 1440 x 900, 1920 x 1080, 2560 x 1440 and 390 x 844, light
and dark: `site/js/app/test/layout-shots.mjs` takes that matrix for the pages of #331 and
prints each board's side, the page's side margins and any sideways overflow.

## Shape and elevation

| Token | Value | Use |
|---|---|---|
| `--radius-xs` | 4 px | Tags, kbd, small chips |
| `--radius-sm` | 6 px | Buttons, inputs, the board's outer corners (`--radius-board`) |
| `--radius-md` | 10 px | Cards, popovers, menus |
| `--radius-lg` | 16 px | Panels, sheets, dialogs |
| `--radius-pill` | 999 px | Segmented controls, toggles |

Corners get rounder as things get bigger. Squares on the board are never rounded;
only the board's outer corners are, by clipping.

Elevation is subtle: a 1 px border does most of the work and a shadow only says
"this floats". `--shadow-1` for cards at rest, `--shadow-2` for menus and popovers,
`--shadow-3` for dialogs and sheets, `--shadow-board` for the board. In the dark UI
the shadows are darker and carry a faint light hairline on the top edge.

Layers (`--z-*`): inside the board, squares 0, highlights 1, pieces 2, hints 3,
marks 4, the dragged piece 10, the promotion picker 20. Page: header 100,
popover 200, dialog 300, toast 400.

## Focus and touch

* **Focus:** a 2 px `--focus` outline, 2 px outside the element
  (`outline-offset: var(--focus-offset)`), on `:focus-visible` only. A mouse click
  never shows a ring; the keyboard always does. Inputs use offset 0 and also turn
  their border `--focus`. Never remove an outline without this replacement.
* **On the board:** the focused square for keyboard play gets an inset ring of
  `--focus` 2 px wide inside the square (not outside, so it is not clipped by the
  board's rounded corners).
* **Touch targets:** every pointer target is at least 44 x 44 px
  (`--target-min`) on every device, even when it looks smaller; extend the hit
  area with a transparent pseudo-element (as `.btn::after` and `.seg button::after`
  do) rather than padding the visual. Primary actions on touch screens are 48 px
  tall (`--target-comfort`). Leave at least 8 px between neighbouring targets.
* Hover effects are an enhancement: everything must be usable without hover.

## Motion

Durations and curves, by job. Use the token, never a raw number.

| Token | Value | Job |
|---|---|---|
| `--dur-instant` | 0 ms | Lifting a piece, drag previews, committing an arrow that was previewed |
| `--dur-press` | 60 ms | Button press-down (1 px down) |
| `--dur-hover` | 90 ms | Hover in and out, colour changes |
| `--dur-fade-in` | 90 ms | A hint or mark appearing |
| `--dur-snap` | 140 ms | An illegal or cancelled drop gliding home |
| `--dur-fade` | 160 ms | Marks clearing |
| `--dur-move` | 180 ms | A piece moving between squares |
| `--dur-panel` | 240 ms | Panels, sheets, dialogs arriving |
| `--dur-panel-exit` | 180 ms | ...and leaving (exits are always faster) |
| `--dur-page` | 320 ms | Cross-fade between views |

| Curve | Value | Job |
|---|---|---|
| `--ease-standard` | `cubic-bezier(0.2, 0, 0, 1)` | Hover, colour, size changes |
| `--ease-move` | `cubic-bezier(0.22, 1, 0.36, 1)` | Piece moves: fast start, long settle, no overshoot |
| `--ease-snap` | `cubic-bezier(0.25, 1, 0.5, 1)` | Snap-back: firm, no overshoot |
| `--ease-enter` | `cubic-bezier(0.16, 1, 0.3, 1)` | Panels and things arriving |
| `--ease-exit` | `cubic-bezier(0.4, 0, 1, 1)` | Fades and things leaving |
| `--ease-in-out` | `cubic-bezier(0.65, 0, 0.35, 1)` | View changes where both ends are visible |

General rules:

* Animate only `transform` and `opacity`. Never animate layout properties, `filter`
  or `box-shadow` on the board.
* Nothing that follows the pointer animates. Ever.
* No overshoot, bounce or spring anywhere. Calm beats playful.
* Every animation can be interrupted: start the next one from the current
  on-screen position (read it from the running animation), never from the old
  end point, and never wait for the old one to finish.
* Nothing animates on first page load.

### Right and wrong

The one place where motion may celebrate (#372). `board/feedback.js` with `css/feedback.css` marks a move the page
has judged: both squares take the colour, and a badge pops on the corner of the square the piece went to, once the
piece has arrived. A wrong piece shakes for 380 ms. Only the last move of an exercise gets sparks and the lit edge,
so that finishing feels different from going on. Green and red here are fixed (`--fb-right`, `--fb-wrong`), because
the board looks the same in the light and dark UI. The tick and the cross carry the meaning without the colour.

Sounds follow the same moments: a knock as the piece arrives, the verdict 70 ms later. They are quiet, under half a
second to the ear, and never the only sign of anything. A page that uses them needs a visible way to turn them off.

### Reduced motion

When `prefers-reduced-motion: reduce` is set (or the app's own setting writes
`data-motion="reduce"` on `<html>`), the tokens change by themselves:
`--dur-move`, `--dur-snap`, `--dur-panel` and `--dur-panel-exit` become 0 ms (moves,
snap-backs and panels land at once), and `--dur-fade` and `--dur-page` become
100 ms. Fades stay because a change of opacity moves nothing. Code must read the
token at the moment it animates (as the style guide's demos do), so it follows a
change without a reload, and must treat 0 ms as "set the end state now", not as an
animation. `data-motion="full"` overrides the system setting if the user asks.

## Micro-interactions

Written so a builder can follow them literally. S is the side of one square in
CSS pixels; geometry tokens without a unit are multiples of S.

### Picking up and moving a piece

1. **Lift.** On `pointerdown` on a movable piece, in that handler, with no
   transition: the piece moves into the drag layer (`--z-board-drag`), centred
   under the pointer (under a finger: `--touch-lift` = 0.6 S higher, so the finger
   does not hide it). Read the board's rectangle here; again only when the page scrolls
   or resizes during the drag, and at the release.
2. **Lifted look.** The piece is drawn 1.1 times its size (1.5 under a finger), about its
   own centre: the size goes into the transform after the move, never into the CSS `scale`
   property, which would move the piece off the pointer. A contact shadow is drawn
   as a separate element under it: an ellipse `--shadow-width` (0.62 S) wide and
   `--shadow-height` (0.16 S) tall, filled with a radial gradient from
   `--piece-shadow` to transparent, its centre 0.08 S below the piece's base, moved
   with the same transform. It appears and disappears with the lift, in 0 ms. No `filter` on the piece itself.
   The original square keeps a ghost of the piece at `--ghost-opacity` (0.3).
3. **Follow.** On `pointermove`, write the transform directly (use the last
   coalesced event); no transition, no layout reads, no frame of delay.
4. **Target.** The square under the piece's centre gets an inset ring
   0.05 S wide in `--hl-hover`. Legal targets for the piece show as hints (below)
   from the moment of lift.
5. **Click or drag.** Less than `--drag-threshold` (4 px) of movement between down
   and up is a click: the piece drops straight back with no animation and becomes
   selected. Click-click moves are always available.
6. **Legal drop.** The piece lands on the square at once (it is already there);
   no settle animation. Sound and highlights update in the same frame.
7. **Illegal drop or Esc.** The piece glides from where it was released back to its
   square in `--dur-snap` (140 ms) with `--ease-snap`. The ghost disappears when it
   arrives.
8. **Moves not made by dragging** (a click-click move, the bot's reply, stepping
   through a game): the piece slides from its square to the target in `--dur-move`
   (180 ms) with `--ease-move`, whatever the distance. A captured piece fades out
   over the same 180 ms underneath the arriving piece. Castling moves king and rook
   together with the same timing. En passant removes the captured pawn the same way.

### Squares

* **Last move:** both squares get `--hl-last-move` laid over the square colour.
* **Selected piece:** its square gets `--hl-selected` (it replaces the last-move
  wash on that square).
* **Legal move to an empty square:** a dot `--dot-size` (0.3 S) across, centred,
  colour `--hl-hint`.
* **Legal capture:** a ring inside the square's edge, `--capture-ring-width`
  (0.09 S) wide, colour `--hl-hint`, drawn above the piece.
* **Check:** a radial glow on the king's square, `--hl-check` at the centre
  fading to 45% at 55% of the radius and to transparent at the edge.
* Hints appear with `--dur-fade-in` and disappear at once when the move is made.
* **Coordinates:** inside the corner squares, JetBrains Mono 600 at 0.2 S; ranks
  top-left of the a-file squares, files bottom-right of the first-rank squares,
  coloured `--board-coord-on-light` or `--board-coord-on-dark`.

### Arrows and rings

* **Drawing.** Right-button drag from one square to another (touch: press and hold
  `--touch-hold`, 300 ms, then drag). While drawing, a live preview at `--arrow-preview-opacity`
  (0.5) snaps to the square under the pointer: it always points from square centre
  to square centre, never to the pointer itself. Releasing commits it at
  `--arrow-opacity` (0.92) in `--dur-instant`: the preview simply becomes the
  arrow. Releasing on the start square makes a ring instead.
* **Colours by modifier**, read at release: none, `--mark-green`; Shift,
  `--mark-red`; Alt (Option), `--mark-blue`; Ctrl, `--mark-violet`. Green, red and
  blue follow the convention players know; the fourth is violet, not yellow, because
  yellow is the last-move wash.
* **Colours by page** (#419): green, the good move; red, a threat or a mistake; amber, another move or a square to look
  at. A page never draws blue: that is the player's own.
* **Where a line leads** (`js/board/linepreview.js`, #419): resting on the next move of an engine line draws one arrow.
  Resting on a later move opens a small board of that position beside it, never a stack of arrows.
* **Shape.** One arrow is one group whose opacity is set once (so the parts never
  overlap visibly); inside it, the body is a stroked path and the head a filled
  triangle, same colour:
  * body width `--arrow-width` = 0.17 S, round cap at the tail, round joins;
  * the tail starts at the centre of the start square;
  * the tip stops `--arrow-tip-inset` = 0.08 S before the centre of the target
    square, so the head's base (`--arrow-head-length` = 0.42 S back from the tip)
    lies exactly on the target square's near edge for straight moves;
  * the head is `--arrow-head-width` = 0.5 S across its base (about three body
    widths) with its three corners rounded by `--arrow-corner` = 0.03 S (draw the
    triangle shrunk by that much and stroke it with twice that width and round
    joins, so the outline lands on the true size);
  * **knight moves** bend once, at the centre of the square two steps along the long
    leg: long leg first, then the one-square leg into the head, with a round join.
  The reference implementation is `arrowGeometry()` in `styleguide.html`; copy it.
* **Rings:** a circle of radius `--ring-radius` = 0.44 S, stroke `--ring-width` =
  0.07 S, no fill, same colours and opacity as arrows.
* **Layering.** Arrows and rings sit above resting pieces and hints
  (`--z-board-marks`), translucent so pieces show through, and always under the
  piece being dragged.
* **Toggling.** Drawing an arrow or ring that already exists in the same colour
  removes it; in another colour it replaces it. At most one mark per
  from-to pair.
* **Clearing.** A left click anywhere on the board, or any move being made, clears
  all marks: they fade out together over `--dur-fade` (160 ms) with `--ease-exit`
  and are then removed. A new mark drawn during the fade is not affected by it.
* Marks scale with the board: store them as squares, never as pixels, and redraw
  in board units (an SVG with `viewBox="0 0 8 8"` does this for free).

### Controls

* **Buttons:** hover changes the background in `--dur-hover` with
  `--ease-standard`; pressing moves the button 1 px down in `--dur-press`. No
  colour flash on click. Disabled is 45% opacity and does not move.
* **Segmented controls:** the chosen option is a raised thumb (`--surface-raised`,
  `--shadow-1`) inside a sunken pill track. Switching is instant.
* **Panels and sheets** enter with `--dur-panel` and `--ease-enter` (a 100% slide
  plus fade) and leave with `--dur-panel-exit` and `--ease-exit`.
* **Links** keep a thin underline at 40% of the text colour, full colour on hover.

## Pieces

**Chessnut** by Alexis Luengas, from
`https://github.com/LexLuengas/chessnut-pieces`, licensed under the Apache License
2.0 (the licence text is `site/assets/pieces/chessnut/LICENSE.txt`). The twelve SVG
files are copied unmodified. It is a flat set with thick outlines: white pieces
stay readable on light squares and black pieces on dark ones, and the shapes stay
crisp from 24 px up. It was chosen over GPL sets (cburnett, merida) because this
repository carries no licence that would accept GPL artwork, and over the
non-commercial CC sets because the site may one day be offered more widely.

File names: colour (`w`, `b`) then piece (`K`, `Q`, `R`, `B`, `N`, `P`), as in
`wN.svg`.

## Fonts

| Family | Files | Licence | Source |
|---|---|---|---|
| Instrument Sans | `site/assets/fonts/instrument-sans/*.woff2` | SIL Open Font License 1.1 (`OFL.txt` beside it) | `@fontsource-variable/instrument-sans` 5.3.1 on npm, from Google Fonts |
| JetBrains Mono | `site/assets/fonts/jetbrains-mono/*.woff2` | SIL Open Font License 1.1 (`OFL.txt` beside it) | `@fontsource-variable/jetbrains-mono` 5.3.1 on npm, from Google Fonts |

## Contrast, checked

Computed with the WCAG 2 relative-luminance formula from the token values, by the
contrast section of `styleguide.html` (it reads the live tokens, so opening the page
re-checks them). Translucent tokens are composited over the colour beneath first.
Text must reach 4.5:1 and focus rings 3:1; every pair passes.

| Text | On | Light UI | Dark UI | Needs |
|---|---|---:|---:|---:|
| `--ink` | `--surface` | 15.82 | 15.98 | 4.5:1 |
| `--ink` | `--surface-raised` | 17.43 | 14.71 | 4.5:1 |
| `--ink` | `--surface-sunken` | 14.45 | 16.68 | 4.5:1 |
| `--ink-muted` | `--surface` | 6.81 | 8.12 | 4.5:1 |
| `--ink-muted` | `--surface-raised` | 7.50 | 7.47 | 4.5:1 |
| `--ink-muted` | `--surface-sunken` | 6.22 | 8.47 | 4.5:1 |
| `--ink-subtle` | `--surface` | 5.01 | 5.61 | 4.5:1 |
| `--ink-subtle` | `--surface-raised` | 5.52 | 5.16 | 4.5:1 |
| `--ink-subtle` | `--surface-sunken` | 4.58 | 5.86 | 4.5:1 |
| `--accent-ink` | `--surface` | 5.41 | 8.03 | 4.5:1 |
| `--accent-ink` | `--surface-raised` | 5.96 | 7.39 | 4.5:1 |
| `--accent-ink` | `--accent-soft` | 5.06 | 6.60 | 4.5:1 |
| `--on-accent` | `--accent` | 5.18 | 7.36 | 4.5:1 |
| `--on-accent` | `--accent-hover` | 6.20 | 8.30 | 4.5:1 |
| `--ink-inverse` | `--surface-inverse` | 15.82 | 15.98 | 4.5:1 |
| `--success` | `--surface-raised` | 5.95 | 7.97 | 4.5:1 |
| `--success` | `--success-soft` | 5.10 | 7.11 | 4.5:1 |
| `--danger` | `--surface-raised` | 6.04 | 6.27 | 4.5:1 |
| `--danger` | `--danger-soft` | 4.95 | 5.87 | 4.5:1 |
| `--warning` | `--surface-raised` | 5.93 | 9.15 | 4.5:1 |
| `--warning` | `--warning-soft` | 5.05 | 8.07 | 4.5:1 |
| `--focus` | `--surface` | 4.70 | 7.22 | 3:1 |
| `--focus` | `--surface-raised` | 5.18 | 6.64 | 3:1 |

Board legibility. Pieces and coordinates are given as contrast ratios. Highlights
and marks are translucent washes over a mid-tone square, where a luminance ratio
says little (no saturated colour reaches 3:1 against a mid-grey), so they are judged
by colour distance in OKLab (ΔE x 100) from the square underneath, with the ratio
in brackets for reference. Targets: at least 7 for washes and hints, 12 for arrows.
Every value meets its target. Piece fills are listed for information only: the
Chessnut outlines (black around white pieces, white detail inside black pieces)
carry the silhouette, which is why white on a light square still reads.

| Element | Board | Light UI, light sq. | Light UI, dark sq. | Dark UI, light sq. | Dark UI, dark sq. |
|---|---|---:|---:|---:|---:|
| White pieces | stone | 1.27:1 | 2.68:1 | 1.63:1 | 3.40:1 |
| White pieces | tide | 1.27:1 | 2.98:1 | 1.56:1 | 3.75:1 |
| Black pieces | stone | 16.55:1 | 7.84:1 | 12.86:1 | 6.17:1 |
| Black pieces | tide | 16.51:1 | 7.04:1 | 13.42:1 | 5.60:1 |
| Coordinates | stone | 5.85:1 | 6.19:1 | 5.67:1 | 5.25:1 |
| Coordinates | tide | 6.35:1 | 5.65:1 | 6.45:1 | 4.88:1 |
| Last move | stone | ΔE 7.8 (1.05:1) | ΔE 11.7 (1.42:1) | ΔE 8.0 (1.08:1) | ΔE 14.5 (1.63:1) |
| Last move | tide | ΔE 8.5 (1.05:1) | ΔE 14.2 (1.49:1) | ΔE 8.6 (1.06:1) | ΔE 16.7 (1.70:1) |
| Selected | stone | ΔE 11.8 (1.12:1) | ΔE 15.2 (1.51:1) | ΔE 11.3 (1.06:1) | ΔE 18.7 (1.80:1) |
| Selected | tide | ΔE 12.7 (1.12:1) | ΔE 18.7 (1.62:1) | ΔE 12.3 (1.03:1) | ΔE 21.8 (1.92:1) |
| Legal-move hint | stone | ΔE 14.2 (1.59:1) | ΔE 10.1 (1.48:1) | ΔE 12.7 (1.56:1) | ΔE 8.9 (1.44:1) |
| Legal-move hint | tide | ΔE 14.2 (1.59:1) | ΔE 9.5 (1.46:1) | ΔE 12.9 (1.56:1) | ΔE 8.4 (1.42:1) |
| Drag target ring | stone | ΔE 19.0 (1.88:1) | ΔE 13.3 (1.69:1) | ΔE 16.9 (1.82:1) | ΔE 11.6 (1.61:1) |
| Drag target ring | tide | ΔE 18.9 (1.88:1) | ΔE 12.4 (1.65:1) | ΔE 17.2 (1.84:1) | ΔE 10.9 (1.58:1) |
| Check (centre) | stone | ΔE 36.7 (3.30:1) | ΔE 22.5 (1.75:1) | ΔE 31.0 (2.67:1) | ΔE 20.1 (1.42:1) |
| Check (centre) | tide | ΔE 37.3 (3.32:1) | ΔE 25.2 (1.65:1) | ΔE 32.9 (2.80:1) | ΔE 23.6 (1.35:1) |
| Arrow green | stone | ΔE 37.1 (3.38:1) | ΔE 20.2 (1.85:1) | ΔE 30.9 (2.77:1) | ΔE 16.0 (1.52:1) |
| Arrow green | tide | ΔE 36.8 (3.36:1) | ΔE 16.5 (1.67:1) | ΔE 31.5 (2.85:1) | ΔE 12.8 (1.38:1) |
| Arrow red | stone | ΔE 34.3 (3.05:1) | ΔE 19.8 (1.63:1) | ΔE 28.6 (2.48:1) | ΔE 17.6 (1.33:1) |
| Arrow red | tide | ΔE 35.0 (3.07:1) | ΔE 22.9 (1.53:1) | ΔE 30.5 (2.59:1) | ΔE 21.5 (1.25:1) |
| Arrow blue | stone | ΔE 38.1 (3.30:1) | ΔE 25.6 (1.81:1) | ΔE 32.6 (2.70:1) | ΔE 23.2 (1.48:1) |
| Arrow blue | tide | ΔE 37.2 (3.28:1) | ΔE 20.9 (1.63:1) | ΔE 32.4 (2.78:1) | ΔE 18.9 (1.34:1) |
| Arrow violet | stone | ΔE 40.3 (3.63:1) | ΔE 28.3 (1.98:1) | ΔE 35.1 (2.97:1) | ΔE 26.0 (1.62:1) |
| Arrow violet | tide | ΔE 39.9 (3.62:1) | ΔE 25.8 (1.82:1) | ΔE 35.4 (3.07:1) | ΔE 23.9 (1.49:1) |

## How later stories use this

* Link `css/tokens.css` then `css/base.css` before any page CSS.
* Use only `var(--...)` values. A new value means a change to this document and to
  `tokens.css` first.
* The board (stage 5) reads geometry tokens with `getComputedStyle` and multiplies
  by the square size; it must not hard-code 0.17 or 180 ms.
* A page with a board follows "Board pages" above.
* Check your page in both UI themes, both board themes and with reduced motion on,
  at 1280 px and 390 px wide, before asking for review.

## Analysis pages

* **On one screen** (#418): at 1280 x 720 and up, the board, the evaluation bar, the step buttons, the moves and the
  engine's lines are in view together without scrolling. Headings and explanations give way first. The board does not
  move when any of it appears.
* **Marks are solid** (#419): a move's mark (book, best, good, ...) is drawn the same from the first look on. That it may
  still change is said in words ("First look"), never by fading it.
* **No blind variations** (#417): once a position is answered, the bar and the lines follow every move tried on it.
  Before that nothing of the engine is shown.
