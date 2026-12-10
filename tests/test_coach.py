"""
CO1–CO7: Static tests for the AI Deck Coach feature.

Verifies the HTML structure, CSS classes, app.js implementation, and
API route wiring for the /api/ai/coach endpoint.

Run with:
  /mnt/ext/reflection/.venv/bin/python -I -m pytest tests/test_coach.py -v
"""
import pathlib

PROJECT = pathlib.Path(__file__).parent.parent
INDEX   = (PROJECT / 'index.html').read_text()
APPJS   = (PROJECT / 'app.js').read_text()
CSS     = (PROJECT / 'styles.css').read_text()


def test_CO1_coach_button_in_html():
    assert 'historyCoachBtn' in INDEX, \
        "historyCoachBtn button missing from index.html"


def test_CO2_coach_modal_in_html():
    assert 'coachModal' in INDEX, \
        "coachModal div missing from index.html"


def test_CO3_init_deck_coach_defined():
    assert 'initDeckCoach' in APPJS, \
        "initDeckCoach function missing from app.js"


def test_CO4_open_deck_coach_exposed():
    assert '_openDeckCoach' in APPJS, \
        "window._openDeckCoach not exposed in app.js"


def test_CO5_api_coach_called():
    assert '/api/ai/coach' in APPJS, \
        "/api/ai/coach API call missing from app.js"


def test_CO6_coach_matchup_row_css():
    assert '.coach-matchup-row' in CSS, \
        ".coach-matchup-row CSS class missing from styles.css"


def test_CO7_coach_button_wired_in_history():
    assert 'historyCoachBtn' in APPJS, \
        "historyCoachBtn not referenced in app.js (wire-up missing)"
