Spellscape desktop layout (from the approved design canvas)

Originator-reviewed design canvas (2026-12-02):
https://claude.ai/artifact/4CbEdTvqTYrDnCJtAei8ov (private; the spec below
is complete without it). Originator's architecture requirement, verbatim:
"we should ensure that when we send this directive we have it be DRY,
make reusable components where applicable, and largely split the desktop
and mobile paths at the top level".

ARCHITECTURE (do this first, it is the point of the directive)
1. Split desktop and mobile at the top level: one entry decides the shell
   once at startup (matchMedia min-width 1024px, re-evaluated on resize
   across the breakpoint) and mounts DesktopShell or MobileShell. The
   mobile UI keeps working exactly as today; no desktop rules leak into it.
2. Shared below the shells, never duplicated: data/state (deck, active
   deck, saved decks, filters, chat, auth, Scryfall queries), and reusable
   UI components used by both shells: CardTile (art, qty badge, copy
   diamonds, tap = add controls, hold = preview), AddControls (+/-),
   ColorFilter (W U B R G C M quick pips + Land button opening the
   8-toggle popover, real mana SVGs from assets/mana, no text labels),
   FormatSelect, AdvancedFilters, DeckRow, DeckCard, Modal/Drawer shell,
   ChatPanel (messages + composer + "$X of AI left this month" footer).
   Shells only arrange components.
3. Split app.js into ES modules by responsibility (state, api, components,
   shells, views). No build step required; native modules are fine on
   GitHub Pages. Keep the service worker cache list in sync.

DESKTOP VIEWS (>= 1024px)
- Sidebar (208px): brand + fanned-hand icon; Deck (count), Card search,
  My decks (count), Community (chevron; expands to Popular, Recent, Meta,
  Search sub-items with icons only when a Community view is open; light
  divider after the last sub-item), Account directly below. Active item:
  chip background, accent text, bold, inset 3px accent bar.
- Deck: title, format pill, summary line (cards, avg MV, price); right:
  Stats (opens right drawer), Export (opens modal), Deck chat toggle.
  Filter bar (search + AI button + ColorFilter + FormatSelect + Filters
  button with active-count badge). Group by mana value/type/color. Deck
  columns by mana value + Lands. Sideboard section below ("15 of 15",
  tap for move-to-main). Deck chat as a docked right panel with no header;
  AI-remaining text under the composer.
- Card search: works with or without an active deck. With one: "Adding to
  <deck> · change" (links to My decks), add controls on tap. Without one:
  "Browsing without a deck. Set an active deck to add cards.", no add
  controls or diamonds, hold still previews. Advanced filters panel:
  mana value chips, type (any of), subtype chips typeahead, set typeahead,
  shows the built Scryfall query, Clear filters.
- Stats drawer: avg MV, lands with advice, price, curve, types, color
  symbol counts, legality per format.
- Export modal with tabs: Image (Stacked/Grid, columns 1-12 stepper,
  include sideboard, preview, Save image, Copy image), Text (MTG Arena /
  plain list, Copy for Arena), Share link (publish to Community, link,
  Copy link). Reuse the existing image/text/share code.
- My decks: table with deck name, colors (mana SVGs), format, cards, last
  edited, actions (Active deck badge or "Set active", delete). Sort by
  name and last edited via header buttons with chevrons (faded up/down
  when sortable, up/down for direction, bold when active). Filters: color
  multi-select (deck must contain ALL selected; M = 2+ colors, C =
  colorless) and format select. "X of N decks". New deck, Import.
  The active deck is what Card search adds to.
- Community: Popular (most liked), Recent, Meta (P10 data; table of
  archetypes with share-of-field bars and Load sample list; show the
  magic.gg credit), Search (shared decks by name, creator, or card in the
  deck; color multi-select; format).
- Account: profile, AI usage bar, passkeys (add/remove, no-email-recovery
  note), Sign out.

RESIZABLE SIDE PANELS (originator: "any side panels (eg chat) should be
resizable"): the Deck chat panel and the Stats drawer (and any future
right-side panel) are resizable by dragging their left edge. Build it
once as a shared ResizablePanel component: a visible drag handle
(cursor col-resize, 8px hit area, hover highlight), min width 280px, max
50% of the viewport, keyboard-resizable (focusable handle, Left/Right
arrows step 16px), double-click resets to default (360px). Persist the
width per panel in localStorage (wrapped in try/catch). The main column
reflows; nothing overlaps. Desktop shell only.

RULES: theme tokens from styles.css (#12101c / #1b1828 / #252236 /
#3b3858 / #9b5de5 ...); no emoji or unicode icons (inline SVG); inputs
>= 16px font; touch targets >= 44px where touch is possible.
TESTS: Playwright at 1440x900 for each view + one regression run at
390x844 proving the mobile shell is unchanged; unit tests for the My decks
sort/filter logic and the ColorFilter query mapping.
Commit and push before deploying; report commit hashes and screenshots.
