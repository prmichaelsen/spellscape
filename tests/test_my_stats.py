"""
Static tests for Personal Stats modal (MS1–MS6).
Checks that all required HTML elements, JS functions, and CSS classes
are present in the source files.
"""

import pathlib, re

ROOT    = pathlib.Path(__file__).parent.parent
HTML    = (ROOT / 'index.html').read_text()
JS      = (ROOT / 'app.js').read_text()
CSS     = (ROOT / 'styles.css').read_text()


def test_ms1_my_stats_btn_in_html():
    """MS1: myStatsBtn present in index.html"""
    assert 'id="myStatsBtn"' in HTML


def test_ms2_my_stats_modal_in_html():
    """MS2: myStatsModal present in index.html"""
    assert 'id="myStatsModal"' in HTML


def test_ms3_load_my_stats_in_js():
    """MS3: loadMyStats function defined in app.js"""
    assert 'function loadMyStats' in JS


def test_ms4_render_my_stats_in_js():
    """MS4: renderMyStats function defined in app.js"""
    assert 'function renderMyStats' in JS


def test_ms5_api_stats_personal_in_js():
    """MS5: /api/stats/personal API call present in app.js"""
    assert '/api/stats/personal' in JS


def test_ms6_my_stats_deck_row_css():
    """MS6: .my-stats-deck-row CSS class present in styles.css"""
    assert '.my-stats-deck-row' in CSS


def test_ms7_init_my_stats_gated_p9():
    """MS7: initMyStats called at PHASE >= 9"""
    assert re.search(r'PHASE\s*>=\s*9.*initMyStats|initMyStats.*PHASE\s*>=\s*9', JS, re.DOTALL)


def test_ms8_my_stats_in_more_menu():
    """MS8: 'My stats' entry present in more menu"""
    assert 'My stats' in JS
