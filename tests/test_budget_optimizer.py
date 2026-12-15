"""
BO1–BO6: Static tests for the Budget Optimizer modal feature.

Run with:
  /mnt/ext/reflection/.venv/bin/python -I -m pytest \
      tests/test_budget_optimizer.py -v
"""
import pathlib

PROJECT = pathlib.Path(__file__).parent.parent
INDEX   = (PROJECT / 'index.html').read_text()
APPJS   = (PROJECT / 'app.js').read_text()
CSS     = (PROJECT / 'styles.css').read_text()


def test_BO1_budget_optimizer_modal_in_html():
    """BO1: budgetOptimizerModal div present in index.html."""
    assert 'budgetOptimizerModal' in INDEX, \
        "budgetOptimizerModal missing from index.html"


def test_BO2_budget_opt_input_in_html():
    """BO2: budgetOptInput element present in index.html."""
    assert 'budgetOptInput' in INDEX, \
        "budgetOptInput missing from index.html"


def test_BO3_fetch_printings_for_optimizer_defined():
    """BO3: _fetchPrintingsForOptimizer helper defined in app.js."""
    assert '_fetchPrintingsForOptimizer' in APPJS, \
        "_fetchPrintingsForOptimizer function missing from app.js"


def test_BO4_open_budget_optimizer_exposed():
    """BO4: window._openBudgetOptimizer exposed in app.js."""
    assert '_openBudgetOptimizer' in APPJS, \
        "window._openBudgetOptimizer missing from app.js"


def test_BO5_budget_opt_modal_css_present():
    """BO5: .budget-opt-modal CSS class present in styles.css."""
    assert '.budget-opt-modal' in CSS, \
        ".budget-opt-modal CSS class missing from styles.css"


def test_BO6_more_menu_has_budget_optimizer():
    """BO6: 'Budget optimizer' item present in the More menu in app.js."""
    assert "'Budget optimizer'" in APPJS or '"Budget optimizer"' in APPJS, \
        "'Budget optimizer' label missing from More menu in app.js"
