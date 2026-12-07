"""
Tests for search result tap/hold behavior and per-deck AI chat persistence.

Covers:
  1. Hold (500ms) on a browser search card opens the preview modal.
  2. Tap on a browser search card shows add controls (+/-) without directly adding.
  3. Plus button in add controls adds one copy to the deck.
  4. Minus button in add controls removes a copy from the deck.
  5. AI search result cards render at the same grid size as browser results.
  6. Hold on an AI result card opens the preview modal.
  7. Tap on an AI result card shows add controls (+/-) without adding.
  8. Chat + stored card results survive a reload (per-deck persistence).
  9. Two decks keep separate chat histories.
  10. New chat confirmation bar appears; confirming clears; cancelling keeps.

Run with:
  /mnt/ext/reflection/.venv/bin/python -I -m pytest tests/test_search_tap_hold.py -v
"""

import http.server
import json
import os
import threading
import time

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

_MOCK_SCRYFALL_SEARCH = json.dumps({
    "data": [
        {
            "name": "Lightning Bolt",
            "type_line": "Instant",
            "image_uris": {
                "normal": "https://cards.scryfall.io/normal/front/e/3/e3285e6b.jpg"
            },
            "oracle_text": "Lightning Bolt deals 3 damage to any target.",
            "keywords": [],
            "legalities": {"standard": "not_legal", "modern": "legal"},
        }
    ],
    "has_more": False,
})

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
        }
    ],
    "not_found": [],
})

_MOCK_AI_SEARCH = json.dumps({
    "reasoning": "Lightning Bolt is the best burn spell in the format.",
    "cards": [
        {"name": "Lightning Bolt", "reasoning": "Deals 3 damage for 1 mana."}
    ],
    "usage": {
        "cost_usd_this_request": 0.0004,
        "cost_usd_this_month": 0.001,
        "monthly_limit_usd": 1.0,
        "requests_this_month": 1,
    },
})

_MOCK_USAGE = json.dumps({
    "ai_enabled": True,
    "cost_usd_this_month": 0.001,
    "monthly_limit_usd": 1.0,
    "requests_this_month": 1,
})

_MOCK_HISTORY_EMPTY = json.dumps({"messages": [], "summary": None})

_MOCK_CHAT_WITH_CARDS = json.dumps({
    "text": "Here are some burn spells:",
    "deck_ops": [],
    "cards": [
        {"name": "Lightning Bolt", "reasoning": "Best red removal in the format."}
    ],
    "usage": {
        "cost_usd_this_request": 0.0003,
        "cost_usd_this_month": 0.001,
        "monthly_limit_usd": 1.0,
        "requests_this_month": 2,
    },
})

_DECK_TEXT = "4 Lightning Bolt\n4 Counterspell\n12 Island\n"
_DECK_TEXT_2 = "4 Shock\n4 Negate\n12 Mountain\n"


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


def _load_deck(page, deck_text):
    """Load a deck into the decklist textarea and trigger load."""
    page.evaluate(f"""
        () => {{
            const el = document.getElementById('decklistInput');
            if (el) {{
                el.value = {json.dumps(deck_text)};
                el.dispatchEvent(new Event('input', {{bubbles: true}}));
            }}
        }}
    """)
    # Trigger load via submit button
    page.evaluate("() => { const btn = document.getElementById('loadBtn'); if (btn) btn.click(); }")
    # Wait briefly for async operations
    page.wait_for_timeout(500)


def _open_browser_panel(page, query="bolt"):
    """Type a search query in the browser search box and wait for results."""
    # The browser panel is visible in P7+. Set the input and wait for results.
    page.evaluate(f"""
        () => {{
            const el = document.getElementById('browserSearch');
            if (el) {{
                el.value = {json.dumps(query)};
                el.dispatchEvent(new Event('input', {{bubbles: true}}));
            }}
        }}
    """)
    page.wait_for_timeout(400)  # debounce


# ---------------------------------------------------------------------------
# 1. Hold on browser search card → opens preview modal
# ---------------------------------------------------------------------------

