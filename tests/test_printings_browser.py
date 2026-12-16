"""
PRB1–PRB8: Playwright browser tests for Other Printings in the card
preview overlay.

test_printings.py only checks that the code exists. These open the real
preview for a card, tap "View printings", and answer Scryfall's search
endpoint from page.route(), so the request shape, list rendering, the
budget badge, the 8-row cap, and the empty / error / cached / hung states
are all checked without the network.

Run with:
  /mnt/ext/reflection/.venv/bin/python -I -m pytest \
      tests/test_printings_browser.py -v
"""
import json
from urllib.parse import parse_qs, urlparse

import pytest
from playwright.sync_api import sync_playwright

from browser_harness import (start_server, make_page, open_preview,
                             close_preview, text)

CARD = {"name": "Print Test Card", "id": "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"}
BTN  = "#previewDetails .pd-prints-load-btn"
BODY = "#previewDetails .pd-prints-body"


def _print(set_name, year, usd):
    return {"set_name": set_name, "released_at": f"{year}-01-01",
            "prices": {"usd": usd}}


PRINTS = [
    _print("Cheap Set", 2021, "0.40"),
    _print("Mid Set", 2015, "3.50"),
    _print("Promo Set", 2019, None),          # no USD price -> dash
    _print("Old Set", 1999, "120.00"),
]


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
                     routes=[("**/api.scryfall.com/cards/search*", handler)])


def _entries(page):
    return page.evaluate("""() => [...document.querySelectorAll(
        '#previewDetails .pd-print-entry')].map(e => ({
          set:   e.querySelector('.pd-print-set').textContent,
          price: e.querySelector('.pd-print-price').textContent,
          cls:   e.className}))""")


def test_PRB1_request_asks_for_exact_name_all_prints_by_price(base_url):
    """PRB1: The search is for the exact card name, unique=prints,
    order=usd."""
    urls = []

    def ok(route):
        urls.append(route.request.url)
        _json(route, 200, {"data": PRINTS})

    with sync_playwright() as pw:
        browser, page = _page(pw, base_url, ok)
        try:
            open_preview(page, CARD)
            assert text(page, BTN) == "View printings"
            page.click(BTN)
            page.wait_for_selector(".pd-print-entry")
            assert len(urls) == 1
            q = parse_qs(urlparse(urls[0]).query)
            assert q["q"] == ['!"Print Test Card"']
            assert q["unique"] == ["prints"]
            assert q["order"] == ["usd"]
        finally:
            browser.close()


def test_PRB2_renders_set_year_and_price_in_returned_order(base_url):
    """PRB2: Each printing shows 'Set (year)' and its price, in the order
    Scryfall returned; a printing with no USD price shows a dash."""
    with sync_playwright() as pw:
        browser, page = _page(pw, base_url,
                              lambda r: _json(r, 200, {"data": PRINTS}))
        try:
            open_preview(page, CARD)
            page.click(BTN)
            page.wait_for_selector(".pd-print-entry")
            got = [(e["set"], e["price"]) for e in _entries(page)]
            assert got == [
                ("Cheap Set (2021)", "$0.40budget"),
                ("Mid Set (2015)", "$3.50"),
                ("Promo Set (2019)", "—"),
                ("Old Set (1999)", "$120.00"),
            ], got
        finally:
            browser.close()


def test_PRB3_first_row_marked_cheapest_and_budget_badge_under_one_dollar(
        base_url):
    """PRB3: Only the first row is marked cheapest; the budget badge shows
    on it when it costs under $1 and not when it costs $1 or more."""
    with sync_playwright() as pw:
        browser, page = _page(pw, base_url,
                              lambda r: _json(r, 200, {"data": PRINTS}))
        try:
            open_preview(page, CARD)
            page.click(BTN)
            page.wait_for_selector(".pd-print-entry")
            ents = _entries(page)
            assert ["pd-print-cheapest" in e["cls"] for e in ents] == \
                [True, False, False, False]
            assert page.query_selector_all(
                "#previewDetails .pd-print-budget-badge")[0].text_content() \
                == "budget"
        finally:
            browser.close()

    pricey = [_print("Only Set", 2020, "1.00"), _print("Other", 2010, "9.00")]
    with sync_playwright() as pw:
        browser, page = _page(pw, base_url,
                              lambda r: _json(r, 200, {"data": pricey}))
        try:
            open_preview(page, {"name": "Pricey Card", "id": "x"})
            page.click(BTN)
            page.wait_for_selector(".pd-print-entry")
            assert page.query_selector(
                "#previewDetails .pd-print-budget-badge") is None
        finally:
            browser.close()


