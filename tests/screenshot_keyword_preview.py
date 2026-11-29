"""
Screenshot: keyword preview panel for Smaug the Magnificent (Flying + Haste
definitions + Treasure token) and a vanilla card (no panels).

Saves to:
  state/preview-smaug-375px.png
  state/preview-smaug-1280px.png
  state/preview-vanilla-375px.png

Run with:
  /mnt/ext/reflection/.venv/bin/python -I tests/screenshot_keyword_preview.py
"""
import http.server
import os
import threading
import time

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

SMAUG_DECK = """
1 Smaug the Magnificent
1 Island
"""

VANILLA_DECK = """
1 Grizzly Bears
1 Forest
"""


def _start_server():
    orig_dir = os.getcwd()
    os.chdir(REPO_ROOT)

    class Handler(http.server.SimpleHTTPRequestHandler):
        def log_message(self, *args):
            pass

    server = http.server.HTTPServer(("127.0.0.1", 0), Handler)
    port = server.server_address[1]
    t = threading.Thread(target=server.serve_forever, daemon=True)
    t.start()
    os.chdir(orig_dir)
    return server, port


def screenshot_card_preview(pg, card_name, out_path, timeout_ms=15000):
    """
    Click the first card-wrapper matching card_name to open the preview,
    wait for the preview overlay, then screenshot it.
    """
    # Find card by name attribute (deck cards have aria-label or data-name)
    # Try press-and-hold approach via programmatic preview call
    try:
        pg.evaluate(f"""
            (async () => {{
                // Find the card in the deck or search for it via Scryfall
                const r = await fetch('https://api.scryfall.com/cards/named?exact=' +
                    encodeURIComponent({repr(card_name)}));
                const card = await r.json();
                const url = card.image_uris?.normal || card.card_faces?.[0]?.image_uris?.normal;
                if (url) showPreview(url, card.name, card);
            }})()
        """)
    except Exception as e:
        print(f"  Could not open preview for {card_name}: {e}")
        return False

    # Wait for overlay to appear (may need to load keywords.json too)
    try:
        pg.wait_for_selector("#previewOverlay:not([hidden])", timeout=10000)
    except Exception:
        print(f"  Preview overlay did not appear for {card_name}")
        return False

    # Wait briefly for async keyword panel to load
    time.sleep(2)

    pg.screenshot(path=out_path)
    print(f"  Saved: {out_path}")

    # Close preview
    try:
        pg.evaluate("hidePreview()")
    except Exception:
        pass
    return True


def main():
    from playwright.sync_api import sync_playwright

    server, port = _start_server()
    base_url = f"http://127.0.0.1:{port}"

    state_dir = os.path.join(REPO_ROOT, "state")
    os.makedirs(state_dir, exist_ok=True)

    with sync_playwright() as pw:
        for width, suffix in [(375, "375px"), (1280, "1280px")]:
            if width == 1280 and suffix == "375px":
                continue  # skip vanilla at 1280px; smaug covers both widths
            browser = pw.chromium.launch()
            ctx = browser.new_context(
                viewport={"width": width, "height": 900},
                device_scale_factor=2,
            )
            pg = ctx.new_page()
            pg.goto(f"{base_url}/?p=8", wait_until="domcontentloaded")

            # Smaug the Magnificent
            print(f"[{width}px] Opening Smaug the Magnificent preview...")
            ok = screenshot_card_preview(
                pg,
                "Smaug the Magnificent",
                os.path.join(state_dir, f"preview-smaug-{suffix}.png"),
            )
            if not ok:
                print(f"  WARN: Smaug screenshot failed at {width}px")

            # Vanilla card (Grizzly Bears — 2/2, no keywords)
            if width == 375:
                print(f"[{width}px] Opening Grizzly Bears preview (vanilla)...")
                ok = screenshot_card_preview(
                    pg,
                    "Grizzly Bears",
                    os.path.join(state_dir, "preview-vanilla-375px.png"),
                )
                if not ok:
                    print("  WARN: vanilla screenshot failed")

            browser.close()

    server.shutdown()
    print("Done.")


if __name__ == "__main__":
    main()
