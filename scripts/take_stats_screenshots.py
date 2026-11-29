"""
Take screenshots of the stats modal at 375x812 (iPhone) and 1280x800 (desktop).
Saves to state/ directory.

Run:
  /mnt/ext/reflection/.venv/bin/python -I scripts/take_stats_screenshots.py
"""

import http.server
import json
import os
import threading
import time

from playwright.sync_api import sync_playwright

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
STATE_DIR = os.path.join(REPO_ROOT, "state")
os.makedirs(STATE_DIR, exist_ok=True)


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


def _make_mock_card(name, type_line, cmc, colors, ctype="normal"):
    """Return a minimal Scryfall card object."""
    return {
        "object": "card",
        "id": name.replace(" ", "-").lower(),
        "name": name,
        "type_line": type_line,
        "mana_cost": "{" + "}{".join(colors) + "}",
        "cmc": cmc,
        "colors": [c[0] for c in colors if len(c) == 1],
        "color_identity": [c[0] for c in colors if len(c) == 1],
        "layout": "normal",
        "image_uris": {
            "normal": "https://cards.scryfall.io/normal/front/0/0/00000000-0000-0000-0000-000000000000.jpg",
        },
        "prices": {"usd": "0.25", "usd_foil": None},
        "legalities": {
            "standard": "not_legal",
            "modern": "legal",
            "legacy": "legal",
            "vintage": "legal",
            "commander": "legal",
            "pauper": "not_legal",
        },
        "set": "lea",
        "set_name": "Limited Edition Alpha",
        "rarity": "common",
    }


MOCK_CARDS = [
    _make_mock_card("Lightning Bolt", "Instant", 1, ["R"]),
    _make_mock_card("Counterspell", "Instant", 2, ["U", "U"]),
    _make_mock_card("Dark Ritual", "Instant", 1, ["B"]),
    _make_mock_card("Llanowar Elves", "Creature — Elf Druid", 1, ["G"]),
    _make_mock_card("Birds of Paradise", "Creature — Bird", 1, ["G"]),
    _make_mock_card("Serra Angel", "Creature — Angel", 5, ["W", "W"]),
    _make_mock_card("Shivan Dragon", "Creature — Dragon", 6, ["R", "R"]),
    _make_mock_card("Wrath of God", "Sorcery", 4, ["W", "W"]),
    _make_mock_card("Hymn to Tourach", "Sorcery", 2, ["B", "B"]),
    _make_mock_card("Giant Growth", "Instant", 1, ["G"]),
    _make_mock_card("Healing Salve", "Instant", 1, ["W"]),
    _make_mock_card("Ancestral Recall", "Instant", 1, ["U"]),
    _make_mock_card("Time Walk", "Sorcery", 2, ["U"]),
    _make_mock_card("Goblin Guide", "Creature — Goblin Scout", 1, ["R"]),
    _make_mock_card("Swamp", "Basic Land — Swamp", 0, []),
    _make_mock_card("Island", "Basic Land — Island", 0, []),
    _make_mock_card("Mountain", "Basic Land — Mountain", 0, []),
    _make_mock_card("Forest", "Basic Land — Forest", 0, []),
    _make_mock_card("Plains", "Basic Land — Plains", 0, []),
    _make_mock_card("Disenchant", "Instant", 2, ["W"]),
    _make_mock_card("Red Elemental Blast", "Instant", 1, ["R"]),
    _make_mock_card("Blue Elemental Blast", "Instant", 1, ["U"]),
    _make_mock_card("Terror", "Instant", 2, ["B"]),
]

MOCK_COLLECTION_RESPONSE = {
    "object": "list",
    "not_found": [],
    "data": MOCK_CARDS,
}


def _handle_scryfall(route):
    url = route.request.url
    if "api.scryfall.com/cards/collection" in url:
        route.fulfill(
            status=200,
            content_type="application/json",
            body=json.dumps(MOCK_COLLECTION_RESPONSE),
        )
    else:
        route.continue_()


def take_screenshots():
    server, port = _start_server()
    base_url = f"http://127.0.0.1:{port}"

    viewports = [
        ("375x812", {"width": 375, "height": 812}),
        ("1280x800", {"width": 1280, "height": 800}),
    ]

    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        for name, vp in viewports:
            context = browser.new_context(viewport=vp)
            page = context.new_page()

            # Intercept Scryfall collection API calls
            page.route("**/api.scryfall.com/cards/collection**", _handle_scryfall)

            # Load app with p=7 so stats button is initialized
            page.goto(f"{base_url}/index.html?p=7", wait_until="domcontentloaded")

            # App auto-loads SAMPLE_DECK and calls Scryfall collection API
            # Wait for card entries to appear
            page.wait_for_selector(".card-entry", timeout=20000)
            time.sleep(0.5)  # let rendering settle

            # Open stats modal via JS (fires the same modal path as the button)
            page.evaluate("""
                const btn = document.getElementById('statsBtn');
                if (btn) btn.click();
            """)

            # Wait for stats modal to become visible
            page.wait_for_selector("#statsModal:not([hidden])", timeout=8000)
            time.sleep(0.6)  # let bars animate

            out_path = os.path.join(STATE_DIR, f"stats-modal-{name}.png")
            page.screenshot(path=out_path, full_page=False)
            print(f"Saved: {out_path}")
            context.close()

        browser.close()
    server.shutdown()


if __name__ == "__main__":
    take_screenshots()
