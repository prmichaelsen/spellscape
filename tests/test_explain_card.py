"""
Tests for the P9.1 "Explain this card" feature.

Covers:
  1. Explain button appears in preview panel when user is signed in (P9+)
  2. Explain button is absent when user is not signed in
  3. After mocked API response, explanation appears and button is hidden
  4. After API error, button is re-enabled

Run with:
  /mnt/ext/reflection/.venv/bin/python -I -m pytest tests/test_explain_card.py -v
"""

import http.server
import os
import threading

import pytest
from playwright.sync_api import sync_playwright

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

# ---------------------------------------------------------------------------
# Local HTTP server fixture
# ---------------------------------------------------------------------------


def _start_server():
    orig_dir = os.getcwd()
    os.chdir(REPO_ROOT)
    server = http.server.HTTPServer(
        ("127.0.0.1", 0), http.server.SimpleHTTPRequestHandler
    )
    os.chdir(orig_dir)
    port = server.server_address[1]
    server.RequestHandlerClass.log_message = lambda *a: None
    t = threading.Thread(target=server.serve_forever, daemon=True)
    t.start()
    return server, port


@pytest.fixture(scope="module")
def base_url():
    server, port = _start_server()
    yield f"http://127.0.0.1:{port}"
    server.shutdown()


# ---------------------------------------------------------------------------
# Mock data
# ---------------------------------------------------------------------------

# Mock get-session response (simulates a signed-in user)
_MOCK_SESSION = """{
  "user": {
    "id": "test-user-123",
    "name": "testuser",
    "username": "testuser",
    "email": "testuser@users.spellscape.invalid"
  },
  "session": { "id": "sess-abc", "token": "tok-abc" }
}"""

_EXPLAIN_RESPONSE = """{
  "explanation": "Lightning Bolt is the premier red removal spell, dealing 3 damage for a single red mana. In a Mono-Red Aggro deck it clears blockers in the early turns and closes out games by targeting the opponent directly when the board stalls. Its versatility makes it exceptional in any red aggro shell."
}"""

_EXPLAIN_ERROR_RESPONSE = """{
  "error": "AI features are coming soon for your account."
}"""


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


def _new_page_with_session(pw, base_url, phase=9):
    """Return a page with a mocked signed-in session."""
    browser = pw.chromium.launch()
    # Block service workers: sw.js calls window.location.reload() on
    # controllerchange, which destroys the execution context mid-evaluate.
    ctx = browser.new_context(
        viewport={"width": 390, "height": 844},
        service_workers="block",
    )
    page = ctx.new_page()

    # Route the session endpoint BEFORE navigation so maybeRestoreSession()
    # returns a valid user and sets _p8User in the app closure.
    page.route("**/api/auth/get-session", lambda route: route.fulfill(
        status=200,
        content_type="application/json",
        body=_MOCK_SESSION,
    ))
    # Suppress unrelated API noise (devices, decks, usage, etc.)
    page.route("**/api/ai/usage", lambda route: route.fulfill(
        status=200, content_type="application/json",
        body='{"ai_enabled": true, "cost_usd_this_month": 0, '
             '"monthly_limit_usd": 1.0, "requests_this_month": 0}',
    ))

    page.goto(f"{base_url}/?p={phase}", wait_until="domcontentloaded")

    # Wait until updateAccountBtn() fires — indicates _p8User is set.
    # accountBtn gains a title containing the username.
    page.wait_for_function(
        "() => (document.getElementById('accountBtn')?.title || '').includes('testuser')",
        timeout=8000,
    )

    return browser, page


def _new_page_no_session(pw, base_url, phase=9):
    """Return a page with no active session (signed out)."""
    browser = pw.chromium.launch()
    # Block service workers: sw.js calls window.location.reload() on
    # controllerchange, which destroys the execution context mid-evaluate.
    ctx = browser.new_context(
        viewport={"width": 390, "height": 844},
        service_workers="block",
    )
    page = ctx.new_page()

    # Return 401 for session so _p8User stays null
    page.route("**/api/auth/get-session", lambda route: route.fulfill(
        status=401, content_type="application/json",
        body='{"error": "not authenticated"}',
    ))

    page.goto(f"{base_url}/?p={phase}", wait_until="domcontentloaded")
    # Short wait for session restore to complete (returns 401 → no-op)
    page.wait_for_timeout(500)

    return browser, page


def _open_lightning_bolt_preview(page):
    """Open the preview overlay for Lightning Bolt via showPreview()."""
    page.evaluate("""() => {
        const card = {
            name: 'Lightning Bolt',
            type_line: 'Instant',
            image_uris: {
                normal: 'https://cards.scryfall.io/normal/front/e/3/e3285e6b-3e79-4d7c-bf96-d920f973b122.jpg'
            },
            oracle_text: 'Lightning Bolt deals 3 damage to any target.',
            keywords: [],
            mana_cost: '{R}',
            cmc: 1.0,
            legalities: {}
        };
        showPreview(card.image_uris.normal, card.name, card);
    }""")
    page.wait_for_selector("#previewOverlay:not([hidden])", timeout=8000)
    # Allow async _renderPreviewAsync to populate the details panel
    page.wait_for_timeout(2000)


