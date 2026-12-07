"""
Regression guard: deck likes feature (P8).

Tests:
  1. Like count badge appears on community deck rows when like_count > 0.
  2. Like count badge is absent when like_count is 0.
  3. Like button appears in the shared-deck-banner after loadSharedDeck().
  4. Clicking the like button POSTs to the right API endpoint.

The test mocks all spellscape-api calls so no real Cloudflare Worker is needed.

Run with:
  /mnt/ext/reflection/.venv/bin/python -I -m pytest tests/test_deck_likes.py -v
"""

import http.server
import json
import os
import threading

import pytest
from playwright.sync_api import sync_playwright

# ---------------------------------------------------------------------------
# Local HTTP server
# ---------------------------------------------------------------------------

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
API_HOST  = "spellscape-api.michaelsenpatrick.workers.dev"

_MOCK_DECKS_WITH_LIKES = [
    {
        "id": "deck-1",
        "name": "Mono Red Burn",
        "slug": "mono-red-burn",
        "username": "alice",
        "updated_at": 1700000000,
        "like_count": 5,
    },
    {
        "id": "deck-2",
        "name": "UW Control",
        "slug": "uw-control",
        "username": "bob",
        "updated_at": 1700000001,
        "like_count": 0,
    },
]

_MOCK_DECK_DETAIL = {
    "deck": {
        "id": "deck-1",
        "name": "Mono Red Burn",
        "text": "Deck\n4 Lightning Bolt\n",
        "username": "alice",
        "slug": "mono-red-burn",
        "created_at": 1700000000,
        "updated_at": 1700000000,
        "like_count": 5,
    }
}

_MOCK_LIKE_RESPONSE = {"liked": True, "like_count": 6}


def _start_server():
    orig_dir = os.getcwd()
    os.chdir(REPO_ROOT)
    server = http.server.HTTPServer(
        ("127.0.0.1", 0), http.server.SimpleHTTPRequestHandler
    )
    os.chdir(orig_dir)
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


def _mock_recent_with_likes(route):
    route.fulfill(
        status=200,
        content_type="application/json",
        body=json.dumps({"decks": _MOCK_DECKS_WITH_LIKES}),
    )


# ---------------------------------------------------------------------------
# Tests
# ---------------------------------------------------------------------------


def test_like_badge_shows_when_count_positive(base_url):
    """Community deck row with like_count > 0 shows a like count badge."""
    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        # Block service workers: sw.js calls window.location.reload() on
        # controllerchange, which destroys the execution context mid-evaluate.
        page = browser.new_context(
            viewport={"width": 390, "height": 844},
            service_workers="block",
        ).new_page()

        page.route(f"**/{API_HOST}/api/shared/recent", _mock_recent_with_likes)

        page.goto(base_url + "/", wait_until="domcontentloaded")
        page.wait_for_selector("#communityDecks:not([hidden])", timeout=5000)

        # First deck has like_count=5 — badge should be present
        badge_exists = page.eval_on_selector_all(
            "#communityDeckList .community-deck-row:first-child .community-deck-likes",
            "els => els.length > 0",
        )
        assert badge_exists, "Expected like count badge on deck with like_count=5"

        badge_text = page.eval_on_selector(
            "#communityDeckList .community-deck-row:first-child .community-deck-likes",
            "el => el.textContent",
        )
        assert "5" in badge_text, (
            f"Expected badge text to contain '5', got '{badge_text}'"
        )
        browser.close()


def test_like_badge_absent_when_count_zero(base_url):
    """Community deck row with like_count=0 has no like count badge."""
    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        # Block service workers: sw.js calls window.location.reload() on
        # controllerchange, which destroys the execution context mid-evaluate.
        page = browser.new_context(
            viewport={"width": 390, "height": 844},
            service_workers="block",
        ).new_page()

        page.route(f"**/{API_HOST}/api/shared/recent", _mock_recent_with_likes)

        page.goto(base_url + "/", wait_until="domcontentloaded")
        page.wait_for_selector("#communityDecks:not([hidden])", timeout=5000)

        # Second deck has like_count=0 — no badge
        badge_count = page.eval_on_selector_all(
            "#communityDeckList .community-deck-row:nth-child(2) .community-deck-likes",
            "els => els.length",
        )
        assert badge_count == 0, (
            f"Expected no like badge on deck with like_count=0, got {badge_count}"
        )
        browser.close()


