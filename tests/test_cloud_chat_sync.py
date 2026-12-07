"""
Tests for cloud chat sync and legality recheck on format change.

Covers:
  1. cloud_loads_cross_device — chat saved on "device A" loads from D1
     when the same signed-in user opens a fresh browser context with the
     same cloud deck UUID.
  2. other_user_cannot_read   — the API returning 404 (ownership check)
     causes the chat panel to show empty state, not the other user's chat.
  3. illegal_card_marked       — after changing deck format, a card whose
     legalities do not include the new format acquires .chat-card-illegal
     and shows the illegal label.

Run with:
  /mnt/ext/reflection/.venv/bin/python -I -m pytest tests/test_cloud_chat_sync.py -v
"""

import http.server
import json
import os
import threading

import pytest
from playwright.sync_api import sync_playwright

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

# A fixed UUID to represent a cloud-saved deck
_CLOUD_UUID = "a1b2c3d4-e5f6-7890-abcd-ef1234567890"

# Minimal deck text to load
_DECK_TEXT = "Deck\n4 Lightning Bolt\n2 Island\n"

# Auth token value (fake; routes are mocked so the server never sees it)
_FAKE_TOKEN = "fake-bearer-token-test"

# History the "server" returns for the cross-device load test
_SAVED_HISTORY = json.dumps({
    "messages": [
        {"role": "user", "content": "What should I add to my burn deck?"},
        {
            "role": "assistant",
            "content": "Consider adding more direct damage spells.",
            "cards": [],
            "deckOps": [],
        },
    ],
    "summary": None,
})

_EMPTY_HISTORY = json.dumps({"messages": [], "summary": None})

_USAGE_MOCK = json.dumps({
    "ai_enabled": True,
    "cost_usd_this_month": 0.0,
    "monthly_limit_usd": 1.0,
    "requests_this_month": 0,
})

# Lightning Bolt WITH legalities so legality recheck has data to work with
_LIGHTNING_BOLT_FULL = {
    "name": "Lightning Bolt",
    "type_line": "Instant",
    "image_uris": {
        "normal": "https://cards.scryfall.io/normal/front/e/3/e3285e6b.jpg"
    },
    "oracle_text": "Lightning Bolt deals 3 damage to any target.",
    "keywords": [],
    "legalities": {
        "standard": "not_legal",
        "pioneer": "not_legal",
        "modern": "legal",
        "legacy": "legal",
        "vintage": "legal",
        "commander": "legal",
        "pauper": "not_legal",
    },
}

_SCRYFALL_COLLECTION_MOCK = json.dumps({
    "data": [_LIGHTNING_BOLT_FULL],
    "not_found": [],
})

# AI chat response returning Lightning Bolt as a recommendation
_MOCK_CHAT_RECOMMEND = json.dumps({
    "text": "Lightning Bolt is a great burn spell for your deck.",
    "deck_ops": [],
    "cards": [
        {"name": "Lightning Bolt", "reasoning": "Best red removal, 3 damage for 1 mana."},
    ],
    "usage": {
        "cost_usd_this_request": 0.0003,
        "cost_usd_this_month": 0.0003,
        "monthly_limit_usd": 1.0,
        "requests_this_month": 1,
    },
})


# ---------------------------------------------------------------------------
# Local HTTP server fixture (module-scoped)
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
# Helpers
# ---------------------------------------------------------------------------


def _new_page_p9(pw, base_url):
    """Launch a fresh browser context at phase=9."""
    browser = pw.chromium.launch()
    # Block service workers: sw.js calls window.location.reload() on
    # controllerchange, which destroys the execution context mid-evaluate.
    ctx = browser.new_context(
        viewport={"width": 390, "height": 844},
        service_workers="block",
    )
    page = ctx.new_page()
    page.goto(f"{base_url}/?p=9", wait_until="domcontentloaded")
    return browser, page


def _inject_cloud_state(page, deck_text=_DECK_TEXT, uuid=_CLOUD_UUID, token=_FAKE_TOKEN):
    """Inject auth token and cloud deck globals so the app thinks a cloud deck is loaded."""
    page.evaluate(
        """([token, uuid, text]) => {
            localStorage.setItem('spellscape-auth-token', token);
            const ta = document.getElementById('decklistInput');
            if (ta) ta.value = text;
            // Module-level globals set by saveCurrentDeckToCloud / renderCloudDecks
            if (typeof _currentCloudDeckId !== 'undefined') {
                _currentCloudDeckId   = uuid;
                _currentCloudDeckText = text;
            }
        }""",
        [token, uuid, deck_text],
    )


def _open_chat_panel(page):
    page.evaluate(
        "() => { const btn = document.getElementById('browserAiChatBtn'); if (btn) btn.click(); }"
    )
    page.wait_for_selector("#aiChatPanel:not([hidden])", timeout=3000)


def _send_message(page, text):
    page.evaluate(
        """(msg) => {
            const ta = document.getElementById('aiChatInput');
            if (ta) { ta.value = msg; ta.dispatchEvent(new Event('input')); }
        }""",
        text,
    )
    page.click("#aiChatSend")


# ---------------------------------------------------------------------------
# Tests
# ---------------------------------------------------------------------------