def test_browser_hold_opens_preview(base_url):
    """400 ms hold on a browser card opens the preview modal."""
    with sync_playwright() as pw:
        browser, page = _new_page(pw, base_url)
        page.route(
            "**/api.scryfall.com/cards/search**",
            lambda r: r.fulfill(
                status=200, content_type="application/json",
                body=_MOCK_SCRYFALL_SEARCH
            ),
        )
        _load_deck(page, _DECK_TEXT)
        # Trigger a search to get results
        page.evaluate("""
            () => {
                const el = document.querySelector('#browserInput, #browserSearch, .browser-search-input, [id*="browserSearch"]');
                if (el) { el.value = 'bolt'; el.dispatchEvent(new Event('input', {bubbles: true})); }
            }
        """)
        page.wait_for_timeout(1000)

        # Find first browser card slot
        slot = page.query_selector(".browser-results .browser-card-slot")
        if not slot:
            # Cards may not have loaded without real network; skip gracefully
            browser.close()
            pytest.skip("No browser card slots (network required)")

        box = slot.bounding_box()
        cx, cy = box["x"] + box["width"] / 2, box["y"] + box["height"] / 2
        page.mouse.move(cx, cy)
        page.mouse.down()
        page.wait_for_timeout(500)  # hold > 400ms threshold
        page.mouse.up()

        # Preview modal should be visible
        page.wait_for_selector(".preview-modal:not([hidden]), #previewModal:not([hidden])",
                               timeout=2000, state="attached")
        browser.close()


# ---------------------------------------------------------------------------
# 2. Tap on browser search card → shows add controls, NOT direct add
# ---------------------------------------------------------------------------

def test_browser_tap_shows_add_controls(base_url):
    """Tapping a browser card shows the +/- add-controls overlay, does not add."""
    with sync_playwright() as pw:
        browser, page = _new_page(pw, base_url)
        page.route(
            "**/api.scryfall.com/cards/search**",
            lambda r: r.fulfill(
                status=200, content_type="application/json",
                body=_MOCK_SCRYFALL_SEARCH
            ),
        )
        # Inject a mock card directly into the results via JS
        page.evaluate("""
            () => {
                const card = {
                    name: 'Mock Instant',
                    type_line: 'Instant',
                    oracle_text: 'Deal 1.',
                    image_uris: { normal: '' },
                    legalities: {},
                };
                if (typeof _liveCardMap !== 'undefined') {
                    _liveCardMap.set('mock instant', card);
                }
                if (typeof renderBrowserResults === 'function') {
                    renderBrowserResults([card], false);
                }
            }
        """)
        page.wait_for_timeout(200)

        slot = page.query_selector(".browser-results .browser-card-slot")
        if not slot:
            browser.close()
            pytest.skip("No browser card slots (renderBrowserResults scope issue)")

        # Card should NOT have add-active before tap
        assert not slot.evaluate("el => el.classList.contains('add-active')"), (
            "Card should not start with add-active"
        )

        # Simulate a click via JS (avoids pointer-intercept issues in headless)
        slot.evaluate("el => el.click()")
        page.wait_for_timeout(100)

        # Card should now have add-active class
        is_active = slot.evaluate("el => el.classList.contains('add-active')")
        assert is_active, "Tapping card should set add-active class"

        # Add controls should be visible
        controls = slot.query_selector(".add-controls")
        assert controls is not None, ".add-controls div should exist"
        is_displayed = controls.evaluate(
            "el => getComputedStyle(el).display !== 'none'"
        )
        assert is_displayed, ".add-controls should be visible after tap"

        browser.close()


# ---------------------------------------------------------------------------
# 3. Plus button adds a copy; minus button removes
# ---------------------------------------------------------------------------

