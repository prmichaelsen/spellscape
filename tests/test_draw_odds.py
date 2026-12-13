"""
DO1–DO6: Static tests for the Draw Odds feature (hypergeometric
         land probability analysis).

Run with:
  /mnt/ext/reflection/.venv/bin/python -I -m pytest \
      tests/test_draw_odds.py -v
"""
import pathlib

PROJECT = pathlib.Path(__file__).parent.parent
INDEX   = (PROJECT / 'index.html').read_text()
APPJS   = (PROJECT / 'app.js').read_text()
CSS     = (PROJECT / 'styles.css').read_text()


def test_DO1_draw_odds_modal_in_html():
    """DO1: drawOddsModal div present in index.html."""
    assert 'drawOddsModal' in INDEX, \
        "drawOddsModal missing from index.html"


def test_DO2_draw_odds_table_in_html():
    """DO2: drawOddsTable element present in index.html."""
    assert 'drawOddsTable' in INDEX, \
        "drawOddsTable element missing from index.html"


def test_DO3_hypergeom_function_defined():
    """DO3: _hypergeomPMF helper defined in app.js."""
    assert '_hypergeomPMF' in APPJS, \
        "_hypergeomPMF function missing from app.js"


def test_DO4_calc_draw_odds_defined():
    """DO4: _calcDrawOdds function defined in app.js."""
    assert '_calcDrawOdds' in APPJS, \
        "_calcDrawOdds function missing from app.js"


def test_DO5_draw_odds_css_present():
    """DO5: .draw-odds-modal CSS class present in styles.css."""
    assert '.draw-odds-modal' in CSS, \
        ".draw-odds-modal CSS class missing from styles.css"


def test_DO6_more_menu_has_draw_odds():
    """DO6: 'Draw odds' item present in the More menu in app.js."""
    assert "'Draw odds'" in APPJS or '"Draw odds"' in APPJS, \
        "'Draw odds' label missing from More menu in app.js"
