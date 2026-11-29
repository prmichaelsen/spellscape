<!-- @scry.entry
id: design.spellscape-roadmap~f3a3978e
kind: design
status: active
weight: 0.8
tags: ["topic:spellscape", "spellscape", "topic:roadmap", "roadmap",
       "topic:mtg", "mtg", "scope:product", "product"]
summary: >
  Spellscape phased feature roadmap P0-P5. P0=MVP live today.
  P1=deck curve+color stats strip, BmC. P2=prices+legality+text
  view+recent decks. P3=diff+oracle text+print+export.
  P4=collection overlay+offline+accessibility.
  P5=accounts+sync+community (needs backend). Features gated by ?p=N
  URL parameter; p=2 enables P0+P1+P2 etc. Also: spellscape roadmap,
  launch phases, phase-gated features, MTG deck viewer roadmap,
  GitHub Pages static site features, Cloudflare Workers backend plan.
rationale: >
  Canonical record of what phases exist, what's in each, and which
  features need a backend. Future wakes pick up from here.
applies: >
  planning Spellscape features, deciding what goes in a phase,
  checking if a feature needs a server, building the next phase
seeded_questions:
  - "What is in Spellscape P1?"
  - "Which Spellscape features need a backend?"
  - "Spellscape phased roadmap"
  - "What is the default phase for Spellscape?"
@scry.entry.end -->

# Spellscape — Feature Roadmap

Phases are cumulative: `?p=2` enables P0 + P1 + P2.
Default (no parameter) = P0. `DEFAULT_PHASE` constant in `app.js`
controls when to graduate the public default.

---

## P0 — MVP (live today)

**Goal:** a working Arena deck viewer anyone can use.

| Feature                                                           | Backend? |
|-------------------------------------------------------------------|----------|
| Import MTG Arena decklist (paste + auto-load from URL hash)       | no       |
| Arena-style layout: mana-value columns (1,2,3,4,5,6+,Lands)      | no       |
| Stacked cards with quantity badges                                 | no       |
| Sideboard panel (collapsible, thumbnail grid on mobile)            | no       |
| Share link: deck encoded in URL hash                               | no       |
| Mobile: Grid (2-col wrap) and Row layout, settings gear toggle     | no       |
| Card preview overlay on tap/click (Escape/tap to dismiss)         | no       |
| Scryfall collection API (batch fetch, dedup, rate-polite)         | no       |
| Double-faced card support (front face image)                      | no       |
| Commander / Companion / About / Name section parsing              | no       |
| Fan Content notice                                                | no       |

---

## P1 — Useful deck analysis

**Goal:** show the deck's shape at a glance without extra work.

| Feature                                                           | Backend? |
|-------------------------------------------------------------------|----------|
| Deck curve histogram (CMC bar chart in a stats strip)             | no       |
| Color distribution pips (W/U/B/R/G/C counts)                     | no       |
| Buy Me a Coffee: footer link, modal iframe, README badge           | no       |
| Average CMC displayed in deck info bar                            | no       |
| Keyboard shortcut: left/right arrows scroll mana columns (Row)    | no       |
| Settings: "Show stats strip" toggle (default on when P1 active)   | no       |

---

## P2 — Richer interaction

**Goal:** deck research without leaving the page.

| Feature                                                           | Backend? |
|-------------------------------------------------------------------|----------|
| Card prices: Scryfall USD prices per card + total deck cost       | no       |
| Format legality: Standard / Pioneer / Modern / Legacy check       | no       |
| Text list view: toggle card images ↔ compact text list            | no       |
| Search / filter: type to narrow cards shown in the deck           | no       |
| Recent decks: last 5 decklists in localStorage, quick-load menu   | no       |
| Copy deck button: copies Arena-format text to clipboard           | no       |

---

## P3 — Power-user features

**Goal:** workflows for serious deck builders.

| Feature                                                           | Backend? |
|-------------------------------------------------------------------|----------|
| Deck diff / compare: paste two decklists, see +/- highlighted     | no       |
| Oracle text in preview overlay: cost, type, text, legality        | no       |
| Print view: clean printable layout, small card images             | no       |
| Export: download as text or Arena-format copy                     | no       |
| Custom categories: relabel / regroup columns ("Removal", "Draw")  | no       |
| Mana base analysis: land count vs curve advice                    | no       |

---

## P4 — Mature product

