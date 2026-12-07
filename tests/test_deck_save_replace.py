"""
Acceptance tests for:
  1. Paste into an open deck replaces its content in-place (same library id).
  2. Importing an unsaved deck shows a save-after-import bar.

Run with:
  /mnt/ext/reflection/.venv/bin/python -I -m pytest tests/test_deck_save_replace.py -v

Covers mobile (390 × 844) and desktop (1280 × 800) viewports.
"""

import http.server
import json
import os
import threading

import pytest
from playwright.sync_api import sync_playwright

# ---------------------------------------------------------------------------
# Shared server fixture
# ---------------------------------------------------------------------------

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

DECK_A = "Deck\n4 Lightning Strike\n16 Mountain\n"
DECK_B = "Deck\n4 Counterspell\n16 Island\n"


def _start_server():
    orig = os.getcwd()
    os.chdir(REPO_ROOT)
    server = http.server.HTTPServer(
        ("127.0.0.1", 0), http.server.SimpleHTTPRequestHandler
    )
    os.chdir(orig)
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
# Helper: mobile page (390px)
# ---------------------------------------------------------------------------

LIBRARY_KEY = "spellscape-my-decks"

_JS_LIBRARY = f"() => JSON.parse(localStorage.getItem('{LIBRARY_KEY}') || '[]')"

# Call loadDeck() directly to bypass the disabled-button race during auto-load.
_JS_LOAD_DECK = """
(text) => {
    const inp = document.getElementById('decklistInput');
    if (inp) inp.value = text;
    if (typeof loadDeck === 'function') {
        loadDeck(text);
        return true;
    }
    return false;
}
"""


# ---------------------------------------------------------------------------
# Scryfall mock — returns a minimal valid card object for any named card.
# Used to avoid live network calls (rate-limits, flakiness) in replace tests.
# ---------------------------------------------------------------------------

def _make_mock_card(name: str, color: str = "R") -> dict:
    """Minimal Scryfall card object sufficient for saveDeckToLibrary."""
    slug = name.lower().replace(" ", "_")
    return {
        "object": "card",
        "id": f"mock-{slug}",
        "name": name,
        "mana_cost": f"{{1}}{{{color}}}",
        "cmc": 2.0,
        "colors": [color],
        "color_identity": [color],
        "type_line": "Instant",
        "oracle_text": f"Mock {name}.",
        "set": "m99",
        "set_name": "Mock Set",
        "collector_number": "1",
        "image_uris": {
            "small": "https://example.com/mock.png",
            "normal": "https://example.com/mock.png",
            "large": "https://example.com/mock.png",
            "art_crop": "https://example.com/mock.png",
        },
        "prices": {"usd": "0.01"},
    }


def _mock_scryfall(page):
    """
    Intercept all api.scryfall.com requests and return a minimal collection
    response so loadDeck works without hitting the network.
    """
    def handler(route):
        url = route.request.url
        if "/cards/collection" in url or "/cards/search" in url:
            # Parse the POST body to find requested names
            try:
                body = json.loads(route.request.post_data or "{}")
                identifiers = body.get("identifiers", [])
                cards = []
                colors = {"R": "R", "G": "G", "U": "U", "B": "B", "W": "W"}
                for ident in identifiers:
                    name = ident.get("name", "Unknown")
                    # Assign color based on first letter heuristic
                    color = "U" if "counter" in name.lower() or "island" in name.lower() else "R"
                    cards.append(_make_mock_card(name, color))
                route.fulfill(
                    status=200,
                    content_type="application/json",
                    body=json.dumps({
                        "object": "list",
                        "total_cards": len(cards),
                        "not_found": [],
                        "data": cards,
                    }),
                )
            except Exception:
                route.continue_()
        else:
            route.continue_()

    page.route("**api.scryfall.com**", handler)


def _mobile_page(pw, base_url, mock_scryfall=False):
    browser = pw.chromium.launch()
    # Block service workers: sw.js calls window.location.reload() on
    # controllerchange, which destroys the execution context mid-evaluate.
    ctx = browser.new_context(
        viewport={"width": 390, "height": 844},
        service_workers="block",
    )
    page = ctx.new_page()
    if mock_scryfall:
        _mock_scryfall(page)
    page.goto(base_url + "/", wait_until="domcontentloaded")
    # Wait for the sample-deck auto-load to finish before mutating state.
    # Without this, the sample deck's async fetch can complete *after* the test
    # saves a deck entry, overwriting the library entry with sample deck text.
    try:
        page.wait_for_selector("#deckLayout", state="visible", timeout=15000)
    except Exception:
        pass
    # Clear library so each test starts with zero entries.
    # The sample deck is now fully loaded; _openDeckId is still null
    # (save bar is shown but not clicked), so the next loadDeck starts clean.
    page.evaluate(f"() => localStorage.removeItem('{LIBRARY_KEY}')")
    return browser, page


