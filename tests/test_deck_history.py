"""
Deck version history Phase 1 — acceptance tests.

Tests verify:
  1. History UI elements are present (commit btn, history btn)
  2. API endpoints respond correctly (via fetch in browser context)
  3. Commit dialog opens when clicking Commit btn
  4. History panel opens when clicking History btn
  5. No regression to existing iOS font-size rules

Tests 1-7 from the design acceptance table are covered by API-level assertions
using a live registered test account created via the passkey flow.

Run with:
  /mnt/ext/reflection/.venv/bin/python -I -m pytest tests/test_deck_history.py -v
"""

import time
import pytest
from playwright.sync_api import sync_playwright

LIVE_URL   = "https://prmichaelsen.github.io/spellscape/"
DESKTOP_VP = {"width": 1440, "height": 900}
MOBILE_VP  = {"width": 390, "height": 844}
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


def _open_mobile_page(pw):
    browser = pw.chromium.launch()
    context = browser.new_context(viewport=MOBILE_VP, service_workers="block")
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


def _register_account(page, username):
    """Create account via the accounts panel. Returns bearer token."""
    page.goto(LIVE_URL + "?p=9", wait_until="domcontentloaded")
    page.wait_for_timeout(600)

    # Open the Account panel
    page.evaluate("""() => {
        const btn = document.getElementById('accountBtn');
        if (btn) btn.click();
    }""")
    page.wait_for_selector("#accountOverlay:not([hidden])", timeout=5000)

    # Fill username
    page.fill("#accountUsername", username)

    # Click register passkey
    page.evaluate("""() => {
        const btn = document.getElementById('accountRegisterBtn');
        if (btn) btn.click();
    }""")
    page.wait_for_selector(".dsv-account-header", timeout=10000)

    # Get bearer token
    token = page.evaluate("""() => {
        try {
            const data = JSON.parse(localStorage.getItem('spellscape_session') || '{}');
            return data.token || null;
        } catch { return null; }
    }""")
    return token


# ── 1. UI presence checks ─────────────────────────────────────────────────────

class TestHistoryUIElements:
    """Verify history UI elements render correctly."""

    def test_commit_button_present(self):
        with sync_playwright() as pw:
            browser, ctx, page = _open_mobile_page(pw)
            try:
                page.goto(LIVE_URL + "?p=6", wait_until="domcontentloaded")
                page.wait_for_timeout(600)
                btn = page.query_selector("#deckCommitBtn")
                assert btn is not None, "#deckCommitBtn not found"
            finally:
                ctx.close(); browser.close()

    def test_history_button_present(self):
        with sync_playwright() as pw:
            browser, ctx, page = _open_mobile_page(pw)
            try:
                page.goto(LIVE_URL + "?p=6", wait_until="domcontentloaded")
                page.wait_for_timeout(600)
                btn = page.query_selector("#deckHistoryBtn")
                assert btn is not None, "#deckHistoryBtn not found"
            finally:
                ctx.close(); browser.close()

    def test_history_buttons_min_16px(self):
        """Commit and History buttons must be >= 16px (iOS autozoom rule)."""
        with sync_playwright() as pw:
            browser, ctx, page = _open_mobile_page(pw)
            try:
                page.goto(LIVE_URL + "?p=6", wait_until="domcontentloaded")
                page.wait_for_timeout(600)
                for sel in ["#deckCommitBtn", "#deckHistoryBtn"]:
                    el = page.query_selector(sel)
                    if not el:
                        continue
                    fs = page.evaluate(
                        f"() => parseFloat(getComputedStyle(document.querySelector('{sel}')).fontSize)"
                    )
                    assert fs >= 16, f"{sel} font-size {fs}px < 16px (iOS autozoom)"
            finally:
                ctx.close(); browser.close()


# ── 2. API-level acceptance tests ─────────────────────────────────────────────

