"""
Regression guard: app.js and styles.css must be loaded with ?v=<hex-hash>
query strings in index.html, and sw.js CACHE_NAME must carry a combined hash
of all JS modules cached by the service worker.  This ensures browsers
re-fetch files when they change rather than serving stale versions from cache.

CACHE_NAME is derived from the combined sha256 of:
  app.js, js/api.js, js/main.js, js/desktop/shell.js,
  js/desktop/views/account.js, js/desktop/views/deck.js,
  js/desktop/views/search.js, js/desktop/views/mydecks.js,
  js/desktop/views/community.js
(files that don't exist are skipped, matching bump-assets.sh 2>/dev/null)

Fails if:
- ?v= is missing from either asset reference
- ?v= is a constant like 'new' or 'new-deck' (a known regression)
- ?v= does not match the sha256 of the actual file
- sw.js CACHE_NAME does not match the combined JS-modules hash

This test is run by the pre-push hook before every push to origin.
To fix a failure: run scripts/bump-assets.sh, git add index.html sw.js,
then re-commit.

Run with:
  /mnt/ext/reflection/.venv/bin/python -I -m pytest tests/test_cache_key.py -v
"""

import hashlib
import os
import re

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def _sha256_prefix(filepath: str, length: int = 8) -> str:
    """Return the first `length` hex chars of the sha256 of a file."""
    h = hashlib.sha256()
    with open(filepath, "rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()[:length]


def _read_index() -> str:
    path = os.path.join(REPO_ROOT, "index.html")
    with open(path, "r", encoding="utf-8") as f:
        return f.read()


HEX_HASH_RE = re.compile(r"^[0-9a-f]{7,}$")


def test_app_js_cache_key():
    """app.js is loaded with ?v=<sha256-hex-hash> matching the file content."""
    index = _read_index()

    m = re.search(r'src=["\']app\.js\?v=([^"\']+)["\']', index)
    assert m, "app.js is loaded without a ?v= cache key in index.html"

    param = m.group(1)
    assert HEX_HASH_RE.match(param), (
        f"app.js ?v= param is '{param}' — expected a hex hash. "
        "Run scripts/bump-assets.sh to fix."
    )

    expected = _sha256_prefix(os.path.join(REPO_ROOT, "app.js"))
    assert param == expected, (
        f"app.js ?v={param} does not match content hash {expected}. "
        "Run scripts/bump-assets.sh to fix."
    )


def test_styles_css_cache_key():
    """styles.css is loaded with ?v=<sha256-hex-hash> matching the file content."""
    index = _read_index()

    m = re.search(r'href=["\']styles\.css\?v=([^"\']+)["\']', index)
    assert m, "styles.css is loaded without a ?v= cache key in index.html"

    param = m.group(1)
    assert HEX_HASH_RE.match(param), (
        f"styles.css ?v= param is '{param}' — expected a hex hash. "
        "Run scripts/bump-assets.sh to fix."
    )

    expected = _sha256_prefix(os.path.join(REPO_ROOT, "styles.css"))
    assert param == expected, (
        f"styles.css ?v={param} does not match content hash {expected}. "
        "Run scripts/bump-assets.sh to fix."
    )


def _sw_combined_hash(length: int = 8) -> str:
    """
    Compute the same combined hash that bump-assets.sh uses for SW_HASH.

    Concatenates the content of every JS module the service worker caches
    and returns the first `length` hex chars of the sha256. Files that
    don't exist are skipped (matches the 2>/dev/null in the shell script).
    """
    JS_MODULES = [
        "app.js",
        "js/api.js",
        "js/main.js",
        "js/desktop/shell.js",
        "js/desktop/views/account.js",
        "js/desktop/views/deck.js",
        "js/desktop/views/search.js",
        "js/desktop/views/mydecks.js",
        "js/desktop/views/community.js",
    ]
    h = hashlib.sha256()
    for rel in JS_MODULES:
        p = os.path.join(REPO_ROOT, rel)
        if os.path.exists(p):
            with open(p, "rb") as fh:
                for chunk in iter(lambda: fh.read(65536), b""):
                    h.update(chunk)
    return h.hexdigest()[:length]


def test_sw_js_cache_name():
    """sw.js CACHE_NAME carries the combined hash of all cached JS modules."""
    path = os.path.join(REPO_ROOT, "sw.js")
    with open(path, "r", encoding="utf-8") as f:
        src = f.read()

    m = re.search(r"CACHE_NAME\s*=\s*'spellscape-v([0-9a-f]+)'", src)
    assert m, "sw.js CACHE_NAME is missing or malformed (expected 'spellscape-v<hex>')"

    param = m.group(1)
    assert HEX_HASH_RE.match(param), (
        f"sw.js CACHE_NAME version is '{param}' — expected a hex hash. "
        "Run scripts/bump-assets.sh to fix."
    )

    expected = _sw_combined_hash()
    assert param == expected, (
        f"sw.js CACHE_NAME spellscape-v{param} does not match "
        f"combined JS-modules hash {expected}. "
        "Run scripts/bump-assets.sh to fix."
    )
