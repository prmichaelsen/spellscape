"""
RUB1–RUB7: Playwright browser tests for Official Rulings in the card
preview overlay.

test_rulings.py only checks that the code exists. These open the real
preview for a card, tap "View rulings", and answer Scryfall's rulings
endpoint from page.route(), so each state (loaded, empty, error, cached,
hung then closed) is exercised without the network.

Run with:
  /mnt/ext/reflection/.venv/bin/python -I -m pytest \
      tests/test_rulings_browser.py -v
"""
import json

import pytest
from playwright.sync_api import sync_playwright

from browser_harness import (start_server, make_page, open_preview,
                             close_preview, text)

CARD = {"name": "Ruling Test Card", "id": "11111111-2222-3333-4444-555555555555"}
RULINGS = [
    {"published_at": "2020-04-17", "comment": "First ruling text."},
    {"published_at": "2021-06-18", "comment": "Second ruling text."},
]
BTN  = "#previewDetails .pd-rulings-load-btn"
BODY = "#previewDetails .pd-rulings-body"


@pytest.fixture(scope="module")
def base_url():
    server, port = start_server()
    yield f"http://127.0.0.1:{port}"
    server.shutdown()


def _json(route, status, payload):
    route.fulfill(status=status, content_type="application/json",
                  headers={"access-control-allow-origin": "*"},
                  body=json.dumps(payload))


def _page(pw, base_url, handler):
    return make_page(pw, base_url, "_openDrawOdds",
                     routes=[("**/api.scryfall.com/cards/*/rulings*", handler)])


def test_RUB1_loads_and_renders_rulings_in_order(base_url):
    """RUB1: Tapping View rulings fetches this card's rulings and renders
    each with its date and text, in the order returned."""
    urls = []

    def ok(route):
        urls.append(route.request.url)
        _json(route, 200, {"data": RULINGS})

    with sync_playwright() as pw:
        browser, page = _page(pw, base_url, ok)
        try:
            open_preview(page, CARD)
            assert text(page, BTN) == "View rulings"
            page.click(BTN)
            page.wait_for_selector(f"{BODY} .pd-ruling-entry")
            got = page.evaluate("""() => [...document.querySelectorAll(
                '#previewDetails .pd-ruling-entry')].map(e => [
                  e.querySelector('.pd-ruling-date').textContent,
                  e.querySelector('.pd-ruling-text').textContent])""")
            assert got == [[r["published_at"], r["comment"]] for r in RULINGS]
            assert len(urls) == 1 and f"/cards/{CARD['id']}/rulings" in urls[0]
            assert page.query_selector(BTN) is None
        finally:
            browser.close()


def test_RUB2_empty_rulings_message(base_url):
    """RUB2: A card with no rulings shows 'No official rulings.'"""
    with sync_playwright() as pw:
        browser, page = _page(pw, base_url,
                              lambda r: _json(r, 200, {"data": []}))
        try:
            open_preview(page, CARD)
            page.click(BTN)
            page.wait_for_selector(f"{BODY} .pd-rulings-empty")
            assert text(page, f"{BODY} .pd-rulings-empty") == \
                "No official rulings."
        finally:
            browser.close()


def test_RUB3_http_error_message_and_not_cached(base_url):
    """RUB3: A 500 shows 'Could not load rulings.' and is not cached, so
    reopening the preview offers View rulings again."""
    with sync_playwright() as pw:
        browser, page = _page(pw, base_url,
                              lambda r: _json(r, 500, {"error": "boom"}))
        try:
            open_preview(page, CARD)
            page.click(BTN)
            page.wait_for_selector(f"{BODY} .pd-rulings-empty")
            assert text(page, f"{BODY} .pd-rulings-empty") == \
                "Could not load rulings."
            close_preview(page)
            open_preview(page, CARD)
            assert text(page, BTN) == "View rulings"
        finally:
            browser.close()


