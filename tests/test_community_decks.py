"""
Regression guard: community decks panel (P8) renders shared decks and
clicking a row invokes loadSharedDeck with the correct username + slug.

The test mocks the spellscape-api endpoint (/api/shared/recent) so no
real Cloudflare Worker is needed. Playwright intercepts the fetch and
returns controlled fixture data, then we verify the DOM output.

Run with:
  /mnt/ext/reflection/.venv/bin/python -I -m pytest tests/test_community_decks.py -v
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

API_HOST = "spellscape-api.michaelsenpatrick.workers.dev"

_MOCK_DECKS = [
    {
        "id": "deck-1",
        "name": "Mono Red Burn",
        "slug": "mono-red-burn",
        "username": "alice",
        "updated_at": 1700000000,
    },
    {
        "id": "deck-2",
        "name": "UW Control",
        "slug": "uw-control",
        "username": "bob",
        "updated_at": 1700000001,
    },
    {
        "id": "deck-3",
        "name": "Dimir Tempo",
        "slug": "dimir-tempo",
        "username": "carol",
        "updated_at": 1700000002,
    },
]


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


def _mock_recent_route(route):
    """Fulfill /api/shared/recent with mock deck list."""
    route.fulfill(
        status=200,
        content_type="application/json",
        body=json.dumps({"decks": _MOCK_DECKS}),
    )


def _mock_empty_route(route):
    """Fulfill /api/shared/recent with an empty list."""
    route.fulfill(
        status=200,
        content_type="application/json",
        body=json.dumps({"decks": []}),
    )


# ---------------------------------------------------------------------------
# Tests
# ---------------------------------------------------------------------------


def test_community_decks_render(base_url):
    """When /api/shared/recent returns decks, the section appears with
    correct names and usernames."""
    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        # Block service workers: sw.js calls window.location.reload() on
        # controllerchange, which destroys the execution context mid-evaluate.
        page = browser.new_context(
            viewport={"width": 390, "height": 844},
            service_workers="block",
        ).new_page()

        # Intercept the API call before the page loads
        page.route(f"**/{API_HOST}/api/shared/recent", _mock_recent_route)

        page.goto(base_url + "/", wait_until="domcontentloaded")

        # Community section should appear once loadCommunityDecks() completes
        page.wait_for_selector("#communityDecks:not([hidden])", timeout=5000)

        # Count rendered rows
        row_count = page.eval_on_selector_all(
            "#communityDeckList .community-deck-row",
            "els => els.length",
        )
        assert row_count == len(_MOCK_DECKS), (
            f"Expected {len(_MOCK_DECKS)} community deck rows, got {row_count}"
        )

        # Verify first row deck name
        first_name = page.eval_on_selector(
            "#communityDeckList .community-deck-row:first-child"
            " .community-deck-name",
            "el => el.textContent",
        )
        assert first_name == "Mono Red Burn", (
            f"Expected 'Mono Red Burn', got '{first_name}'"
        )

        # Verify first row username contains "alice"
        first_user = page.eval_on_selector(
            "#communityDeckList .community-deck-row:first-child"
            " .community-deck-username",
            "el => el.textContent",
        )
        assert "alice" in first_user, (
            f"Expected username to contain 'alice', got '{first_user}'"
        )

        browser.close()


def test_community_decks_click_calls_load(base_url):
    """Clicking a community deck row calls loadSharedDeck(username, slug)."""
    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        # Block service workers: sw.js calls window.location.reload() on
        # controllerchange, which destroys the execution context mid-evaluate.
        page = browser.new_context(
            viewport={"width": 390, "height": 844},
            service_workers="block",
        ).new_page()

        # Register general handler first (checked last — Playwright LIFO order)
        page.route(
            f"**/{API_HOST}/api/shared/**",
            lambda route: route.fulfill(
                status=200,
                content_type="application/json",
                body=json.dumps(
                    {
                        "deck": {
                            "name": "UW Control",
                            "text": "Deck\n4 Counterspell\n",
                            "username": "bob",
                        }
                    }
                ),
            ),
        )

        # Register specific handler second (checked first — Playwright LIFO order)
        page.route(f"**/{API_HOST}/api/shared/recent", _mock_recent_route)

        page.goto(base_url + "/", wait_until="domcontentloaded")

        # Install spy on loadSharedDeck (after page load, before click)
        page.wait_for_selector("#communityDecks:not([hidden])", timeout=5000)

        page.evaluate("""() => {
            window._loadSharedDeckCalls = [];
            const real = window.loadSharedDeck;
            window.loadSharedDeck = async function(username, slug) {
                window._loadSharedDeckCalls.push({ username, slug });
                return real ? real(username, slug) : true;
            };
        }""")

        # Click the second deck row (bob / uw-control)
        page.eval_on_selector(
            "#communityDeckList .community-deck-row:nth-child(2) button",
            "el => el.click()",
        )

        # Read spy calls
        calls = page.evaluate("() => window._loadSharedDeckCalls")
        assert len(calls) == 1, f"Expected 1 loadSharedDeck call, got {len(calls)}"
        assert calls[0]["username"] == "bob", (
            f"Expected username='bob', got '{calls[0]['username']}'"
        )
        assert calls[0]["slug"] == "uw-control", (
            f"Expected slug='uw-control', got '{calls[0]['slug']}'"
        )

        browser.close()


def test_community_decks_empty_stays_hidden(base_url):
    """When /api/shared/recent returns no decks, the section stays hidden."""
    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        # Block service workers: sw.js calls window.location.reload() on
        # controllerchange, which destroys the execution context mid-evaluate.
        page = browser.new_context(
            viewport={"width": 390, "height": 844},
            service_workers="block",
        ).new_page()

        page.route(f"**/{API_HOST}/api/shared/recent", _mock_empty_route)

        page.goto(base_url + "/", wait_until="domcontentloaded")

        # Give loadCommunityDecks() time to complete
        page.wait_for_timeout(1500)

        is_hidden = page.eval_on_selector(
            "#communityDecks",
            "el => el.hidden",
        )
        assert is_hidden, "communityDecks should be hidden when deck list is empty"

        browser.close()
