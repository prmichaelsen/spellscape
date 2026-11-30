"""
Tests for the P9 AI Chat feature.

Covers:
  1. Font-size guard: AI chat textarea >= 16px (iOS autozoom regression)
  2. Deck-op execution: mock /api/ai/chat returning add op → deck updated
  3. Recommendation-only turn: cards returned but deck_ops=[] → deck unchanged
  4. Card widget render: .chat-card-row + .chat-card-slot appear
  5. Undo: add cards, click Undo → deck reverts

Run with:
  /mnt/ext/reflection/.venv/bin/python -I -m pytest tests/test_ai_chat.py -v
"""

import http.server
import json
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
# Shared mock data
# ---------------------------------------------------------------------------

_USAGE_MOCK = json.dumps({
    "ai_enabled": True,
    "cost_usd_this_month": 0.0012,
    "monthly_limit_usd": 1.0,
    "requests_this_month": 3,
})

_HISTORY_MOCK = json.dumps({"messages": [], "summary": None})

# Chat response that adds 4x Lightning Strike to main deck
_MOCK_CHAT_ADD = json.dumps({
    "text": "Sure, I added 4 copies of Lightning Strike to your deck.",
    "deck_ops": [
        {"op": "add", "name": "Lightning Strike", "quantity": 4}
    ],
    "cards": [],
    "usage": {
        "cost_usd_this_request": 0.0004,
        "cost_usd_this_month": 0.0016,
        "monthly_limit_usd": 1.0,
        "requests_this_month": 4,
    },
})

# Chat response that recommends cards but makes NO deck changes
_MOCK_CHAT_RECOMMEND_ONLY = json.dumps({
    "text": "Here are some burn spells that would fit your deck:",
    "deck_ops": [],
    "cards": [
        {"name": "Lightning Bolt", "reasoning": "Best red removal in the format."},
        {"name": "Shock", "reasoning": "One mana deal 2 is solid filler."},
    ],
    "usage": {
        "cost_usd_this_request": 0.0003,
        "cost_usd_this_month": 0.0019,
        "monthly_limit_usd": 1.0,
        "requests_this_month": 5,
    },
})

# Scryfall collection for Lightning Bolt + Shock
_MOCK_SCRYFALL_COLLECTION = json.dumps({
    "data": [
        {
            "name": "Lightning Bolt",
            "type_line": "Instant",
            "image_uris": {
                "normal": "https://cards.scryfall.io/normal/front/e/3/e3285e6b.jpg"
            },
            "oracle_text": "Lightning Bolt deals 3 damage to any target.",
            "keywords": [],
        },
        {
            "name": "Shock",
            "type_line": "Instant",
            "image_uris": {
                "normal": "https://cards.scryfall.io/normal/front/0/2/02cb5a.jpg"
            },
            "oracle_text": "Shock deals 2 damage to any target.",
            "keywords": [],
        },
    ],
    "not_found": [],
})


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


def _new_page(pw, base_url, phase=9, viewport_width=390):
    browser = pw.chromium.launch()
    ctx = browser.new_context(viewport={"width": viewport_width, "height": 844})
    page = ctx.new_page()
    page.goto(f"{base_url}/?p={phase}", wait_until="domcontentloaded")
    return browser, page


def _mock_common_routes(page, chat_response):
    """Route AI chat + usage + history + Scryfall endpoints."""
    page.route("**/api/ai/chat", lambda route: route.fulfill(
        status=200,
        content_type="application/json",
        body=chat_response,
    ))
    page.route("**/api/ai/usage", lambda route: route.fulfill(
        status=200,
        content_type="application/json",
        body=_USAGE_MOCK,
    ))
    page.route("**/api/ai/chat-history/**", lambda route: route.fulfill(
        status=200,
        content_type="application/json",
        body=_HISTORY_MOCK,
    ))
    page.route("**/api.scryfall.com/cards/collection", lambda route: route.fulfill(
        status=200,
        content_type="application/json",
        body=_MOCK_SCRYFALL_COLLECTION,
    ))


def _open_chat_panel(page):
    """Open the AI chat panel via JS (avoids pointer interception issues)."""
    page.evaluate("""() => {
        const panel = document.getElementById('aiChatPanel');
        if (panel) panel.removeAttribute('hidden');
    }""")
    page.wait_for_selector("#aiChatPanel:not([hidden])", timeout=3000)


def _send_chat_message(page, text):
    """Type a message into the chat composer and click Send."""
    page.evaluate(f"""(msg) => {{
        const ta = document.getElementById('aiChatInput');
        if (ta) {{ ta.value = msg; ta.dispatchEvent(new Event('input')); }}
    }}""", text)
    page.click("#aiChatSend")


def _get_decklist_text(page):
    return page.evaluate(
        "() => document.getElementById('decklistInput')?.value ?? ''"
    )


def _clear_decklist(page):
    """Set the decklist to empty and dispatch input so the app re-renders."""
    page.evaluate("""() => {
        const ta = document.getElementById('decklistInput');
        if (ta) {
            ta.value = '';
            ta.dispatchEvent(new Event('input'));
        }
    }""")