def test_RUB4_network_failure_message(base_url):
    """RUB4: A dropped connection shows 'Could not load rulings.'"""
    with sync_playwright() as pw:
        browser, page = _page(pw, base_url, lambda r: r.abort())
        try:
            open_preview(page, CARD)
            page.click(BTN)
            page.wait_for_selector(f"{BODY} .pd-rulings-empty")
            assert text(page, f"{BODY} .pd-rulings-empty") == \
                "Could not load rulings."
        finally:
            browser.close()


def test_RUB5_second_open_uses_cache(base_url):
    """RUB5: After rulings load once, reopening the same card's preview
    shows them with no button and no second request."""
    urls = []

    def ok(route):
        urls.append(route.request.url)
        _json(route, 200, {"data": RULINGS})

    with sync_playwright() as pw:
        browser, page = _page(pw, base_url, ok)
        try:
            open_preview(page, CARD)
            page.click(BTN)
            page.wait_for_selector(f"{BODY} .pd-ruling-entry")
            close_preview(page)
            open_preview(page, CARD)
            assert page.query_selector(BTN) is None
            assert len(page.query_selector_all(
                "#previewDetails .pd-ruling-entry")) == 2
            assert len(urls) == 1
        finally:
            browser.close()


def test_RUB6_hung_request_shows_loading_and_can_be_dismissed(base_url):
    """RUB6: While the rulings request hangs the button reads Loading and
    is disabled. Escape closes the preview, and a response that arrives
    later does not repaint the closed panel."""
    held = []
    with sync_playwright() as pw:
        browser, page = _page(pw, base_url, lambda r: held.append(r))
        try:
            open_preview(page, CARD)
            page.click(BTN)
            page.wait_for_function(
                "() => document.querySelector("
                "'#previewDetails .pd-rulings-load-btn').textContent"
                " === 'Loading…'")
            assert page.evaluate(
                "() => document.querySelector("
                "'#previewDetails .pd-rulings-load-btn').disabled")

            page.keyboard.press("Escape")
            assert page.evaluate(
                "() => document.getElementById('previewOverlay').hidden")

            # Late answer arrives after the user left
            for r in held:
                _json(r, 200, {"data": RULINGS})
            page.wait_for_timeout(300)
            assert page.evaluate(
                "() => document.getElementById('previewDetails')"
                ".innerHTML") == ""
        finally:
            browser.close()


def test_RUB7_card_without_id_has_no_rulings_section(base_url):
    """RUB7: A card with no Scryfall id offers no rulings section."""
    with sync_playwright() as pw:
        browser, page = _page(pw, base_url,
                              lambda r: _json(r, 200, {"data": RULINGS}))
        try:
            open_preview(page, {"name": "No Id Card"})
            assert page.query_selector("#previewDetails .pd-rulings-section") \
                is None
            assert page.query_selector("#previewDetails .pd-prints-section") \
                is not None
        finally:
            browser.close()


def test_RUB8_timeout_shows_error_and_retry_recovers(base_url):
    """RUB8: A request that never answers times out (window
    _SCRYFALL_TIMEOUT_MS), shows 'Could not load rulings.' with a Retry
    button, and Retry loads the rulings once Scryfall answers."""
    hang = {"on": True}
    held = []

    def maybe_hang(route):
        if hang["on"]:
            held.append(route)
        else:
            _json(route, 200, {"data": RULINGS})

    with sync_playwright() as pw:
        browser, page = _page(pw, base_url, maybe_hang)
        try:
            page.evaluate("() => { window._SCRYFALL_TIMEOUT_MS = 300; }")
            open_preview(page, CARD)
            page.click(BTN)
            page.wait_for_selector(f"{BODY} .pd-rulings-empty", timeout=5_000)
            assert text(page, f"{BODY} .pd-rulings-empty") == \
                "Could not load rulings."
            assert text(page, BTN) == "Retry"
            hang["on"] = False
            page.click(BTN)
            page.wait_for_selector(f"{BODY} .pd-ruling-entry")
            assert len(page.query_selector_all(
                "#previewDetails .pd-ruling-entry")) == 2
        finally:
            browser.close()