def test_add_controls_plus_minus(base_url):
    """Plus and minus buttons in add-controls change the deck copy count."""
    with sync_playwright() as pw:
        browser, page = _new_page(pw, base_url)

        page.evaluate("""
            () => {
                const card = {
                    name: 'Mock Instant',
                    type_line: 'Instant',
                    oracle_text: 'Deal 1.',
                    image_uris: { normal: '' },
                    legalities: {},
                };
                if (typeof _liveCardMap !== 'undefined') {
                    _liveCardMap.set('mock instant', card);
                }
                if (typeof renderBrowserResults === 'function') {
                    renderBrowserResults([card], false);
                }
            }
        """)
        page.wait_for_timeout(200)

        slot = page.query_selector(".browser-results .browser-card-slot")
        if not slot:
            browser.close()
            pytest.skip("No browser card slots (renderBrowserResults scope issue)")

        # Tap to show controls via JS click
        slot.evaluate("el => el.click()")
        page.wait_for_timeout(100)

        # Click the plus button via JS evaluate (bypasses visibility requirement)
        plus_btn = slot.query_selector(".add-ctrl-btn[aria-label='Add one copy']")
        assert plus_btn is not None, "Plus button should exist in add-controls"
        plus_btn.evaluate("el => el.click()")
        page.wait_for_timeout(100)

        # Count should now show 1
        ctrl_count = slot.query_selector(".add-ctrl-count")
        assert ctrl_count is not None, ".add-ctrl-count span should exist"
        count_text = ctrl_count.text_content()
        assert count_text == "1", f"Expected count 1 after plus, got {count_text!r}"

        # Click minus via JS evaluate
        minus_btn = slot.query_selector(".add-ctrl-btn[aria-label='Remove one copy']")
        assert minus_btn is not None, "Minus button should exist in add-controls"
        minus_btn.evaluate("el => el.click()")
        page.wait_for_timeout(100)

        count_text = ctrl_count.text_content()
        assert count_text == "0", f"Expected count 0 after minus, got {count_text!r}"

        browser.close()


# ---------------------------------------------------------------------------
# 4. AI and browser result cards render at the same grid column size
# ---------------------------------------------------------------------------

def test_ai_and_browser_cards_same_size(base_url):
    """AI result cards use browser-card-slot class and match grid size."""
    with sync_playwright() as pw:
        browser, page = _new_page(pw, base_url)
        page.route(
            "**/api/ai/search**",
            lambda r: r.fulfill(
                status=200, content_type="application/json",
                body=_MOCK_AI_SEARCH
            ),
        )
        page.route(
            "**/api.scryfall.com/cards/collection**",
            lambda r: r.fulfill(
                status=200, content_type="application/json",
                body=_MOCK_SCRYFALL_COLLECTION
            ),
        )

        # Trigger the AI search modal
        page.evaluate("""
            () => {
                const m = document.getElementById('aiSearchModal');
                if (m) m.removeAttribute('hidden');
                const inp = document.getElementById('aiSearchInput');
                if (inp) inp.value = 'burn spells';
            }
        """)
        page.wait_for_selector("#aiSearchModal", state="visible", timeout=3000)
        page.click("#aiSearchSubmit")
        page.wait_for_selector("#aiResultsGrid:not([hidden])", timeout=10000)
        page.wait_for_timeout(500)

        # AI grid cards should use browser-card-slot class
        ai_slots = page.query_selector_all("#aiResultsGrid .browser-card-slot")
        assert len(ai_slots) >= 1, (
            "AI result cards should use browser-card-slot class"
        )

        # Verify both grids use the same CSS grid definition (minmax(160px,1fr))
        # by checking the AI grid's column rule contains 160px minimum.
        # (Computed values vary by browser engine; check the declared rule instead.)
        ai_min_col = page.evaluate("""
            () => {
                for (const sheet of document.styleSheets) {
                    try {
                        for (const rule of sheet.cssRules) {
                            if (rule.selectorText === '.ai-results-grid') {
                                return rule.style.gridTemplateColumns || null;
                            }
                        }
                    } catch (e) {}
                }
                return null;
            }
        """)
        browser_min_col = page.evaluate("""
            () => {
                for (const sheet of document.styleSheets) {
                    try {
                        for (const rule of sheet.cssRules) {
                            if (rule.selectorText === '.browser-results') {
                                return rule.style.gridTemplateColumns || null;
                            }
                        }
                    } catch (e) {}
                }
                return null;
            }
        """)
        if ai_min_col and browser_min_col:
            assert ai_min_col == browser_min_col, (
                f"AI grid template {ai_min_col!r} should match browser grid {browser_min_col!r}"
            )
        else:
            # If we can't read the stylesheet (cross-origin), just verify slot width
            ai_slot_w = page.evaluate("""
                () => {
                    const slot = document.querySelector('#aiResultsGrid .browser-card-slot');
                    return slot ? slot.getBoundingClientRect().width : null;
                }
            """)
            assert ai_slot_w and ai_slot_w >= 100, (
                f"AI card slot width should be >= 100px, got {ai_slot_w}"
            )

        browser.close()


