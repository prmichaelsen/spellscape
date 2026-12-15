"""
PB1–PB6: Static tests for the Price Breakdown modal feature.

Run with:
  /mnt/ext/reflection/.venv/bin/python -I -m pytest \
      tests/test_price_breakdown.py -v
"""
import pathlib

PROJECT = pathlib.Path(__file__).parent.parent
INDEX   = (PROJECT / 'index.html').read_text()
APPJS   = (PROJECT / 'app.js').read_text()
CSS     = (PROJECT / 'styles.css').read_text()


def test_PB1_price_breakdown_modal_in_html():
    """PB1: priceBreakdownModal div present in index.html."""
    assert 'priceBreakdownModal' in INDEX, \
        "priceBreakdownModal missing from index.html"


def test_PB2_price_bd_list_in_html():
    """PB2: priceBdList element present in index.html."""
    assert 'priceBdList' in INDEX, \
        "priceBdList element missing from index.html"


def test_PB3_calc_price_breakdown_defined():
    """PB3: _calcPriceBreakdown helper defined in app.js."""
    assert '_calcPriceBreakdown' in APPJS, \
        "_calcPriceBreakdown function missing from app.js"


def test_PB4_open_price_breakdown_exposed():
    """PB4: window._openPriceBreakdown exposed in app.js."""
    assert '_openPriceBreakdown' in APPJS, \
        "window._openPriceBreakdown missing from app.js"


def test_PB5_price_bd_modal_css_present():
    """PB5: .price-bd-modal CSS class present in styles.css."""
    assert '.price-bd-modal' in CSS, \
        ".price-bd-modal CSS class missing from styles.css"


def test_PB6_more_menu_has_price_breakdown():
    """PB6: 'Price breakdown' item present in the More menu in app.js."""
    assert "'Price breakdown'" in APPJS or '"Price breakdown"' in APPJS, \
        "'Price breakdown' label missing from More menu in app.js"