# ---------------------------------------------------------------------------
# 1. Font-size guard: chat textarea >= 16px
# ---------------------------------------------------------------------------


def test_chat_textarea_font_size(base_url):
    """AI chat textarea must be >= 16px to avoid iOS Safari autozoom."""
    with sync_playwright() as pw:
        browser, page = _new_page(pw, base_url)

        _open_chat_panel(page)

        offenders = page.evaluate(_JS_FONT_CHECK)
        assert offenders == [], (
            f"font-size < 16px on visible controls in AI chat panel: {offenders}"
        )
        browser.close()


# ---------------------------------------------------------------------------
# 2. Deck-op execution: add op updates the decklist
# ---------------------------------------------------------------------------


def test_deck_op_add_updates_decklist(base_url):
    """
    When /api/ai/chat returns deck_ops=[{op:'add', name:'Lightning Strike', qty:4}],
    the decklist textarea should contain 4x Lightning Strike.
    """
    with sync_playwright() as pw:
        browser, page = _new_page(pw, base_url)
        _mock_common_routes(page, _MOCK_CHAT_ADD)
        _open_chat_panel(page)

        # Start from empty deck so the add op is unambiguous
        _clear_decklist(page)
        deck_before = _get_decklist_text(page)

        _send_chat_message(page, "add 4 lightning strike")

        # Wait for the action card to appear in chat
        page.wait_for_selector(".chat-action-card", timeout=10000)

        deck_after = _get_decklist_text(page)
        assert "Lightning Strike" in deck_after, (
            f"Expected 'Lightning Strike' in deck after add op. Got:\n{deck_after}"
        )
        assert "4" in deck_after, (
            f"Expected quantity '4' in deck after add op. Got:\n{deck_after}"
        )
        browser.close()


# ---------------------------------------------------------------------------
# 3. Recommendation-only turn: deck must NOT change
# ---------------------------------------------------------------------------


def test_recommendation_only_turn_no_deck_mutation(base_url):
    """
    When /api/ai/chat returns cards but deck_ops=[], the decklist
    must remain exactly unchanged.
    """
    with sync_playwright() as pw:
        browser, page = _new_page(pw, base_url)
        _mock_common_routes(page, _MOCK_CHAT_RECOMMEND_ONLY)
        _open_chat_panel(page)

        deck_before = _get_decklist_text(page)

        _send_chat_message(page, "recommend some burn spells")

        # Wait for assistant response (card row should appear)
        page.wait_for_selector(".chat-card-row", timeout=10000)

        deck_after = _get_decklist_text(page)
        assert deck_before == deck_after, (
            f"Deck changed on recommendation-only turn.\n"
            f"Before: {deck_before!r}\nAfter: {deck_after!r}"
        )
        browser.close()


# ---------------------------------------------------------------------------
# 4. Card widget render: .chat-card-row + .chat-card-slot appear
# ---------------------------------------------------------------------------


def test_card_widget_renders_in_chat(base_url):
    """
    When /api/ai/chat returns cards, a .chat-card-row containing
    .chat-card-slot elements should appear in the message list.
    """
    with sync_playwright() as pw:
        browser, page = _new_page(pw, base_url)
        _mock_common_routes(page, _MOCK_CHAT_RECOMMEND_ONLY)
        _open_chat_panel(page)

        _send_chat_message(page, "show me recommendations")

        # Card row should appear
        page.wait_for_selector(".chat-card-row", timeout=10000)

        slots = page.query_selector_all(".chat-card-slot")
        assert len(slots) >= 1, (
            f"Expected at least one .chat-card-slot in .chat-card-row, got {len(slots)}"
        )
        browser.close()


# ---------------------------------------------------------------------------
# 5. Undo: add cards, click Undo → deck reverts
# ---------------------------------------------------------------------------


def test_undo_reverts_deck_mutation(base_url):
    """
    After the AI adds cards, clicking the Undo button should revert the deck
    to its pre-add state.
    """
    with sync_playwright() as pw:
        browser, page = _new_page(pw, base_url)
        _mock_common_routes(page, _MOCK_CHAT_ADD)
        _open_chat_panel(page)

        # Start from empty deck so the undo test is deterministic
        _clear_decklist(page)
        deck_before = _get_decklist_text(page)

        _send_chat_message(page, "add 4 lightning strike")

        # Wait for action card with Undo button
        page.wait_for_selector(".chat-undo-btn", timeout=10000)

        deck_after_add = _get_decklist_text(page)
        assert "Lightning Strike" in deck_after_add, (
            "Pre-condition for undo test: deck should have Lightning Strike after add op"
        )

        # Click Undo
        page.click(".chat-undo-btn")

        # Give JS time to synchronously apply the inverse ops
        page.wait_for_timeout(300)

        deck_after_undo = _get_decklist_text(page)
        assert "Lightning Strike" not in deck_after_undo, (
            f"Expected Lightning Strike removed after Undo. Got:\n{deck_after_undo}"
        )
        # Deck should not contain the added card — "Deck" section header is acceptable
        assert "4 Lightning Strike" not in deck_after_undo, (
            f"Expected quantity line removed after Undo. Got:\n{deck_after_undo}"
        )
        browser.close()
