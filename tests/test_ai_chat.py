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
    # Block service workers: sw.js calls window.location.reload() on
    # controllerchange, which destroys the execution context mid-evaluate.
    ctx = browser.new_context(
        viewport={"width": viewport_width, "height": 844},
        service_workers="block",
    )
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
    """Open the AI chat panel by firing the chat button's click event.

    Using btn.click() (rather than directly removing hidden) ensures that
    openChatPanel() runs, which renders the empty-state and loads history.
    """
    page.evaluate("""() => {
        const btn = document.getElementById('browserAiChatBtn');
        if (btn) btn.click();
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


# ---------------------------------------------------------------------------
# 6. Markdown rendering in assistant messages
# ---------------------------------------------------------------------------

# A chat response whose 'text' contains bold, a bullet list, and a raw
# <script> tag that must be escaped rather than executed.
_MOCK_CHAT_MARKDOWN = json.dumps({
    "text": (
        "**Feed the Swarm** is a solid pick.\n\n"
        "- **Duress**: disruption\n"
        "- Inquisition of Kozilek: also good\n\n"
        "<script>document.title='XSS'</script>\n\n"
        "Consider these options."
    ),
    "deck_ops": [],
    "cards": [],
    "hidden_cards": [],
    "usage": {
        "cost_usd_this_request": 0.0003,
        "cost_usd_this_month": 0.0022,
        "monthly_limit_usd": 1.0,
        "requests_this_month": 6,
    },
})


def test_markdown_rendering(base_url):
    """
    Assistant message text must render markdown:
      - **bold** becomes <strong>
      - bullet list items become <li> inside <ul>
      - raw <script> is HTML-escaped, not executed
    """
    with sync_playwright() as pw:
        browser, page = _new_page(pw, base_url)
        _mock_common_routes(page, _MOCK_CHAT_MARKDOWN)
        _open_chat_panel(page)

        _send_chat_message(page, "what removal should I add?")

        # Wait for assistant bubble
        page.wait_for_selector(".chat-msg-assistant", timeout=10000)

        bubble_html = page.evaluate("""() => {
            const el = document.querySelector('.chat-msg-assistant');
            return el ? el.innerHTML : '';
        }""")

        # Bold rendered as <strong>
        assert "<strong>" in bubble_html, (
            f"Expected <strong> tag for bold markdown. Got HTML:\n{bubble_html}"
        )

        # Bullet list rendered as <ul><li>
        assert "<ul>" in bubble_html, (
            f"Expected <ul> for bullet list. Got HTML:\n{bubble_html}"
        )
        assert "<li>" in bubble_html, (
            f"Expected <li> inside bullet list. Got HTML:\n{bubble_html}"
        )

        # <script> tag must be escaped, not executed
        assert "<script>" not in bubble_html, (
            f"Raw <script> tag must be escaped in assistant message. Got HTML:\n{bubble_html}"
        )
        assert "&lt;script&gt;" in bubble_html or "script" in bubble_html, (
            f"Escaped script tag not found. Got HTML:\n{bubble_html}"
        )
        # Title must NOT have been changed by an injected script
        title = page.title()
        assert title != "XSS", "XSS via <script> in markdown text must not execute"

        browser.close()


# ---------------------------------------------------------------------------
# 7. Legality filtering: illegal Standard cards hidden with notice
# ---------------------------------------------------------------------------

# Scryfall legalities mock: Counterspell is legal in Legacy but not Standard;
# Lightning Bolt is also not legal in Standard (banned/not_legal).
# We use one card legal in Standard and one not legal.
_MOCK_SCRYFALL_LEGALITY_COLLECTION = json.dumps({
    "data": [
        {
            "name": "Opt",
            "type_line": "Instant",
            "image_uris": {
                "normal": "https://cards.scryfall.io/normal/front/0/0/00image.jpg"
            },
            "oracle_text": "Scry 1, then draw a card.",
            "keywords": [],
        },
        {
            "name": "Tear Asunder",
            "type_line": "Instant",
            "image_uris": {
                "normal": "https://cards.scryfall.io/normal/front/0/1/01image.jpg"
            },
            "oracle_text": "Exile target artifact or enchantment.",
            "keywords": [],
        },
    ],
    "not_found": [],
})

# API response: Opt (legal in Standard) + Tear Asunder (illegal in Standard)
# Server-side filtering has already run; Tear Asunder moved to hidden_cards.
_MOCK_CHAT_LEGALITY_FILTERED = json.dumps({
    "text": "Here are some suggestions.",
    "deck_ops": [],
    "cards": [
        {"name": "Opt", "reasoning": "Cheap cantrip."},
    ],
    "hidden_cards": [
        {"name": "Tear Asunder", "reasoning": "Good removal."},
    ],
    "usage": {
        "cost_usd_this_request": 0.0003,
        "cost_usd_this_month": 0.0025,
        "monthly_limit_usd": 1.0,
        "requests_this_month": 7,
    },
})


def test_legality_filtering_standard(base_url):
    """
    When the server returns hidden_cards (cards filtered for format legality),
    the client must:
      1. Show only the legal card in .chat-card-row
      2. Show a notice line naming the hidden card and the format
    """
    with sync_playwright() as pw:
        browser, page = _new_page(pw, base_url)

        # Route the chat endpoint and scryfall collection
        page.route("**/api/ai/chat", lambda route: route.fulfill(
            status=200,
            content_type="application/json",
            body=_MOCK_CHAT_LEGALITY_FILTERED,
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
            body=_MOCK_SCRYFALL_LEGALITY_COLLECTION,
        ))

        # Set format in localStorage BEFORE the page reloads, so app.js reads
        # it on init (let _selectedFormat = localStorage.getItem('spellscape-format')).
        # _new_page already did one goto; we write localStorage on that page then
        # reload, so the second load sees 'standard' from the start.
        page.evaluate("() => { localStorage.setItem('spellscape-format', 'standard'); }")
        page.goto(f"{base_url}/?p=9", wait_until="domcontentloaded")

        _open_chat_panel(page)
        _send_chat_message(page, "suggest some blue cards")

        # Wait for the assistant turn to appear
        page.wait_for_selector(".chat-msg-assistant", timeout=10000)

        # --- 1. Only the legal card (Opt) should appear in the card row ---
        page.wait_for_selector(".chat-card-row", timeout=5000)
        slot_names = page.evaluate("""() => {
            return Array.from(document.querySelectorAll('.chat-card-slot'))
                .map(el => el.dataset.name || el.textContent.trim());
        }""")
        assert any("Opt" in n for n in slot_names), (
            f"Expected 'Opt' (legal Standard card) in card row. Slots: {slot_names}"
        )
        assert not any("Tear Asunder" in n for n in slot_names), (
            f"'Tear Asunder' (illegal in Standard) must NOT appear in card row. Slots: {slot_names}"
        )

        # --- 2. A notice must name Tear Asunder and Standard ---
        notice_text = page.evaluate("""() => {
            const el = document.querySelector('.chat-hidden-notice');
            return el ? el.textContent : '';
        }""")
        assert notice_text, "Expected a .chat-hidden-notice element for filtered cards"
        assert "Tear Asunder" in notice_text, (
            f"Notice must name the hidden card. Got: {notice_text!r}"
        )
        assert "standard" in notice_text.lower() or "Standard" in notice_text, (
            f"Notice must name the format. Got: {notice_text!r}"
        )

        browser.close()


# ---------------------------------------------------------------------------
# 8. Thinking indicator: bubble visible while pending, gone after reply
# ---------------------------------------------------------------------------


def test_thinking_bubble_shown_while_pending(base_url):
    """
    While waiting for the AI reply, a .chat-thinking-bubble must be visible
    inside the message list.  After the reply arrives it must be removed.
    Textarea and send button must both be disabled during the wait.

    Implementation note: sync_playwright route handlers run on the calling
    Python thread, so ``page.click()`` blocks until the route resolves.  To
    observe the bubble before the reply arrives we:
      1. Use a threading.Event to hold the route open.
      2. Trigger the send via page.evaluate() (non-blocking at the Python
         layer) so JS runs synchronously up to the first ``await``.
      3. Query the DOM in the same thread while the route is still held.
      4. Release the route and wait for the action card.
    """
    import threading

    with sync_playwright() as pw:
        browser, page = _new_page(pw, base_url)

        release = threading.Event()

        def _held_chat(route):
            # Block the route until the test signals it
            release.wait(timeout=10)
            route.fulfill(
                status=200,
                content_type="application/json",
                body=_MOCK_CHAT_ADD,
            )

        page.route("**/api/ai/chat", _held_chat)
        page.route("**/api/ai/usage", lambda r: r.fulfill(
            status=200, content_type="application/json", body=_USAGE_MOCK))
        page.route("**/api/ai/chat-history/**", lambda r: r.fulfill(
            status=200, content_type="application/json", body=_HISTORY_MOCK))
        page.route("**/api.scryfall.com/cards/collection", lambda r: r.fulfill(
            status=200, content_type="application/json",
            body=_MOCK_SCRYFALL_COLLECTION))

        _open_chat_panel(page)

        # Set the input text
        page.evaluate("""(msg) => {
            const ta = document.getElementById('aiChatInput');
            if (ta) { ta.value = msg; ta.dispatchEvent(new Event('input')); }
        }""", "add 4 lightning strike")

        # Trigger send via evaluate so it's non-blocking at the Python layer.
        # _sendMessage() runs synchronously up to the first `await apiCall()`
        # (which is intercepted by _held_chat and held open), so the thinking
        # bubble is in the DOM immediately after this evaluate returns.
        page.evaluate(
            "() => document.getElementById('aiChatSend')?.click()"
        )

        # In a single evaluate: check bubble + disabled state atomically, so
        # there is no race between evaluate calls while the route is held.
        pending_state = page.evaluate("""() => ({
            hasBubble:     !!document.querySelector('#aiChatMessages .chat-thinking-bubble'),
            inputDisabled: !!(document.getElementById('aiChatInput')?.disabled),
            sendDisabled:  !!(document.getElementById('aiChatSend')?.disabled),
        })""")
        assert pending_state["hasBubble"], (
            "Thinking bubble must appear in #aiChatMessages after send"
        )
        assert pending_state["inputDisabled"], (
            "textarea must be disabled while AI is thinking"
        )
        assert pending_state["sendDisabled"], (
            "send button must be disabled while AI is thinking"
        )

        # Release the route so the reply arrives, then wait for the card
        release.set()
        page.wait_for_selector(".chat-action-card", timeout=10000)

        # Thinking bubble must be gone after reply
        still_there = page.query_selector(".chat-thinking-bubble")
        assert still_there is None, (
            "Thinking bubble must be removed after AI reply arrives"
        )

        browser.close()


# ---------------------------------------------------------------------------
# 9. Welcome bubble + example badges shown when chat is empty
# ---------------------------------------------------------------------------


def test_welcome_state_on_empty_chat(base_url):
    """
    Opening the chat panel with no history must show:
      - A .chat-welcome-bubble inside the message list
      - At least one .chat-example-badge (tappable example query)
    """
    with sync_playwright() as pw:
        browser, page = _new_page(pw, base_url)

        page.route("**/api/ai/usage", lambda r: r.fulfill(
            status=200, content_type="application/json", body=_USAGE_MOCK))
        page.route("**/api/ai/chat-history/**", lambda r: r.fulfill(
            status=200, content_type="application/json", body=_HISTORY_MOCK))

        _open_chat_panel(page)

        # Welcome bubble must appear
        page.wait_for_selector(".chat-welcome-bubble", timeout=3000)

        # At least one example badge must be present
        badges = page.query_selector_all(".chat-example-badge")
        assert len(badges) >= 1, (
            f"Expected at least one .chat-example-badge, got {len(badges)}"
        )

        browser.close()


# ---------------------------------------------------------------------------
# 10. Mobile header-in-viewport: header visible on open, stays after focus
# ---------------------------------------------------------------------------


def test_chat_header_in_viewport_on_mobile_open(base_url):
    """
    At phone width (390 × 844), opening AI Chat must leave the header fully
    in view without any manual scrolling.

    Two invariants checked without the test scrolling the page:
      a) Right after open: header top >= 0, input NOT focused.
      b) After explicitly focusing the composer: header top still >= 0.

    The bug this guards against: auto-focusing the composer on open triggered
    the iOS keyboard, which scrolled the document and pushed the chat header
    above the visible viewport.

    Fix (patrickslist /ask pattern): no auto-focus on touch devices +
    root is height 100dvh flex column with NO body scroll lock — iOS
    resizes the layout viewport around the keyboard naturally and the
    flex column follows.

    Uses WebKit when available (closest to iOS Safari focus/viewport
    behaviour); falls back to Chromium.
    """
    with sync_playwright() as pw:
        try:
            browser = pw.webkit.launch()
        except Exception:
            browser = pw.chromium.launch()

        ctx = browser.new_context(viewport={"width": 390, "height": 844}, service_workers="block")
        page = ctx.new_page()

        page.route("**/api/ai/usage", lambda r: r.fulfill(
            status=200, content_type="application/json", body=_USAGE_MOCK))
        page.route("**/api/ai/chat-history/**", lambda r: r.fulfill(
            status=200, content_type="application/json", body=_HISTORY_MOCK))

        page.goto(f"{base_url}/?p=9", wait_until="domcontentloaded")

        # Open chat via button click — the same path a real user takes.
        page.evaluate("""() => {
            const btn = document.getElementById('browserAiChatBtn');
            if (btn) btn.click();
        }""")
        page.wait_for_selector("#aiChatPanel:not([hidden])", timeout=3000)

        # (a) Header must be in the viewport immediately — test must NOT scroll.
        header_rect = page.evaluate("""() => {
            const h = document.querySelector('#aiChatPanel .ai-chat-header');
            if (!h) return null;
            const { top, bottom } = h.getBoundingClientRect();
            return { top, bottom };
        }""")
        assert header_rect is not None, "#aiChatPanel .ai-chat-header not found"
        assert header_rect["top"] >= 0, (
            f"Chat header top ({header_rect['top']:.1f}px) is above the viewport — "
            f"document was scrolled when the panel opened"
        )
        assert header_rect["bottom"] <= 844, (
            f"Chat header bottom ({header_rect['bottom']:.1f}px) exceeds viewport height"
        )

        # Composer must NOT be auto-focused: auto-focus triggers iOS keyboard
        # which scrolls the header off screen.
        is_input_focused = page.evaluate(
            "() => document.activeElement === document.getElementById('aiChatInput')"
        )
        assert not is_input_focused, (
            "aiChatInput must not be auto-focused on mobile open "
            "(would trigger iOS keyboard jank and scroll header off screen)"
        )

        # (b) After the user manually focuses the composer, the header must
        # remain fully visible (flex column + no scroll lock — header is flex-shrink:0).
        page.evaluate("() => document.getElementById('aiChatInput')?.focus()")
        page.wait_for_timeout(200)

        header_rect_post_focus = page.evaluate("""() => {
            const h = document.querySelector('#aiChatPanel .ai-chat-header');
            if (!h) return null;
            const { top, bottom } = h.getBoundingClientRect();
            return { top, bottom };
        }""")
        assert header_rect_post_focus["top"] >= 0, (
            f"Header scrolled above viewport ({header_rect_post_focus['top']:.1f}px top) "
            f"after focusing the composer"
        )

        browser.close()
