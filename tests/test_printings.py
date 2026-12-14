"""
PR1–PR6: Static tests for the Other Printings feature in the card
         preview detail panel.

Run with:
  /mnt/ext/reflection/.venv/bin/python -I -m pytest \
      tests/test_printings.py -v
"""
import pathlib

PROJECT = pathlib.Path(__file__).parent.parent
APPJS   = (PROJECT / 'app.js').read_text()
CSS     = (PROJECT / 'styles.css').read_text()


def test_PR1_prints_section_css():
    """PR1: .pd-prints-section CSS class present in styles.css."""
    assert '.pd-prints-section' in CSS, \
        ".pd-prints-section CSS class missing from styles.css"


def test_PR2_prints_load_btn_css():
    """PR2: .pd-prints-load-btn CSS class present in styles.css."""
    assert '.pd-prints-load-btn' in CSS, \
        ".pd-prints-load-btn CSS class missing from styles.css"


def test_PR3_print_entry_css():
    """PR3: .pd-print-entry CSS class present in styles.css."""
    assert '.pd-print-entry' in CSS, \
        ".pd-print-entry CSS class missing from styles.css"


def test_PR4_render_printings_defined():
    """PR4: _renderPrintings function defined in app.js."""
    assert '_renderPrintings' in APPJS, \
        "_renderPrintings function missing from app.js"


def test_PR5_printings_cache_declared():
    """PR5: _printingsCache declared in app.js."""
    assert '_printingsCache' in APPJS, \
        "_printingsCache missing from app.js"


def test_PR6_other_printings_header():
    """PR6: 'Other Printings' section header text present in app.js."""
    assert "'Other Printings'" in APPJS or '"Other Printings"' in APPJS, \
        "'Other Printings' section header missing from app.js"
