"""
Deck version history against a mocked API, in a real browser.

apiCall() returns {ok, status, data, error, json()}; the history, commit,
branch, match-log and stats code reads it that way.
"""
import json

import pytest
from playwright.sync_api import sync_playwright

from browser_harness import make_page, start_server

DECK = "11111111-1111-4111-8111-111111111111"
COMMIT = "22222222-2222-4222-8222-222222222222"


@pytest.fixture(scope="module")
def base_url():
    server, port = start_server()
    yield f"http://127.0.0.1:{port}"
    server.shutdown()


class Api:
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


@pytest.fixture
def app(base_url):
    api = Api()
    with sync_playwright() as pw:
        browser, page = make_page(pw, base_url, "_openDeckHistory",
                                  routes=[("**/*.workers.dev/**", api)])
        page.evaluate("""() => {
            localStorage.setItem('spellscape-auth-token', 'tok');
        }""")
        api.requests.clear()
        yield page, api
        browser.close()


def open_history(page):
    page.evaluate(f"() => window._openDeckHistory('{DECK}')")


def test_history_lists_commits_and_diff(app):
    page, _ = app
    open_history(page)
    row = page.locator(".history-commit-row")
    row.wait_for(timeout=5000)
    assert "Initial commit" in row.inner_text()
    row.click()
    page.locator(".history-commit-diff-added").wait_for(timeout=5000)


def test_history_server_error_is_said_not_shown_as_empty(app):
    page, api = app
    api.fail = True
    open_history(page)
    page.get_by_text("Failed to load history.").wait_for(timeout=5000)


def test_commit_sends_an_object_with_the_token(app):
    page, api = app
    page.evaluate(f"""() => {{
        _currentCloudDeckId = '{DECK}';
        document.getElementById('decklistInput').value = 'Deck\\n4 Opt';
        document.getElementById('deckCommitBtn').click();
    }}""")
    page.locator("#commitConfirmBtn").click(timeout=5000)
    page.get_by_text("Nothing changed.").wait_for(timeout=5000)
    method, _, body, auth = [r for r in api.requests if r[0] == "POST"][-1]
    assert json.loads(body)["decklist"] == "Deck\n4 Opt"
    assert auth == "Bearer tok"


def test_record_a_game_updates_the_tally(app):
    page, api = app
    open_history(page)
    page.locator(".history-commit-row").click()
    page.locator(f"#recordGameBtn-{COMMIT}").click(timeout=5000)
    form = page.locator(".record-game-form")
    form.get_by_role("button", name="Win").click()
    form.locator(".record-game-save").click()
    form.wait_for(state="detached", timeout=5000)
    assert "1" in page.locator(".history-commit-wl-tally").inner_text()
    body = [r for r in api.requests if r[0] == "POST"][-1][2]
    assert json.loads(body)["outcome"] == "win"


def test_hung_request_ends_and_history_can_be_closed(app):
    page, _ = app
    page.route("**/*.workers.dev/api/decks/**", lambda route: None)  # never answers
    page.evaluate("() => { window._NET_TIMEOUT_MS = 500; }")
    open_history(page)
    page.get_by_text("Failed to load history.").wait_for(timeout=5000)
    page.locator("#historyPanelClose").click()
    page.locator("#historyCommitList").wait_for(state="hidden", timeout=5000)
