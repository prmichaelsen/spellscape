"""
UP1–UP6: Static tests for the Upgrade Path feature (P9.1).

The upgrade path takes the user's deck and an optional budget ceiling,
then calls POST /api/ai/upgrade to return card-swap suggestions ranked
by value (most impactful per dollar first).

Run with:
  /mnt/ext/reflection/.venv/bin/python -I -m pytest \
      tests/test_upgrade_path.py -v
"""
import pathlib

PROJECT = pathlib.Path(__file__).parent.parent
INDEX   = (PROJECT / 'index.html').read_text()
APPJS   = (PROJECT / 'app.js').read_text()
CSS     = (PROJECT / 'styles.css').read_text()


def test_UP1_upgradeModal_in_html():
    """UP1: upgradeModal dialog present in index.html."""
    assert 'upgradeModal' in INDEX, \
        "upgradeModal missing from index.html"


def test_UP2_upgradeSwaps_container_in_html():
    """UP2: upgradeSwaps result container present in index.html."""
    assert 'upgradeSwaps' in INDEX, \
        "upgradeSwaps container missing from index.html"


def test_UP3_initUpgradePath_defined_in_appjs():
    """UP3: initUpgradePath function defined in app.js."""
    assert 'initUpgradePath' in APPJS, \
        "initUpgradePath function missing from app.js"


def test_UP4_upgrade_swap_css_present():
    """UP4: .upgrade-swap-row CSS class present in styles.css."""
    assert '.upgrade-swap-row' in CSS, \
        ".upgrade-swap-row CSS class missing from styles.css"


def test_UP5_browserUpgradeBtn_trigger_in_html():
    """UP5: browserUpgradeBtn trigger button present in index.html."""
    assert 'browserUpgradeBtn' in INDEX, \
        "browserUpgradeBtn trigger button missing from index.html"


def test_UP6_upgradeArchetype_and_upgradeBudget_inputs_in_html():
    """UP6: upgradeArchetype and upgradeBudget inputs present in index.html."""
    assert 'upgradeArchetype' in INDEX, \
        "upgradeArchetype input missing from index.html"
    assert 'upgradeBudget' in INDEX, \
        "upgradeBudget input missing from index.html"