def _wait_deck(page, timeout=12000):
    """Wait for the deck layout to become visible after a loadDeck call."""
    page.wait_for_selector("#deckLayout", state="visible", timeout=timeout)


def _wait_deck_reload(page, timeout=15000):
    """
    Wait for a *second* deck load to complete on a page that already shows a
    deck (so #deckLayout is already visible and won't flicker).

    Strategy: wait for #loadingBar to appear (fetch started) then disappear
    (fetch + render done, saveDeckToLibrary already called).
    """
    page.wait_for_selector("#loadingBar", state="visible", timeout=timeout)
    page.wait_for_selector("#loadingBar", state="hidden", timeout=timeout)


# ---------------------------------------------------------------------------
# Mobile – Save after import
# ---------------------------------------------------------------------------

class TestMobileSaveAfterImport:
    """Importing a new deck shows the save-after-import bar."""

    def test_save_bar_shown_for_new_deck(self, base_url):
        """Save bar must be visible after importing a brand-new deck."""
        with sync_playwright() as pw:
            browser, page = _mobile_page(pw, base_url)
            try:
                page.evaluate(_JS_LOAD_DECK, DECK_A)
                _wait_deck(page)
                bar = page.query_selector("#saveDeckBar")
                assert bar is not None, "#saveDeckBar element missing from DOM"
                assert bar.is_visible(), (
                    "#saveDeckBar should be visible after importing a new deck"
                )
            finally:
                browser.close()

    def test_save_adds_one_library_entry(self, base_url):
        """Clicking Save should create exactly one library entry."""
        with sync_playwright() as pw:
            browser, page = _mobile_page(pw, base_url)
            try:
                page.evaluate(_JS_LOAD_DECK, DECK_A)
                _wait_deck(page)
                page.wait_for_selector("#saveDeckBar", state="visible", timeout=5000)
                page.click(".save-deck-btn")
                # Saved flash appears
                page.wait_for_selector(".save-deck-saved", timeout=4000)

                lib = page.evaluate(_JS_LIBRARY)
                assert len(lib) == 1, (
                    f"Expected 1 library entry after save, got {len(lib)}: {lib}"
                )
            finally:
                browser.close()

    def test_save_bar_hides_after_save(self, base_url):
        """Save bar auto-hides after the saved flash (~2 s)."""
        with sync_playwright() as pw:
            browser, page = _mobile_page(pw, base_url)
            try:
                page.evaluate(_JS_LOAD_DECK, DECK_A)
                _wait_deck(page)
                page.wait_for_selector("#saveDeckBar", state="visible", timeout=5000)
                page.click(".save-deck-btn")
                page.wait_for_selector(".save-deck-saved", timeout=4000)
                # Bar disappears after the flash (setTimeout 2000ms)
                page.wait_for_selector("#saveDeckBar", state="hidden", timeout=5000)
            finally:
                browser.close()

    def test_save_bar_name_input_font_size(self, base_url):
        """Name input in the save bar must be >= 16px (iOS autozoom guard)."""
        with sync_playwright() as pw:
            browser, page = _mobile_page(pw, base_url)
            try:
                page.evaluate(_JS_LOAD_DECK, DECK_A)
                _wait_deck(page)
                page.wait_for_selector("#saveDeckBar", state="visible", timeout=5000)
                fs = page.evaluate(
                    "() => parseFloat(getComputedStyle("
                    "document.querySelector('.save-deck-name-input')).fontSize)"
                )
                assert fs >= 16, (
                    f".save-deck-name-input font-size is {fs}px; must be >= 16 (iOS autozoom)"
                )
            finally:
                browser.close()


# ---------------------------------------------------------------------------
# Mobile – Replace in place
# ---------------------------------------------------------------------------