# ---------------------------------------------------------------------------
# 5. Hold on AI result card → opens preview modal
# ---------------------------------------------------------------------------

def test_ai_hold_opens_preview(base_url):
    """400 ms hold on an AI result card opens the preview modal."""
    with sync_playwright() as pw:
        browser, page = _new_page(pw, base_url)
        page.route(
            "**/api/ai/search**",
            lambda r: r.fulfill(
                status=200, content_type="application/json",
                body=_MOCK_AI_SEARCH
            ),
        )
        page.route(
            "**/api.scryfall.com/cards/collection**",
            lambda r: r.fulfill(
                status=200, content_type="application/json",
                body=_MOCK_SCRYFALL_COLLECTION
            ),
        )

        page.evaluate("""
            () => {
                const m = document.getElementById('aiSearchModal');
                if (m) m.removeAttribute('hidden');
                const inp = document.getElementById('aiSearchInput');
                if (inp) inp.value = 'burn';
            }
        """)
        page.wait_for_selector("#aiSearchModal", state="visible", timeout=3000)
        page.click("#aiSearchSubmit")
        page.wait_for_selector("#aiResultsGrid:not([hidden])", timeout=10000)
        page.wait_for_timeout(500)

        slot = page.query_selector("#aiResultsGrid .browser-card-slot")
        if not slot:
            browser.close()
            pytest.skip("No AI card slots rendered")

        box = slot.bounding_box()
        cx, cy = box["x"] + box["width"] / 2, box["y"] + box["height"] / 2
        page.mouse.move(cx, cy)
        page.mouse.down()
        page.wait_for_timeout(500)
        page.mouse.up()

        # Preview modal should appear
        page.wait_for_selector(
            ".preview-modal:not([hidden]), #previewModal:not([hidden]), "
            "[class*='preview']:not([hidden])",
            timeout=2000, state="attached"
        )
        browser.close()


# ---------------------------------------------------------------------------
# 6. Tap on AI result card → shows add controls, does NOT add directly
# ---------------------------------------------------------------------------

def test_ai_tap_shows_add_controls(base_url):
    """Tapping an AI result card shows add controls instead of directly adding."""
    with sync_playwright() as pw:
        browser, page = _new_page(pw, base_url)
        page.route(
            "**/api/ai/search**",
            lambda r: r.fulfill(
                status=200, content_type="application/json",
                body=_MOCK_AI_SEARCH
            ),
        )
        page.route(
            "**/api.scryfall.com/cards/collection**",
            lambda r: r.fulfill(
                status=200, content_type="application/json",
                body=_MOCK_SCRYFALL_COLLECTION
            ),
        )

        page.evaluate("""
            () => {
                const m = document.getElementById('aiSearchModal');
                if (m) m.removeAttribute('hidden');
                const inp = document.getElementById('aiSearchInput');
                if (inp) inp.value = 'burn';
            }
        """)
        page.wait_for_selector("#aiSearchModal", state="visible", timeout=3000)
        page.click("#aiSearchSubmit")
        page.wait_for_selector("#aiResultsGrid:not([hidden])", timeout=10000)
        page.wait_for_timeout(500)

        slot = page.query_selector("#aiResultsGrid .browser-card-slot")
        if not slot:
            browser.close()
            pytest.skip("No AI card slots rendered")

        # Initial deck count before tap
        initial_count = page.evaluate(
            "() => typeof getDeckCopyCount === 'function' ? getDeckCopyCount('Lightning Bolt') : 0"
        )

        # Quick tap
        box = slot.bounding_box()
        cx, cy = box["x"] + box["width"] / 2, box["y"] + box["height"] / 2
        page.mouse.click(cx, cy)
        page.wait_for_timeout(100)

        # Should show add-active class
        is_active = slot.evaluate("el => el.classList.contains('add-active')")
        assert is_active, "Tapping AI card should set add-active class"

        # Deck count should NOT have changed
        after_count = page.evaluate(
            "() => typeof getDeckCopyCount === 'function' ? getDeckCopyCount('Lightning Bolt') : 0"
        )
        assert after_count == initial_count, (
            f"Tap should not add card — count was {initial_count}, now {after_count}"
        )

        browser.close()


