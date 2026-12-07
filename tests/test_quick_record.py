"""
Quick record game — static + structural tests.

Tests verify:
  QR1: quickRecordBtn element exists in HTML
  QR2: quickRecordModal element exists in HTML
  QR3: Three outcome buttons (win, loss, draw) present in modal
  QR4: Opponent input has font-size >= 16px (iOS no-autozoom rule)
  QR5: initQuickRecord function defined in app.js
  QR6: initQuickRecord called from initP8

Run with:
  /mnt/ext/reflection/.venv/bin/python -I -m pytest tests/test_quick_record.py -v
"""

import os
import re

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
INDEX_HTML = os.path.join(REPO_ROOT, "index.html")
APP_JS     = os.path.join(REPO_ROOT, "app.js")
STYLES_CSS = os.path.join(REPO_ROOT, "styles.css")


def _read(path):
    with open(path, encoding="utf-8") as f:
        return f.read()


def test_qr1_button_exists():
    """QR1: quickRecordBtn element present in index.html."""
    html = _read(INDEX_HTML)
    assert 'id="quickRecordBtn"' in html, "quickRecordBtn button not found in index.html"


def test_qr2_modal_exists():
    """QR2: quickRecordModal element present in index.html."""
    html = _read(INDEX_HTML)
    assert 'id="quickRecordModal"' in html, "quickRecordModal not found in index.html"


def test_qr3_three_outcome_buttons():
    """QR3: win / loss / draw buttons present in the modal."""
    html = _read(INDEX_HTML)
    # Extract the modal section
    modal_start = html.find('id="quickRecordModal"')
    assert modal_start != -1, "quickRecordModal not found"
    modal_chunk = html[modal_start:modal_start + 2000]
    for outcome in ("win", "loss", "draw"):
        assert f'data-outcome="{outcome}"' in modal_chunk, (
            f"outcome button '{outcome}' not found in quickRecordModal"
        )


def test_qr4_opp_input_font_size():
    """QR4: Opponent input font-size is at least 16px (iOS autozoom prevention)."""
    html = _read(INDEX_HTML)
    # Find the input element
    match = re.search(r'id="quickRecordOpp"[^>]*>', html)
    assert match, "quickRecordOpp input not found"
    tag = match.group(0)
    # Check inline style or class — the input has style="font-size:16px"
    assert "font-size:16px" in tag or "font-size: 16px" in tag, (
        "quickRecordOpp input does not have font-size:16px inline — iOS autozoom risk"
    )


def test_qr5_function_defined():
    """QR5: initQuickRecord function defined in app.js."""
    js = _read(APP_JS)
    assert "function initQuickRecord()" in js, (
        "initQuickRecord() function not found in app.js"
    )


def test_qr6_called_from_initp8():
    """QR6: initQuickRecord() is called from within initP8."""
    js = _read(APP_JS)
    # Find initP8 function body
    p8_start = js.find("function initP8()")
    assert p8_start != -1, "initP8 not found"
    # Find initQuickRecord after it, before the next top-level function
    after_p8 = js[p8_start:]
    # Look for the call before the next function definition at the same level
    call_match = re.search(r"\binitQuickRecord\(\)", after_p8)
    assert call_match, "initQuickRecord() not called from initP8"
    # Make sure it appears before the next top-level function definition
    next_fn = re.search(r"^function \w+\(", after_p8[1:], re.MULTILINE)
    if next_fn:
        assert call_match.start() < next_fn.start() + 1, (
            "initQuickRecord() call found after initP8 ends — not inside initP8"
        )


def test_qr7_css_modal_exists():
    """QR7: quick-record modal CSS class present in styles.css."""
    css = _read(STYLES_CSS)
    assert ".quick-record-modal" in css, (
        ".quick-record-modal CSS class not found in styles.css"
    )
