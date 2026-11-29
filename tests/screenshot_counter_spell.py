"""
Screenshot: 'counter spell' + Blue + Standard search results at 375px width.
Saves to state/counter-spell-results.png.
Run with:
  /mnt/ext/reflection/.venv/bin/python -I tests/screenshot_counter_spell.py
"""
import http.server
import os
import threading
import time

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

def _start_server():
    orig_dir = os.getcwd()
    os.chdir(REPO_ROOT)
    class Handler(http.server.SimpleHTTPRequestHandler):
        def log_message(self, *args):
            pass
    server = http.server.HTTPServer(('127.0.0.1', 0), Handler)
    port = server.server_address[1]
    t = threading.Thread(target=server.serve_forever, daemon=True)
    t.start()
    os.chdir(orig_dir)
    return server, port

def main():
    from playwright.sync_api import sync_playwright

    server, port = _start_server()
    base_url = f'http://127.0.0.1:{port}'

    state_dir = os.path.join(REPO_ROOT, 'state')
    os.makedirs(state_dir, exist_ok=True)
    out_path = os.path.join(state_dir, 'counter-spell-results.png')

    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        ctx = browser.new_context(
            viewport={'width': 375, 'height': 812},
            device_scale_factor=2,
        )
        pg = ctx.new_page()

        # Load at p=7 so browser panel is available
        pg.goto(f'{base_url}/?p=7', wait_until='networkidle')

        # The browser panel appears after a deck loads. Trigger loadDeck
        # with the built-in SAMPLE_DECK and wait for panel.
        pg.evaluate('loadDeck(SAMPLE_DECK)')
        pg.wait_for_selector('#browserPanel:not([hidden])', timeout=5000)

        # Clear any existing query and type 'counter spell'
        query_el = pg.locator('#browserQuery')
        query_el.click()
        query_el.fill('counter spell')

        # Select Blue color filter: buttons use data-color-key="u" and aria-label="Blue"
        try:
            blue_btn = pg.locator('[data-color-key="u"][aria-label="Blue"]').first
            blue_btn.click(timeout=5000)
            print('Clicked Blue filter')
        except Exception as e:
            print(f'Blue button not found: {e}')

        # Select Standard format — single #formatSelect in the DOM
        try:
            pg.locator('#formatSelect').select_option('standard')
            print('Selected Standard format')
        except Exception as e:
            print(f'Format select not found: {e}')

        # Click search
        pg.locator('#browserSearchBtn').click()

        # Wait for results to appear (cards grid or no-results msg)
        try:
            pg.wait_for_selector(
                '#browserResults .card-wrapper, #browserResults .browser-no-results',
                timeout=10000
            )
        except Exception:
            # Fallback: just wait a moment for any network activity
            pg.wait_for_load_state('networkidle')
            time.sleep(2)

        # Scroll the browser panel into view
        pg.locator('#browserPanel').scroll_into_view_if_needed()

        # Screenshot just the browser panel area
        browser_panel = pg.locator('#browserPanel')
        browser_panel.screenshot(path=out_path)

        print(f'Screenshot saved to: {out_path}')

        browser.close()
    server.shutdown()


if __name__ == '__main__':
    main()