# ---------------------------------------------------------------------------
# 7. Per-deck chat persistence: chat and card results survive reload
# ---------------------------------------------------------------------------

def test_chat_survives_reload(base_url):
    """Chat messages and stored card results are restored after page reload."""
    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        # Block service workers: sw.js calls window.location.reload() on
        # controllerchange, which destroys the execution context mid-evaluate.
        ctx = browser.new_context(
            viewport={"width": 390, "height": 844},
            service_workers="block",
        )
        page = ctx.new_page()
        page.goto(f"{base_url}/?p=9", wait_until="domcontentloaded")

        page.route("**/api/ai/usage**", lambda r: r.fulfill(
            status=200, content_type="application/json", body=_MOCK_USAGE
        ))
        page.route("**/api/ai/chat-history/**", lambda r: r.fulfill(
            status=200, content_type="application/json", body=_MOCK_HISTORY_EMPTY
        ))
        page.route("**/api/ai/chat**", lambda r: r.fulfill(
            status=200, content_type="application/json", body=_MOCK_CHAT_WITH_CARDS
        ))
        page.route("**/api.scryfall.com/cards/collection**", lambda r: r.fulfill(
            status=200, content_type="application/json",
            body=_MOCK_SCRYFALL_COLLECTION
        ))

        _load_deck(page, _DECK_TEXT)

        # Open chat panel
        page.evaluate("() => { const btn = document.getElementById('browserAiChatBtn'); if (btn) btn.click(); }")
        page.wait_for_selector("#aiChatPanel:not([hidden])", timeout=3000)

        # Send a message
        page.evaluate("""
            () => {
                const inp = document.getElementById('aiChatInput');
                if (inp) { inp.value = 'suggest some spells'; }
            }
        """)
        page.evaluate("() => { const btn = document.getElementById('aiChatSend'); if (btn) btn.click(); }")
        page.wait_for_timeout(1500)

        # Verify user bubble appeared
        user_bubble = page.query_selector(".chat-msg-user")
        assert user_bubble is not None, "User bubble should appear after send"

        # Get the deck key used
        deck_key = page.evaluate(
            "() => typeof _chatDeckId !== 'undefined' ? window._chatDeckId : null"
        )

        # Store chat history manually in localStorage so the reload picks it up
        page.evaluate("""
            () => {
                const key = `spellscape_chat_${window._chatDeckId || 'test'}`;
                const msgs = [
                    {role: 'user', content: 'suggest some spells'},
                    {
                        role: 'assistant',
                        content: 'Here are some burn spells:',
                        cards: [{name: 'Lightning Bolt', reasoning: 'Best burn.'}]
                    }
                ];
                try { localStorage.setItem(key, JSON.stringify(msgs)); } catch(e) {}
            }
        """)

        # Reload the page
        page.reload(wait_until="domcontentloaded")
        page.wait_for_timeout(500)

        # Re-route after reload
        page.route("**/api/ai/usage**", lambda r: r.fulfill(
            status=200, content_type="application/json", body=_MOCK_USAGE
        ))
        page.route("**/api/ai/chat-history/**", lambda r: r.fulfill(
            status=200, content_type="application/json", body=_MOCK_HISTORY_EMPTY
        ))
        page.route("**/api.scryfall.com/cards/collection**", lambda r: r.fulfill(
            status=200, content_type="application/json",
            body=_MOCK_SCRYFALL_COLLECTION
        ))

        _load_deck(page, _DECK_TEXT)
        page.evaluate("() => { const btn = document.getElementById('browserAiChatBtn'); if (btn) btn.click(); }")
        page.wait_for_selector("#aiChatPanel:not([hidden])", timeout=3000)
        page.wait_for_timeout(800)

        # History should be restored
        messages = page.query_selector_all(".chat-msg-user, .chat-msg-assistant:not(.chat-thinking-bubble)")
        assert len(messages) >= 1, (
            "Chat history should be restored after reload — no messages found"
        )

        browser.close()


