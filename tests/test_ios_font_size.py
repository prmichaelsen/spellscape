"""
Regression guard: every visible form control on Spellscape must have a
computed font-size >= 16px.  Below 16px, iOS Safari zooms the page on
focus and does not zoom back out.

Run with:
  /mnt/ext/reflection/.venv/bin/python -I -m pytest tests/test_ios_font_size.py -v

The test spins up a local HTTP server so it exercises the files on disk
(before any push), not the live GitHub Pages URL.
"""

import http.server
import os
import threading

import pytest
from playwright.sync_api import sync_playwright

# ---------------------------------------------------------------------------
# Local HTTP server fixture
# ---------------------------------------------------------------------------

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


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
# Helper
# ---------------------------------------------------------------------------

_JS_CHECK = """
() => {
    const els = Array.from(document.querySelectorAll('input, textarea, select'));
    const bad = [];
    for (const el of els) {
        // offsetParent === null means display:none on el or an ancestor
        if (el.offsetParent === null) continue;
        const fs = parseFloat(getComputedStyle(el).fontSize);
        if (fs < 16) {
            bad.push({
                tag:      el.tagName.toLowerCase(),
                id:       el.id   || '(no id)',
                name:     el.name || '(no name)',
                type:     el.type || '',
                fontSize: fs,
            });
        }
    }
    return bad;
}
"""


def check_no_small_inputs(page, label):
    """Fail if any visible form control has font-size < 16px."""
    offenders = page.evaluate(_JS_CHECK)
    assert offenders == [], (
        f"[{label}] font-size < 16px on visible form controls "
        f"(iOS Safari will autozoom): {offenders}"
    )


def _new_page(pw, base_url, phase=None):
    """Launch Chromium at 390 × 844 (iPhone 14 viewport) and open the app."""
    browser = pw.chromium.launch()
    # Block service workers: sw.js calls window.location.reload() on
    # controllerchange, which destroys the execution context mid-evaluate.
    ctx = browser.new_context(
        viewport={"width": 390, "height": 844},
        service_workers="block",
    )
    page = ctx.new_page()
    url = base_url + "/"
    if phase is not None:
        url += f"?p={phase}"
    page.goto(url, wait_until="domcontentloaded")
    return browser, page


# ---------------------------------------------------------------------------
# Tests — one per phase / UI state
# ---------------------------------------------------------------------------

PHASES = [None, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]


@pytest.mark.parametrize("phase", PHASES, ids=[f"p{p if p else 0}" for p in PHASES])
def test_phase_default_state(base_url, phase):
    """Default render (modals closed) for every phase."""
    with sync_playwright() as pw:
        browser, page = _new_page(pw, base_url, phase)
        label = f"phase={phase or 0} default"
        check_no_small_inputs(page, label)
        browser.close()


def test_p5_search_modal_open(base_url):
    """P5 search modal: open it and verify #searchInput is >= 16px."""
    with sync_playwright() as pw:
        browser, page = _new_page(pw, base_url, phase=5)
        # At <=480px searchBtn is hidden in the More menu.
        # Use JS click to open the modal directly (purpose is font size, not UX flow).
        page.evaluate("document.getElementById('searchBtn')?.click()")
        page.wait_for_selector("#searchInput", state="visible", timeout=3000)
        check_no_small_inputs(page, "P5 search modal open")
        browser.close()


def test_p6_account_modal_open(base_url):
    """P6+P8: open the account modal via the account button and verify inputs.

    Device pairing was removed (2026-11-29); account passkey modal is now
    the primary P8 modal. Test it at P8 to cover sign-in form inputs.
    """
    with sync_playwright() as pw:
        browser, page = _new_page(pw, base_url, phase=8)
        page.click("#accountBtn")
        page.wait_for_selector("#accountModal", state="visible", timeout=3000)
        check_no_small_inputs(page, "P8 account modal open")
        browser.close()


def test_p7_browser_panel(base_url):
    """P7 browser panel: verify all search/filter inputs are >= 16px.

    The browser panel is visible by default at P7 and contains
    #browserQuery, #formatSelect, advanced filter inputs, and selects.
    """
    with sync_playwright() as pw:
        browser, page = _new_page(pw, base_url, phase=7)
        # Browser panel is revealed by initP7(); wait for it
        page.wait_for_selector("#browserPanel", state="visible", timeout=4000)
        check_no_small_inputs(page, "P7 browser panel default")
        browser.close()


def test_p7_advanced_filters_open(base_url):
    """P7 advanced filters: open the filter panel and verify all inputs >= 16px.

    Uses JS to reveal the panel (avoids click-interception by fixed-position modals).
    """
    with sync_playwright() as pw:
        browser, page = _new_page(pw, base_url, phase=7)
        page.wait_for_selector("#browserPanel", state="visible", timeout=4000)
        # Reveal advanced filter panel via JS (avoids pointer interception from other panels)
        page.evaluate("""() => {
            document.getElementById('browserAdvanced').removeAttribute('hidden');
        }""")
        page.wait_for_selector("#browserAdvanced", state="visible", timeout=2000)
        check_no_small_inputs(page, "P7 advanced filters open")
        browser.close()


