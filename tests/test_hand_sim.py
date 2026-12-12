"""
HS1–HS7:  Static tests for the Opening Hand Simulator feature.
HS8:      Static — "Draw opening hand" item exists in the mobile More menu.
HS9–HS15: Browser-level (Playwright) tests for hand simulator behavior.

Run with:
  /mnt/ext/reflection/.venv/bin/python -I -m pytest tests/test_hand_sim.py -v
"""
import http.server
import os
import threading

import pathlib

import pytest
from playwright.sync_api import sync_playwright

PROJECT = pathlib.Path(__file__).parent.parent
INDEX   = (PROJECT / 'index.html').read_text()
APPJS   = (PROJECT / 'app.js').read_text()
CSS     = (PROJECT / 'styles.css').read_text()

REPO_ROOT = str(PROJECT)

# A minimal 20-card deck — enough for 7-card opens + mulligans.
# No network calls needed: we inject _lastMainEntries directly.
_FAKE_ENTRIES = [
    {"name": "Lightning Bolt", "qty": 4},
    {"name": "Shock",           "qty": 4},
    {"name": "Lava Spike",      "qty": 4},
    {"name": "Shard Volley",    "qty": 4},
    {"name": "Mountain",        "qty": 16},
]

# ── Static ────────────────────────────────────────────────────────────────────

def test_HS1_draw_hand_button_in_html():
    assert 'drawHandBtn' in INDEX, \
        "drawHandBtn button missing from index.html"


def test_HS2_hand_sim_modal_in_html():
    assert 'handSimModal' in INDEX, \
        "handSimModal div missing from index.html"


def test_HS3_init_hand_sim_defined():
    assert 'initHandSim' in APPJS, \
        "initHandSim function missing from app.js"


def test_HS4_draw_opening_hand_defined():
    assert 'drawOpeningHand' in APPJS, \
        "drawOpeningHand function missing from app.js"


def test_HS5_hand_card_css_class():
    assert '.hand-card' in CSS, \
        ".hand-card CSS class missing from styles.css"


def test_HS6_mulligan_button_in_modal():
    assert 'handMulliganBtn' in INDEX, \
        "handMulliganBtn button missing from handSimModal in index.html"


def test_HS7_hand_sim_gated_phase_9():
    assert 'PHASE >= 9' in APPJS and 'initHandSim' in APPJS, \
        "initHandSim not gated behind PHASE >= 9 in app.js"


def test_HS8_more_menu_has_draw_opening_hand():
    """HS8: Mobile overflow menu wires 'Draw opening hand' to drawHandBtn."""
    assert "'Draw opening hand'" in APPJS or '"Draw opening hand"' in APPJS, \
        "'Draw opening hand' label missing from More menu in app.js"
    # The drawHandBtn reference is inside the callback, after a long SVG string.
    # Use a wider search window (1000 chars) to find it.
    idx = APPJS.find("Draw opening hand")
    nearby = APPJS[max(0, idx - 50): idx + 1000]
    assert "drawHandBtn" in nearby, \
        "More menu 'Draw opening hand' item does not reference drawHandBtn"


# ── Browser fixtures ──────────────────────────────────────────────────────────

def _start_server():
    orig = os.getcwd()
    os.chdir(REPO_ROOT)
    server = http.server.HTTPServer(
        ("127.0.0.1", 0), http.server.SimpleHTTPRequestHandler
    )
    os.chdir(orig)
    server.RequestHandlerClass.log_message = lambda *a: None
    t = threading.Thread(target=server.serve_forever, daemon=True)
    t.start()
    return server, server.server_address[1]


@pytest.fixture(scope="module")
def base_url():
    server, port = _start_server()
    yield f"http://127.0.0.1:{port}"
    server.shutdown()


def _make_page(pw, base_url, viewport=None):
    """Open the app at /?p=9 with service workers blocked.
    Returns (browser, page). The caller must close the browser."""
    vp = viewport or {"width": 390, "height": 844}
    browser = pw.chromium.launch()
    ctx = browser.new_context(viewport=vp, service_workers="block")
    page = ctx.new_page()
    page.goto(base_url + "/?p=9", wait_until="domcontentloaded")
    # Wait for initHandSim to wire event handlers (runs on DOMContentLoaded).
    page.wait_for_function(
        "() => typeof initHandSim === 'function' || "
        "document.getElementById('drawHandBtn') !== null",
        timeout=10_000,
    )
    # Populate _lastMainEntries via renderMainDeck (top-level function declaration,
    # accessible as window.renderMainDeck in a classic script).
    # Passing an empty Map is safe: getColumnKey(undefined) returns '1'.
    # This avoids the need for Scryfall network calls.
    page.evaluate("""(entries) => {
        if (typeof renderMainDeck === 'function') {
            renderMainDeck(entries, new Map());
            return true;
        }
        return false;
    }""", _FAKE_ENTRIES)
    return browser, page


