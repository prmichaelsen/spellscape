"""
Static tests for performance-by-version chart (Phase 2+).
Tests: PF1–PF8
"""
import re
from pathlib import Path

ROOT = Path(__file__).parent.parent

def read(name):
    return (ROOT / name).read_text()

HTML = read('index.html')
JS   = read('app.js')
CSS  = read('styles.css')


def test_PF1_perf_btn_in_html():
    """PF1: historyPerfBtn button exists in index.html."""
    assert 'id="historyPerfBtn"' in HTML, \
        'historyPerfBtn button missing from index.html'


def test_PF2_perf_row_in_html():
    """PF2: historyPerfRow div exists in index.html."""
    assert 'id="historyPerfRow"' in HTML, \
        'historyPerfRow div missing from index.html'


def test_PF3_perf_chart_css_present():
    """PF3: .perf-chart CSS class is defined in styles.css."""
    assert '.perf-chart' in CSS, '.perf-chart CSS missing'


def test_PF4_perf_chart_row_css_present():
    """PF4: .perf-chart-row CSS class is defined in styles.css."""
    assert '.perf-chart-row' in CSS, '.perf-chart-row CSS missing'


def test_PF5_render_performance_section_defined():
    """PF5: _renderPerformanceSection function is defined in app.js."""
    assert '_renderPerformanceSection' in JS, \
        '_renderPerformanceSection not defined in app.js'


def test_PF6_render_perf_chart_row_defined():
    """PF6: _renderPerfChartRow function is defined in app.js."""
    assert '_renderPerfChartRow' in JS, \
        '_renderPerfChartRow not defined in app.js'


def test_PF7_load_and_show_performance_defined():
    """PF7: _loadAndShowPerformance function is defined in app.js."""
    assert '_loadAndShowPerformance' in JS, \
        '_loadAndShowPerformance not defined in app.js'


def test_PF8_performance_api_call_in_js():
    """PF8: /api/decks/:id/performance endpoint is called in app.js."""
    assert '/performance' in JS, \
        '/api/decks/:id/performance call missing from app.js'


def test_PF9_perf_visible_state_reset_on_panel_open():
    """PF9: _performanceVisible reset appears alongside _matchupsVisible reset."""
    # Both should be reset together — look for them in the same vicinity
    idx_matchup = JS.find('_matchupsVisible = false')
    idx_perf    = JS.find('_performanceVisible = false')
    assert idx_matchup >= 0, '_matchupsVisible reset not found'
    assert idx_perf    >= 0, '_performanceVisible reset not found'
    # They should be within 400 chars of each other (same reset block)
    assert abs(idx_matchup - idx_perf) < 400, \
        '_performanceVisible reset too far from _matchupsVisible reset'
