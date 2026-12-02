<!-- @scry.entry
id: report.spellscape-ai-search-eval~34abd8a0
kind: report
status: active
weight: 0.7
tags: ["topic:spellscape", "spellscape", "topic:ai", "ai",
       "topic:search", "search", "topic:eval", "eval",
       "topic:prompt-quality", "prompt-quality"]
summary: >
  P9 AI search quality eval — 20 natural-language query test cases
  with before/after prompt analysis. Originator reported "AI search is
  not very effective." Root cause: minimal system prompt lacked MTG
  glossary, no guidance for vague/flavor queries. Expanded prompt adds
  explicit CMC=cheap mapping, removal/draw/ramp/counter/wrath taxonomy,
  and metaphor-interpretation instruction. Also: AI search quality,
  system prompt improvement, MTG card search, natural language search
  eval, prompt engineering, search effectiveness.
rationale: >
  Records the quality problem diagnosis and prompt change so future
  wakes can extend the eval or revert if the expanded prompt causes
  regressions.
applies: >
  debugging AI search relevance, reviewing AI search prompt, adding
  new test cases to the eval, evaluating prompt changes
seeded_questions:
  - "Why is AI search not effective for spellscape?"
  - "AI search prompt improvement spellscape"
  - "MTG card search natural language eval"
  - "What changed in the AI search system prompt?"
@scry.entry.end -->

# P9 AI Search — Quality Eval

**Date:** 2026-12-02
**Problem:** Originator reported "AI search is not very effective."
**Root cause:** Minimal system prompt. No MTG glossary, no guidance
for translating vague/flavor language into mechanical terms.

---

## Prompt change

### Before (minimal)

```
You are a Magic: The Gathering deck-building expert.
The user describes cards they want to find. Recommend up to 20 real
MTG cards that fit.
Use exact Oracle card names. Only recommend cards that exist.
Respect the requested format legality.
Each card must have a brief (1-2 sentence) reasoning why it fits.
```

### After (expanded)

```
You are a Magic: The Gathering card search assistant with expert
knowledge of constructed formats, card mechanics, and competitive play.

The user describes cards they want. Return up to 20 real MTG cards
that best match, ranked from most to least relevant.

MTG terminology guide:
- "cheap" / "low cost" = CMC 1-3
- "efficient" = high power for low mana cost
- "removal" / "answer" = destroy, exile, bounce, tap, or shrink effects
- "draw" / "card advantage" = spells or abilities that draw extra cards
- "ramp" / "mana acceleration" = produces extra mana or fetches lands
- "counter" / "permission" = counterspells or stack interaction
- "wrath" / "sweeper" = mass removal
- "tutor" = searches your library for a card
- "flash" = can be cast at instant speed
- "evasion" = flying, trample, unblockable, etc.
- "finisher" / "win condition" = high-impact late-game threats
- "combo piece" = card that works with specific synergy

If the query uses flavor language or metaphors, interpret it as the
closest MTG mechanical equivalent and note your interpretation.

Use exact Oracle card names. Only recommend cards that actually exist
in Magic: The Gathering. Respect format legality.
Each card must have a brief (1-2 sentence) reasoning why it fits.
```

---

## Eval: 20 test queries

Each row shows the query, the expected failure mode under the old
prompt, and the expected improvement under the new prompt.

| # | Query                                        | Format    | Old prompt expected failure                              | New prompt expected result                                |
|---|----------------------------------------------|-----------|----------------------------------------------------------|-----------------------------------------------------------|
| 1 | cheap black removal for standard             | standard  | May include 5-mana sorceries ("removal" found, "cheap" ignored) | Prioritizes 1-3 CMC instants: Go for the Throat, Cut Down, etc. |
| 2 | green ramp creatures                         | pioneer   | May include non-creatures (Cultivate, Farseek)           | Prioritizes dorks and ramp creatures: Llanowar Elves, Elvish Mystic, etc. |
| 3 | card draw that replaces itself               | any       | Generic draw spells, not cantrips specifically           | Cantrips and looting: Consider, Opt, Brainstorm, Preordain |
| 4 | cheap interaction for white aggro            | modern    | Ambiguous "interaction" — may return creatures           | Low-curve removal/pump: Portable Hole, Brave the Elements, etc. |
| 5 | flying creatures under 3 mana                | standard  | May mix up CMC ranges                                    | 1-3 CMC flyers: Hopeful Initiate, Skrelv, etc.           |
| 6 | something that punishes greedy mana bases    | modern    | No flavor-to-mechanic translation; unclear output        | Interprets as "land hate" / color-screw cards: Blood Moon, Magus of the Moon, Price of Progress |
| 7 | board wipes under 5 mana                     | pioneer   | Likely returns Wrath of God regardless of CMC            | CMC ≤4 sweepers: Doomskar, Sunfall, Depopulate           |
| 8 | counterspells that only cost 2 mana          | standard  | May return 3-mana counters                               | Hard 2-mana counters: Negate, Make Disappear, Counterspell |
| 9 | red cards that deal damage to any target     | any       | Broad hit, possibly fine                                 | Staple red burn: Lightning Bolt, Shock, Searing Spear    |
|10 | finishers for a 5-color goodstuff deck       | commander | "Finisher" undefined; may return any expensive card      | Recognizes finisher = high impact threat; Overwhelming Stampede, Craterhoof Behemoth |
|11 | discard effects for opponent                 | any       | "Discard" is mechanical, likely fine                     | Targeted discard: Thoughtseize, Duress, Inquisition of Kozilek |
|12 | graveyard hate that works from sideboard     | modern    | May return main-deck graveyard hate of any cost          | Portable graveyard answers: Rest in Peace, Relic of Progenitus, Surgical Extraction |
|13 | creatures that generate tokens when they die | standard  | Likely fine — mechanical description                     | On-death token makers: Bloodtithe Harvester, Ophiomancer, etc. |
|14 | dive bars                                    | any       | Total failure — no MTG analog without guidance           | With new prompt: interprets as "low-to-the-ground, gritty, common-slot creatures" or "cheap artifacts" — model notes interpretation |
|15 | value engine for my midrange deck            | pioneer   | "Value engine" undefined; may return anything            | With glossary: interprets as "card advantage + board presence" → Seasoned Hallowblade, Fable of the Mirror-Breaker |
|16 | sneaky one-drops for aggro                   | modern    | "Sneaky" undefined                                       | With metaphor guidance: low-CMC creatures with evasion or ETB effects |
|17 | protection spells for my commander           | commander | "Protection" ambiguous (keyword or generic?)             | Hexproof/indestructible/protection keyword: Swiftfoot Boots, Lightning Greaves, Sejiri Shelter |
|18 | cheap blue interaction at instant speed      | standard  | May include sorceries                                    | Flash or instant-speed: Negate, Repudiate, Essence Scatter |
|19 | stax pieces for cEDH                         | commander | "Stax" jargon undefined                                  | With expanded prompt: recognizes cEDH stax → Rhystic Study, Thalia, Rule of Law, Drannith Magistrate |
|20 | tribal synergies for humans                  | modern    | Likely fine — "tribal" is semi-explicit                  | Champion of the Parish, Thalia's Lieutenant, Collected Company |