def _open_modal(page):
    """Click the draw-hand button (or trigger programmatically) and wait."""
    # The button may be hidden on mobile via CSS; use evaluate to click it.
    page.evaluate("() => document.getElementById('drawHandBtn').click()")
    page.wait_for_function(
        "() => !document.getElementById('handSimModal').hidden",
        timeout=5_000,
    )


def _card_count(page):
    return page.evaluate(
        "() => document.getElementById('handSimCards')"
        "         .querySelectorAll('.hand-card-wrap').length"
    )


def _modal_hidden(page):
    return page.evaluate(
        "() => document.getElementById('handSimModal').hidden"
    )


def _title_text(page):
    return page.evaluate(
        "() => document.getElementById('handSimTitle').textContent"
    )


# ── Browser tests ─────────────────────────────────────────────────────────────

class TestHandSimBrowser:
    """HS9–HS15: Playwright browser tests for hand simulator interactions."""

    def test_HS9_modal_opens(self, base_url):
        """HS9: Clicking drawHandBtn opens the hand sim modal."""
        with sync_playwright() as pw:
            browser, page = _make_page(pw, base_url)
            try:
                _open_modal(page)
                assert not _modal_hidden(page), \
                    "#handSimModal should be visible after clicking drawHandBtn"
            finally:
                browser.close()

    def test_HS10_opening_hand_seven_cards(self, base_url):
        """HS10: First draw shows exactly 7 cards."""
        with sync_playwright() as pw:
            browser, page = _make_page(pw, base_url)
            try:
                _open_modal(page)
                count = _card_count(page)
                assert count == 7, \
                    f"Opening hand should have 7 cards, got {count}"
            finally:
                browser.close()

    def test_HS11_opening_hand_title(self, base_url):
        """HS11: Title reads 'Opening Hand' on first draw."""
        with sync_playwright() as pw:
            browser, page = _make_page(pw, base_url)
            try:
                _open_modal(page)
                title = _title_text(page)
                assert title == "Opening Hand", \
                    f"Expected title 'Opening Hand', got {title!r}"
            finally:
                browser.close()

    def test_HS12_mulligan_reduces_hand(self, base_url):
        """HS12: Mulligan reduces hand size by 1 and updates title."""
        with sync_playwright() as pw:
            browser, page = _make_page(pw, base_url)
            try:
                _open_modal(page)
                page.click("#handMulliganBtn")
                # Wait for re-render: title should change
                page.wait_for_function(
                    "() => document.getElementById('handSimTitle')"
                    "        .textContent.startsWith('Mulligan')",
                    timeout=3_000,
                )
                count = _card_count(page)
                title = _title_text(page)
                assert count == 6, \
                    f"After 1 mulligan hand should have 6 cards, got {count}"
                assert "Mulligan 1" in title, \
                    f"Title should contain 'Mulligan 1', got {title!r}"
            finally:
                browser.close()

    def test_HS13_new_game_resets_hand(self, base_url):
        """HS13: New Game resets the hand back to 7 cards."""
        with sync_playwright() as pw:
            browser, page = _make_page(pw, base_url)
            try:
                _open_modal(page)
                page.click("#handMulliganBtn")
                page.wait_for_function(
                    "() => document.getElementById('handSimTitle')"
                    "        .textContent.startsWith('Mulligan')",
                    timeout=3_000,
                )
                page.click("#handNewGameBtn")
                page.wait_for_function(
                    "() => document.getElementById('handSimTitle')"
                    "        .textContent === 'Opening Hand'",
                    timeout=3_000,
                )
                count = _card_count(page)
                assert count == 7, \
                    f"After New Game hand should have 7 cards, got {count}"
            finally:
                browser.close()

    def test_HS14_keep_closes_modal(self, base_url):
        """HS14: Keep button closes the modal."""
        with sync_playwright() as pw:
            browser, page = _make_page(pw, base_url)
            try:
                _open_modal(page)
                page.click("#handKeepBtn")
                page.wait_for_function(
                    "() => document.getElementById('handSimModal').hidden",
                    timeout=3_000,
                )
                assert _modal_hidden(page), \
                    "Modal should be hidden after clicking Keep"
            finally:
                browser.close()

    def test_HS15_escape_closes_modal(self, base_url):
        """HS15: ESC key closes the modal."""
        with sync_playwright() as pw:
            browser, page = _make_page(pw, base_url)
            try:
                _open_modal(page)
                page.keyboard.press("Escape")
                page.wait_for_function(
                    "() => document.getElementById('handSimModal').hidden",
                    timeout=3_000,
                )
                assert _modal_hidden(page), \
                    "Modal should be hidden after pressing Escape"
            finally:
                browser.close()
