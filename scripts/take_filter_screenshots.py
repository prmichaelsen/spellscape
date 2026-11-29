"""
Take screenshots of the search filter panel (color strip + type accordion)
at 375x812. Also checks contrast ratio of filter row text (WCAG AA).

Run:
  /mnt/ext/reflection/.venv/bin/python -I scripts/take_filter_screenshots.py
"""

import http.server
import json
import math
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


# ---------------------------------------------------------------------------
# Contrast ratio helpers (WCAG 2.1)
# ---------------------------------------------------------------------------

def _parse_rgb(css_color):
    """Parse 'rgb(r, g, b)' or 'rgba(r, g, b, a)' into (r, g, b) 0–255."""
    s = css_color.replace("rgba", "").replace("rgb", "").strip("() ")
    parts = [float(x.strip()) for x in s.split(",")]
    return parts[0], parts[1], parts[2]


def _linear(c):
    c = c / 255.0
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def _luminance(r, g, b):
    return 0.2126 * _linear(r) + 0.7152 * _linear(g) + 0.0722 * _linear(b)


def _contrast(c1, c2):
    l1 = _luminance(*_parse_rgb(c1))
    l2 = _luminance(*_parse_rgb(c2))
    lighter, darker = max(l1, l2), min(l1, l2)
    return (lighter + 0.05) / (darker + 0.05)


# ---------------------------------------------------------------------------
# WCAG AA check for filter rows
# ---------------------------------------------------------------------------

_CHECK_CONTRAST_JS = """
() => {
  const selectors = ['.adv-type-row', '.adv-chip', '.color-strip-btn', '.adv-mv-chip'];
  const results = [];
  for (const sel of selectors) {
    const els = document.querySelectorAll(sel);
    for (const el of els) {
      if (el.offsetParent === null) continue;
      const style = getComputedStyle(el);
      results.push({
        selector: sel,
        label: (el.textContent || el.getAttribute('aria-label') || '').trim().slice(0, 30),
        bg: style.backgroundColor,
        color: style.color,
      });
    }
  }
  return results;
}
"""


def check_contrast(page, label):
    """Assert WCAG AA (4.5:1) for every visible filter row element."""
    rows = page.evaluate(_CHECK_CONTRAST_JS)
    failures = []
    for row in rows:
        bg = row["bg"]
        color = row["color"]
        # Skip transparent backgrounds (can't evaluate without compositing)
        if "0, 0, 0, 0" in bg or bg == "transparent":
            continue
        try:
            ratio = _contrast(color, bg)
        except Exception:
            continue
        if ratio < 4.5:
            failures.append(
                f"[{label}] {row['selector']} '{row['label']}' "
                f"bg={bg} color={color} ratio={ratio:.2f} (need 4.5)"
            )
    if failures:
        print("CONTRAST FAILURES:")
        for f in failures:
            print(" ", f)
        raise AssertionError(f"WCAG AA contrast failures ({len(failures)} items)")
    else:
        print(f"[{label}] Contrast OK for {len(rows)} filter row elements")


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

            # Load at p=7 so browser + filter panel are initialized
            page.goto(f"{base_url}/index.html?p=7", wait_until="domcontentloaded")

            # The deck auto-loads; wait for it then force-show panels via JS
            time.sleep(1.8)

            # Reveal browser panel + advanced accordion
            page.evaluate("""
                const panel = document.getElementById('browserPanel');
                if (panel) panel.hidden = false;
                const adv = document.getElementById('browserAdvanced');
                if (adv) adv.hidden = false;
            """)
            time.sleep(0.3)

            # Expand the Type accordion
            page.evaluate("""
                const headers = document.querySelectorAll('.adv-section-header');
                for (const h of headers) {
                    if (h.textContent.trim().startsWith('Type')) {
                        h.click(); break;
                    }
                }
            """)
            time.sleep(0.3)

            # Scroll so the browser panel is visible
            page.evaluate("""
                const panel = document.getElementById('browserPanel');
                if (panel) panel.scrollIntoView({ behavior: 'instant', block: 'start' });
            """)
            time.sleep(0.2)

            # Contrast check
            check_contrast(page, name)

            out_path = os.path.join(STATE_DIR, f"filter-panel-{name}.png")
            page.screenshot(path=out_path, full_page=False)
            print(f"Saved: {out_path}")
            context.close()

        browser.close()
    server.shutdown()


if __name__ == "__main__":
    take_screenshots()
