"""
Shared harness for Spellscape Playwright feature tests (not a test file).

Serves the repo over a local HTTP server, opens the app at /?p=9 at
390x844 with service workers blocked (see
lesson.playwright-service-worker-blocks-execution-context~8edb49fe),
and injects fake cards into _liveCardMap so no Scryfall call is made.

Usage in a test module:

    from browser_harness import start_server, make_page, load_deck

    @pytest.fixture(scope="module")
    def base_url():
        server, port = start_server()
        yield f"http://127.0.0.1:{port}"
        server.shutdown()

Run with:
  /mnt/ext/reflection/.venv/bin/python -I -m pytest tests/ -v
"""
import http.server
import os
import pathlib
import threading

REPO_ROOT = str(pathlib.Path(__file__).parent.parent)


def start_server():
    orig = os.getcwd()
    os.chdir(REPO_ROOT)
    server = http.server.HTTPServer(
        ("127.0.0.1", 0), http.server.SimpleHTTPRequestHandler
    )
    os.chdir(orig)
    server.RequestHandlerClass.log_message = lambda *a: None
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server, server.server_address[1]


def make_page(pw, base_url, ready_hook, routes=None):
    """Open the app and wait until window.<ready_hook> exists.

    `routes` is a list of (glob, handler) registered in order. Playwright
    evaluates routes last-registered-first, so list general patterns before
    specific ones (lesson.playwright-route-lifo-order~ae4a2711).
    """
    browser = pw.chromium.launch()
    ctx = browser.new_context(viewport={"width": 390, "height": 844},
                              service_workers="block")
    page = ctx.new_page()
    # The app loads SAMPLE_DECK from Scryfall on startup. Cut it off so it
    # cannot finish later and overwrite a deck injected by load_deck().
    # Registered first, so any route a test adds below takes precedence.
    page.route("**/api.scryfall.com/**", lambda route: route.abort())
    for glob, handler in routes or []:
        page.route(glob, handler)
    page.goto(base_url + "/?p=9", wait_until="domcontentloaded")
    page.wait_for_function(
        f"() => typeof window.{ready_hook} === 'function'", timeout=10_000)
    page.wait_for_load_state("networkidle")
    return browser, page


def load_deck(page, cards):
    """Render `cards` as the main deck without any network call.

    Each card is a dict with at least name and qty. Optional keys:
    type_line, cmc, id, usd (price string), image (image URL).
    """
    page.evaluate("""(cards) => {
        const entries = [];
        for (const c of cards) {
            const card = {
                name: c.name,
                id: c.id || ('id-' + c.name.toLowerCase().replace(/\\W+/g, '-')),
                type_line: c.type_line || 'Instant',
                cmc: c.cmc ?? 1,
            };
            if (c.usd !== undefined && c.usd !== null)
                card.prices = { usd: c.usd };
            if (c.image) card.image_uris = { normal: c.image, large: c.image };
            _liveCardMap.set(c.name.toLowerCase(), card);
            entries.push({ name: c.name, qty: c.qty });
        }
        renderMainDeck(entries, _liveCardMap);
    }""", cards)


def text(page, selector):
    return page.evaluate(
        "(s) => document.querySelector(s).textContent", selector)


PIXEL = ("data:image/gif;base64,"
         "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7")


def open_preview(page, card):
    """Open the card preview overlay for `card` (dict with name, id) and
    wait until its details panel is shown."""
    page.evaluate(
        "([c, img]) => showPreview(img, c.name, c)", [card, PIXEL])
    page.wait_for_function(
        "() => !document.getElementById('previewDetails').hidden",
        timeout=5_000)


def close_preview(page):
    page.evaluate("() => hidePreview()")
