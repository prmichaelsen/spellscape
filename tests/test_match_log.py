"""
LG1–LG7: Static tests for the match log feature.

Verifies that the history panel has a Log button and row, the app.js
implementation is wired correctly, and the state is properly reset when
the history panel opens.
"""
import pathlib

PROJECT = pathlib.Path(__file__).parent.parent
INDEX   = (PROJECT / 'index.html').read_text()
APPJS   = (PROJECT / 'app.js').read_text()
CSS     = (PROJECT / 'styles.css').read_text()


def test_LG1_log_button_in_html():
    assert 'historyLogBtn' in INDEX, \
        "historyLogBtn button missing from index.html"


def test_LG2_log_row_in_html():
    assert 'historyLogRow' in INDEX, \
        "historyLogRow div missing from index.html"


def test_LG3_load_and_show_log_defined():
    assert '_loadAndShowLog' in APPJS, \
        "_loadAndShowLog function missing from app.js"


def test_LG4_render_log_section_defined():
    assert '_renderLogSection' in APPJS, \
        "_renderLogSection function missing from app.js"


def test_LG5_results_api_call_in_appjs():
    # The deck-level /results endpoint is called in _loadAndShowLog
    assert "/results`)" in APPJS or "'/results'" in APPJS or '`/api/decks/${deckId}/results`' in APPJS, \
        "/api/decks/:id/results API call missing from app.js"


def test_LG6_match_log_css_present():
    assert '.match-log' in CSS, \
        ".match-log CSS class missing from styles.css"


def test_LG7_log_visible_reset():
    """_logVisible should be reset in the history panel reset block,
    adjacent to _matchupsVisible and _performanceVisible resets."""
    idx = APPJS.find('_matchupsVisible = false')
    assert idx != -1, "_matchupsVisible reset block not found"
    nearby = APPJS[idx:idx + 900]
    assert '_logVisible = false' in nearby, \
        "_logVisible reset not found near _matchupsVisible reset in app.js"
