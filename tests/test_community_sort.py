"""
Regression guard: community decks sort toggle (P8).

Verifies:
  1. "Popular" button sends ?sort=likes to the API.
  2. Clicking "Popular" marks it active and "Recent" inactive.
  3. Clicking "Recent" after "Popular" restores the initial state.

Mocks the API so no real Cloudflare Worker is needed.

Run with:
  /mnt/ext/reflection/.venv/bin/python -I -m pytest \
    tests/test_community_sort.py -v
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

_MOCK_DECKS_RECENT  = [
    {"id": "d1", "name": "Recent A", "slug": "recent-a",
     "username": "alice", "updated_at": 1700000002, "like_count": 0},
    {"id": "d2", "name": "Recent B", "slug": "recent-b",
     "username": "bob",   "updated_at": 1700000001, "like_count": 1},
]
_MOCK_DECKS_POPULAR = [
    {"id": "d2", "name": "Popular B", "slug": "popular-b",
     "username": "bob",   "updated_at": 1700000001, "like_count": 5},
    {"id": "d1", "name": "Popular A", "slug": "popular-a",
     "username": "alice", "updated_at": 1700000000, "like_count": 1},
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


# ---------------------------------------------------------------------------
# Tests
# ---------------------------------------------------------------------------


def test_popular_sort_sends_sort_likes_param(base_url):
    """Clicking 'Popular' triggers a request to /api/shared/recent?sort=likes."""
    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        # Block service workers: sw.js calls window.location.reload() on
        # controllerchange, which destroys the execution context mid-evaluate.
        page = browser.new_context(
            viewport={"width": 390, "height": 844},
            service_workers="block",
        ).new_page()

        def _handle_route(route):
            route.fulfill(
                status=200,
                content_type="application/json",
                body=json.dumps({"decks": _MOCK_DECKS_RECENT}),
            )

        # Use a predicate so query-string variants (e.g. ?sort=likes) are caught
        page.route(
            lambda url: f"{API_HOST}/api/shared/recent" in url,
            _handle_route,
        )
        page.goto(base_url + "/", wait_until="domcontentloaded")

        # Wait for community section to appear (initial Recent load)
        page.wait_for_selector("#communityDecks:not([hidden])", timeout=5000)

        # expect_request waits synchronously for the next matching request
        with page.expect_request(
            lambda req: "sort=likes" in req.url, timeout=5000
        ) as req_info:
            page.eval_on_selector(
                ".community-sort-btn[data-sort='popular']",
                "el => el.click()",
            )

        req = req_info.value
        assert "sort=likes" in req.url, (
            f"Expected ?sort=likes in request URL, got: {req.url}"
        )

        browser.close()


def test_popular_button_becomes_active(base_url):
    """Clicking 'Popular' adds .active to it and removes .active from 'Recent'."""
    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        # Block service workers: sw.js calls window.location.reload() on
        # controllerchange, which destroys the execution context mid-evaluate.
        page = browser.new_context(
            viewport={"width": 390, "height": 844},
            service_workers="block",
        ).new_page()

        def _handle(route):
            route.fulfill(
                status=200,
                content_type="application/json",
                body=json.dumps({"decks": _MOCK_DECKS_RECENT}),
            )

        page.route(f"**/{API_HOST}/api/shared/recent**", _handle)
        page.goto(base_url + "/", wait_until="domcontentloaded")
        page.wait_for_selector("#communityDecks:not([hidden])", timeout=5000)

        # Initial state: Recent is active
        recent_active_before = page.eval_on_selector(
            ".community-sort-btn[data-sort='recent']",
            "el => el.classList.contains('active')",
        )
        assert recent_active_before, "Recent should be active on load"

        # Click Popular via JS (button is in the import panel, not on-screen)
        page.eval_on_selector(
            ".community-sort-btn[data-sort='popular']",
            "el => el.click()",
        )
        page.wait_for_timeout(500)

        popular_active = page.eval_on_selector(
            ".community-sort-btn[data-sort='popular']",
            "el => el.classList.contains('active')",
        )
        recent_active_after = page.eval_on_selector(
            ".community-sort-btn[data-sort='recent']",
            "el => el.classList.contains('active')",
        )
        assert popular_active,          "Popular should be active after click"
        assert not recent_active_after, "Recent should not be active after Popular clicked"

        # Click Recent again via JS
        page.eval_on_selector(
            ".community-sort-btn[data-sort='recent']",
            "el => el.click()",
        )
        page.wait_for_timeout(500)

        popular_active_after_reset = page.eval_on_selector(
            ".community-sort-btn[data-sort='popular']",
            "el => el.classList.contains('active')",
        )
        recent_active_reset = page.eval_on_selector(
            ".community-sort-btn[data-sort='recent']",
            "el => el.classList.contains('active')",
        )
        assert recent_active_reset,          "Recent should be active after clicking back"
        assert not popular_active_after_reset, "Popular should not be active after reset"

        browser.close()
