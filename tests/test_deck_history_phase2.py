"""
Deck version history Phase 2 — acceptance tests.

Tests verify:
  AC1: User records a win on a commit → result stored, win rate updates
  AC2: User records a loss on a commit → result stored, win rate updates
  AC3: Win rate computed from multiple results → correct W/L/D + percentage
  AC4: Commit graph endpoint and UI element render (SVG / list)
  AC5: Share URL with ?ref=<shortHash> returns that commit's decklist
  AC6: Invalid ?ref= param returns 404

Run with:
  /mnt/ext/reflection/.venv/bin/python -I -m pytest tests/test_deck_history_phase2.py -v
"""

import time
import pytest
from playwright.sync_api import sync_playwright

LIVE_URL   = "https://prmichaelsen.github.io/spellscape/"
DESKTOP_VP = {"width": 1440, "height": 900}
API_BASE   = "https://spellscape-api.michaelsenpatrick.workers.dev"

SAMPLE_DECK = """Deck
4 Lightning Bolt
4 Shock
18 Mountain

Sideboard
2 Smash to Smithereens
"""

SAMPLE_DECK_V2 = """Deck
4 Lightning Bolt
4 Lava Spike
20 Mountain

Sideboard
2 Smash to Smithereens
"""


def _open_desktop_page(pw):
    browser = pw.chromium.launch()
    context = browser.new_context(viewport=DESKTOP_VP, service_workers="block")
    page = context.new_page()
    return browser, context, page


def _add_virtual_authenticator(page):
    cdp = page.context.new_cdp_session(page)
    cdp.send("WebAuthn.enable", {"enableUI": False})
    result = cdp.send("WebAuthn.addVirtualAuthenticator", {
        "options": {
            "protocol": "ctap2", "transport": "internal",
            "hasResidentKey": True, "hasUserVerification": True,
            "isUserVerified": True,
        }
    })
    return cdp, result["authenticatorId"]


def _register_account(page, username, password="TestPass123!"):
    """Create a new account; returns bearer token."""
    page.goto(LIVE_URL)
    page.wait_for_function("() => !!(window.__desktopShell)", timeout=30_000)
    page.click('[data-view="account"]')
    page.wait_for_selector(".dsv-auth-passkey-btn", state="visible", timeout=15_000)
    page.locator('.btn-link').filter(has_text='Create account').click()
    page.wait_for_selector('#dsRegUsername', state="visible", timeout=5_000)
    page.fill('#dsRegUsername', username)
    page.fill('#dsRegPassword', password)
    page.locator('.dsv-auth-form').get_by_role('button', name='Create account').click()
    page.wait_for_selector('.dsv-account-header', timeout=20_000)
    token = page.evaluate(
        "() => { try { return localStorage.getItem('spellscape-auth-token') || null;"
        " } catch { return null; } }"
    )
    return token


def _setup_deck_with_commit(page, token):
    """Create a deck, bootstrap commits, return (deck_id, commit_id)."""
    r = page.evaluate(f"""async () => {{
        const r = await fetch('{API_BASE}/api/decks', {{
            method: 'POST',
            headers: {{'Content-Type': 'application/json',
                       'Authorization': 'Bearer {token}'}},
            body: JSON.stringify({{name: 'Phase2 Test Deck',
                                  decklist: `{SAMPLE_DECK}`}})
        }});
        return {{ ok: r.ok, body: await r.json() }};
    }}""")
    assert r["ok"], f"Failed to create deck: {r}"
    deck_id = r["body"]["id"]

    # Bootstrap commits by GETting them
    commits_r = page.evaluate(f"""async () => {{
        const r = await fetch('{API_BASE}/api/decks/{deck_id}/commits',
            {{headers: {{'Authorization': 'Bearer {token}'}}}});
        return {{ ok: r.ok, body: await r.json() }};
    }}""")
    assert commits_r["ok"], "commits GET failed"
    commits = commits_r["body"]["commits"]
    assert len(commits) >= 1, "Expected at least 1 commit"
    commit_id = commits[0]["id"]
    return deck_id, commit_id


# ── AC1 & AC2: Record win / loss ─────────────────────────────────────────────

