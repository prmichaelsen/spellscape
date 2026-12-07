"""
Regression guard: Get Image modal must re-render when the user switches
Stacked ↔ Grid, changes the column count, or toggles Include Sideboard.

Before this fix, openAndGenerate() rendered once at modal-open time and
the layout buttons only updated _layout without triggering a new render.
Switching to Grid still showed (and saved) the Stacked image.

This test:
  1. Mocks the Scryfall /cards/collection endpoint so no network is needed.
  2. Loads a minimal deck through the import UI.
  3. Spies on window.generateDeckImage and window.generateGridImage.
  4. Opens Get Image and verifies the initial render used the Stacked generator.
  5. Clicks Grid — verifies the Grid generator was called.
  6. Clicks Stacked — verifies the Stacked generator was called again.
  7. Taps imgColPlus — verifies Grid generator was called with numCols + 1.

Run with:
  /mnt/ext/reflection/.venv/bin/python -I -m pytest tests/test_get_image_layout_regen.py -v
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

# Minimal Scryfall card objects — no image_uris so generators render
# placeholder rectangles (no cross-origin image fetch needed).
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
# Spy helpers
# ---------------------------------------------------------------------------

# JS that installs call-counting spies on both generator functions.
# Each spy records its calls and delegates to the real function so the
# modal still renders (we need to wait for actionsEl to become visible).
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
        // args[4] = options = { includeSideboard, numCols, showHeader }
        const opts = args[4] || {};
        window._spyGrid.calls.push({ numCols: opts.numCols ?? null });
        return realGrid.apply(this, args);
    };
}
"""

_READ_SPIES_JS = "() => ({ deck: window._spyDeck.calls.length, grid: window._spyGrid.calls.length })"
_READ_GRID_LAST_JS = "() => window._spyGrid.calls.at(-1)"


def _wait_for_actions(page, timeout=15000):
    """Block until imgPreviewActions is visible (render complete)."""
    page.wait_for_selector("#imgPreviewActions:not([hidden])", timeout=timeout)


# ---------------------------------------------------------------------------
# Test
# ---------------------------------------------------------------------------

def test_layout_toggle_rerenders(base_url):
    """Switching Stacked/Grid calls the right generator each time."""
    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        # Block service workers: sw.js calls window.location.reload() on
        # controllerchange, which destroys the execution context mid-evaluate.
        page = browser.new_context(
            viewport={"width": 375, "height": 812},
            service_workers="block",
        ).new_page()

        # --- Mock Scryfall collection endpoint ---
        page.route(
            "**/api.scryfall.com/cards/collection",
            lambda route: route.fulfill(
                status=200,
                content_type="application/json",
                body=json.dumps(_MOCK_SCRYFALL_RESPONSE),
            ),
        )

        # --- Load page at P3 (Get Image is a P3 feature) ---
        # The app auto-loads the sample deck on startup.  The Scryfall mock
        # intercepts that initial fetch so no real network call is needed.
        page.goto(base_url + "/?p=3", wait_until="domcontentloaded")

        # Wait for the auto-loaded deck to finish rendering
        page.wait_for_selector("#deckLayout:not([hidden])", timeout=10000)

        # --- Install spies ---
        page.evaluate(_INSTALL_SPIES_JS)

        # --- Open Get Image modal (default: Stacked) ---
        page.evaluate("document.getElementById('getImageBtn').click()")
        page.wait_for_selector("#imgPreviewModal:not([hidden])", timeout=5000)
        _wait_for_actions(page)

        counts = page.evaluate(_READ_SPIES_JS)
        assert counts["deck"] == 1, f"Expected Stacked render on open, got deck={counts['deck']}"
        assert counts["grid"] == 0, f"Expected no Grid render on open, got grid={counts['grid']}"

        # --- Switch to Grid ---
        page.click("#imgLayoutGrid")
        _wait_for_actions(page)

        counts = page.evaluate(_READ_SPIES_JS)
        assert counts["grid"] == 1, f"Expected Grid render after clicking Grid, got grid={counts['grid']}"

        # --- Switch back to Stacked ---
        page.click("#imgLayoutStacked")
        _wait_for_actions(page)

        counts = page.evaluate(_READ_SPIES_JS)
        assert counts["deck"] == 2, f"Expected Stacked re-render after clicking Stacked, got deck={counts['deck']}"

        # --- Switch to Grid again, then tap Plus (+1 col) ---
        page.click("#imgLayoutGrid")
        _wait_for_actions(page)
        grid_before = page.evaluate(_READ_SPIES_JS)["grid"]
        col_before_str = page.eval_on_selector("#imgGridCols", "el => el.value")
        col_before = int(col_before_str)

        page.click("#imgColPlus")
        _wait_for_actions(page)

        counts = page.evaluate(_READ_SPIES_JS)
        grid_after = counts["grid"]
        last_grid_call = page.evaluate(_READ_GRID_LAST_JS)
        col_after_str = page.eval_on_selector("#imgGridCols", "el => el.value")
        col_after = int(col_after_str)

        assert grid_after > grid_before, "imgColPlus should trigger a Grid re-render"
        assert col_after == col_before + 1, (
            f"imgColPlus should increment column count: {col_before} → {col_after}"
        )
        assert last_grid_call is not None, "Grid call missing"
        assert last_grid_call["numCols"] == col_after, (
            f"Generator received numCols={last_grid_call['numCols']}, expected {col_after}"
        )

        browser.close()
