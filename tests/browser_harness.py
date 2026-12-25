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
import json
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


DECK = "11111111-1111-4111-8111-111111111111"
COMMIT = "22222222-2222-4222-8222-222222222222"


class FakeApi:
    """Fake spellscape-api. Records requests; `fail` makes every call a 500."""

    def __init__(self):
        self.requests = []
        self.fail = False

    def __call__(self, route):
        req = route.request
        headers = {
            "Access-Control-Allow-Origin": req.headers.get("origin", "*"),
            "Access-Control-Allow-Credentials": "true",
            "Access-Control-Allow-Headers": "Content-Type, Authorization",
            "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE",
        }
        if req.method == "OPTIONS":
            return route.fulfill(status=204, headers=headers)
        path = req.url.split(".workers.dev", 1)[1].split("?")[0]
        self.requests.append(
            (req.method, path, req.post_data, req.headers.get("authorization")))
        status, body = 200, {}
        if self.fail:
            status, body = 500, {"error": "boom"}
        elif path == "/api/auth/get-session":
            body = {"user": {"id": "u1", "username": "tester"}}
        elif path == "/api/decks" and req.method == "GET":
            body = {"decks": [{"id": DECK, "name": "My Burn", "format": "",
                               "decklist": "Deck\n4 Lightning Strike",
                               "colors": [], "card_count": 4,
                               "updated_at": 1700000000000}]}
        elif path == "/api/decks":
            status, body = 201, {"id": DECK}
        elif path.endswith("/checkout"):
            body = {"decklist": "Deck\n4 Opt"}
        elif path == "/api/passkey/list":
            body = {"passkeys": [{"id": "p1", "name": "Laptop key"}]}
        elif path == "/devices":
            body = {"device_id": "0123456789abcdef"}
        elif path == "/api/shared/recent":
            body = {"decks": [{"id": DECK, "name": "Shared Burn", "slug": "burn",
                               "username": "ann", "like_count": 2}]}
        elif path == "/api/shared/ann/burn/like":
            body = {"liked": True, "like_count": 3}
        elif path == "/api/shared/ann/burn":
            body = {"deck": {"name": "Shared Burn", "username": "ann",
                             "text": "Deck\n4 Shock"}}
        elif path.endswith("/commits") and req.method == "GET":
            body = {"commits": [{"id": COMMIT, "shortHash": "2222222",
                                 "message": "Initial commit",
                                 "createdAt": 1700000000,
                                 "decklist": "Deck\n4 Opt"}]}
        elif path.endswith("/commits"):
            status, body = 409, {"error": "nothing changed"}
        elif path.endswith("/results") and req.method == "POST":
            status, body = 201, {"wins": 1, "losses": 0, "draws": 0}
        elif path.endswith("/diff"):
            body = {"added": [{"name": "Opt", "count": 4}],
                    "removed": [], "changed": []}
        elif path.endswith("/branches"):
            body = {"activeBranch": "main",
                    "branches": [{"name": "main", "isActive": True}]}
        route.fulfill(status=status, headers=headers,
                      content_type="application/json", body=json.dumps(body))


def fake_scryfall(route):
    """Answer /cards/collection with a plain card for every name asked for."""
    ids = json.loads(route.request.post_data or "{}").get("identifiers", [])
    route.fulfill(
        status=200, content_type="application/json",
        headers={"Access-Control-Allow-Origin": "*",
                 "Access-Control-Allow-Headers": "Content-Type"},
        body=json.dumps({"data": [
            {"name": i["name"], "id": i["name"], "cmc": 1,
             "type_line": "Instant"} for i in ids if "name" in i]}))
