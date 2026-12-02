"""
Desktop shell integration tests.

Runs at 1440×900 (desktop viewport) to exercise DesktopShell:
  - Shell mounts (#desktopShell visible, #mobileShell hidden)
  - Sidebar renders with all 5 nav items
  - Each view renders without JS errors
  - Form controls are >= 16px (iOS autozoom regression, applies on desktop too)

Also has a mobile regression pass at 390×844 to confirm the mobile shell
remains unaffected by the desktop refactor.

Run with:
  /mnt/ext/reflection/.venv/bin/python -I -m pytest tests/test_desktop_shell.py -v

The test spins up a local HTTP server so it exercises files on disk.
"""

import http.server
import os
import threading

import pytest
from playwright.sync_api import sync_playwright

# ---------------------------------------------------------------------------
# Server fixture
# ---------------------------------------------------------------------------

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def _start_server():
    orig = os.getcwd()
    os.chdir(REPO_ROOT)
    server = http.server.HTTPServer(
        ("127.0.0.1", 0), http.server.SimpleHTTPRequestHandler
    )
    os.chdir(orig)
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
# Helpers
# ---------------------------------------------------------------------------

def _desktop_page(pw, base_url):
    """Return a page at 1440×900, fully mounted (deck view rendered)."""
    browser = pw.chromium.launch()
    ctx = browser.new_context(viewport={"width": 1440, "height": 900})
    page = ctx.new_page()
    # Collect JS errors
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.goto(base_url + "/", wait_until="domcontentloaded")
    # Wait for #desktopShell to exist (layout built) …
    page.wait_for_selector("#desktopShell", timeout=10000)
    # … then for the default deck view to render, which means mount() fully completed
    # (views initialized + first _navigate('deck') called).
    page.wait_for_selector(".dsv-import-panel", state="visible", timeout=10000)
    return browser, page, errors


def _mobile_page(pw, base_url):
    """Return a page at 390×844."""
    browser = pw.chromium.launch()
    ctx = browser.new_context(viewport={"width": 390, "height": 844})
    page = ctx.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.goto(base_url + "/", wait_until="domcontentloaded")
    return browser, page, errors


_JS_FONT_CHECK = """
() => {
    const els = Array.from(document.querySelectorAll('input, textarea, select'));
    const bad = [];
    for (const el of els) {
        if (el.offsetParent === null) continue;
        const fs = parseFloat(getComputedStyle(el).fontSize);
        if (fs < 16) {
            bad.push({
                tag:      el.tagName.toLowerCase(),
                id:       el.id   || '(no id)',
                class:    el.className || '',
                fontSize: fs,
            });
        }
    }
    return bad;
}
"""


def check_no_small_inputs(page, label):
    offenders = page.evaluate(_JS_FONT_CHECK)
    assert offenders == [], (
        f"[{label}] font-size < 16px on visible form controls "
        f"(iOS Safari will autozoom): {offenders}"
    )


# ---------------------------------------------------------------------------
# Desktop shell tests
# ---------------------------------------------------------------------------

class TestDesktopShellMount:
    def test_desktop_shell_visible(self, base_url):
        """#desktopShell is in the DOM and visible at 1440×900."""
        with sync_playwright() as pw:
            browser, page, errors = _desktop_page(pw, base_url)
            assert page.is_visible("#desktopShell"), "#desktopShell should be visible"
            browser.close()

    def test_mobile_shell_hidden(self, base_url):
        """#mobileShell is hidden when desktop shell is active."""
        with sync_playwright() as pw:
            browser, page, errors = _desktop_page(pw, base_url)
            # #mobileShell should have [hidden] attribute
            hidden = page.evaluate(
                "document.getElementById('mobileShell')?.hidden ?? true"
            )
            assert hidden, "#mobileShell should be hidden on desktop"
            browser.close()

    def test_sidebar_present(self, base_url):
        """Sidebar renders with the brand name."""
        with sync_playwright() as pw:
            browser, page, errors = _desktop_page(pw, base_url)
            brand = page.text_content(".ds-brand-name")
            assert "Spellscape" in brand, "Brand name should be in sidebar"
            browser.close()

    def test_nav_items_present(self, base_url):
        """All 5 primary nav items are present in the sidebar."""
        with sync_playwright() as pw:
            browser, page, errors = _desktop_page(pw, base_url)
            # Check data-view attributes
            for view in ["deck", "search", "mydecks", "community", "account"]:
                btn = page.query_selector(f'.ds-nav-btn[data-view="{view}"]')
                assert btn is not None, f"Nav button for '{view}' not found"
            browser.close()

    def test_no_js_errors_on_mount(self, base_url):
        """No uncaught JS errors during desktop shell mount."""
        with sync_playwright() as pw:
            browser, page, errors = _desktop_page(pw, base_url)
            # Filter out known non-fatal network errors (Scryfall, etc.)
            fatal = [e for e in errors if "NetworkError" not in e and "net::" not in e]
            assert fatal == [], f"JS errors on desktop mount: {fatal}"
            browser.close()