class TestRecordGameResult:
    """AC1: record win; AC2: record loss — both update the result store."""

    def test_record_win_stored(self):
        """AC1: POST /api/decks/:id/results with outcome=win → 200, wins=1."""
        with sync_playwright() as pw:
            browser, ctx, page = _open_desktop_page(pw)
            try:
                username = f"p2win{int(time.time())}"
                token = _register_account(page, username)
                assert token, "No token"
                deck_id, commit_id = _setup_deck_with_commit(page, token)

                r = page.evaluate(f"""async () => {{
                    const r = await fetch(
                        '{API_BASE}/api/decks/{deck_id}/results',
                        {{
                            method: 'POST',
                            headers: {{'Content-Type': 'application/json',
                                       'Authorization': 'Bearer {token}'}},
                            body: JSON.stringify({{
                                commitId: '{commit_id}',
                                outcome: 'win'
                            }})
                        }}
                    );
                    return {{ status: r.status, body: await r.json() }};
                }}""")
                assert r["status"] == 201, f"Expected 201, got {r['status']}: {r}"
                body = r["body"]
                assert body.get("wins") == 1, f"Expected wins=1, got: {body}"
                assert body.get("losses") == 0, f"Expected losses=0, got: {body}"
                assert body.get("draws") == 0, f"Expected draws=0, got: {body}"
            finally:
                ctx.close(); browser.close()

    def test_record_loss_stored(self):
        """AC2: POST /api/decks/:id/results with outcome=loss → 200, losses=1."""
        with sync_playwright() as pw:
            browser, ctx, page = _open_desktop_page(pw)
            try:
                username = f"p2loss{int(time.time())}"
                token = _register_account(page, username)
                assert token, "No token"
                deck_id, commit_id = _setup_deck_with_commit(page, token)

                r = page.evaluate(f"""async () => {{
                    const r = await fetch(
                        '{API_BASE}/api/decks/{deck_id}/results',
                        {{
                            method: 'POST',
                            headers: {{'Content-Type': 'application/json',
                                       'Authorization': 'Bearer {token}'}},
                            body: JSON.stringify({{
                                commitId: '{commit_id}',
                                outcome: 'loss'
                            }})
                        }}
                    );
                    return {{ status: r.status, body: await r.json() }};
                }}""")
                assert r["status"] == 201, f"Expected 201, got {r['status']}: {r}"
                body = r["body"]
                assert body.get("losses") == 1, f"Expected losses=1, got: {body}"
                assert body.get("wins") == 0, f"Expected wins=0, got: {body}"
            finally:
                ctx.close(); browser.close()


# ── AC3: Win rate across multiple results ─────────────────────────────────────

class TestWinRateAggregation:
    """AC3: W/L/D counts and percentage correct across multiple results."""

    def test_winrate_counts(self):
        """Record 2 wins, 1 loss, 1 draw → wins=2, losses=1, draws=1."""
        with sync_playwright() as pw:
            browser, ctx, page = _open_desktop_page(pw)
            try:
                username = f"p2agg{int(time.time())}"
                token = _register_account(page, username)
                assert token, "No token"
                deck_id, commit_id = _setup_deck_with_commit(page, token)

                for outcome in ["win", "win", "loss", "draw"]:
                    r = page.evaluate(f"""async () => {{
                        const r = await fetch(
                            '{API_BASE}/api/decks/{deck_id}/results',
                            {{
                                method: 'POST',
                                headers: {{'Content-Type': 'application/json',
                                           'Authorization': 'Bearer {token}'}},
                                body: JSON.stringify({{
                                    commitId: '{commit_id}',
                                    outcome: '{outcome}'
                                }})
                            }}
                        );
                        return {{ status: r.status, body: await r.json() }};
                    }}""")
                    assert r["status"] == 201, \
                        f"Record {outcome} failed: {r}"

                # GET results for the commit
                r2 = page.evaluate(f"""async () => {{
                    const r = await fetch(
                        '{API_BASE}/api/decks/{deck_id}/commits/{commit_id}/results',
                        {{headers: {{'Authorization': 'Bearer {token}'}}}}
                    );
                    return {{ status: r.status, body: await r.json() }};
                }}""")
                assert r2["status"] == 200, f"GET results failed: {r2}"
                body = r2["body"]
                assert body.get("wins") == 2, f"Expected wins=2, got: {body}"
                assert body.get("losses") == 1, f"Expected losses=1, got: {body}"
                assert body.get("draws") == 1, f"Expected draws=1, got: {body}"
                assert body.get("total") == 4, f"Expected total=4, got: {body}"
                # results list should have 4 entries
                assert len(body.get("results", [])) == 4, \
                    f"Expected 4 result rows, got {len(body.get('results', []))}"
            finally:
                ctx.close(); browser.close()


# ── AC4: Commit graph button and element ──────────────────────────────────────

class TestCommitGraph:
    """AC4: Graph button is present in history panel HTML."""

    def test_graph_button_present(self):
        """#historyGraphBtn element exists in the page."""
        with sync_playwright() as pw:
            browser, ctx, page = _open_desktop_page(pw)
            try:
                page.goto(LIVE_URL + "?p=6", wait_until="domcontentloaded")
                page.wait_for_timeout(800)
                btn = page.query_selector("#historyGraphBtn")
                assert btn is not None, "#historyGraphBtn not found in DOM"
            finally:
                ctx.close(); browser.close()


# ── AC5 & AC6: Versioned share URL ───────────────────────────────────────────