def test_like_button_in_shared_deck_banner(base_url):
    """After loadSharedDeck(), the banner contains a like button and close button.

    We stub out apiCall so no real network request is needed. This isolates
    the DOM behavior of loadSharedDeck from network-layer concerns.
    """
    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        # Block service workers: sw.js calls window.location.reload() on
        # controllerchange, which destroys the execution context mid-evaluate.
        page = browser.new_context(
            viewport={"width": 390, "height": 844},
            service_workers="block",
        ).new_page()

        # Suppress all API calls so they don't interfere
        page.route(f"**/{API_HOST}/**", lambda r: r.fulfill(
            status=200,
            content_type="application/json",
            body=json.dumps({"decks": []}),
        ))

        page.goto(base_url + "/", wait_until="domcontentloaded")
        page.wait_for_timeout(800)

        # Stub apiCall to return the mock deck detail for the shared deck endpoint
        page.evaluate("""() => {
            const realApiCall = window.apiCall;
            window.apiCall = async function(path, opts) {
                if (path.includes('/api/shared/alice/mono-red-burn') && (!opts || !opts.method || opts.method === 'GET')) {
                    return {
                        ok: true,
                        data: {
                            deck: {
                                id: 'deck-1',
                                name: 'Mono Red Burn',
                                text: 'Deck\\n4 Lightning Bolt\\n',
                                username: 'alice',
                                slug: 'mono-red-burn',
                                created_at: 1700000000,
                                updated_at: 1700000000,
                                like_count: 5
                            }
                        }
                    };
                }
                return realApiCall ? realApiCall(path, opts) : { ok: false, error: 'mocked' };
            };
        }""")

        # Trigger loadSharedDeck via JS and await it
        page.evaluate("""async () => {
            await window.loadSharedDeck('alice', 'mono-red-burn');
        }""")
        page.wait_for_selector(".shared-deck-banner", timeout=4000)

        btn_count = page.eval_on_selector_all(
            ".shared-deck-banner .shared-deck-like-btn",
            "els => els.length",
        )
        assert btn_count == 1, (
            f"Expected 1 like button in shared-deck-banner, got {btn_count}"
        )

        close_count = page.eval_on_selector_all(
            ".shared-deck-banner .shared-deck-close-btn",
            "els => els.length",
        )
        assert close_count == 1, (
            f"Expected 1 close button in shared-deck-banner, got {close_count}"
        )
        browser.close()


def test_like_button_posts_to_like_endpoint(base_url):
    """Clicking the like button POSTs to /api/shared/:username/:slug/like."""
    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        # Block service workers: sw.js calls window.location.reload() on
        # controllerchange, which destroys the execution context mid-evaluate.
        page = browser.new_context(
            viewport={"width": 390, "height": 844},
            service_workers="block",
        ).new_page()

        like_requests = []

        def _handle_like(route):
            like_requests.append(route.request.url)
            route.fulfill(
                status=200,
                content_type="application/json",
                body=json.dumps(_MOCK_LIKE_RESPONSE),
            )

        # Register like endpoint specifically (LIFO — register broad first)
        page.route(
            f"**/{API_HOST}/api/shared/**",
            lambda r: r.fulfill(
                status=200,
                content_type="application/json",
                body=json.dumps(_MOCK_DECK_DETAIL),
            ),
        )
        page.route(
            f"**/{API_HOST}/api/shared/alice/mono-red-burn/like",
            _handle_like,
        )
        page.route(
            f"**/{API_HOST}/api/shared/recent",
            lambda r: r.fulfill(
                status=200,
                content_type="application/json",
                body=json.dumps({"decks": []}),
            ),
        )

        page.goto(base_url + "/", wait_until="domcontentloaded")

        # Seed a device_id so toggleSharedDeckLike has one
        page.evaluate("() => localStorage.setItem('spellscape-device-id', 'abcd1234abcd5678')")

        # Load shared deck to show banner
        page.evaluate("() => window.loadSharedDeck('alice', 'mono-red-burn')")
        page.wait_for_selector(".shared-deck-banner .shared-deck-like-btn", timeout=4000)

        # Click the like button
        page.click(".shared-deck-banner .shared-deck-like-btn")

        # Give the POST time to fire
        page.wait_for_timeout(1000)

        assert len(like_requests) == 1, (
            f"Expected 1 POST to like endpoint, got {len(like_requests)}"
        )
        assert "/like" in like_requests[0], (
            f"Expected URL to contain '/like', got '{like_requests[0]}'"
        )
        browser.close()
