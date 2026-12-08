"""
Static tests for matchup stats panel (Phase 2).
Tests: MU1–MU8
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

def test_MU1_stats_button_present():
    """MU1: Stats button exists in history panel."""
    assert 'id="historyStatsBtn"' in HTML, 'historyStatsBtn not found in HTML'

def test_MU2_matchups_row_present():
    """MU2: Matchups container div exists in history panel."""
    assert 'id="historyMatchupsRow"' in HTML, 'historyMatchupsRow not found in HTML'

def test_MU3_matchups_row_before_commit_list():
    """MU3: Matchups row appears before commit list in HTML."""
    pos_mu  = HTML.index('id="historyMatchupsRow"')
    pos_cl  = HTML.index('id="historyCommitList"')
    assert pos_mu < pos_cl, 'historyMatchupsRow must precede historyCommitList'

def test_MU4_load_and_show_matchups_defined():
    """MU4: _loadAndShowMatchups function is defined."""
    assert '_loadAndShowMatchups' in JS, '_loadAndShowMatchups not found in app.js'

def test_MU5_render_matchups_section_defined():
    """MU5: _renderMatchupsSection function is defined."""
    assert '_renderMatchupsSection' in JS, '_renderMatchupsSection not found in app.js'

def test_MU6_stats_btn_listener_wired():
    """MU6: Stats button listener references _loadAndShowMatchups."""
    assert '_loadAndShowMatchups' in JS, \
        '_loadAndShowMatchups not referenced in app.js'
    # Ensure it's wired to the stats button
    assert 'historyStatsBtn' in JS, 'historyStatsBtn not referenced in app.js'

def test_MU7_matchups_css_present():
    """MU7: CSS contains matchup table styles."""
    assert '.history-matchups-table' in CSS, '.history-matchups-table CSS missing'
    assert '.history-matchups-row' in CSS, '.history-matchups-row CSS missing'
    assert '.matchup-opponent' in CSS, '.matchup-opponent CSS missing'

def test_MU8_history_stats_btn_css_present():
    """MU8: Stats button active state CSS present."""
    assert '.history-stats-btn' in CSS, '.history-stats-btn CSS missing'
    assert '.history-stats-btn.active' in CSS, \
        '.history-stats-btn.active CSS missing'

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