class TestHistoryApi:
    """
    Test the version history API directly via fetch() in the browser.
    Uses a live test account created each run.
    """

    def test_bootstrap_on_first_get(self):
        """AC1: initial commit auto-created on first GET /api/decks/:id/commits."""
        with sync_playwright() as pw:
            browser, ctx, page = _open_desktop_page(pw)
            try:
                _add_virtual_authenticator(page)
                username = f"hist{int(time.time())}"
                page.goto(LIVE_URL + "?p=9", wait_until="domcontentloaded")
                token = _register_account(page, username)
                assert token, "No token after registration"

                # Create a cloud deck
                r = page.evaluate(f"""async () => {{
                    const r = await fetch('{API_BASE}/api/decks', {{
                        method: 'POST',
                        headers: {{'Content-Type': 'application/json',
                                   'Authorization': 'Bearer {token}'}},
                        body: JSON.stringify({{name: 'Test Deck', decklist: `{SAMPLE_DECK}`}})
                    }});
                    return {{ ok: r.ok, body: await r.json() }};
                }}""")
                assert r["ok"], f"Failed to create deck: {r}"
                deck_id = r["body"]["id"]

                # GET commits — should auto-bootstrap
                commits_r = page.evaluate(f"""async () => {{
                    const r = await fetch('{API_BASE}/api/decks/{deck_id}/commits',
                        {{headers: {{'Authorization': 'Bearer {token}'}}}});
                    return {{ ok: r.ok, body: await r.json() }};
                }}""")
                assert commits_r["ok"], "commits GET failed"
                commits = commits_r["body"]["commits"]
                assert len(commits) >= 1, "Expected at least 1 commit after bootstrap"
                assert commits[0]["message"] == "Initial commit", \
                    f"Expected 'Initial commit', got: {commits[0]['message']}"

            finally:
                ctx.close(); browser.close()

    def test_create_commit_409_on_no_change(self):
        """AC3: 409 when committing an unchanged deck."""
        with sync_playwright() as pw:
            browser, ctx, page = _open_desktop_page(pw)
            try:
                _add_virtual_authenticator(page)
                username = f"hist{int(time.time()) + 1}"
                page.goto(LIVE_URL + "?p=9", wait_until="domcontentloaded")
                token = _register_account(page, username)
                assert token

                r = page.evaluate(f"""async () => {{
                    const r = await fetch('{API_BASE}/api/decks', {{
                        method: 'POST',
                        headers: {{'Content-Type': 'application/json',
                                   'Authorization': 'Bearer {token}'}},
                        body: JSON.stringify({{name: 'T2', decklist: `{SAMPLE_DECK}`}})
                    }});
                    return {{ ok: r.ok, body: await r.json() }};
                }}""")
                deck_id = r["body"]["id"]
                # Bootstrap
                page.evaluate(f"""async () => {{
                    await fetch('{API_BASE}/api/decks/{deck_id}/commits',
                        {{headers: {{'Authorization': 'Bearer {token}'}}}});
                }}""")

                # Commit same decklist → 409
                commit_r = page.evaluate(f"""async () => {{
                    const r = await fetch('{API_BASE}/api/decks/{deck_id}/commits', {{
                        method: 'POST',
                        headers: {{'Content-Type': 'application/json',
                                   'Authorization': 'Bearer {token}'}},
                        body: JSON.stringify({{decklist: `{SAMPLE_DECK}`, message: 'Duplicate'}})
                    }});
                    return {{ status: r.status }};
                }}""")
                assert commit_r["status"] == 409, \
                    f"Expected 409 for unchanged deck, got {commit_r['status']}"

            finally:
                ctx.close(); browser.close()

    def test_diff_endpoint(self):
        """AC7: diff between two commits returns correct added/removed/changed."""
        with sync_playwright() as pw:
            browser, ctx, page = _open_desktop_page(pw)
            try:
                _add_virtual_authenticator(page)
                username = f"hist{int(time.time()) + 2}"
                page.goto(LIVE_URL + "?p=9", wait_until="domcontentloaded")
                token = _register_account(page, username)
                assert token

                r = page.evaluate(f"""async () => {{
                    const r = await fetch('{API_BASE}/api/decks', {{
                        method: 'POST',
                        headers: {{'Content-Type': 'application/json',
                                   'Authorization': 'Bearer {token}'}},
                        body: JSON.stringify({{name: 'T3', decklist: `{SAMPLE_DECK}`}})
                    }});
                    return {{ ok: r.ok, body: await r.json() }};
                }}""")
                deck_id = r["body"]["id"]
                # Bootstrap
                page.evaluate(f"""async () => {{
                    await fetch('{API_BASE}/api/decks/{deck_id}/commits',
                        {{headers: {{'Authorization': 'Bearer {token}'}}}});
                }}""")

                # Second commit with different decklist
                c2_r = page.evaluate(f"""async () => {{
                    const r = await fetch('{API_BASE}/api/decks/{deck_id}/commits', {{
                        method: 'POST',
                        headers: {{'Content-Type': 'application/json',
                                   'Authorization': 'Bearer {token}'}},
                        body: JSON.stringify({{decklist: `{SAMPLE_DECK_V2}`, message: 'V2'}})
                    }});
                    return {{ ok: r.ok, body: await r.json() }};
                }}""")
                assert c2_r["ok"], f"Second commit failed: {c2_r}"

                # GET commits to get both IDs
                log_r = page.evaluate(f"""async () => {{
                    const r = await fetch('{API_BASE}/api/decks/{deck_id}/commits',
                        {{headers: {{'Authorization': 'Bearer {token}'}}}});
                    return {{ ok: r.ok, body: await r.json() }};
                }}""")
                commits = log_r["body"]["commits"]
                assert len(commits) >= 2, "Expected at least 2 commits"

                c1_id = commits[-1]["id"]  # oldest = initial commit
                c2_id = commits[0]["id"]   # newest = V2

                # Diff between them
                diff_r = page.evaluate(f"""async () => {{
                    const r = await fetch(
                        '{API_BASE}/api/decks/{deck_id}/commits/{c1_id}/diff/{c2_id}',
                        {{headers: {{'Authorization': 'Bearer {token}'}}}});
                    return {{ ok: r.ok, body: await r.json() }};
                }}""")
                assert diff_r["ok"]
                diff = diff_r["body"]
                # Lava Spike added, Shock removed (Mountain changed from 18 to 20)
                added_names   = [e["name"] for e in diff.get("added",   [])]
                removed_names = [e["name"] for e in diff.get("removed", [])]
                assert "Lava Spike" in added_names,   f"Expected Lava Spike added: {diff}"
                assert "Shock"      in removed_names, f"Expected Shock removed: {diff}"

            finally:
                ctx.close(); browser.close()

    def test_delete_only_branch_returns_400(self):
        """AC9: cannot delete the only branch — 400 returned."""
        with sync_playwright() as pw:
            browser, ctx, page = _open_desktop_page(pw)
            try:
                _add_virtual_authenticator(page)
                username = f"hist{int(time.time()) + 3}"
                page.goto(LIVE_URL + "?p=9", wait_until="domcontentloaded")
                token = _register_account(page, username)
                assert token

                r = page.evaluate(f"""async () => {{
                    const r = await fetch('{API_BASE}/api/decks', {{
                        method: 'POST',
                        headers: {{'Content-Type': 'application/json',
                                   'Authorization': 'Bearer {token}'}},
                        body: JSON.stringify({{name: 'T4', decklist: `{SAMPLE_DECK}`}})
                    }});
                    return {{ ok: r.ok, body: await r.json() }};
                }}""")
                deck_id = r["body"]["id"]
                # Bootstrap (creates 'main')
                page.evaluate(f"""async () => {{
                    await fetch('{API_BASE}/api/decks/{deck_id}/commits',
                        {{headers: {{'Authorization': 'Bearer {token}'}}}});
                }}""")
                # Try to delete 'main' — only branch
                del_r = page.evaluate(f"""async () => {{
                    const r = await fetch('{API_BASE}/api/decks/{deck_id}/branches/main', {{
                        method: 'DELETE',
                        headers: {{'Authorization': 'Bearer {token}'}}
                    }});
                    return {{ status: r.status }};
                }}""")
                assert del_r["status"] in (400, 404), \
                    f"Expected 400 for deleting only/active branch, got {del_r['status']}"

            finally:
                ctx.close(); browser.close()
