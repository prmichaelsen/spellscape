"""
BOB1–BOB8: Playwright browser tests for the Budget Optimizer modal.

test_budget_optimizer.py only checks that the code exists. These run the
real modal against a fixed deck with injected prices. The Scryfall printings
search is answered by page.route() from a table, so every number the modal
shows can be computed independently here, and no real network call is made.

Run with:
  /mnt/ext/reflection/.venv/bin/python -I -m pytest \
      tests/test_budget_optimizer_browser.py -v
"""
import json
import re
from urllib.parse import parse_qs, urlparse

import pytest
from playwright.sync_api import sync_playwright

from browser_harness import start_server, make_page, load_deck, text

# Deck: name, qty, current price each
_DECK = [
    {"name": "Mox Test",  "qty": 1, "usd": "120.50"},
    {"name": "Rare Land", "qty": 2, "usd": "15.00"},
    {"name": "Cheap Bolt", "qty": 4, "usd": "0.25"},
]

# Printings Scryfall would return (order=usd, cheapest first).
_PRINTS = {
    "Mox Test": [
        {"set_name": "Reprint Set", "released_at": "2022-03-04",
         "prices": {"usd": "80.00"}},
        {"set_name": "Original Set", "released_at": "1993-08-05",
         "prices": {"usd": "120.50"}},
    ],
    "Rare Land": [
        {"set_name": "Promo Set", "released_at": "2019-05-01",
         "prices": {"usd": None}},          # unpriced: must be skipped
        {"set_name": "Budget Set", "released_at": "2021-11-19",
         "prices": {"usd": "2.00"}},
        {"set_name": "Old Set", "released_at": "2010-01-01",
         "prices": {"usd": "15.00"}},
    ],
    "Cheap Bolt": [
        {"set_name": "Only Set", "released_at": "2015-01-01",
         "prices": {"usd": "0.25"}},         # no saving
    ],
}
# Independent expectation
_SAVE_MOX  = (120.50 - 80.00) * 1     # 40.50
_SAVE_LAND = (15.00 - 2.00) * 2       # 26.00
_SAVINGS   = _SAVE_MOX + _SAVE_LAND   # 66.50
_TOTAL     = 120.50 + 15.00 * 2 + 0.25 * 4   # 151.50
_NEW_TOTAL = _TOTAL - _SAVINGS        # 85.00


def _scryfall_search(route):
    q = parse_qs(urlparse(route.request.url).query)["q"][0]
    name = re.fullmatch(r'!"(.*)"', q).group(1)
    route.fulfill(
        status=200, content_type="application/json",
        headers={"access-control-allow-origin": "*"},
        body=json.dumps({"data": _PRINTS.get(name, [])}))


@pytest.fixture(scope="module")
def base_url():
    server, port = start_server()
    yield f"http://127.0.0.1:{port}"
    server.shutdown()


def _page(pw, base_url, deck=_DECK, routes=None):
    browser, page = make_page(
        pw, base_url, "_openBudgetOptimizer",
        routes=routes or [("**/api.scryfall.com/cards/search*",
                           _scryfall_search)])
    if deck is not None:
        load_deck(page, deck)
    return browser, page


def _open(page):
    page.evaluate("() => window._openBudgetOptimizer()")
    page.wait_for_function(
        "() => !document.getElementById('budgetOptimizerModal').hidden",
        timeout=5_000)


def _find(page, budget):
    page.fill("#budgetOptInput", str(budget))
    page.click("#budgetOptFindBtn")


def _wait_results(page):
    page.wait_for_function(
        "() => !document.getElementById('budgetOptResults').hidden"
        " || !document.getElementById('budgetOptEmpty').hidden",
        timeout=10_000)


def test_BOB1_swaps_found_and_savings_total(base_url):
    """BOB1: Cards with a cheaper priced reprint are listed with savings;
    a card with no cheaper reprint is not; summary totals match."""
    with sync_playwright() as pw:
        browser, page = _page(pw, base_url)
        try:
            _open(page)
            _find(page, 100)
            _wait_results(page)
            rows = page.evaluate("""() => [...document.querySelectorAll(
                '.budget-opt-swap-row')].map(r => [
                  r.querySelector('.budget-opt-name').textContent,
                  r.querySelector('.budget-opt-detail').textContent,
                  r.querySelector('.budget-opt-save').textContent])""")
            assert rows == [
                ["Mox Test", "$120.50 → Reprint Set (2022) $80.00",
                 f"−${_SAVE_MOX:.2f}"],
                ["2× Rare Land", "$15.00 → Budget Set (2021) $2.00",
                 f"−${_SAVE_LAND:.2f}"],
            ], rows
        finally:
            browser.close()


def test_BOB2_summary_when_budget_reachable(base_url):
    """BOB2: Budget above the optimized total says the budget is reachable."""
    with sync_playwright() as pw:
        browser, page = _page(pw, base_url)
        try:
            _open(page)
            _find(page, 100)
            _wait_results(page)
            assert text(page, ".budget-opt-summary") == (
                "You can reach your $100.00 budget by swapping 2 cards. "
                f"Save ${_SAVINGS:.2f} → ${_NEW_TOTAL:.2f} total.")
        finally:
            browser.close()


def test_BOB3_summary_when_budget_not_reachable(base_url):
    """BOB3: Budget below the optimized total reports the new total and
    the target instead."""
    with sync_playwright() as pw:
        browser, page = _page(pw, base_url)
        try:
            _open(page)
            _find(page, 50)
            _wait_results(page)
            assert text(page, ".budget-opt-summary") == (
                f"Swapping 2 cards saves ${_SAVINGS:.2f}. "
                f"New total: ${_NEW_TOTAL:.2f} (target: $50.00).")
        finally:
            browser.close()


