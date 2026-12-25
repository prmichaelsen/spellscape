"""
The desktop layout against a mocked API: saved decks, version history,
community decks, passkeys and the shared sign-in token.
"""
import json
import os

import pytest
from playwright.sync_api import sync_playwright

from browser_harness import DECK, FakeApi, fake_scryfall, start_server

VIEWPORTS = [(1440, 900), (3440, 1440), (1080, 1920)]
SHOTS = os.environ.get("SPELLSCAPE_SHOTS")


@pytest.fixture(scope="module")
def base_url():
    server, port = start_server()
    yield f"http://127.0.0.1:{port}"
    server.shutdown()


def open_desktop(pw, base_url, api, size=(1440, 900),
                 token_key="spellscape-auth-token"):
    browser = pw.chromium.launch()
    ctx = browser.new_context(viewport={"width": size[0], "height": size[1]},
                              service_workers="block")
    ctx.add_init_script(
        f"localStorage.getItem('seeded') || "
        f"(localStorage.setItem('{token_key}', 'tok'), "
        f"localStorage.setItem('seeded', '1'))")
    page = ctx.new_page()
    page.route("**/api.scryfall.com/**", lambda route: route.abort())
    page.route("**/api.scryfall.com/cards/collection", fake_scryfall)
    page.route("**/*.workers.dev/**", api)
    page.goto(base_url + "/", wait_until="domcontentloaded")
    page.wait_for_function("() => !!window.__desktopShell", timeout=10_000)
    return browser, page


@pytest.fixture
def desktop(base_url):
    api = FakeApi()
    with sync_playwright() as pw:
        browser, page = open_desktop(pw, base_url, api)
        yield page, api
        browser.close()


def open_saved_deck(page):
    page.evaluate("() => window.__desktopShell._navigate('mydecks')")
    page.get_by_text("My Burn").click()
    page.locator(".dsv-deck-title", has_text="My Burn").wait_for(timeout=5000)


def action(page, label):
    return page.locator(".dsv-action-btn", has_text=label)


def posts(api, path):
    return [json.loads(r[2]) for r in api.requests
            if r[0] in ("POST", "PUT") and r[1] == path]


@pytest.mark.parametrize("size", VIEWPORTS, ids=lambda s: f"{s[0]}x{s[1]}")
def test_history_opens_and_closes(base_url, size):
    with sync_playwright() as pw:
        browser, page = open_desktop(pw, base_url, FakeApi(), size)
        open_saved_deck(page)
        action(page, "History").click()
        page.locator(".history-commit-row").click()
        page.locator(".history-commit-diff-added").wait_for(timeout=5000)
        box = page.locator(".history-panel-inner").bounding_box()
        assert box["x"] >= 0 and box["x"] + box["width"] <= size[0]
        assert box["y"] >= 0 and box["y"] + box["height"] <= size[1]
        assert page.evaluate(
            "document.documentElement.scrollWidth <= innerWidth")
        if SHOTS:
            page.screenshot(path=f"{SHOTS}/history-{size[0]}x{size[1]}.png")
        page.keyboard.press("Escape")
        page.locator("#historyCommitList").wait_for(state="hidden")
        browser.close()


def test_checkout_updates_the_deck_and_keeps_its_name(desktop):
    page, api = desktop
    open_saved_deck(page)
    action(page, "History").click()
    page.locator(".history-commit-row").click()
    page.get_by_role("button", name="Checkout").click()
    page.locator(".dsv-card-entry[data-name='Opt']").wait_for(timeout=5000)
    assert page.locator(".dsv-deck-title").inner_text() == "My Burn"
    page.wait_for_timeout(300)
    assert all("name" not in b for b in posts(api, f"/api/decks/{DECK}"))


def test_commit_sends_the_deck_on_screen(desktop):
    page, api = desktop
    open_saved_deck(page)
    action(page, "Commit").click()
    page.locator("#commitConfirmBtn").click()
    page.get_by_text("Nothing changed.").wait_for(timeout=5000)
    assert "4 Lightning Strike" in posts(
        api, f"/api/decks/{DECK}/commits")[-1]["decklist"]


def test_saving_a_new_deck_sends_its_cards(desktop):
    page, api = desktop
    page.get_by_role("button", name="Load sample deck").click()
    page.get_by_role("button", name="Save to My Decks").click()
    action(page, "History").wait_for(timeout=5000)
    assert "4 Lightning Strike" in posts(api, "/api/decks")[-1]["decklist"]


def test_community_deck_can_be_liked_and_opened(desktop):
    page, api = desktop
    page.evaluate("() => window.__desktopShell._navigate('community')")
    card = page.locator(".dsv-community-card", has_text="Shared Burn")
    card.locator(".dsv-like-btn").click()
    page.locator(".dsv-like-count", has_text="3").wait_for(timeout=5000)
    assert len(posts(api, "/api/shared/ann/burn/like")[-1]["device_id"]) == 16
    card.get_by_role("button", name="Open").click()
    page.locator(".dsv-card-entry[data-name='Shock']").wait_for(timeout=5000)


def test_old_desktop_token_is_still_signed_in(base_url):
    api = FakeApi()
    with sync_playwright() as pw:
        browser, page = open_desktop(pw, base_url, api,
                                     token_key="spellscape-bearer")
        assert api.requests[-1][3] == "Bearer tok"
        assert page.evaluate(
            "[localStorage.getItem('spellscape-auth-token'),"
            " localStorage.getItem('spellscape-bearer')]") == ["tok", None]
        browser.close()