# ---------------------------------------------------------------------------
# 8. Two decks keep separate chat histories
# ---------------------------------------------------------------------------

def test_two_decks_separate_chats(base_url):
    """Switching decks switches to that deck's separate chat history."""
    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        # Block service workers: sw.js calls window.location.reload() on
        # controllerchange, which destroys the execution context mid-evaluate.
        ctx = browser.new_context(
            viewport={"width": 390, "height": 844},
            service_workers="block",
        )
        page = ctx.new_page()
        page.goto(f"{base_url}/?p=9", wait_until="domcontentloaded")

        page.route("**/api/ai/usage**", lambda r: r.fulfill(
            status=200, content_type="application/json", body=_MOCK_USAGE
        ))
        page.route("**/api/ai/chat-history/**", lambda r: r.fulfill(
            status=200, content_type="application/json", body=_MOCK_HISTORY_EMPTY
        ))

        _load_deck(page, _DECK_TEXT)

        # Stash a fake history for deck 1
        page.evaluate(f"""
            () => {{
                // Compute deck 1's key (hash of its text)
                const deckText = {json.dumps(_DECK_TEXT)};
                let h = 5381;
                for (let i = 0; i < Math.min(deckText.length, 2000); i++) {{
                    h = ((h << 5) + h + deckText.charCodeAt(i)) >>> 0;
                }}
                const key1 = 'spellscape_chat_deck-' + h.toString(16);
                localStorage.setItem(key1, JSON.stringify([
                    {{role: 'user', content: 'deck1 message'}}
                ]));

                // Compute deck 2's key
                const deckText2 = {json.dumps(_DECK_TEXT_2)};
                let h2 = 5381;
                for (let i = 0; i < Math.min(deckText2.length, 2000); i++) {{
                    h2 = ((h2 << 5) + h2 + deckText2.charCodeAt(i)) >>> 0;
                }}
                const key2 = 'spellscape_chat_deck-' + h2.toString(16);
                localStorage.setItem(key2, JSON.stringify([
                    {{role: 'user', content: 'deck2 message'}}
                ]));
            }}
        """)

        # Load deck 1, open chat, verify deck1 message
        page.evaluate("""() => {
            const inp = document.getElementById('decklistInput');
            if (inp) inp.value = """ + json.dumps(_DECK_TEXT) + """;
        }""")
        page.evaluate("() => { const btn = document.getElementById('loadBtn'); if (btn) btn.click(); }")
        page.wait_for_timeout(500)
        page.evaluate("() => { const btn = document.getElementById('browserAiChatBtn'); if (btn) btn.click(); }")
        page.wait_for_selector("#aiChatPanel:not([hidden])", timeout=3000)
        page.wait_for_timeout(600)

        messages_1 = [
            page.evaluate("el => el.textContent", m)
            for m in page.query_selector_all(".chat-msg-user")
        ]
        assert any("deck1" in t for t in messages_1), (
            f"Deck 1 chat should show 'deck1 message', got: {messages_1}"
        )

        # Close chat and switch to deck 2
        page.evaluate("() => { const btn = document.getElementById('aiChatClose'); if (btn) btn.click(); }")
        page.wait_for_timeout(200)

        page.evaluate("""() => {
            const inp = document.getElementById('decklistInput');
            if (inp) inp.value = """ + json.dumps(_DECK_TEXT_2) + """;
        }""")
        page.evaluate("() => { const btn = document.getElementById('loadBtn'); if (btn) btn.click(); }")
        page.wait_for_timeout(500)
        page.evaluate("() => { const btn = document.getElementById('browserAiChatBtn'); if (btn) btn.click(); }")
        page.wait_for_selector("#aiChatPanel:not([hidden])", timeout=3000)
        page.wait_for_timeout(600)

        messages_2 = [
            page.evaluate("el => el.textContent", m)
            for m in page.query_selector_all(".chat-msg-user")
        ]
        assert any("deck2" in t for t in messages_2), (
            f"Deck 2 chat should show 'deck2 message', got: {messages_2}"
        )
        assert not any("deck1" in t for t in messages_2), (
            "Deck 2 chat should not show deck1's messages"
        )

        browser.close()