# ---------------------------------------------------------------------------
# 1. Explain button visible for signed-in P9 user
# ---------------------------------------------------------------------------


def test_explain_btn_visible_when_signed_in(base_url):
    """Explain button appears in preview details panel for signed-in P9 users."""
    with sync_playwright() as pw:
        browser, page = _new_page_with_session(pw, base_url, phase=9)
        _open_lightning_bolt_preview(page)

        # Details panel should be visible
        page.wait_for_selector("#previewDetails:not([hidden])", timeout=5000)

        btn = page.query_selector(".pd-explain-btn")
        assert btn is not None, "Expected .pd-explain-btn in preview details"

        label = page.text_content(".pd-explain-btn")
        assert "explain" in label.lower(), (
            f"Expected 'explain' in button text, got: {label!r}"
        )

        browser.close()


# ---------------------------------------------------------------------------
# 2. Explain button absent when NOT signed in
# ---------------------------------------------------------------------------


def test_explain_btn_absent_when_not_signed_in(base_url):
    """Explain button does NOT appear for signed-out users."""
    with sync_playwright() as pw:
        browser, page = _new_page_no_session(pw, base_url, phase=9)
        _open_lightning_bolt_preview(page)
        page.wait_for_timeout(500)

        btn = page.query_selector(".pd-explain-btn")
        assert btn is None, (
            "Explain button should not appear for signed-out users"
        )

        browser.close()


# ---------------------------------------------------------------------------
# 3. Explanation appears after mocked successful API call
# ---------------------------------------------------------------------------


def test_explain_shows_result_on_success(base_url):
    """Clicking Explain shows the explanation text after API returns."""
    with sync_playwright() as pw:
        browser, page = _new_page_with_session(pw, base_url, phase=9)

        page.route("**/api/ai/explain", lambda route: route.fulfill(
            status=200,
            content_type="application/json",
            body=_EXPLAIN_RESPONSE,
        ))

        _open_lightning_bolt_preview(page)

        page.wait_for_selector("#previewDetails:not([hidden])", timeout=5000)
        page.wait_for_selector(".pd-explain-btn", timeout=3000)

        page.click(".pd-explain-btn")

        # Wait for the "Card explained" section to appear
        page.wait_for_function("""() => {
            const divs = document.querySelectorAll('.pd-ai-reason');
            return Array.from(divs).some(d => !d.hidden &&
                d.querySelector('.pd-ai-reason-label')?.textContent === 'Card explained');
        }""", timeout=10000)

        result_text = page.evaluate("""() => {
            const divs = document.querySelectorAll('.pd-ai-reason');
            const el = Array.from(divs).find(d => !d.hidden &&
                d.querySelector('.pd-ai-reason-label')?.textContent === 'Card explained');
            return el?.querySelector('.pd-ai-reason-text')?.textContent || '';
        }""")

        assert len(result_text) > 20, (
            f"Expected explanation text, got: {result_text!r}"
        )

        # Button wrap should be hidden
        wrap_hidden = page.evaluate("""() => {
            const wrap = document.querySelector('.pd-explain-wrap');
            return wrap ? wrap.hidden : true;
        }""")
        assert wrap_hidden, "Explain button wrap should be hidden after explanation loads"

        browser.close()


# ---------------------------------------------------------------------------
# 4. API error re-enables button
# ---------------------------------------------------------------------------


def test_explain_error_reenables_button(base_url):
    """When the API returns a 403, the explain button is re-enabled."""
    with sync_playwright() as pw:
        browser, page = _new_page_with_session(pw, base_url, phase=9)

        page.route("**/api/ai/explain", lambda route: route.fulfill(
            status=403,
            content_type="application/json",
            body=_EXPLAIN_ERROR_RESPONSE,
        ))

        _open_lightning_bolt_preview(page)

        page.wait_for_selector("#previewDetails:not([hidden])", timeout=5000)
        page.wait_for_selector(".pd-explain-btn", timeout=3000)

        page.click(".pd-explain-btn")

        # Wait for the async call to complete and button to be re-enabled
        page.wait_for_function(
            "() => !(document.querySelector('.pd-explain-btn')?.disabled ?? true)",
            timeout=8000,
        )

        btn_text = page.text_content(".pd-explain-btn")
        assert "explain" in btn_text.lower(), (
            f"Expected button to have 'explain' text after re-enable, got: {btn_text!r}"
        )

        browser.close()