def test_cloud_chat_loads_cross_device(base_url):
    """
    Scenario: user saved a chat on device A. On device B (fresh context),
    when the app loads the same cloud deck UUID with an auth token, the GET
    /api/ai/chat-history/{uuid} call returns the saved messages and they render.
    """
    with sync_playwright() as pw:
        browser, page = _new_page_p9(pw, base_url)

        # Mock the backend: return pre-saved history for the cloud UUID
        page.route(
            f"**/{_CLOUD_UUID}",
            lambda route: route.fulfill(
                status=200,
                content_type="application/json",
                body=_SAVED_HISTORY,
            ),
        )
        page.route(
            "**/api/ai/usage",
            lambda route: route.fulfill(
                status=200,
                content_type="application/json",
                body=_USAGE_MOCK,
            ),
        )

        # Simulate device B: inject cloud state so _newChatDeckId() returns the UUID
        _inject_cloud_state(page)

        # Open chat panel → triggers _loadChatHistory() which GETs from D1
        _open_chat_panel(page)

        # History should render: the saved user message should appear
        page.wait_for_selector(".chat-msg-user", timeout=4000)
        user_text = page.text_content(".chat-msg-user")
        assert "What should I add" in user_text, (
            f"Expected saved message to appear; got: {user_text!r}"
        )

        browser.close()


def test_other_user_cannot_read_chat(base_url):
    """
    When the API returns 404 for the cloud UUID (ownership check), the chat
    panel falls back to localStorage (which is also empty) and shows empty state.
    No messages from the other user's history are rendered.
    """
    with sync_playwright() as pw:
        browser, page = _new_page_p9(pw, base_url)

        # Mock the backend: ownership check fails → 404
        page.route(
            f"**/{_CLOUD_UUID}",
            lambda route: route.fulfill(
                status=404,
                content_type="application/json",
                body=json.dumps({"error": "deck not found"}),
            ),
        )
        page.route(
            "**/api/ai/usage",
            lambda route: route.fulfill(
                status=200,
                content_type="application/json",
                body=_USAGE_MOCK,
            ),
        )

        _inject_cloud_state(page)
        _open_chat_panel(page)

        # Give the async load a moment to settle
        page.wait_for_timeout(600)

        # No user messages should be rendered (empty state)
        count = page.evaluate(
            "() => document.querySelectorAll('.chat-msg-user').length"
        )
        assert count == 0, (
            f"Expected 0 user messages after 404, got {count}"
        )

        browser.close()


def test_illegal_card_marked_after_format_change(base_url):
    """
    After the AI chat recommends Lightning Bolt, changing the deck format to
    'standard' (Lightning Bolt is not_legal there) marks the card slot with
    .chat-card-illegal and shows the 'Not legal in standard' label.
    """
    with sync_playwright() as pw:
        browser, page = _new_page_p9(pw, base_url)

        # Empty history (no prior chat)
        page.route(
            "**/api/ai/chat-history/**",
            lambda route: route.fulfill(
                status=200,
                content_type="application/json",
                body=_EMPTY_HISTORY,
            ),
        )
        # AI chat returns Lightning Bolt as a recommendation
        page.route(
            "**/api/ai/chat",
            lambda route: route.fulfill(
                status=200,
                content_type="application/json",
                body=_MOCK_CHAT_RECOMMEND,
            ),
        )
        page.route(
            "**/api/ai/usage",
            lambda route: route.fulfill(
                status=200,
                content_type="application/json",
                body=_USAGE_MOCK,
            ),
        )
        # Scryfall collection: return Lightning Bolt WITH legalities
        page.route(
            "**/api.scryfall.com/cards/collection",
            lambda route: route.fulfill(
                status=200,
                content_type="application/json",
                body=_SCRYFALL_COLLECTION_MOCK,
            ),
        )

        # Load a deck so the stats section (and statsFmtSelect) renders
        page.evaluate(
            """() => {
                const ta = document.getElementById('decklistInput');
                if (ta) {
                    ta.value = 'Deck\\n4 Lightning Bolt\\n2 Island\\n';
                    ta.dispatchEvent(new Event('input'));
                }
            }"""
        )
        # Give the deck render + stats section a moment to initialise
        page.wait_for_timeout(400)

        _open_chat_panel(page)

        # Send a message — the mock returns Lightning Bolt
        _send_message(page, "Should I add more burn?")

        # Wait for the card slot to appear
        page.wait_for_selector(
            ".chat-card-slot[data-name='Lightning Bolt']", timeout=5000
        )

        # With no format selected, the card should NOT be marked illegal
        is_illegal_before = page.evaluate(
            "() => document.querySelector(\".chat-card-slot[data-name='Lightning Bolt']\")"
            "?.classList.contains('chat-card-illegal')"
        )
        assert not is_illegal_before, "Card should not be illegal when no format is set"

        # Change format to 'standard' — Lightning Bolt is not_legal there.
        # Set the module-level _selectedFormat and call the refresh hook
        # directly (avoids depending on UI render order of statsFmtSelect).
        page.evaluate(
            """() => {
                if (typeof _selectedFormat !== 'undefined') {
                    _selectedFormat = 'standard';
                }
                // Trigger the cross-closure hook wired by initP9
                if (typeof _refreshChatLegality === 'function') {
                    _refreshChatLegality();
                }
            }"""
        )

        # The DOM update from _refreshChatCardLegality is synchronous;
        # a short wait guards against any RAF / microtask flush.
        page.wait_for_timeout(200)

        # Card slot should now have the illegal class
        is_illegal_after = page.evaluate(
            "() => document.querySelector(\".chat-card-slot[data-name='Lightning Bolt']\")"
            "?.classList.contains('chat-card-illegal')"
        )
        assert is_illegal_after, (
            "Expected .chat-card-illegal on Lightning Bolt after switching to Standard"
        )

        # The overlay label should read "Not legal in standard"
        label_text = page.evaluate(
            "() => document.querySelector('.chat-card-illegal-label')?.textContent"
        )
        assert label_text and "standard" in label_text.lower(), (
            f"Expected illegal label mentioning 'standard'; got: {label_text!r}"
        )

        browser.close()
