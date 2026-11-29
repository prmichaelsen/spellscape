"""
Unit tests for the Spellscape query parser (expandQueryForScryfall).

The parser lives in app.js; we test it via Playwright's page.evaluate()
against a local HTTP server so we exercise the exact deployed code.

Run with:
  /mnt/ext/reflection/.venv/bin/python -I -m pytest tests/test_query_parser.py -v

Covered cases (per originator spec):
  - 'counter spell' c:u standard → expansion includes o:"counter target"
  - 'lightning bolt' → includes name:lightning name:bolt (name-match path)
  - 't:creature c:r mv<=2' → passes through unchanged (all Scryfall syntax)
  - '-o:counter' → preserved as-is (negated key:value)
  - synonym map: removal, board wipe, ramp, draw, burn, tutor, lifegain, mill,
    flicker/blink, wrath
  - bare quoted phrase: "counter target" → (name:"counter target" OR o:"counter target")
  - multi-word synonym: "counter spell" → o:"counter target"
"""

import http.server
import os
import threading

import pytest
from playwright.sync_api import sync_playwright

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


# ---------------------------------------------------------------------------
# Local HTTP server fixture
# ---------------------------------------------------------------------------

def _start_server():
    orig_dir = os.getcwd()
    os.chdir(REPO_ROOT)

    class Handler(http.server.SimpleHTTPRequestHandler):
        def log_message(self, *args):
            pass  # silence request log

    server = http.server.HTTPServer(('127.0.0.1', 0), Handler)
    port = server.server_address[1]
    t = threading.Thread(target=server.serve_forever, daemon=True)
    t.start()
    os.chdir(orig_dir)
    return server, port


@pytest.fixture(scope='module')
def base_url():
    server, port = _start_server()
    yield f'http://127.0.0.1:{port}'
    server.shutdown()


@pytest.fixture(scope='module')
def page(base_url):
    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        ctx  = browser.new_context()
        pg   = ctx.new_page()
        # Load at p=5 so all features (including AI search) are enabled
        pg.goto(f'{base_url}/?p=5', wait_until='networkidle')
        yield pg
        browser.close()


# ---------------------------------------------------------------------------
# Helper: call expandQueryForScryfall from the page context
# ---------------------------------------------------------------------------

def expand(page, raw_input):
    """Return the scryfallQuery string for a given raw input."""
    return page.evaluate(
        '(raw) => expandQueryForScryfall(raw).scryfallQuery',
        raw_input,
    )


def has_expansion(page, raw_input):
    """Return True if any bare words were expanded."""
    return page.evaluate(
        '(raw) => expandQueryForScryfall(raw).hasExpansion',
        raw_input,
    )


# ---------------------------------------------------------------------------
# Pass-through tests: Scryfall syntax must not be rewritten
# ---------------------------------------------------------------------------

def test_passthrough_explicit_syntax(page):
    q = expand(page, 't:creature c:r mv<=2')
    assert q == 't:creature c:r mv<=2', (
        f'Scryfall syntax should pass through unchanged, got: {q}'
    )
    assert not has_expansion(page, 't:creature c:r mv<=2')


def test_passthrough_negated(page):
    q = expand(page, '-o:counter')
    assert q == '-o:counter', f'Negated key:value should pass through, got: {q}'
    assert not has_expansion(page, '-o:counter')


def test_passthrough_quoted_key_value(page):
    q = expand(page, 'o:"counter target"')
    assert q == 'o:"counter target"', f'Quoted key:value should pass through, got: {q}'


def test_passthrough_comparison(page):
    q = expand(page, 'mv>=5 c:b')
    assert q == 'mv>=5 c:b', f'Comparison + color should pass through, got: {q}'


# ---------------------------------------------------------------------------
# Bare word expansion tests
# ---------------------------------------------------------------------------

def test_bare_word_lightning_bolt(page):
    q = expand(page, 'lightning bolt')
    # Both name and oracle expansions must be present
    assert 'name:lightning' in q, f'name:lightning missing from: {q}'
    assert 'name:bolt'      in q, f'name:bolt missing from: {q}'
    assert 'o:lightning'    in q, f'o:lightning missing from: {q}'
    assert 'o:bolt'         in q, f'o:bolt missing from: {q}'
    assert has_expansion(page, 'lightning bolt')


