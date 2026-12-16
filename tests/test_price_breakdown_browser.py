"""
PBB1–PBB7: Playwright browser tests for the Price Breakdown modal.

test_price_breakdown.py only checks that the code exists. These render the
real modal from a fixed deck with injected prices (no Scryfall call) and
compare the displayed sort order, line totals and grand total to values
computed independently here.

Run with:
  /mnt/ext/reflection/.venv/bin/python -I -m pytest \
      tests/test_price_breakdown_browser.py -v
"""
import pytest
from playwright.sync_api import sync_playwright

from browser_harness import start_server, make_page, load_deck, text, PIXEL

# name, qty, usd each (None = unpriced)
_DECK = [
    {"name": "Cheap Bolt",   "qty": 4, "usd": "0.25"},   # 1.00
    {"name": "Mox Test",     "qty": 1, "usd": "120.50"}, # 120.50
    {"name": "Mid Creature", "qty": 3, "usd": "4.10",    # 12.30
     "image": PIXEL},
    {"name": "Mystery Card", "qty": 2, "usd": None},     # unpriced
    {"name": "Rare Land",    "qty": 2, "usd": "15.00"},  # 30.00
]
_PRICED = [c for c in _DECK if c["usd"] is not None]
_EXPECTED_ORDER = [c["name"] for c in sorted(
    _PRICED, key=lambda c: float(c["usd"]) * c["qty"], reverse=True)]
_EXPECTED_TOTAL = sum(float(c["usd"]) * c["qty"] for c in _PRICED)


@pytest.fixture(scope="module")
def base_url():
    server, port = start_server()
    yield f"http://127.0.0.1:{port}"
    server.shutdown()


def _page(pw, base_url, deck=_DECK):
    browser, page = make_page(pw, base_url, "_openPriceBreakdown")
    if deck is not None:
        load_deck(page, deck)
    return browser, page


def _open(page):
    page.evaluate("() => window._openPriceBreakdown()")
    page.wait_for_function(
        "() => !document.getElementById('priceBreakdownModal').hidden",
        timeout=5_000)


def _rows(page):
    return page.evaluate("""() => [...document.querySelectorAll(
        '#priceBdList .price-bd-row')].map(r => ({
          name:  r.querySelector('.price-bd-name').textContent,
          qty:   r.querySelector('.price-bd-qty').textContent,
          total: r.querySelector('.price-bd-line-total').textContent,
          cls:   r.className}))""")


def test_PBB1_summary_total_and_unpriced_count(base_url):
    """PBB1: Summary shows the sum of priced lines and 1 unpriced card."""
    with sync_playwright() as pw:
        browser, page = _page(pw, base_url)
        try:
            _open(page)
            assert text(page, "#priceBdSummary") == \
                f"${_EXPECTED_TOTAL:.2f} total · 1 card unpriced"
        finally:
            browser.close()


def test_PBB2_rows_sorted_by_line_total_unpriced_last(base_url):
    """PBB2: Rows are ordered by qty x price descending; unpriced is last."""
    with sync_playwright() as pw:
        browser, page = _page(pw, base_url)
        try:
            _open(page)
            names = [r["name"] for r in _rows(page)]
            assert names == _EXPECTED_ORDER + ["Mystery Card"], names
        finally:
            browser.close()


def test_PBB3_line_totals_and_quantities(base_url):
    """PBB3: Each line shows qty and qty x price; unpriced shows a dash."""
    with sync_playwright() as pw:
        browser, page = _page(pw, base_url)
        try:
            _open(page)
            by_name = {r["name"]: r for r in _rows(page)}
            for c in _PRICED:
                r = by_name[c["name"]]
                assert r["qty"] == f"{c['qty']}×", r
                assert r["total"] == f"${float(c['usd']) * c['qty']:.2f}", r
            assert by_name["Mystery Card"]["total"] == "—"
            assert "price-bd-row--unpriced" in by_name["Mystery Card"]["cls"]
        finally:
            browser.close()


def test_PBB4_grand_total_row_and_top_three_marking(base_url):
    """PBB4: Footer total equals the summary total; the three most
    expensive priced rows carry the top marker and no others do."""
    with sync_playwright() as pw:
        browser, page = _page(pw, base_url)
        try:
            _open(page)
            footer = page.evaluate("""() => document.querySelector(
                '#priceBdList .price-bd-total-row').textContent""")
            assert footer == f"Total${_EXPECTED_TOTAL:.2f}", footer
            rows = _rows(page)
            top = [r["name"] for r in rows if "price-bd-row--top" in r["cls"]]
            assert top == _EXPECTED_ORDER[:3], top
        finally:
            browser.close()


def test_PBB5_tapping_a_priced_row_closes_modal_and_previews_card(base_url):
    """PBB5: Clicking a priced row hides the modal and opens the preview
    overlay with that card's image."""
    with sync_playwright() as pw:
        browser, page = _page(pw, base_url)
        try:
            _open(page)
            page.evaluate("""() => [...document.querySelectorAll(
                '#priceBdList .price-bd-row')].find(r =>
                  r.querySelector('.price-bd-name').textContent ===
                  'Mid Creature').click()""")
            state = page.evaluate("""() => ({
                modalHidden:   document.getElementById('priceBreakdownModal').hidden,
                previewHidden: document.getElementById('previewOverlay').hidden,
                alt:           document.getElementById('previewImg').alt})""")
            assert state == {"modalHidden": True, "previewHidden": False,
                             "alt": "Mid Creature"}, state
        finally:
            browser.close()


def test_PBB6_close_paths(base_url):
    """PBB6: Close button, Escape and backdrop click each hide the modal."""
    with sync_playwright() as pw:
        browser, page = _page(pw, base_url)
        try:
            hidden = "() => document.getElementById('priceBreakdownModal').hidden"

            _open(page)
            page.evaluate("() => document.getElementById('priceBdClose').click()")
            assert page.evaluate(hidden), "close button did not hide modal"

            _open(page)
            page.keyboard.press("Escape")
            assert page.evaluate(hidden), "Escape did not hide modal"

            _open(page)
            page.evaluate(
                "() => document.getElementById('priceBreakdownModal').click()")
            assert page.evaluate(hidden), "backdrop click did not hide modal"
        finally:
            browser.close()


def test_PBB7_empty_deck_shows_empty_state(base_url):
    """PBB7: With no deck loaded the modal shows the empty state."""
    with sync_playwright() as pw:
        browser, page = _page(pw, base_url, deck=None)
        try:
            page.evaluate("() => { _lastMainEntries = null; }")
            _open(page)
            state = page.evaluate("""() => ({
                empty:   !document.getElementById('priceBdEmpty').hidden,
                content: !document.getElementById('priceBdContent').hidden})""")
            assert state == {"empty": True, "content": False}, state
        finally:
            browser.close()