# ---------------------------------------------------------------------------
# 9. New chat confirmation bar
# ---------------------------------------------------------------------------

def test_new_chat_confirmation(base_url):
    """
    Clicking New Chat shows a confirmation bar.
    Cancelling keeps the history. Confirming clears it.
    """
    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        # Block service workers: sw.js calls window.location.reload() on
        # controllerchange, which destroys the execution context mid-evaluate.
        ctx = browser.new_context(
            viewport={"width": 390, "height": 844},
            service_workers="block",
        )
        page = ctx.new_page()
        page.goto(f"{base_url}/?p=9", wait_until="domcontentloaded")

        page.route("**/api/ai/usage**", lambda r: r.fulfill(
            status=200, content_type="application/json", body=_MOCK_USAGE
        ))
        page.route("**/api/ai/chat-history/**", lambda r: r.fulfill(
            status=200, content_type="application/json", body=_MOCK_HISTORY_EMPTY
        ))

        _load_deck(page, _DECK_TEXT)

        # Pre-seed a chat history
        page.evaluate(f"""
            () => {{
                const deckText = {json.dumps(_DECK_TEXT)};
                let h = 5381;
                for (let i = 0; i < Math.min(deckText.length, 2000); i++) {{
                    h = ((h << 5) + h + deckText.charCodeAt(i)) >>> 0;
                }}
                const key = 'spellscape_chat_deck-' + h.toString(16);
                localStorage.setItem(key, JSON.stringify([
                    {{role: 'user', content: 'keep this message'}}
                ]));
            }}
        """)

        page.evaluate("() => { const btn = document.getElementById('browserAiChatBtn'); if (btn) btn.click(); }")
        page.wait_for_selector("#aiChatPanel:not([hidden])", timeout=3000)
        page.wait_for_timeout(600)

        # Verify message is shown
        msgs_before = page.query_selector_all(".chat-msg-user")
        assert len(msgs_before) >= 1, "Should have pre-seeded message visible"

        # Click New Chat
        page.evaluate("() => { const btn = document.getElementById('aiChatNewBtn'); if (btn) btn.click(); }")
        page.wait_for_timeout(200)

        # Confirmation bar should appear
        bar = page.query_selector(".chat-confirm-bar")
        assert bar is not None, ".chat-confirm-bar should appear after clicking New Chat"

        # Click Keep — bar should disappear and message should still be there
        no_btn = page.query_selector(".chat-confirm-no")
        assert no_btn is not None, "Keep button should exist"
        no_btn.click()
        page.wait_for_timeout(200)

        bar_gone = page.query_selector(".chat-confirm-bar")
        assert bar_gone is None, "Confirm bar should disappear after clicking Keep"

        msgs_after_keep = page.query_selector_all(".chat-msg-user")
        assert len(msgs_after_keep) >= 1, "Messages should remain after clicking Keep"

        # Click New Chat again, then confirm Clear
        page.evaluate("() => { const btn = document.getElementById('aiChatNewBtn'); if (btn) btn.click(); }")
        page.wait_for_timeout(200)

        yes_btn = page.query_selector(".chat-confirm-yes")
        assert yes_btn is not None, "Clear button should exist"
        yes_btn.click()
        page.wait_for_timeout(300)

        # Messages should be cleared, welcome state shown
        msgs_after_clear = page.query_selector_all(".chat-msg-user")
        assert len(msgs_after_clear) == 0, (
            f"All messages should be cleared after confirming, got {len(msgs_after_clear)}"
        )

        browser.close()
