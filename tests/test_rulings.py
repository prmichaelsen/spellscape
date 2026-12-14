"""
Static tests for the Official Rulings feature (RU1–RU6).
Rulings are loaded on demand from Scryfall when the user taps
"View rulings" inside the card preview overlay.
"""

import pathlib
import re

ROOT = pathlib.Path(__file__).parent.parent
APP_JS = ROOT / "app.js"
STYLES_CSS = ROOT / "styles.css"
INDEX_HTML = ROOT / "index.html"


def test_RU1_rulings_section_css_present():
    """RU1: .pd-rulings-section CSS class exists in styles.css."""
    assert ".pd-rulings-section" in STYLES_CSS.read_text()


def test_RU2_rulings_load_btn_css_present():
    """RU2: .pd-rulings-load-btn CSS class exists in styles.css."""
    assert ".pd-rulings-load-btn" in STYLES_CSS.read_text()


def test_RU3_ruling_entry_css_present():
    """RU3: .pd-ruling-entry CSS class exists in styles.css."""
    assert ".pd-ruling-entry" in STYLES_CSS.read_text()


def test_RU4_render_rulings_function_defined():
    """RU4: _renderRulings function is defined in app.js."""
    assert "function _renderRulings(" in APP_JS.read_text()


def test_RU5_rulings_cache_defined():
    """RU5: _rulingsCache Map is declared in app.js."""
    assert "_rulingsCache" in APP_JS.read_text()


def test_RU6_official_rulings_header_in_appjs():
    """RU6: 'Official Rulings' section header text appears in app.js."""
    assert "Official Rulings" in APP_JS.read_text()