def test_BOB4_invalid_budget_is_rejected_without_network(base_url):
    """BOB4: Empty, zero and negative budgets show a message and make no
    Scryfall request."""
    calls = []

    def count(route):
        calls.append(route.request.url)
        _scryfall_search(route)

    with sync_playwright() as pw:
        browser, page = _page(
            pw, base_url,
            routes=[("**/api.scryfall.com/cards/search*", count)])
        try:
            _open(page)
            for bad in ("", "0", "-5"):
                page.fill("#budgetOptInput", bad)
                page.click("#budgetOptFindBtn")
                assert text(page, "#budgetOptStatus") == \
                    "Enter a positive budget amount.", bad
            assert calls == []
        finally:
            browser.close()


def test_BOB5_no_deck_shows_empty_message(base_url):
    """BOB5: With no deck loaded, Find shows the no-deck message."""
    with sync_playwright() as pw:
        browser, page = _page(pw, base_url, deck=None)
        try:
            page.evaluate("() => { _lastMainEntries = null; }")
            _open(page)
            _find(page, 100)
            assert text(page, "#budgetOptEmpty") == \
                "No deck loaded. Paste a decklist first."
        finally:
            browser.close()


def test_BOB6_no_cheaper_reprints_message(base_url):
    """BOB6: When every card is already its cheapest printing the empty
    message names the current total."""
    deck = [{"name": "Cheap Bolt", "qty": 4, "usd": "0.25"}]
    with sync_playwright() as pw:
        browser, page = _page(pw, base_url, deck=deck)
        try:
            _open(page)
            _find(page, 0.5)
            _wait_results(page)
            assert text(page, "#budgetOptEmpty") == \
                "No cheaper reprints found. Current price: $1.00."
            _find(page, 5)
            page.wait_for_function(
                "() => document.getElementById('budgetOptEmpty')"
                ".textContent.startsWith('Your deck is already')")
            assert text(page, "#budgetOptEmpty") == \
                "Your deck is already under $5.00 ($1.00 total)."
        finally:
            browser.close()


def test_BOB7_close_paths(base_url):
    """BOB7: Close button, Escape and backdrop click each hide the modal."""
    with sync_playwright() as pw:
        browser, page = _page(pw, base_url)
        try:
            hidden = ("() => document.getElementById("
                      "'budgetOptimizerModal').hidden")

            _open(page)
            page.evaluate("() => document.getElementById('budgetOptClose').click()")
            assert page.evaluate(hidden), "close button did not hide modal"

            _open(page)
            page.keyboard.press("Escape")
            assert page.evaluate(hidden), "Escape did not hide modal"

            _open(page)
            page.evaluate(
                "() => document.getElementById('budgetOptimizerModal').click()")
            assert page.evaluate(hidden), "backdrop click did not hide modal"
        finally:
            browser.close()


def test_BOB8_hung_request_can_be_cancelled_and_modal_reused(base_url):
    """BOB8: With the Scryfall request hanging, Escape still closes the
    modal; reopening resets the status and a later search completes."""
    hang = {"on": True}
    held = []

    def maybe_hang(route):
        if hang["on"]:
            held.append(route)          # never fulfilled
        else:
            _scryfall_search(route)

    with sync_playwright() as pw:
        browser, page = _page(
            pw, base_url,
            routes=[("**/api.scryfall.com/cards/search*", maybe_hang)])
        try:
            _open(page)
            _find(page, 100)
            page.wait_for_function(
                "() => document.getElementById('budgetOptStatus')"
                ".textContent.startsWith('Checking reprints')")
            assert page.evaluate(
                "() => document.getElementById('budgetOptFindBtn').disabled")

            page.keyboard.press("Escape")
            assert page.evaluate(
                "() => document.getElementById('budgetOptimizerModal').hidden")

            hang["on"] = False
            _open(page)
            state = page.evaluate("""() => ({
                status: document.getElementById('budgetOptStatus').hidden,
                btnDisabled: document.getElementById('budgetOptFindBtn').disabled,
                results: document.getElementById('budgetOptResults').hidden})""")
            assert state == {"status": True, "btnDisabled": False,
                             "results": True}, state

            _find(page, 100)
            _wait_results(page)
            assert "swapping 2 cards" in text(page, ".budget-opt-summary")
        finally:
            browser.close()


def test_BOB9_timeout_shows_error_and_retry_recovers(base_url):
    """BOB9: A printings request that never answers times out; the status
    reads 'Could not load printings for <card>.' with a Retry button, the
    Find button is usable again, and Retry completes the search."""
    hang = {"on": True}
    held = []

    def maybe_hang(route):
        if hang["on"]:
            held.append(route)
        else:
            _scryfall_search(route)

    with sync_playwright() as pw:
        browser, page = _page(
            pw, base_url,
            routes=[("**/api.scryfall.com/cards/search*", maybe_hang)])
        try:
            page.evaluate("() => { window._SCRYFALL_TIMEOUT_MS = 300; }")
            _open(page)
            _find(page, 100)
            page.wait_for_selector("#budgetOptStatus .budget-opt-retry-btn",
                                   timeout=5_000)
            assert text(page, "#budgetOptStatus").startswith(
                "Could not load printings for ")
            assert not page.evaluate(
                "() => document.getElementById('budgetOptFindBtn').disabled")
            hang["on"] = False
            page.click("#budgetOptStatus .budget-opt-retry-btn")
            _wait_results(page)
            assert "swapping 2 cards" in text(page, ".budget-opt-summary")
        finally:
            browser.close()
