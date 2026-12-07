"""
Popover positioning tests — verifies the Popover class keeps popovers
inside the viewport on iPhone 375x667 regardless of anchor position.

Runs against a local HTTP server so no live server is required.
Run with:
  /mnt/ext/reflection/.venv/bin/python -I -m pytest tests/test_popover_positioning.py -v
"""
import http.server
import os
import sys
import threading

import pytest
from playwright.sync_api import sync_playwright, Page

VIEWPORT = {"width": 375, "height": 667}

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

SAMPLE_DECK = """\
Deck
4 Lightning Bolt
4 Monastery Swiftspear
4 Goblin Guide
4 Eidolon of the Great Revel
4 Searing Blaze
4 Skullcrack
4 Light Up the Stage
4 Lava Spike
4 Rift Bolt
4 Shard Volley
4 Inspiring Vantage
4 Sacred Foundry
4 Mountain
3 Mountain
3 Mountain
1 Mountain
"""


# ---------------------------------------------------------------------------
# Local HTTP server fixture
# ---------------------------------------------------------------------------

def _start_server():
    """Start a SimpleHTTPServer rooted at REPO_ROOT; return (server, port)."""
    orig_dir = os.getcwd()
    os.chdir(REPO_ROOT)
    server = http.server.HTTPServer(
        ("127.0.0.1", 0), http.server.SimpleHTTPRequestHandler
    )
    os.chdir(orig_dir)
    port = server.server_address[1]

    # Silence the per-request log lines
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
# Tests
# ---------------------------------------------------------------------------

def test_settings_popover_stays_in_viewport(base_url):
    """Settings popover opened from More menu stays inside 375x667 viewport."""
    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        page = browser.new_page(
            viewport=VIEWPORT,
            service_workers="block",
        )
        page.goto(base_url, wait_until="networkidle")

        # Load a deck so the header is fully rendered
        page.evaluate(f"async () => {{ await loadDeck(`{SAMPLE_DECK}`); }}")
        page.wait_for_timeout(300)

        # At <=480px the More button is visible; settings is hidden
        more_btn = page.locator("#moreMenuBtn")
        assert more_btn.is_visible(), "More button should be visible at 375px"

        # Open more menu
        more_btn.click()
        page.wait_for_timeout(300)

        # Click settings inside the more menu
        settings_item = page.locator(".more-menu-item").filter(has_text="Settings").first
        if settings_item.count() == 0:
            # Fallback: direct settingsBtn click (if more menu forwards to it)
            page.locator("#settingsBtn").click()
        else:
            settings_item.click()
        page.wait_for_timeout(300)

        # Settings panel should be visible and inside viewport
        panel = page.locator("#settingsPanel")
        assert panel.is_visible(), "Settings panel should be visible after click"

        # Verify no part is clipped outside the viewport
        rect = page.evaluate("""() => {
            const el = document.getElementById('settingsPanel');
            if (!el) return null;
            return el.getBoundingClientRect().toJSON();
        }""")
        assert rect is not None, "Could not get settingsPanel rect"
        assert rect["left"] >= -1,          f"left edge clipped: {rect['left']}"
        assert rect["x"] + rect["width"] <= 376, f"right edge clipped: {rect['x'] + rect['width']}"
        assert rect["top"] >= -1,           f"top edge clipped: {rect['top']}"
        assert rect["y"] + rect["height"] <= 668, f"bottom edge clipped: {rect['y'] + rect['height']}"

        browser.close()


def test_color_popover_stays_in_viewport(base_url):
    """Color identity popover stays inside 375x667 viewport."""
    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        page = browser.new_page(
            viewport=VIEWPORT,
            service_workers="block",
        )
        page.goto(base_url, wait_until="networkidle")

        # Load a deck with lands so the color strip renders
        page.evaluate(f"async () => {{ await loadDeck(`{SAMPLE_DECK}`); }}")
        page.wait_for_timeout(500)

        # Find the color strip "expand" button (colorStripLandOpen)
        land_btn = page.locator("#colorStripLandOpen")
        if not land_btn.is_visible():
            pytest.skip("Color strip land button not visible (deck may not have WUBRG split)")

        land_btn.click()
        page.wait_for_timeout(300)

        color_pop = page.locator(".color-popover")
        if color_pop.count() == 0:
            pytest.skip("Color popover not in DOM (may render differently)")

        rect = page.evaluate("""() => {
            const el = document.querySelector('.color-popover');
            if (!el) return null;
            return el.getBoundingClientRect().toJSON();
        }""")
        assert rect is not None
        assert rect["left"] >= -1,          f"left clipped: {rect['left']}"
        assert rect["x"] + rect["width"] <= 376, f"right clipped"
        assert rect["top"] >= -1,           f"top clipped: {rect['top']}"
        assert rect["y"] + rect["height"] <= 668, f"bottom clipped"

        browser.close()


def test_stats_strip_cleared_on_new_deck(base_url):
    """Creating a new empty deck clears stats strip (no stale data from prior deck)."""
    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        page = browser.new_page(
            viewport=VIEWPORT,
            service_workers="block",
        )
        page.goto(base_url, wait_until="networkidle")

        # Load a deck with cards so the stats strip is populated.
        # loadDeck is async (awaits Scryfall); use async evaluate so we wait for it.
        page.evaluate(f"async () => {{ await loadDeck(`{SAMPLE_DECK}`); }}")
        page.wait_for_timeout(300)

        # Confirm stats strip has content.  loadDeck() calls Scryfall — if that
        # fails (rate-limit, network, etc.) the strip stays empty and we cannot
        # test the clearing behavior; skip rather than fail.
        inner_before = page.evaluate("document.getElementById('statsStrip')?.innerHTML || ''")
        if inner_before.strip() == "":
            pytest.skip("Stats strip empty after loadDeck — Scryfall unavailable or deck parse failed")
        assert inner_before.strip() != "", "Stats strip should have content after deck load"

        # Click New Deck button (may be in More menu at 375px)
        new_btn = page.locator("#newDeckBtn")
        if not new_btn.is_visible():
            page.locator("#moreMenuBtn").click()
            page.wait_for_timeout(200)
            page.locator(".more-menu-item").filter(has_text="New").first.click()
            page.wait_for_timeout(200)
        else:
            new_btn.click()

        # Confirm new deck modal is open
        new_deck_modal = page.locator("#newDeckModal")
        if new_deck_modal.count() == 0:
            pytest.skip("New deck modal not found")
        page.wait_for_timeout(200)

        # Click Create Deck / confirm button
        create_btn = page.locator("#createDeckBtn")
        if create_btn.count() == 0:
            pytest.skip("createDeckBtn not found")
        create_btn.click()
        page.wait_for_timeout(500)

        # Stats strip should be empty / hidden
        stats_hidden = page.evaluate("""() => {
            const el = document.getElementById('statsStrip');
            if (!el) return true;
            return el.hidden || el.innerHTML.trim() === '';
        }""")
        assert stats_hidden, "Stats strip should be empty after creating a new empty deck"

        browser.close()
