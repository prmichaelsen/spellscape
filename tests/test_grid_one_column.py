"""
Regression guard: Grid mode must accept numCols=1.

Verifies:
  1. Setting the column input to 1 and triggering 'change' calls
     generateGridImage with numCols=1 (no clamp to 4).
  2. The minus button stops at 1, not 4 — it does not decrement further.
  3. The HTML min attribute on #imgGridCols is "1".

Run with:
  /mnt/ext/reflection/.venv/bin/python -I -m pytest tests/test_grid_one_column.py -v
"""

import http.server
import json
import os
import threading

import pytest
from playwright.sync_api import sync_playwright

# ---------------------------------------------------------------------------
# Local HTTP server
# ---------------------------------------------------------------------------

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

MINIMAL_DECK = """\
Deck
4 Lightning Bolt
4 Mountain
"""

_MOCK_SCRYFALL_RESPONSE = {
    "object": "list",
    "data": [
        {
            "object": "card",
            "name": "Lightning Bolt",
            "cmc": 1.0,
            "type_line": "Instant",
            "mana_cost": "{R}",
            "image_uris": None,
        },
        {
            "object": "card",
            "name": "Mountain",
            "cmc": 0.0,
            "type_line": "Basic Land — Mountain",
            "mana_cost": "",
            "image_uris": None,
        },
    ],
    "not_found": [],
}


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
# Spy helpers (same as test_get_image_layout_regen.py)
# ---------------------------------------------------------------------------

_INSTALL_SPIES_JS = """
() => {
    const realDeck = window.generateDeckImage;
    const realGrid = window.generateGridImage;
    window._spyDeck = { calls: [] };
    window._spyGrid = { calls: [] };
    window.generateDeckImage = async function(...args) {
        window._spyDeck.calls.push({ numCols: null });
        return realDeck.apply(this, args);
    };
    window.generateGridImage = async function(...args) {
        const opts = args[4] || {};
        window._spyGrid.calls.push({ numCols: opts.numCols ?? null });
        return realGrid.apply(this, args);
    };
}
"""

_READ_GRID_LAST_JS = "() => window._spyGrid.calls.at(-1)"


def _wait_for_actions(page, timeout=15000):
    """Block until imgPreviewActions is visible (render complete)."""
    page.wait_for_selector("#imgPreviewActions:not([hidden])", timeout=timeout)


# ---------------------------------------------------------------------------
# Tests
# ---------------------------------------------------------------------------

def test_grid_one_column(base_url):
    """generateGridImage is called with numCols=1 when user sets 1 column."""
    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        # Block service workers: sw.js calls window.location.reload() on
        # controllerchange, which destroys the execution context mid-evaluate.
        page = browser.new_context(
            viewport={"width": 375, "height": 812},
            service_workers="block",
        ).new_page()

        page.route(
            "**/api.scryfall.com/cards/collection",
            lambda route: route.fulfill(
                status=200,
                content_type="application/json",
                body=json.dumps(_MOCK_SCRYFALL_RESPONSE),
            ),
        )

        page.goto(base_url + "/?p=3", wait_until="domcontentloaded")
        page.wait_for_selector("#deckLayout:not([hidden])", timeout=10000)

        page.evaluate(_INSTALL_SPIES_JS)

        # Open Get Image modal
        page.evaluate("document.getElementById('getImageBtn').click()")
        page.wait_for_selector("#imgPreviewModal:not([hidden])", timeout=5000)
        _wait_for_actions(page)

        # Switch to Grid
        page.click("#imgLayoutGrid")
        _wait_for_actions(page)

        # Set column count to 1 via the input's change event
        page.evaluate(
            "() => { "
            "  const el = document.getElementById('imgGridCols'); "
            "  el.value = '1'; "
            "  el.dispatchEvent(new Event('change')); "
            "}"
        )
        _wait_for_actions(page)

        last_call = page.evaluate(_READ_GRID_LAST_JS)
        assert last_call is not None, "No Grid call recorded"
        assert last_call["numCols"] == 1, (
            f"Generator received numCols={last_call['numCols']}, expected 1"
        )

        browser.close()


def test_minus_button_stops_at_one(base_url):
    """The minus button does not decrement below 1."""
    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        # Block service workers: sw.js calls window.location.reload() on
        # controllerchange, which destroys the execution context mid-evaluate.
        page = browser.new_context(
            viewport={"width": 375, "height": 812},
            service_workers="block",
        ).new_page()

        page.route(
            "**/api.scryfall.com/cards/collection",
            lambda route: route.fulfill(
                status=200,
                content_type="application/json",
                body=json.dumps(_MOCK_SCRYFALL_RESPONSE),
            ),
        )

        page.goto(base_url + "/?p=3", wait_until="domcontentloaded")
        page.wait_for_selector("#deckLayout:not([hidden])", timeout=10000)

        page.evaluate(_INSTALL_SPIES_JS)

        # Open Get Image and switch to Grid
        page.evaluate("document.getElementById('getImageBtn').click()")
        page.wait_for_selector("#imgPreviewModal:not([hidden])", timeout=5000)
        _wait_for_actions(page)
        page.click("#imgLayoutGrid")
        _wait_for_actions(page)

        # Set column count to 1
        page.evaluate(
            "() => { "
            "  const el = document.getElementById('imgGridCols'); "
            "  el.value = '1'; "
            "  el.dispatchEvent(new Event('change')); "
            "}"
        )
        _wait_for_actions(page)

        col_val = page.eval_on_selector("#imgGridCols", "el => parseInt(el.value, 10)")
        assert col_val == 1, f"Column should be 1 before minus, got {col_val}"

        # Tap minus — should stay at 1
        page.click("#imgColMinus")
        _wait_for_actions(page)

        col_val_after = page.eval_on_selector(
            "#imgGridCols", "el => parseInt(el.value, 10)"
        )
        assert col_val_after == 1, (
            f"Minus at min=1 should stay at 1, got {col_val_after}"
        )

        browser.close()


def test_input_min_attribute(base_url):
    """The #imgGridCols input's min attribute is '1'."""
    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        # Block service workers: sw.js calls window.location.reload() on
        # controllerchange, which destroys the execution context mid-evaluate.
        page = browser.new_context(
            viewport={"width": 375, "height": 812},
            service_workers="block",
        ).new_page()

        page.route(
            "**/api.scryfall.com/cards/collection",
            lambda route: route.fulfill(
                status=200,
                content_type="application/json",
                body=json.dumps(_MOCK_SCRYFALL_RESPONSE),
            ),
        )

        page.goto(base_url + "/?p=3", wait_until="domcontentloaded")
        page.wait_for_selector("#deckLayout:not([hidden])", timeout=10000)

        page.evaluate("document.getElementById('getImageBtn').click()")
        page.wait_for_selector("#imgPreviewModal:not([hidden])", timeout=5000)
        page.click("#imgLayoutGrid")

        min_attr = page.eval_on_selector("#imgGridCols", "el => el.getAttribute('min')")
        assert min_attr == "1", f"Expected min='1', got min='{min_attr}'"

        browser.close()
