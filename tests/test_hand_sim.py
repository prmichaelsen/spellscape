"""
HS1–HS7: Static tests for the Opening Hand Simulator feature.

Verifies the HTML structure, CSS classes, and app.js implementation
for drawing and mulliganing an opening hand.

Run with:
  /mnt/ext/reflection/.venv/bin/python -I -m pytest tests/test_hand_sim.py -v
"""
import pathlib

PROJECT = pathlib.Path(__file__).parent.parent
INDEX   = (PROJECT / 'index.html').read_text()
APPJS   = (PROJECT / 'app.js').read_text()
CSS     = (PROJECT / 'styles.css').read_text()


def test_HS1_draw_hand_button_in_html():
    assert 'drawHandBtn' in INDEX, \
        "drawHandBtn button missing from index.html"


def test_HS2_hand_sim_modal_in_html():
    assert 'handSimModal' in INDEX, \
        "handSimModal div missing from index.html"


def test_HS3_init_hand_sim_defined():
    assert 'initHandSim' in APPJS, \
        "initHandSim function missing from app.js"


def test_HS4_draw_opening_hand_defined():
    assert 'drawOpeningHand' in APPJS, \
        "drawOpeningHand function missing from app.js"


def test_HS5_hand_card_css_class():
    assert '.hand-card' in CSS, \
        ".hand-card CSS class missing from styles.css"


def test_HS6_mulligan_button_in_modal():
    assert 'handMulliganBtn' in INDEX, \
        "handMulliganBtn button missing from handSimModal in index.html"


def test_HS7_hand_sim_gated_phase_9():
    assert 'PHASE >= 9' in APPJS and 'initHandSim' in APPJS, \
        "initHandSim not gated behind PHASE >= 9 in app.js"
