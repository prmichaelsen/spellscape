"""
DOB1–DOB6: Playwright browser tests for the Draw Odds modal.

The static tests in test_draw_odds.py only check that the code exists.
These run the real modal against a fixed 60-card deck (24 lands) with the
card map injected, so no Scryfall call is made, and compare the rendered
numbers to an independent hypergeometric calculation in Python.

Run with:
  /mnt/ext/reflection/.venv/bin/python -I -m pytest \
      tests/test_draw_odds_browser.py -v
"""
import math
import re

import pytest
from playwright.sync_api import sync_playwright

from browser_harness import start_server, make_page, load_deck, text as _text

DECK_SIZE = 60
LANDS     = 24

_ENTRIES = [
    {"name": "Lightning Bolt", "qty": 4},
    {"name": "Shock",          "qty": 4},
    {"name": "Lava Spike",     "qty": 4},
    {"name": "Shard Volley",   "qty": 4},
    {"name": "Goblin Guide",   "qty": 4},
    {"name": "Monastery Swiftspear", "qty": 4},
    {"name": "Eidolon of the Great Revel", "qty": 4},
    {"name": "Rift Bolt",      "qty": 4},
    {"name": "Skewer the Critics", "qty": 4},
    {"name": "Mountain",       "qty": LANDS},
]
assert sum(e["qty"] for e in _ENTRIES) == DECK_SIZE


def _pmf(k, n=7, N=DECK_SIZE, K=LANDS):
    if k < 0 or k > min(K, n) or (n - k) > (N - K):
        return 0.0
    return math.comb(K, k) * math.comb(N - K, n - k) / math.comb(N, n)


@pytest.fixture(scope="module")
def base_url():
    server, port = start_server()
    yield f"http://127.0.0.1:{port}"
    server.shutdown()


def _make_page(pw, base_url, with_deck=True):
    browser, page = make_page(pw, base_url, "_openDrawOdds")
    if with_deck:
        load_deck(page, [
            {"name": e["name"], "qty": e["qty"],
             "type_line": ("Basic Land — Mountain" if e["name"] == "Mountain"
                           else "Instant"),
             "cmc": 0 if e["name"] == "Mountain" else 1}
            for e in _ENTRIES])
    return browser, page


def _open(page):
    page.evaluate("() => window._openDrawOdds()")
    page.wait_for_function(
        "() => !document.getElementById('drawOddsModal').hidden",
        timeout=5_000)


def test_DOB1_summary_counts_lands(base_url):
    """DOB1: Summary line reports 24 lands in 60 cards (40%)."""
    with sync_playwright() as pw:
        browser, page = _make_page(pw, base_url)
        try:
            _open(page)
            assert _text(page, "#drawOddsSummary") == \
                "24 lands in 60 cards (40%)"
        finally:
            browser.close()


def test_DOB2_distribution_matches_hypergeometric(base_url):
    """DOB2: Each rendered distribution row matches an independent PMF."""
    with sync_playwright() as pw:
        browser, page = _make_page(pw, base_url)
        try:
            _open(page)
            rows = page.evaluate("""() => [...document.querySelectorAll(
                '#drawOddsTable .draw-odds-row')].map(r => [
                  r.querySelector('.draw-odds-label').textContent,
                  r.querySelector('.draw-odds-pct').textContent])""")
            assert len(rows) >= 6, rows
            for label, pct in rows:
                k = int(re.match(r"(\d+) land", label).group(1))
                want = round(_pmf(k) * 100, 1)
                got = float(pct.rstrip("%"))
                assert abs(got - want) <= 0.1, (label, pct, want)
        finally:
            browser.close()


def test_DOB3_keepable_range(base_url):
    """DOB3: Keepable (2-5 lands) percentage matches the PMF sum."""
    with sync_playwright() as pw:
        browser, page = _make_page(pw, base_url)
        try:
            _open(page)
            txt = _text(page, "#drawOddsKeepable")
            got = float(re.search(r"([\d.]+)%", txt).group(1))
            want = sum(_pmf(k) for k in range(2, 6)) * 100
            assert abs(got - want) <= 0.1, (txt, want)
        finally:
            browser.close()


def test_DOB4_expected_lands_by_turn(base_url):
    """DOB4: Five turn rows; turn t sees 7+t cards (on the draw), so turn 1
    expects 8 * 24/60 = 3.2 lands and turn 5 expects 12 * 24/60 = 4.8."""
    with sync_playwright() as pw:
        browser, page = _make_page(pw, base_url)
        try:
            _open(page)
            rows = page.evaluate("""() => [...document.querySelectorAll(
                '#drawOddsTurns .draw-odds-turn-row')].map(r =>
                  r.textContent)""")
            assert len(rows) == 5, rows
            assert "3.2 expected" in rows[0], rows[0]
            assert "Turn 5" in rows[4] and "4.8 expected" in rows[4], rows[4]
        finally:
            browser.close()


def test_DOB5_close_paths(base_url):
    """DOB5: Close button, Escape and backdrop click each hide the modal."""
    with sync_playwright() as pw:
        browser, page = _make_page(pw, base_url)
        try:
            hidden = "() => document.getElementById('drawOddsModal').hidden"

            _open(page)
            page.evaluate("() => document.getElementById('drawOddsClose').click()")
            assert page.evaluate(hidden), "close button did not hide modal"

            _open(page)
            page.keyboard.press("Escape")
            assert page.evaluate(hidden), "Escape did not hide modal"

            _open(page)
            page.evaluate("() => document.getElementById('drawOddsModal').click()")
            assert page.evaluate(hidden), "backdrop click did not hide modal"
        finally:
            browser.close()


def test_DOB6_empty_deck_shows_empty_state(base_url):
    """DOB6: With no deck loaded the modal shows the empty state."""
    with sync_playwright() as pw:
        browser, page = _make_page(pw, base_url, with_deck=False)
        try:
            page.evaluate("() => { _lastMainEntries = null; }")
            _open(page)
            state = page.evaluate("""() => ({
                empty:   !document.getElementById('drawOddsEmpty').hidden,
                content: !document.getElementById('drawOddsContent').hidden})""")
            assert state == {"empty": True, "content": False}, state
        finally:
            browser.close()
