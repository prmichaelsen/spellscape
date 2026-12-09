"""
Static tests for matchup stacked-bar chart (Phase 2 upgrade).
Tests: MC1–MC6
"""
import re
import sys
from pathlib import Path

ROOT = Path(__file__).parent.parent

def read(name):
    return (ROOT / name).read_text()

HTML = read('index.html')
JS   = read('app.js')
CSS  = read('styles.css')

def test_MC1_matchup_chart_css_present():
    """MC1: .matchup-chart CSS class is defined."""
    assert '.matchup-chart ' in CSS or '.matchup-chart{' in CSS, \
        '.matchup-chart CSS missing'

def test_MC2_matchup_chart_row_css_present():
    """MC2: .matchup-chart-row CSS class is defined."""
    assert '.matchup-chart-row' in CSS, '.matchup-chart-row CSS missing'

def test_MC3_matchup_chart_bars_css_present():
    """MC3: Win/loss/draw bar CSS classes all defined."""
    assert '.matchup-chart-bar-win' in CSS,  '.matchup-chart-bar-win CSS missing'
    assert '.matchup-chart-bar-loss' in CSS, '.matchup-chart-bar-loss CSS missing'
    assert '.matchup-chart-bar-draw' in CSS, '.matchup-chart-bar-draw CSS missing'

def test_MC4_render_matchup_chart_row_defined():
    """MC4: _renderMatchupChartRow function is defined in app.js."""
    assert '_renderMatchupChartRow' in JS, \
        '_renderMatchupChartRow not found in app.js'

def test_MC5_chart_row_uses_bar_wrap():
    """MC5: _renderMatchupChartRow builds matchup-chart-bar-wrap element."""
    assert 'matchup-chart-bar-wrap' in JS, \
        'matchup-chart-bar-wrap not found in app.js'

def test_MC6_chart_uses_grid_layout():
    """MC6: .matchup-chart-row uses CSS grid for layout."""
    # Check the CSS block contains grid
    idx = CSS.find('.matchup-chart-row')
    assert idx >= 0, '.matchup-chart-row not found in CSS'
    block = CSS[idx:idx + 300]
    assert 'grid' in block, \
        '.matchup-chart-row does not use CSS grid'

if __name__ == '__main__':
    tests = [v for k, v in sorted(globals().items()) if k.startswith('test_')]
    passed = failed = 0
    for t in tests:
        try:
            t()
            print(f'  PASS  {t.__doc__}')
            passed += 1
        except AssertionError as e:
            print(f'  FAIL  {t.__doc__}: {e}')
            failed += 1
    print(f'\n{passed} passed, {failed} failed')
    sys.exit(1 if failed else 0)