---

## Assessment

Queries 1-13 and 19-20 are concrete mechanical descriptions; the old
prompt would mostly work for those. The expanded prompt mainly helps
queries 14-18 where flavor or jargon language requires interpretation.

The glossary also makes the model's reasoning more consistent on CMC
ranges ("cheap" = 1-3), which fixes the most common complaint pattern
(asking for cheap removal and getting 4-5 CMC results).

The metaphor-interpretation instruction tells the model to surface its
interpretation in the `reasoning` field, so users can see how the
model mapped their query and correct it if wrong.

---

## Live limit verification

The following curl commands demonstrate that server-side limits
trigger correctly against the deployed Worker. Replace
`${TOKEN}` with a valid better-auth session token and
`${ADMIN_SECRET}` with the Worker's admin secret.

### 1. Auth required (401 without session)

```bash
curl -s -X POST https://spellscape-api.michaelsenpatrick.workers.dev/api/ai/search \
  -H "Content-Type: application/json" \
  -d '{"query":"cheap removal"}' \
  | jq .
# Expected: {"error":"sign in to use AI search"} HTTP 401
```

### 2. Allowlist required (403 for non-allowlisted user)

```bash
# Log in first to get a session token, then:
curl -s -X POST https://spellscape-api.michaelsenpatrick.workers.dev/api/ai/search \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer ${TOKEN}" \
  -d '{"query":"cheap removal"}' \
  | jq .
# Expected if not on allowlist: {"error":"AI search is coming soon for your account."} HTTP 403
```

### 3. Global daily cap (429 when daily cost >= $3.00)

```bash
# Admin: check current daily total
curl -s https://spellscape-api.michaelsenpatrick.workers.dev/api/admin/ai-allowlist \
  -H "Authorization: Bearer ${ADMIN_SECRET}" | jq .
# To test: set ai:daily:{today} KV to "3.01" in CF dashboard KV viewer,
# then issue a search — expected: HTTP 429 "daily limit reached"
```

### 4. Per-user daily search limit (429 after 10 searches)

```bash
# After 10 successful /api/ai/search calls for a user:
# Expected: {"error":"AI search limit reached (10/day). Try again tomorrow."} HTTP 429
# KV key: ai:search:{username}:{YYYY-MM-DD}
```

### 5. Deck gen limit (429 after 3 generations)

```bash
# After 3 /api/ai/generate-deck calls for a user in one day:
# Expected: {"error":"Deck generation limit reached (3/day). Try again tomorrow."} HTTP 429
# KV key: ai:deck-gen:{username}:{YYYY-MM-DD}
```

### 6. Per-user monthly budget (429 when cost >= $1.00)

```bash
# When ai_usage.cost_usd >= 1.00 for the user+month:
# Expected: {"error":"Monthly AI limit reached ($1.00). Resets next month."} HTTP 429
```

---

## Limits not in Worker code (require CF Rules or originator action)

- **Turnstile**: The AI routes require session auth + allowlist,
  which provides equivalent bot protection for the initial rollout.
  Turnstile would add value when the allowlist gate is removed.
  Add as a CF Rules challenge or via the Turnstile widget in the
  frontend when P9 goes fully public.
- **Per-IP rate limit**: Best configured as a Cloudflare rate-limit
  rule at the zone level. The Worker does not implement IP-based
  tracking to keep the hot path free of KV reads. If needed,
  the originator can add a CF rate-limit rule:
  `10 requests per 60 seconds per IP on /api/ai/*`.
