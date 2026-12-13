"""
SG1–SG6: Static tests for the Sideboard Guide feature (P9.1).

The sideboard guide takes the user's deck + sideboard and an opponent's
pasted Arena decklist, then calls POST /api/ai/sideboard to return
bring-in / sit-out recommendations with matchup notes.

Run with:
  /mnt/ext/reflection/.venv/bin/python -I -m pytest \
      tests/test_sideboard_guide.py -v
"""
import pathlib

PROJECT = pathlib.Path(__file__).parent.parent
INDEX   = (PROJECT / 'index.html').read_text()
APPJS   = (PROJECT / 'app.js').read_text()
CSS     = (PROJECT / 'styles.css').read_text()


def test_SG1_sbGuideModal_in_html():
    """SG1: sbGuideModal dialog present in index.html."""
    assert 'sbGuideModal' in INDEX, \
        "sbGuideModal missing from index.html"


def test_SG2_sbGuideOpponentList_textarea_in_html():
    """SG2: sbGuideOpponentList textarea present in index.html."""
    assert 'sbGuideOpponentList' in INDEX, \
        "sbGuideOpponentList textarea missing from index.html"


def test_SG3_bringIn_sitOut_containers_in_html():
    """SG3: sbGuideBringIn and sbGuideSitOut result containers present."""
    assert 'sbGuideBringIn' in INDEX, \
        "sbGuideBringIn container missing from index.html"
    assert 'sbGuideSitOut' in INDEX, \
        "sbGuideSitOut container missing from index.html"


def test_SG4_initSideboardGuide_defined_in_appjs():
    """SG4: initSideboardGuide function defined in app.js."""
    assert 'initSideboardGuide' in APPJS, \
        "initSideboardGuide function missing from app.js"


def test_SG5_sb_guide_css_present():
    """SG5: .sb-guide-modal CSS class present in styles.css."""
    assert '.sb-guide-modal' in CSS, \
        ".sb-guide-modal CSS class missing from styles.css"


def test_SG6_browserSbGuideBtn_trigger_in_html():
    """SG6: browserSbGuideBtn trigger button present in index.html."""
    assert 'browserSbGuideBtn' in INDEX, \
        "browserSbGuideBtn trigger button missing from index.html"
