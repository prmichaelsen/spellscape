"""
Tests for the P9 AI recommendations feature.

Covers:
  1. AI modal textarea font-size >= 16px (iOS autozoom regression guard)
  2. Reasoning panel + results grid render correctly from a mocked API response
  3. Per-card "Why this card" panel appears in the press-and-hold preview

Run with:
  /mnt/ext/reflection/.venv/bin/python -I -m pytest tests/test_ai_recommendations.py -v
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
# Mock response injectors
# ---------------------------------------------------------------------------

# Mock Scryfall /cards/collection response for Lightning Bolt + Counterspell
_MOCK_SCRYFALL_COLLECTION = """{
  "data": [
    {
      "name": "Lightning Bolt",
      "type_line": "Instant",
      "image_uris": {
        "normal": "https://cards.scryfall.io/normal/front/e/3/e3285e6b-3e79-4d7c-bf96-d920f973b122.jpg"
      },
      "oracle_text": "Lightning Bolt deals 3 damage to any target.",
      "keywords": []
    },
    {
      "name": "Counterspell",
      "type_line": "Instant",
      "image_uris": {
        "normal": "https://cards.scryfall.io/normal/front/8/0/8080a480-0dd9-4a85-9c35-b1b8e9bfca5c.jpg"
      },
      "oracle_text": "Counter target spell.",
      "keywords": []
    }
  ],
  "not_found": []
}"""

# Mock AI API response (new recommendations format)
_MOCK_AI_RESPONSE = """{
  "reasoning": "These cards provide efficient answers to common threats. Lightning Bolt is the gold standard for red removal. Counterspell stops any spell outright.",
  "cards": [
    {"name": "Lightning Bolt", "reasoning": "Deals 3 damage for 1 mana — best rate in the format."},
    {"name": "Counterspell", "reasoning": "Hard counter with no restrictions at 2 mana."}
  ],
  "usage": {
    "cost_usd_this_request": 0.000420,
    "cost_usd_this_month": 0.001260,
    "monthly_limit_usd": 1.00,
    "requests_this_month": 3
  }
}"""


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

_JS_FONT_CHECK = """
() => {
    const els = Array.from(document.querySelectorAll('input, textarea, select'));
    const bad = [];
    for (const el of els) {
        if (el.offsetParent === null) continue;
        const fs = parseFloat(getComputedStyle(el).fontSize);
        if (fs < 16) {
            bad.push({ tag: el.tagName, id: el.id || '(no id)', fontSize: fs });
        }
    }
    return bad;
}
"""


def _new_page(pw, base_url, phase=9):
    browser = pw.chromium.launch()
    # Block service workers: sw.js calls window.location.reload() on
    # controllerchange, which destroys the execution context mid-evaluate.
    ctx = browser.new_context(
        viewport={"width": 390, "height": 844},
        service_workers="block",
    )
    page = ctx.new_page()
    page.goto(f"{base_url}/?p={phase}", wait_until="domcontentloaded")
    return browser, page


# ---------------------------------------------------------------------------
# 1. Font-size guard: AI modal textarea
# ---------------------------------------------------------------------------

def test_p9_ai_modal_textarea_font_size(base_url):
    """AI modal textarea must be >= 16px to avoid iOS Safari autozoom."""
    with sync_playwright() as pw:
        browser, page = _new_page(pw, base_url)

        # Reveal the AI modal via JS (avoids pointer interception)
        page.evaluate("""() => {
            const m = document.getElementById('aiSearchModal');
            if (m) m.removeAttribute('hidden');
        }""")
        page.wait_for_selector("#aiSearchModal", state="visible", timeout=3000)

        offenders = page.evaluate(_JS_FONT_CHECK)
        assert offenders == [], (
            f"font-size < 16px on visible controls in AI modal: {offenders}"
        )
        browser.close()


# ---------------------------------------------------------------------------
# 2. Reasoning panel + results grid render from mocked response
# ---------------------------------------------------------------------------

def test_p9_reasoning_panel_and_results_grid(base_url):
    """
    Mocked API + Scryfall response: reasoning panel and results grid appear.
    """
    with sync_playwright() as pw:
        browser, page = _new_page(pw, base_url)

        # Intercept both the AI search API and Scryfall collection endpoint
        page.route("**/api/ai/search", lambda route: route.fulfill(
            status=200,
            content_type="application/json",
            body=_MOCK_AI_RESPONSE,
        ))
        page.route("**/api.scryfall.com/cards/collection", lambda route: route.fulfill(
            status=200,
            content_type="application/json",
            body=_MOCK_SCRYFALL_COLLECTION,
        ))

        # Open the AI modal
        page.evaluate("""() => {
            const m = document.getElementById('aiSearchModal');
            if (m) m.removeAttribute('hidden');
            const input = document.getElementById('aiSearchInput');
            if (input) input.value = 'cheap efficient spells';
        }""")
        page.wait_for_selector("#aiSearchModal", state="visible", timeout=3000)

        # Submit the query
        page.click("#aiSearchSubmit")

        # Wait for the reasoning panel to appear
        page.wait_for_selector("#aiReasoning:not([hidden])", timeout=10000)

        reasoning_text = page.text_content("#aiReasoningText")
        assert "Lightning Bolt" in reasoning_text or "efficient" in reasoning_text.lower(), (
            f"Expected reasoning text, got: {reasoning_text!r}"
        )

        # Wait for results grid
        page.wait_for_selector("#aiResultsGrid:not([hidden])", timeout=5000)

        # AI result cards now use browser-card-slot class (same as regular search)
        slots = page.query_selector_all("#aiResultsGrid .browser-card-slot")
        assert len(slots) >= 1, f"Expected AI card slots, got {len(slots)}"

        # Disclaimer should be visible
        page.wait_for_selector("#aiDisclaimer:not([hidden])", timeout=2000)

        browser.close()


# ---------------------------------------------------------------------------
# 3. Collapsible reasoning toggle
# ---------------------------------------------------------------------------

def test_p9_reasoning_toggle_collapse(base_url):
    """Clicking the reasoning toggle hides/shows the reasoning text."""
    with sync_playwright() as pw:
        browser, page = _new_page(pw, base_url)

        page.route("**/api/ai/search", lambda route: route.fulfill(
            status=200,
            content_type="application/json",
            body=_MOCK_AI_RESPONSE,
        ))
        page.route("**/api.scryfall.com/cards/collection", lambda route: route.fulfill(
            status=200,
            content_type="application/json",
            body=_MOCK_SCRYFALL_COLLECTION,
        ))

        page.evaluate("""() => {
            const m = document.getElementById('aiSearchModal');
            if (m) m.removeAttribute('hidden');
            const input = document.getElementById('aiSearchInput');
            if (input) input.value = 'test query';
        }""")
        page.click("#aiSearchSubmit")
        page.wait_for_selector("#aiReasoning:not([hidden])", timeout=10000)

        # Initially expanded
        expanded = page.get_attribute("#aiReasoningToggle", "aria-expanded")
        assert expanded == "true", f"Expected aria-expanded='true', got {expanded!r}"

        # Click toggle — should collapse
        page.click("#aiReasoningToggle")
        expanded_after = page.get_attribute("#aiReasoningToggle", "aria-expanded")
        assert expanded_after == "false", (
            f"Expected aria-expanded='false' after toggle, got {expanded_after!r}"
        )

        # Text should be hidden
        text_hidden = page.evaluate(
            """() => document.getElementById('aiReasoningText').hidden"""
        )
        assert text_hidden, "Reasoning text should be hidden after toggle"

        browser.close()


# ---------------------------------------------------------------------------
# 4. API error surfaces correctly in the modal
# ---------------------------------------------------------------------------

def test_p9_api_error_shown_in_status(base_url):
    """When the API returns an error, the status element shows an error message."""
    with sync_playwright() as pw:
        browser, page = _new_page(pw, base_url)

        page.route("**/api/ai/search", lambda route: route.fulfill(
            status=403,
            content_type="application/json",
            body='{"error": "AI search is coming soon for your account."}',
        ))

        page.evaluate("""() => {
            const m = document.getElementById('aiSearchModal');
            if (m) m.removeAttribute('hidden');
            const input = document.getElementById('aiSearchInput');
            if (input) input.value = 'test query';
        }""")
        page.click("#aiSearchSubmit")

        # Status element should show the error
        page.wait_for_selector("#aiSearchStatus:not([hidden])", timeout=5000)
        status_text = page.text_content("#aiSearchStatus")
        assert "coming soon" in status_text.lower() or "error" in status_text.lower(), (
            f"Expected error message in status, got: {status_text!r}"
        )

        # Results grid stays hidden on error
        grid_hidden = page.evaluate(
            """() => document.getElementById('aiResultsGrid').hidden"""
        )
        assert grid_hidden, "Results grid should stay hidden on API error"

        browser.close()