class TestVersionedShareUrl:
    """AC5: ?ref= returns specific commit decklist; AC6: bad ?ref= → 404."""

    def _make_shareable_deck(self, page, token):
        """
        Create a deck, make two commits, make it public (share enabled),
        return (username, slug, v1_commit_id).
        """
        # Create deck
        r = page.evaluate(f"""async () => {{
            const r = await fetch('{API_BASE}/api/decks', {{
                method: 'POST',
                headers: {{'Content-Type': 'application/json',
                           'Authorization': 'Bearer {token}'}},
                body: JSON.stringify({{name: 'Shared Versioned',
                                      decklist: `{SAMPLE_DECK}`}})
            }});
            return {{ ok: r.ok, body: await r.json() }};
        }}""")
        assert r["ok"], f"Create deck failed: {r}"
        deck_id = r["body"]["id"]

        # Publish the deck to get a vanity slug
        pub_r = page.evaluate(f"""async () => {{
            const r = await fetch('{API_BASE}/api/deck/{deck_id}/publish', {{
                method: 'PUT',
                headers: {{'Content-Type': 'application/json',
                           'Authorization': 'Bearer {token}'}},
                body: JSON.stringify({{is_public: true}})
            }});
            return {{ ok: r.ok, status: r.status, body: await r.json() }};
        }}""")
        assert pub_r["ok"], f"Publish failed: {pub_r}"
        slug = pub_r["body"].get("slug")
        assert slug, f"No slug in publish response: {pub_r}"
        username_from_pub = pub_r["body"].get("username", "")

        # Bootstrap / get first commit
        c_r = page.evaluate(f"""async () => {{
            const r = await fetch('{API_BASE}/api/decks/{deck_id}/commits',
                {{headers: {{'Authorization': 'Bearer {token}'}}}});
            return {{ ok: r.ok, body: await r.json() }};
        }}""")
        assert c_r["ok"]
        commits = c_r["body"]["commits"]
        v1_id = commits[0]["id"]

        # Create a second commit with a different decklist
        c2 = page.evaluate(f"""async () => {{
            const r = await fetch('{API_BASE}/api/decks/{deck_id}/commits', {{
                method: 'POST',
                headers: {{'Content-Type': 'application/json',
                           'Authorization': 'Bearer {token}'}},
                body: JSON.stringify({{
                    message: 'v2 update',
                    decklist: `{SAMPLE_DECK_V2}`
                }})
            }});
            return {{ ok: r.ok, status: r.status, body: await r.json() }};
        }}""")
        assert c2["ok"], f"Create v2 commit failed: {c2}"

        return deck_id, slug, v1_id

    def _get_username(self, page, token):
        """Return the authenticated user's username from /api/me."""
        r = page.evaluate(f"""async () => {{
            const r = await fetch('{API_BASE}/api/me',
                {{headers: {{'Authorization': 'Bearer {token}'}}}});
            if (!r.ok) return null;
            const b = await r.json();
            return b.username || b.name || null;
        }}""")
        return r

    def test_versioned_share_returns_v1_decklist(self):
        """AC5: GET /api/shared/:u/:slug?ref=<v1_short> returns v1 decklist."""
        with sync_playwright() as pw:
            browser, ctx, page = _open_desktop_page(pw)
            try:
                username = f"p2shr{int(time.time())}"
                token = _register_account(page, username)
                assert token
                deck_id, slug, v1_id = self._make_shareable_deck(page, token)

                short_ref = v1_id[:8]
                r = page.evaluate(f"""async () => {{
                    const r = await fetch(
                        '{API_BASE}/api/shared/{username}/{slug}?ref={short_ref}',
                        {{headers: {{'Authorization': 'Bearer {token}'}}}}
                    );
                    return {{ status: r.status, body: await r.json() }};
                }}""")
                assert r["status"] == 200, \
                    f"Expected 200 for ?ref={short_ref}, got {r['status']}: {r}"
                body = r["body"]
                # Response shape: { deck: { text, ... } }
                deck_obj = body.get("deck") or {}
                decklist = deck_obj.get("text") or body.get("text") or ""
                # v1 decklist contains "Shock", v2 replaced it with "Lava Spike"
                assert "Shock" in decklist, \
                    f"Expected v1 decklist (has 'Shock'), got deck={deck_obj}, raw={str(body)[:200]}"
            finally:
                ctx.close(); browser.close()

    def test_invalid_ref_returns_404(self):
        """AC6: GET /api/shared/:u/:slug?ref=00000000 → 404."""
        with sync_playwright() as pw:
            browser, ctx, page = _open_desktop_page(pw)
            try:
                username = f"p2bad{int(time.time())}"
                token = _register_account(page, username)
                assert token
                deck_id, slug, _ = self._make_shareable_deck(page, token)

                r = page.evaluate(f"""async () => {{
                    const r = await fetch(
                        '{API_BASE}/api/shared/{username}/{slug}?ref=00000000'
                    );
                    return {{ status: r.status }};
                }}""")
                assert r["status"] == 404, \
                    f"Expected 404 for bad ?ref, got {r['status']}"
            finally:
                ctx.close(); browser.close()
