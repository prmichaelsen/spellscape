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

## P0 — MVP (released 2026-11-29)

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

## P1 — Useful deck analysis (released 2026-11-29)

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

## P2 — Richer interaction (released 2026-11-29)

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

## P3 — Power-user features (released 2026-11-29)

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

## P4 — Mature product (released 2026-11-29)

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

## P5 — Fully featured production app (released 2026-11-29)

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

## P6 — Cloud backend (released 2026-11-29)

**Goal:** save decks and collection across devices without an account.

| Feature                                                           | Backend? |
|-------------------------------------------------------------------|----------|
| Anonymous device_id (localStorage), registered to Cloudflare D1  | **yes**  |
| Cloud deck save / load / delete                                   | **yes**  |
| Collection sync across paired devices via 6-char link codes       | **yes**  |
| Device pairing modal (show code / enter code)                     | **yes**  |

Backend: `spellscape-api.michaelsenpatrick.workers.dev` (Cloudflare Workers + D1).

---

## P7 — Deck builder (released 2026-11-29)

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

## P8 — Passkey accounts (released 2026-11-29)

**Goal:** sign-in without passwords; named decks synced across devices.

Backend: `spellscape-api` Worker with better-auth + D1 + @simplewebauthn.

| Feature                                                           | Backend? |
|-------------------------------------------------------------------|----------|
| Passkey registration: prompt on first visit, optional name       | **yes**  |
| Passkey sign-in: Face ID / Touch ID / platform authenticator     | **yes**  |
| Username + password as optional fallback (no email)              | **yes**  |
| "No email recovery" disclosure shown clearly in UI               | no       |
| Saved decks synced to account (replaces device_id local only)    | **yes**  |
| Manage passkeys: list, add more, remove one                      | **yes**  |
| Account-aware collection sync                                    | **yes**  |
| Community sharing: vanity URLs (`/u/<username>/<deck-slug>`)     | **yes**  |
| Likes on shared decks                                            | **yes**  |

---

## P9 — AI features (preview — use ?p=9 to try)

**Goal:** Claude-powered deck intelligence.

Model: `claude-opus-5-5`, structured outputs,
`output_config: {effort: "low"}`, prompt caching, server-side fallback.
Backend: `spellscape-ai` routes on `spellscape-api` Worker.

Abuse controls enforced server-side:
- Sign-in required for all AI routes
- Allowlist gate (pre-launch vetting)
- Global daily cost cap: $3/day across all users (KV)
- Per-user monthly budget: $1.00 (D1 `ai_usage`)
- AI search: 10/day per user (KV `ai:search:{username}:{date}`)
- Deck generation: 3/day per user (KV `ai:deck-gen:{username}:{date}`)

| Feature                                                           | Backend? | Status   |
|-------------------------------------------------------------------|----------|----------|
| AI card search: describe a card → ranked card recommendations    | **yes**  | shipped  |
| AI chat with deck ops: converse about / modify deck              | **yes**  | shipped  |
| Cloud-synced AI chat history per deck                            | **yes**  | shipped  |
| Archetype detection (auto on deck load, cached by deck hash)     | **yes**  | shipped  |
| Card recommendations widget (sign-in; 10/day limit)              | **yes**  | shipped  |
| Deck generation from prompt (sign-in; 3/day limit)               | **yes**  | shipped  |

---

## P9.1 — AI features (next batch)

**Goal:** deeper AI integration building on P9's foundation.

| Feature                                                           | Backend? | Status   |
|-------------------------------------------------------------------|----------|----------|
| "Explain this card / interaction" overlay                        | **yes**  | shipped  |
| Sideboard guide vs. pasted opponent list                         | **yes**  | shipped  |
| Upgrade path ranked by price impact                              | **yes**  | shipped  |

---

## P10 — Meta (preview — use ?p=10 to try)

**Goal:** weekly Standard meta snapshot + "Popular on Spellscape" view.

Backend: `spellscape-meta` Worker (Cron, Sundays 03:00 UTC).

| Feature                                                           | Backend? | Status    |
|-------------------------------------------------------------------|----------|-----------|
| magic.gg weekly snapshot (Cron; polite; respects 429/robots.txt) | **yes**  | shipped   |
| Archetypes clustered by shared cards (greedy Jaccard, /api/meta/archetypes) | **yes** | shipped |
| Meta view: share % per archetype, sample list load-to-builder    | **yes**  | shipped   |
| "data from magic.gg published decklists, week of <date>" credit  | no       | shipped   |
| "Popular on Spellscape": most-built archetypes from shared decks | **yes**  | parked    |

---

## Parked — Billing / AI credit top-ups (revisit later)

Added 2026-12-03 by the control layer; the originator tabled it ("let's
table the spellscape work, just note it somewhere as something to
revisit").

Idea: a billing system like askiris.site's so users can top up credits
for AI features (search, chat, explain, deck generation): prepaid
credits, packs + custom amount via Stripe Checkout, credit history,
unused purchases refunded after 12 months, low-balance alerts.
Open decisions when revisited:
- Model: keep a free daily allowance (today's per-user limits) and spend
  credits beyond it (recommended), credits only, or a subscription.
- Code: copy iris's billing and adapt it (recommended), or extract a
  shared billing package for both.
- Mock the billing page in Spellscape's style first.
- Needs a separate "Spellscape" Stripe account under the patryc LLC
  organization; keys at agent/secrets/stripe-spellscape.* (authority.md
  G1: each product's own worker uses only its own Stripe account).
Already done: the originator's account has an "unlimited" AI flag
(no daily or global caps), queued 2026-12-03.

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
- P8: https://prmichaelsen.github.io/spellscape/?p=8
- P9: https://prmichaelsen.github.io/spellscape/?p=9
- P10: https://prmichaelsen.github.io/spellscape/?p=10