def test_p7_stats_modal_open(base_url):
    """P7 stats modal: open it and verify no controls under 16px.

    Uses JS to open the modal (avoids click-interception by fixed-position modals).
    """
    with sync_playwright() as pw:
        browser, page = _new_page(pw, base_url, phase=7)
        page.wait_for_selector("#statsBtn", state="visible", timeout=4000)
        # Open via JS, same as clicking statsBtn but avoids pointer interception
        page.evaluate("""() => {
            if (typeof renderFullStats === 'function') renderFullStats();
            document.getElementById('statsModal').removeAttribute('hidden');
        }""")
        page.wait_for_selector("#statsModal", state="visible", timeout=2000)
        check_no_small_inputs(page, "P7 stats modal open")
        browser.close()


def test_p8_account_modal_signin_view(base_url):
    """P8 account modal (sign-in view): all inputs must be >= 16px."""
    with sync_playwright() as pw:
        browser, page = _new_page(pw, base_url, phase=8)
        page.evaluate("""() => {
            document.getElementById('accountModal').removeAttribute('hidden');
            document.getElementById('accountViewSignIn').removeAttribute('hidden');
            document.getElementById('accountViewRegister').setAttribute('hidden', '');
            document.getElementById('accountViewSignedIn').setAttribute('hidden', '');
        }""")
        page.wait_for_selector("#accountModal", state="visible", timeout=3000)
        check_no_small_inputs(page, "P8 account modal sign-in view")
        browser.close()


def test_p8_account_modal_register_view(base_url):
    """P8 account modal (register view): all inputs must be >= 16px."""
    with sync_playwright() as pw:
        browser, page = _new_page(pw, base_url, phase=8)
        page.evaluate("""() => {
            document.getElementById('accountModal').removeAttribute('hidden');
            document.getElementById('accountViewRegister').removeAttribute('hidden');
            document.getElementById('accountViewSignIn').setAttribute('hidden', '');
            document.getElementById('accountViewSignedIn').setAttribute('hidden', '');
        }""")
        page.wait_for_selector("#accountModal", state="visible", timeout=3000)
        check_no_small_inputs(page, "P8 account modal register view")
        browser.close()


def test_new_deck_modal_open(base_url):
    """New deck modal: name input and format select must be >= 16px."""
    with sync_playwright() as pw:
        browser, page = _new_page(pw, base_url)
        # At <=480px newDeckBtn is hidden in the More menu.
        # Use JS click to open the modal directly (purpose is font size, not UX flow).
        page.evaluate("document.getElementById('newDeckBtn')?.click()")
        page.wait_for_selector("#newDeckModal", state="visible", timeout=3000)
        check_no_small_inputs(page, "New deck modal open")
        browser.close()


def test_my_decks_modal_open(base_url):
    """My decks modal: no visible form controls under 16px when open."""
    with sync_playwright() as pw:
        browser, page = _new_page(pw, base_url)
        page.evaluate("document.getElementById('myDecksBtn')?.click()")
        page.wait_for_selector("#myDecksModal", state="visible", timeout=3000)
        check_no_small_inputs(page, "My decks modal open")
        browser.close()


def test_share_deck_modal_open(base_url):
    """Share deck modal: slug input and link input must be >= 16px."""
    with sync_playwright() as pw:
        browser, page = _new_page(pw, base_url, phase=8)
        # Open share modal via JS (simulates having a deck to share)
        page.evaluate("""() => {
            const modal = document.getElementById('shareDeckModal');
            if (modal) {
                modal.removeAttribute('hidden');
                // Also show the link row to cover the link input
                const lr = document.getElementById('shareDeckLinkRow');
                if (lr) lr.removeAttribute('hidden');
            }
        }""")
        page.wait_for_selector("#shareDeckModal", state="visible", timeout=3000)
        check_no_small_inputs(page, "Share deck modal open")
        browser.close()


def test_p9_sideboard_guide_modal_open(base_url):
    """P9.1 sideboard guide modal: textarea and format select must be >= 16px."""
    with sync_playwright() as pw:
        browser, page = _new_page(pw, base_url, phase=9)
        page.evaluate("""() => {
            const modal = document.getElementById('sbGuideModal');
            if (modal) modal.removeAttribute('hidden');
        }""")
        page.wait_for_selector("#sbGuideModal", state="visible", timeout=3000)
        check_no_small_inputs(page, "P9 sideboard guide modal open")
        browser.close()


def test_p9_upgrade_modal_open(base_url):
    """P9.1 upgrade path modal: all inputs and selects must be >= 16px."""
    with sync_playwright() as pw:
        browser, page = _new_page(pw, base_url, phase=9)
        page.evaluate("""() => {
            const modal = document.getElementById('upgradeModal');
            if (modal) modal.removeAttribute('hidden');
        }""")
        page.wait_for_selector("#upgradeModal", state="visible", timeout=3000)
        check_no_small_inputs(page, "P9 upgrade path modal open")
        browser.close()


def test_p9_budget_optimizer_modal_open(base_url):
    """Budget optimizer modal: budget input must be >= 16px (iOS Safari autozoom guard)."""
    with sync_playwright() as pw:
        browser, page = _new_page(pw, base_url, phase=9)
        page.evaluate("""() => {
            const modal = document.getElementById('budgetOptimizerModal');
            if (modal) modal.removeAttribute('hidden');
        }""")
        page.wait_for_selector("#budgetOptimizerModal", state="visible", timeout=3000)
        check_no_small_inputs(page, "P9 budget optimizer modal open")
        browser.close()
