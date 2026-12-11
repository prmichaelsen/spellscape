"""
Regression guard: at DEFAULT_PHASE (P9), no P10 UI should be visible
and no request to /api/ai/* should be made on page load.

P9 features (AI search bar, meta panel, hand simulator, etc.) ARE
visible at DEFAULT_PHASE=9 — that is intentional since 2026-12-11.
Only P10+ elements should be hidden.

Run with:
  /mnt/ext/reflection/.venv/bin/python -I -m pytest tests/test_phase_gate.py -v
"""

import http.server
import os
import threading

import pytest
from playwright.sync_api import sync_playwright

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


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


def test_no_p10_visible_at_default_phase(base_url):
    """At DEFAULT_PHASE=9 (no ?p= param), no .p10-feature is visible.

    P9 features are intentionally visible at DEFAULT_PHASE=9 (since
    2026-12-11). This test now only guards against P10 regressions.
    """
    with sync_playwright() as p:
        browser = p.chromium.launch()
        page = browser.new_page(viewport={"width": 375, "height": 812})
        page.goto(base_url, wait_until="domcontentloaded")

        result = page.evaluate("""
        () => {
            const visible = [];
            for (const sel of ['.p10-feature']) {
                for (const el of document.querySelectorAll(sel)) {
                    // Check visibility: not hidden, not display:none, in viewport
                    if (!el.hidden && el.offsetParent !== null) {
                        visible.push({
                            selector: sel,
                            id: el.id || '(no id)',
                            tag: el.tagName.toLowerCase(),
                        });
                    }
                }
            }
            return visible;
        }
        """)
        assert result == [], (
            f"Found visible P10 elements at default phase (no ?p= param): {result}"
        )
        browser.close()


def test_no_ai_api_requests_on_load(base_url):
    """At DEFAULT_PHASE, page load makes no requests to /api/ai/*."""
    with sync_playwright() as p:
        browser = p.chromium.launch()
        page = browser.new_page(viewport={"width": 375, "height": 812})

        ai_requests = []
        page.on("request", lambda req: ai_requests.append(req.url)
                if "/api/ai/" in req.url else None)

        page.goto(base_url, wait_until="networkidle")

        assert ai_requests == [], (
            f"Page made /api/ai/* requests at default phase: {ai_requests}"
        )
        browser.close()