def test_PRB4_caps_list_at_eight_with_more_count(base_url):
    """PRB4: With 11 printings, 8 rows show and '+3 more printings'."""
    many = [_print(f"Set {i}", 2000 + i, f"{i + 1}.00") for i in range(11)]
    with sync_playwright() as pw:
        browser, page = _page(pw, base_url,
                              lambda r: _json(r, 200, {"data": many}))
        try:
            open_preview(page, CARD)
            page.click(BTN)
            page.wait_for_selector(".pd-print-entry")
            assert len(_entries(page)) == 8
            assert text(page, "#previewDetails .pd-prints-more") == \
                "+3 more printings"
        finally:
            browser.close()


def test_PRB5_empty_result_message(base_url):
    """PRB5: No printings shows 'No other printings found.'"""
    with sync_playwright() as pw:
        browser, page = _page(pw, base_url,
                              lambda r: _json(r, 200, {"data": []}))
        try:
            open_preview(page, CARD)
            page.click(BTN)
            page.wait_for_selector(f"{BODY} .pd-prints-empty")
            assert text(page, f"{BODY} .pd-prints-empty") == \
                "No other printings found."
        finally:
            browser.close()


def test_PRB6_http_error_and_network_failure_messages(base_url):
    """PRB6: A 500 and a dropped connection both show 'Could not load
    printings.'"""
    for handler in (lambda r: _json(r, 500, {"error": "boom"}),
                    lambda r: r.abort()):
        with sync_playwright() as pw:
            browser, page = _page(pw, base_url, handler)
            try:
                open_preview(page, CARD)
                page.click(BTN)
                page.wait_for_selector(f"{BODY} .pd-prints-empty")
                assert text(page, f"{BODY} .pd-prints-empty") == \
                    "Could not load printings."
            finally:
                browser.close()


def test_PRB7_second_open_uses_cache(base_url):
    """PRB7: After printings load once, reopening the same card's preview
    shows them with no button and no second request."""
    urls = []

    def ok(route):
        urls.append(route.request.url)
        _json(route, 200, {"data": PRINTS})

    with sync_playwright() as pw:
        browser, page = _page(pw, base_url, ok)
        try:
            open_preview(page, CARD)
            page.click(BTN)
            page.wait_for_selector(".pd-print-entry")
            close_preview(page)
            open_preview(page, CARD)
            assert page.query_selector(BTN) is None
            assert len(_entries(page)) == 4
            assert len(urls) == 1
        finally:
            browser.close()


def test_PRB8_hung_request_shows_loading_and_can_be_dismissed(base_url):
    """PRB8: While the search hangs the button reads Loading and is
    disabled. Escape closes the preview, and a late response does not
    repaint the closed panel."""
    held = []
    with sync_playwright() as pw:
        browser, page = _page(pw, base_url, lambda r: held.append(r))
        try:
            open_preview(page, CARD)
            page.click(BTN)
            page.wait_for_function(
                "() => document.querySelector("
                "'#previewDetails .pd-prints-load-btn').textContent"
                " === 'Loading…'")
            assert page.evaluate(
                "() => document.querySelector("
                "'#previewDetails .pd-prints-load-btn').disabled")

            page.keyboard.press("Escape")
            assert page.evaluate(
                "() => document.getElementById('previewOverlay').hidden")

            for r in held:
                _json(r, 200, {"data": PRINTS})
            page.wait_for_timeout(300)
            assert page.evaluate(
                "() => document.getElementById('previewDetails')"
                ".innerHTML") == ""
        finally:
            browser.close()


def test_PRB9_timeout_shows_error_and_retry_recovers(base_url):
    """PRB9: A search that never answers times out, shows 'Could not load
    printings.' with a Retry button, and Retry loads them once Scryfall
    answers."""
    hang = {"on": True}
    held = []

    def maybe_hang(route):
        if hang["on"]:
            held.append(route)
        else:
            _json(route, 200, {"data": PRINTS})

    with sync_playwright() as pw:
        browser, page = _page(pw, base_url, maybe_hang)
        try:
            page.evaluate("() => { window._SCRYFALL_TIMEOUT_MS = 300; }")
            open_preview(page, CARD)
            page.click(BTN)
            page.wait_for_selector(f"{BODY} .pd-prints-empty", timeout=5_000)
            assert text(page, f"{BODY} .pd-prints-empty") == \
                "Could not load printings."
            assert text(page, BTN) == "Retry"
            hang["on"] = False
            page.click(BTN)
            page.wait_for_selector(f"{BODY} .pd-print-entry")
            assert len(page.query_selector_all(
                "#previewDetails .pd-print-entry")) == len(PRINTS)
        finally:
            browser.close()