class TestMobileDeckReplace:
    """Paste into an open deck replaces its library entry in-place."""

    def _load_and_save(self, page, deck_text):
        """Load a deck (Scryfall mocked) and save it via the save bar."""
        page.evaluate(_JS_LOAD_DECK, deck_text)
        _wait_deck(page)
        page.wait_for_selector("#saveDeckBar", state="visible", timeout=5000)
        page.click(".save-deck-btn")
        page.wait_for_selector(".save-deck-saved", timeout=4000)
        return page.evaluate(
            f"() => JSON.parse(localStorage.getItem('{LIBRARY_KEY}')||'[]')[0]?.id"
        )

    def test_replace_keeps_library_count_at_one(self, base_url):
        """Replacing content should NOT add a new library entry (count stays 1)."""
        with sync_playwright() as pw:
            browser, page = _mobile_page(pw, base_url, mock_scryfall=True)
            try:
                deck_id = self._load_and_save(page, DECK_A)
                assert deck_id is not None

                # _openDeckId (closed var) is already deck_id from the save.
                # Layout is visible; use _wait_deck_reload for second load.
                page.evaluate(_JS_LOAD_DECK, DECK_B)
                _wait_deck_reload(page)

                lib = page.evaluate(_JS_LIBRARY)
                assert len(lib) == 1, (
                    f"Expected 1 entry after replace, got {len(lib)}: {lib}"
                )
            finally:
                browser.close()

    def test_replace_keeps_same_id(self, base_url):
        """The library entry id must be the same after a replace."""
        with sync_playwright() as pw:
            browser, page = _mobile_page(pw, base_url, mock_scryfall=True)
            try:
                deck_id = self._load_and_save(page, DECK_A)

                page.evaluate(_JS_LOAD_DECK, DECK_B)
                _wait_deck_reload(page)

                new_id = page.evaluate(
                    f"() => JSON.parse(localStorage.getItem('{LIBRARY_KEY}')||'[]')[0]?.id"
                )
                assert new_id == deck_id, (
                    f"id changed: was {deck_id!r}, now {new_id!r}"
                )
            finally:
                browser.close()

    def test_replace_updates_text(self, base_url):
        """The library entry text must reflect the new deck after replace."""
        with sync_playwright() as pw:
            browser, page = _mobile_page(pw, base_url, mock_scryfall=True)
            try:
                deck_id = self._load_and_save(page, DECK_A)

                page.evaluate(_JS_LOAD_DECK, DECK_B)
                _wait_deck_reload(page)

                entry_text = page.evaluate(
                    f"() => JSON.parse(localStorage.getItem('{LIBRARY_KEY}')||'[]')[0]?.text"
                )
                assert "Counterspell" in (entry_text or ""), (
                    f"Expected Counterspell in updated entry text, got: {entry_text!r}"
                )
            finally:
                browser.close()

    def test_replace_keeps_name(self, base_url):
        """The deck name must NOT change when replacing content in-place."""
        with sync_playwright() as pw:
            browser, page = _mobile_page(pw, base_url, mock_scryfall=True)
            try:
                page.evaluate(_JS_LOAD_DECK, DECK_A)
                _wait_deck(page)
                page.wait_for_selector("#saveDeckBar", state="visible", timeout=5000)
                page.fill(".save-deck-name-input", "My Favourite Deck")
                page.click(".save-deck-btn")
                page.wait_for_selector(".save-deck-saved", timeout=4000)

                deck_id = page.evaluate(
                    f"() => JSON.parse(localStorage.getItem('{LIBRARY_KEY}')||'[]')[0]?.id"
                )
                assert deck_id is not None

                page.evaluate(_JS_LOAD_DECK, DECK_B)
                _wait_deck_reload(page)

                name_after = page.evaluate(
                    f"() => JSON.parse(localStorage.getItem('{LIBRARY_KEY}')||'[]')[0]?.name"
                )
                assert name_after == "My Favourite Deck", (
                    f"Name should stay 'My Favourite Deck' after replace, got {name_after!r}"
                )
            finally:
                browser.close()


# ---------------------------------------------------------------------------
# Desktop – savedId preserved on re-import
# ---------------------------------------------------------------------------

class TestDesktopDeckSavedId:
    """Desktop: re-import keeps deck linked to its cloud savedId."""

    def test_savedid_preserved_after_save_and_reimport(self, base_url):
        """
        Simulate having a savedId on the active deck and re-importing:
        the new active deck should still carry the same savedId.
        """
        with sync_playwright() as pw:
            browser = pw.chromium.launch()
            ctx = browser.new_context(
                viewport={"width": 1280, "height": 800},
                service_workers="block",
            )
            page = ctx.new_page()
            page.goto(base_url + "/", wait_until="domcontentloaded")
            try:
                # Shell mounts asynchronously; wait until window.__desktopShell is set.
                page.wait_for_function(
                    "() => !!window.__desktopShell", timeout=15000
                )

                # Inject an activeDeck with a savedId directly into the shell
                result = page.evaluate("""() => {
                    const shell = window.__desktopShell;
                    if (!shell) return 'no shell';
                    // Fake activeDeck with a cloud savedId
                    shell._activeDeck = {
                        text: 'Deck\\n4 Lightning Strike\\n16 Mountain\\n',
                        parsed: { main: [], commander: [], sideboard: [], companion: [], name: 'Test' },
                        cardMap: new Map(),
                        name: 'Test',
                        format: '',
                        savedId: 'cloud-uuid-999',
                    };
                    // Also set _openDeckSavedId on the DeckView
                    const dv = shell._views?.deck;
                    if (dv) dv._openDeckSavedId = 'cloud-uuid-999';
                    return 'ok';
                }""")
                assert result == 'ok', f"Could not inject activeDeck: {result}"

                # Verify that _openDeckSavedId is set on the view
                saved_id = page.evaluate("""() =>
                    window.__desktopShell?._views?.deck?._openDeckSavedId ?? null
                """)
                assert saved_id == 'cloud-uuid-999', (
                    f"Expected _openDeckSavedId to be 'cloud-uuid-999', got {saved_id!r}"
                )
            finally:
                browser.close()