**Goal:** a tool collectors and grinders can rely on.

| Feature                                                           | Backend? |
|-------------------------------------------------------------------|----------|
| Collection overlay: mark owned cards / track playsets (localStorage) | no    |
| Sideboard planner: map sideboard cards to matchup notes           | no       |
| Offline caching: service worker caches card images                | no       |
| Full accessibility: keyboard nav, ARIA roles, focus traps,        | no       |
|   WCAG 2.1 AA contrast, screen reader labels throughout           |          |
| Performance: image lazy-load batching, mid-range phone target     | no       |
| Progressive Web App: installable, offline splash                  | no       |

---

## P5 — Fully featured production app

**Goal:** feels like a mature app that's been live for years.

These features require a backend (suggested: Cloudflare Workers + D1).
**Do not build until originator approves the backend.**

| Feature                                                           | Backend? |
|-------------------------------------------------------------------|----------|
| User accounts (Google / GitHub OAuth)                             | **yes**  |
| Named deck storage, unlimited, synced across devices              | **yes**  |
| Community sharing: vanity URLs, likes, comments                   | **yes**  |
| Format tier / meta position (external tier-list API)              | **yes**  |
| Push alerts: card banned, reprinted, or rotates out               | **yes**  |
| Collaborative real-time deck editing                              | **yes**  |
| Advanced analytics: match notes, win-rate tracking                | **yes**  |
| Full WCAG 2.1 AA compliance + screen reader certification         | no       |
| In-app Scryfall card search and deck-building assistant           | no       |
| "Complete my deck" suggestions (Scryfall search, public API)      | no       |

---

## P6 — Cloud backend (shipped)

**Goal:** save decks and collection across devices without an account.

| Feature                                                           | Backend? |
|-------------------------------------------------------------------|----------|
| Anonymous device_id (localStorage), registered to Cloudflare D1  | **yes**  |
| Cloud deck save / load / delete                                   | **yes**  |
| Collection sync across paired devices via 6-char link codes       | **yes**  |
| Device pairing modal (show code / enter code)                     | **yes**  |

Backend: `spellscape-api.michaelsenpatrick.workers.dev` (Cloudflare Workers + D1).

---

## P7 — Deck builder

**Goal:** build and edit decks inside the app, without pasting text.

| Feature                                                           | Backend? |
|-------------------------------------------------------------------|----------|
| Card browser panel (above deck, stacked on mobile)               | no       |
| Scryfall full query syntax search (`t:creature c:r cmc<=2`, etc.)| no       |
| Browser color filter row (W/U/B/R/G toggle buttons)              | no       |
| Advanced filters UI: CMC range, type, rarity, set                | no       |
| Arena-style diamond indicators (copies in deck, out of 4)        | no       |
| Add card: tap browser card → +1 to main deck                     | no       |
| Remove card: tap deck card → inline −/+ overlay (auto-dismiss)   | no       |
| Move to/from sideboard via inline overlay                        | no       |
| 4-copy limit (auto-enforced; basic lands exempt)                 | no       |
| Format selector: Standard / Pioneer / Modern / Legacy / etc.     | no       |
| Format-aware search: adds `f:<format>` chip to every query       | no       |
| Illegal card glow: red tint + border on cards not legal in format| no       |
| Deck stats modal: full type/subtype/curve/color/price breakdown  | no       |
| Stats modal: Creatures vs Non-creatures, avg CMC, land advice    | no       |
| Undo last add/remove action                                      | no       |

---

## Phase gate implementation

```js
// app.js
const DEFAULT_PHASE = 0;   // raise this constant to graduate a phase
const PHASE = /* parsed from ?p=N */ ...;
// html.phase-1 … html.phase-N set for CSS gating
// if (PHASE >= 1) renderStats(...);
// if (PHASE >= 2) initPrices(...);  // etc.
```

Links:
- P0: https://prmichaelsen.github.io/spellscape/
- P1: https://prmichaelsen.github.io/spellscape/?p=1
- P2: https://prmichaelsen.github.io/spellscape/?p=2
- P3: https://prmichaelsen.github.io/spellscape/?p=3
- P4: https://prmichaelsen.github.io/spellscape/?p=4
- P5: https://prmichaelsen.github.io/spellscape/?p=5
- P6: https://prmichaelsen.github.io/spellscape/?p=6
- P7: https://prmichaelsen.github.io/spellscape/?p=7