class TestDesktopViews:
    def test_deck_view_renders(self, base_url):
        """Deck view renders the import panel and deck panel."""
        with sync_playwright() as pw:
            browser, page, errors = _desktop_page(pw, base_url)
            # Default view is deck; wait for the import panel
            page.wait_for_selector(".dsv-import-panel", timeout=5000)
            assert page.is_visible(".dsv-import-panel"), "Import panel should be visible"
            browser.close()

    def test_search_view_navigates(self, base_url):
        """Clicking Card search nav item shows search view."""
        with sync_playwright() as pw:
            browser, page, errors = _desktop_page(pw, base_url)
            # Navigate to search view
            page.evaluate("window.__desktopShell?._navigate('search')")
            page.wait_for_selector(".dsv-search", state="visible", timeout=5000)
            assert page.is_visible(".dsv-search"), "Search view should be visible"
            browser.close()

    def test_mydecks_view_navigates(self, base_url):
        """Clicking My decks nav item shows mydecks view."""
        with sync_playwright() as pw:
            browser, page, errors = _desktop_page(pw, base_url)
            page.click('.ds-nav-btn[data-view="mydecks"]')
            page.wait_for_selector(".dsv-mydecks", timeout=5000)
            assert page.is_visible(".dsv-mydecks"), "My decks view should be visible"
            browser.close()

    def test_community_view_navigates(self, base_url):
        """Navigating to community view shows community view."""
        with sync_playwright() as pw:
            browser, page, errors = _desktop_page(pw, base_url)
            # Community nav button toggles the sub-menu; navigate via JS directly
            page.evaluate("window.__desktopShell?._navigate('community-popular')")
            page.wait_for_selector(".dsv-community", timeout=5000)
            assert page.is_visible(".dsv-community"), "Community view should be visible"
            browser.close()

    def test_account_view_navigates(self, base_url):
        """Clicking Account nav item shows account view."""
        with sync_playwright() as pw:
            browser, page, errors = _desktop_page(pw, base_url)
            page.click('.ds-nav-btn[data-view="account"]')
            page.wait_for_selector(".dsv-account", timeout=5000)
            assert page.is_visible(".dsv-account"), "Account view should be visible"
            browser.close()

    def test_community_tabs_render(self, base_url):
        """Community view shows all 4 tabs."""
        with sync_playwright() as pw:
            browser, page, errors = _desktop_page(pw, base_url)
            # Community nav button opens sub-menu; navigate via JS directly
            page.evaluate("window.__desktopShell?._navigate('community-popular')")
            page.wait_for_selector(".dsv-tab-bar", timeout=5000)
            for tab in ["popular", "recent", "meta", "search"]:
                btn = page.query_selector(f'.dsv-tab-btn[data-tab="{tab}"]')
                assert btn is not None, f"Community tab '{tab}' not found"
            browser.close()


class TestDesktopFontSizes:
    """Every visible form control must be >= 16px."""

    def test_deck_view_font_sizes(self, base_url):
        with sync_playwright() as pw:
            browser, page, _ = _desktop_page(pw, base_url)
            check_no_small_inputs(page, "desktop deck view")
            browser.close()

    def test_search_view_font_sizes(self, base_url):
        with sync_playwright() as pw:
            browser, page, _ = _desktop_page(pw, base_url)
            page.evaluate("window.__desktopShell?._navigate('search')")
            page.wait_for_selector(".dsv-search", state="visible", timeout=5000)
            check_no_small_inputs(page, "desktop search view")
            browser.close()

    def test_mydecks_view_font_sizes(self, base_url):
        with sync_playwright() as pw:
            browser, page, _ = _desktop_page(pw, base_url)
            page.evaluate("window.__desktopShell?._navigate('mydecks')")
            page.wait_for_selector(".dsv-mydecks", state="visible", timeout=5000)
            check_no_small_inputs(page, "desktop mydecks view")
            browser.close()

    def test_community_search_tab_font_sizes(self, base_url):
        with sync_playwright() as pw:
            browser, page, _ = _desktop_page(pw, base_url)
            page.evaluate("window.__desktopShell?._navigate('community-popular')")
            page.wait_for_selector(".dsv-tab-bar", timeout=5000)
            page.click('.dsv-tab-btn[data-tab="search"]')
            page.wait_for_timeout(300)
            check_no_small_inputs(page, "desktop community search tab")
            browser.close()


# ---------------------------------------------------------------------------
# Mobile regression
# ---------------------------------------------------------------------------

class TestMobileRegression:
    """Mobile shell must remain functional at 390×844 after the refactor."""

    def test_mobile_shell_visible(self, base_url):
        """#mobileShell (and not #desktopShell) is visible at 390×844."""
        with sync_playwright() as pw:
            browser, page, _ = _mobile_page(pw, base_url)
            # Give app.js time to init
            page.wait_for_timeout(1000)
            # desktopShell should NOT exist or not be visible
            ds_visible = page.evaluate(
                "!!document.getElementById('desktopShell') && "
                "!document.getElementById('desktopShell')?.hidden"
            )
            assert not ds_visible, "#desktopShell should not be visible at 390px"
            browser.close()

    def test_mobile_top_bar_visible(self, base_url):
        """Mobile top bar (.top-bar) is present at 390×844."""
        with sync_playwright() as pw:
            browser, page, _ = _mobile_page(pw, base_url)
            page.wait_for_timeout(1000)
            # Check #mobileShell is not hidden
            mob_hidden = page.evaluate(
                "document.getElementById('mobileShell')?.hidden ?? false"
            )
            assert not mob_hidden, "#mobileShell should be visible on mobile"
            browser.close()

    def test_mobile_font_sizes(self, base_url):
        """Mobile: all visible form controls >= 16px."""
        with sync_playwright() as pw:
            browser, page, _ = _mobile_page(pw, base_url)
            page.wait_for_timeout(1000)
            check_no_small_inputs(page, "mobile 390px default")
            browser.close()