def test_bare_word_single(page):
    q = expand(page, 'dragon')
    assert 'name:dragon' in q, f'name:dragon missing from: {q}'
    assert 'o:dragon'    in q, f'o:dragon missing from: {q}'


# ---------------------------------------------------------------------------
# Synonym map tests
# ---------------------------------------------------------------------------

def test_synonym_counter_spell(page):
    q = expand(page, 'counter spell')
    assert 'o:"counter target"' in q, (
        f'"counter spell" should expand to o:"counter target", got: {q}'
    )


def test_synonym_counter_bare(page):
    q = expand(page, 'counter')
    assert 'o:"counter target"' in q, f'got: {q}'


def test_synonym_counterspell_one_word(page):
    q = expand(page, 'counterspell')
    assert 'o:"counter target"' in q, f'got: {q}'


def test_synonym_removal(page):
    q = expand(page, 'removal')
    assert 'o:destroy' in q or 'o:exile' in q, f'got: {q}'


def test_synonym_board_wipe(page):
    q = expand(page, 'board wipe')
    assert 'o:"destroy all"' in q or 'o:"exile all"' in q, f'got: {q}'


def test_synonym_wrath(page):
    q = expand(page, 'wrath')
    assert 'o:"destroy all"' in q or 'o:"exile all"' in q, f'got: {q}'


def test_synonym_ramp(page):
    q = expand(page, 'ramp')
    assert 'o:"add {"' in q or 'o:"search your library for a basic land"' in q, f'got: {q}'


def test_synonym_draw(page):
    q = expand(page, 'draw')
    assert 'o:"draw a card"' in q, f'got: {q}'


def test_synonym_card_draw_multi(page):
    q = expand(page, 'card draw')
    assert 'o:"draw a card"' in q, f'got: {q}'


def test_synonym_burn(page):
    q = expand(page, 'burn')
    assert 'o:"damage to any target"' in q, f'got: {q}'


def test_synonym_tutor(page):
    q = expand(page, 'tutor')
    assert 'o:"search your library"' in q, f'got: {q}'


def test_synonym_lifegain(page):
    q = expand(page, 'lifegain')
    assert 'o:"gain life"' in q, f'got: {q}'


def test_synonym_mill(page):
    q = expand(page, 'mill')
    assert 'o:mill' in q, f'got: {q}'


def test_synonym_flicker(page):
    q = expand(page, 'flicker')
    assert 'o:exile' in q and 'o:return' in q, f'got: {q}'


def test_synonym_blink(page):
    q = expand(page, 'blink')
    assert 'o:exile' in q and 'o:return' in q, f'got: {q}'


# ---------------------------------------------------------------------------
# Mixed input (bare words + existing Scryfall syntax)
# ---------------------------------------------------------------------------

def test_counter_spell_with_color_and_format(page):
    # Simulates: user types "counter spell", UI adds c:u and f:standard
    # buildBrowserQuery combines them; we test just the bare-word expansion
    q = expand(page, 'counter spell')
    assert 'o:"counter target"' in q
    # The filter parts (c:u, f:standard) are added by buildBrowserQuery,
    # not by expandQueryForScryfall — just verify the expansion is correct here


def test_mixed_bare_and_scryfall(page):
    q = expand(page, 'lightning t:creature')
    # 'lightning' is bare → expanded; 't:creature' passes through
    assert 'name:lightning' in q or 'o:lightning' in q, f'got: {q}'
    assert 't:creature' in q, f'got: {q}'


# ---------------------------------------------------------------------------
# Bare quoted phrase test
# ---------------------------------------------------------------------------

def test_bare_quoted_phrase(page):
    q = expand(page, '"flying menace"')
    assert 'name:"flying menace"' in q, f'got: {q}'
    assert 'o:"flying menace"'    in q, f'got: {q}'
