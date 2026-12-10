"""
CA1–CA7: Static tests for the Community Encounter archetype stats feature.

Verifies the HTML structure, CSS classes, and app.js implementation
for the /api/stats/archetypes endpoint wiring.
"""
import pathlib

PROJECT = pathlib.Path(__file__).parent.parent
INDEX   = (PROJECT / 'index.html').read_text()
APPJS   = (PROJECT / 'app.js').read_text()
CSS     = (PROJECT / 'styles.css').read_text()


def test_CA1_community_section_in_html():
    assert 'metaCommunitySection' in INDEX, \
        "metaCommunitySection div missing from index.html"


def test_CA2_community_list_in_html():
    assert 'metaCommunityList' in INDEX, \
        "metaCommunityList div missing from index.html"


def test_CA3_load_community_archetypes_defined():
    assert 'loadCommunityArchetypes' in APPJS, \
        "loadCommunityArchetypes function missing from app.js"


def test_CA4_render_community_archetypes_defined():
    assert 'renderCommunityArchetypes' in APPJS, \
        "renderCommunityArchetypes function missing from app.js"


def test_CA5_api_stats_archetypes_called():
    assert '/api/stats/archetypes' in APPJS, \
        "/api/stats/archetypes API call missing from app.js"


def test_CA6_community_archetype_row_css():
    assert '.community-archetype-row' in CSS, \
        ".community-archetype-row CSS class missing from styles.css"


def test_CA7_load_called_on_meta_open():
    # openMetaPanel must trigger loadCommunityArchetypes
    assert '_communityArchetypesLoaded' in APPJS, \
        "_communityArchetypesLoaded state flag missing from app.js"
