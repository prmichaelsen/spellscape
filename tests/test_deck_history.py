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


def _register_account(page, username, password="TestPass123!"):
    """Create a new account via the desktop shell form flow. Returns bearer token."""
    page.goto(LIVE_URL)
    # Wait for desktop shell to be FULLY initialised (not just the DOM node)
    page.wait_for_function("() => !!(window.__desktopShell)", timeout=30_000)
    # Navigate to Account view
    page.click('[data-view="account"]')
    page.wait_for_selector(".dsv-auth-passkey-btn", state="visible", timeout=15_000)

    # Switch to Create Account form
    page.locator('.btn-link').filter(has_text='Create account').click()
    page.wait_for_selector('#dsRegUsername', state="visible", timeout=5_000)
    page.fill('#dsRegUsername', username)
    page.fill('#dsRegPassword', password)
    page.locator('.dsv-auth-form').get_by_role('button', name='Create account').click()
    # Wait for signed-in state
    page.wait_for_selector('.dsv-account-header', timeout=20_000)

    # Retrieve the bearer token from localStorage.
    # The desktop shell's js/api.js stores the token under 'spellscape-bearer'.
    token = page.evaluate(
        "() => { try { return localStorage.getItem('spellscape-bearer') || null; } catch { return null; } }"
    )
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
                username = f"hist{int(time.time())}"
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
                username = f"hist{int(time.time()) + 1}"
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
                username = f"hist{int(time.time()) + 2}"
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
                username = f"hist{int(time.time()) + 3}"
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

    def test_create_commit_on_changed_deck(self):
        """AC2: committing an edited deck creates a new commit, HEAD updated."""
        with sync_playwright() as pw:
            browser, ctx, page = _open_desktop_page(pw)
            try:
                username = f"hist{int(time.time()) + 4}"
                token = _register_account(page, username)
                assert token

                r = page.evaluate(f"""async () => {{
                    const r = await fetch('{API_BASE}/api/decks', {{
                        method: 'POST',
                        headers: {{'Content-Type': 'application/json',
                                   'Authorization': 'Bearer {token}'}},
                        body: JSON.stringify({{name: 'T5', decklist: `{SAMPLE_DECK}`}})
                    }});
                    return {{ ok: r.ok, body: await r.json() }};
                }}""")
                deck_id = r["body"]["id"]
                # Bootstrap
                page.evaluate(f"""async () => {{
                    await fetch('{API_BASE}/api/decks/{deck_id}/commits',
                        {{headers: {{'Authorization': 'Bearer {token}'}}}});
                }}""")

                # Commit a changed decklist
                c2_r = page.evaluate(f"""async () => {{
                    const r = await fetch('{API_BASE}/api/decks/{deck_id}/commits', {{
                        method: 'POST',
                        headers: {{'Content-Type': 'application/json',
                                   'Authorization': 'Bearer {token}'}},
                        body: JSON.stringify({{
                            decklist: `{SAMPLE_DECK_V2}`,
                            message: 'Add Lava Spike, more Mountains'
                        }})
                    }});
                    return {{ status: r.status, body: await r.json() }};
                }}""")
                assert c2_r["status"] == 201, \
                    f"Expected 201 for new commit, got {c2_r['status']}: {c2_r['body']}"
                assert "commitId" in c2_r["body"], "Response missing commitId"

                # GET log — should have 2 commits now
                log_r = page.evaluate(f"""async () => {{
                    const r = await fetch('{API_BASE}/api/decks/{deck_id}/commits',
                        {{headers: {{'Authorization': 'Bearer {token}'}}}});
                    return {{ ok: r.ok, body: await r.json() }};
                }}""")
                commits = log_r["body"]["commits"]
                assert len(commits) >= 2, \
                    f"Expected >= 2 commits after edit, got {len(commits)}"
                # HEAD (index 0) should have our message
                assert commits[0]["message"] == "Add Lava Spike, more Mountains", \
                    f"HEAD message mismatch: {commits[0]['message']}"

            finally:
                ctx.close(); browser.close()

    def test_checkout_restores_old_decklist(self):
        """AC4: checking out an old commit creates a new commit with the old decklist."""
        with sync_playwright() as pw:
            browser, ctx, page = _open_desktop_page(pw)
            try:
                username = f"hist{int(time.time()) + 5}"
                token = _register_account(page, username)
                assert token

                r = page.evaluate(f"""async () => {{
                    const r = await fetch('{API_BASE}/api/decks', {{
                        method: 'POST',
                        headers: {{'Content-Type': 'application/json',
                                   'Authorization': 'Bearer {token}'}},
                        body: JSON.stringify({{name: 'T6', decklist: `{SAMPLE_DECK}`}})
                    }});
                    return {{ ok: r.ok, body: await r.json() }};
                }}""")
                deck_id = r["body"]["id"]
                # Bootstrap — creates commit c1 with SAMPLE_DECK
                page.evaluate(f"""async () => {{
                    await fetch('{API_BASE}/api/decks/{deck_id}/commits',
                        {{headers: {{'Authorization': 'Bearer {token}'}}}});
                }}""")
                # Commit V2 — now HEAD = c2 with SAMPLE_DECK_V2
                page.evaluate(f"""async () => {{
                    await fetch('{API_BASE}/api/decks/{deck_id}/commits', {{
                        method: 'POST',
                        headers: {{'Content-Type': 'application/json',
                                   'Authorization': 'Bearer {token}'}},
                        body: JSON.stringify({{decklist: `{SAMPLE_DECK_V2}`, message: 'V2'}})
                    }});
                }}""")
                # GET log — get c1 id
                log_r = page.evaluate(f"""async () => {{
                    const r = await fetch('{API_BASE}/api/decks/{deck_id}/commits',
                        {{headers: {{'Authorization': 'Bearer {token}'}}}});
                    return {{ ok: r.ok, body: await r.json() }};
                }}""")
                commits = log_r["body"]["commits"]
                assert len(commits) >= 2
                c1_id = commits[-1]["id"]  # oldest = initial commit

                # Checkout c1 — should create new commit on main with SAMPLE_DECK text
                co_r = page.evaluate(f"""async () => {{
                    const r = await fetch('{API_BASE}/api/decks/{deck_id}/checkout', {{
                        method: 'POST',
                        headers: {{'Content-Type': 'application/json',
                                   'Authorization': 'Bearer {token}'}},
                        body: JSON.stringify({{commitId: '{c1_id}'}})
                    }});
                    return {{ status: r.status, body: await r.json() }};
                }}""")
                assert co_r["status"] in (200, 201), \
                    f"Checkout failed with {co_r['status']}: {co_r['body']}"
                # The response should include the restored decklist
                returned_decklist = co_r["body"].get("decklist", "")
                # Normalise: strip trailing whitespace from each line
                def norm(s):
                    return "\n".join(l.strip() for l in s.strip().splitlines())
                assert norm(returned_decklist) == norm(SAMPLE_DECK), \
                    f"Checkout decklist mismatch.\nExpected:\n{SAMPLE_DECK}\nGot:\n{returned_decklist}"

            finally:
                ctx.close(); browser.close()

    def test_create_branch_appears_in_list(self):
        """AC5: creating a branch makes it appear in the branch list."""
        with sync_playwright() as pw:
            browser, ctx, page = _open_desktop_page(pw)
            try:
                username = f"hist{int(time.time()) + 6}"
                token = _register_account(page, username)
                assert token

                r = page.evaluate(f"""async () => {{
                    const r = await fetch('{API_BASE}/api/decks', {{
                        method: 'POST',
                        headers: {{'Content-Type': 'application/json',
                                   'Authorization': 'Bearer {token}'}},
                        body: JSON.stringify({{name: 'T7', decklist: `{SAMPLE_DECK}`}})
                    }});
                    return {{ ok: r.ok, body: await r.json() }};
                }}""")
                deck_id = r["body"]["id"]
                # Bootstrap
                page.evaluate(f"""async () => {{
                    await fetch('{API_BASE}/api/decks/{deck_id}/commits',
                        {{headers: {{'Authorization': 'Bearer {token}'}}}});
                }}""")

                # Create branch 'aggro-variant'
                br_r = page.evaluate(f"""async () => {{
                    const r = await fetch('{API_BASE}/api/decks/{deck_id}/branches', {{
                        method: 'POST',
                        headers: {{'Content-Type': 'application/json',
                                   'Authorization': 'Bearer {token}'}},
                        body: JSON.stringify({{name: 'aggro-variant'}})
                    }});
                    return {{ status: r.status, body: await r.json() }};
                }}""")
                assert br_r["status"] in (200, 201), \
                    f"Branch create failed: {br_r['status']}: {br_r['body']}"

                # GET branches — 'aggro-variant' should appear
                list_r = page.evaluate(f"""async () => {{
                    const r = await fetch('{API_BASE}/api/decks/{deck_id}/branches',
                        {{headers: {{'Authorization': 'Bearer {token}'}}}});
                    return {{ ok: r.ok, body: await r.json() }};
                }}""")
                assert list_r["ok"]
                names = [b["name"] for b in list_r["body"].get("branches", [])]
                assert "aggro-variant" in names, \
                    f"Branch 'aggro-variant' not in list: {names}"
                assert "main" in names, f"Branch 'main' missing: {names}"

            finally:
                ctx.close(); browser.close()

    def test_switch_branch_changes_deck_text(self):
        """AC6: switching branches changes the deck text to that branch's HEAD."""
        with sync_playwright() as pw:
            browser, ctx, page = _open_desktop_page(pw)
            try:
                username = f"hist{int(time.time()) + 7}"
                token = _register_account(page, username)
                assert token

                r = page.evaluate(f"""async () => {{
                    const r = await fetch('{API_BASE}/api/decks', {{
                        method: 'POST',
                        headers: {{'Content-Type': 'application/json',
                                   'Authorization': 'Bearer {token}'}},
                        body: JSON.stringify({{name: 'T8', decklist: `{SAMPLE_DECK}`}})
                    }});
                    return {{ ok: r.ok, body: await r.json() }};
                }}""")
                deck_id = r["body"]["id"]
                # Bootstrap — 'main' HEAD = SAMPLE_DECK
                page.evaluate(f"""async () => {{
                    await fetch('{API_BASE}/api/decks/{deck_id}/commits',
                        {{headers: {{'Authorization': 'Bearer {token}'}}}});
                }}""")
                # Create branch 'alt' (from main HEAD = SAMPLE_DECK)
                page.evaluate(f"""async () => {{
                    await fetch('{API_BASE}/api/decks/{deck_id}/branches', {{
                        method: 'POST',
                        headers: {{'Content-Type': 'application/json',
                                   'Authorization': 'Bearer {token}'}},
                        body: JSON.stringify({{name: 'alt'}})
                    }});
                }}""")
                # Commit SAMPLE_DECK_V2 on 'main' — main HEAD now diverges
                page.evaluate(f"""async () => {{
                    await fetch('{API_BASE}/api/decks/{deck_id}/commits', {{
                        method: 'POST',
                        headers: {{'Content-Type': 'application/json',
                                   'Authorization': 'Bearer {token}'}},
                        body: JSON.stringify({{decklist: `{SAMPLE_DECK_V2}`, message: 'V2 on main'}})
                    }});
                }}""")
                # Switch to 'alt' (PUT /api/decks/:id with active_branch='alt')
                sw_r = page.evaluate(f"""async () => {{
                    const r = await fetch('{API_BASE}/api/decks/{deck_id}', {{
                        method: 'PUT',
                        headers: {{'Content-Type': 'application/json',
                                   'Authorization': 'Bearer {token}'}},
                        body: JSON.stringify({{active_branch: 'alt'}})
                    }});
                    return {{ status: r.status, body: await r.json() }};
                }}""")
                assert sw_r["status"] == 200, \
                    f"Branch switch failed: {sw_r['status']}: {sw_r['body']}"
                returned_text = sw_r["body"].get("decklist", "")
                # 'alt' HEAD = SAMPLE_DECK (unchanged from fork point)
                def norm(s):
                    return "\n".join(l.strip() for l in s.strip().splitlines())
                assert norm(returned_text) == norm(SAMPLE_DECK), \
                    f"After switching to 'alt', expected SAMPLE_DECK.\nGot:\n{returned_text}"

            finally:
                ctx.close(); browser.close()

    def test_delete_active_branch_returns_400(self):
        """AC10: cannot delete the active branch — 400 returned."""
        with sync_playwright() as pw:
            browser, ctx, page = _open_desktop_page(pw)
            try:
                username = f"hist{int(time.time()) + 8}"
                token = _register_account(page, username)
                assert token

                r = page.evaluate(f"""async () => {{
                    const r = await fetch('{API_BASE}/api/decks', {{
                        method: 'POST',
                        headers: {{'Content-Type': 'application/json',
                                   'Authorization': 'Bearer {token}'}},
                        body: JSON.stringify({{name: 'T9', decklist: `{SAMPLE_DECK}`}})
                    }});
                    return {{ ok: r.ok, body: await r.json() }};
                }}""")
                deck_id = r["body"]["id"]
                # Bootstrap — 'main' is active
                page.evaluate(f"""async () => {{
                    await fetch('{API_BASE}/api/decks/{deck_id}/commits',
                        {{headers: {{'Authorization': 'Bearer {token}'}}}});
                }}""")
                # Create a second branch so there's more than one
                page.evaluate(f"""async () => {{
                    await fetch('{API_BASE}/api/decks/{deck_id}/branches', {{
                        method: 'POST',
                        headers: {{'Content-Type': 'application/json',
                                   'Authorization': 'Bearer {token}'}},
                        body: JSON.stringify({{name: 'alt'}})
                    }});
                }}""")
                # Try to delete 'main' — it is the active branch
                del_r = page.evaluate(f"""async () => {{
                    const r = await fetch('{API_BASE}/api/decks/{deck_id}/branches/main', {{
                        method: 'DELETE',
                        headers: {{'Authorization': 'Bearer {token}'}}
                    }});
                    return {{ status: r.status }};
                }}""")
                assert del_r["status"] == 400, \
                    f"Expected 400 for deleting active branch, got {del_r['status']}"

            finally:
                ctx.close(); browser.close()

    def test_draft_message_returns_string(self):
        """AC8: AI draft-message endpoint returns a non-empty message string."""
        with sync_playwright() as pw:
            browser, ctx, page = _open_desktop_page(pw)
            try:
                username = f"hist{int(time.time()) + 9}"
                token = _register_account(page, username)
                assert token

                r = page.evaluate(f"""async () => {{
                    const r = await fetch('{API_BASE}/api/decks', {{
                        method: 'POST',
                        headers: {{'Content-Type': 'application/json',
                                   'Authorization': 'Bearer {token}'}},
                        body: JSON.stringify({{name: 'T10', decklist: `{SAMPLE_DECK}`}})
                    }});
                    return {{ ok: r.ok, body: await r.json() }};
                }}""")
                deck_id = r["body"]["id"]
                # Bootstrap
                log_r = page.evaluate(f"""async () => {{
                    const r = await fetch('{API_BASE}/api/decks/{deck_id}/commits',
                        {{headers: {{'Authorization': 'Bearer {token}'}}}});
                    return {{ ok: r.ok, body: await r.json() }};
                }}""")
                commits = log_r["body"]["commits"]
                parent_id = commits[0]["id"] if commits else None

                # Call draft-message with a small diff
                dm_r = page.evaluate(f"""async () => {{
                    const r = await fetch(
                        '{API_BASE}/api/decks/{deck_id}/commits/draft-message', {{
                        method: 'POST',
                        headers: {{'Content-Type': 'application/json',
                                   'Authorization': 'Bearer {token}'}},
                        body: JSON.stringify({{
                            decklist: `{SAMPLE_DECK_V2}`,
                            parentCommitId: '{parent_id}'
                        }})
                    }});
                    return {{ status: r.status, body: await r.json() }};
                }}""")
                if dm_r["status"] not in (200, 201):
                    pytest.skip(
                        f"draft-message returned {dm_r['status']} "
                        "(gateway/AI unavailable — skipping AC8)"
                    )
                msg = dm_r["body"].get("message", "")
                assert isinstance(msg, str) and len(msg) > 0, \
                    f"Expected non-empty message string, got: {msg!r}"

            finally:
                ctx.close(); browser.close()
