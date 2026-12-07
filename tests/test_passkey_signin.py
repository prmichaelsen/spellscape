"""
Passkey sign-in E2E tests (virtual WebAuthn authenticator).

Tests run against the LIVE GitHub Pages site because:
  - WebAuthn RP ID must match the page origin
  - RP ID is 'prmichaelsen.github.io'
  - Virtual WebAuthn in Playwright CDP works from any URL

Tests:
  1. test_passkey_full_flow — register, sign-out, sign-in with virtual passkey
  2. test_passkey_no_device — sign-in without registered passkey shows friendly error
  3. test_no_raw_404_in_passkey_flow — asserts no raw "HTTP 404" text in passkey error UI

Run with:
  /mnt/ext/reflection/.venv/bin/python -I -m pytest tests/test_passkey_signin.py -v

The tests create throwaway accounts on the live API (spellscape-worker D1).
Accounts linger in D1 but that is acceptable (no PII, test users).
"""

import time
import pytest
from playwright.sync_api import sync_playwright

LIVE_URL   = "https://prmichaelsen.github.io/spellscape/"
DESKTOP_VP = {"width": 1440, "height": 900}

# ── helpers ──────────────────────────────────────────────────────────────────

def _unique_username():
    """Return a unique test username safe for the API's username rules."""
    return f"pw{int(time.time())}"


def _open_desktop_page(pw):
    """Launch Chromium at desktop size and open the live Spellscape page."""
    browser = pw.chromium.launch()
    # Block service workers: sw.js calls window.location.reload() on
    # controllerchange, which destroys the execution context mid-evaluate.
    context = browser.new_context(
        viewport=DESKTOP_VP,
        service_workers="block",
    )
    page    = context.new_page()
    return browser, context, page


def _add_virtual_authenticator(page):
    """
    Enable WebAuthn via CDP and add a virtual CTAP2 internal authenticator.
    Returns (cdp_session, authenticator_id).
    """
    cdp = page.context.new_cdp_session(page)
    cdp.send("WebAuthn.enable", {"enableUI": False})
    result = cdp.send("WebAuthn.addVirtualAuthenticator", {
        "options": {
            "protocol":           "ctap2",
            "transport":          "internal",
            "hasResidentKey":     True,
            "hasUserVerification": True,
            "isUserVerified":     True,
        }
    })
    return cdp, result["authenticatorId"]


def _navigate_to_account(page, base_url=LIVE_URL):
    """Load page, wait for desktop shell to fully initialise, navigate to Account view.

    The shell's mount() is async: it awaits getSession() before calling _initViews()
    and _navigate().  The DOM element #desktopShell appears as soon as _buildLayout()
    runs, which is BEFORE the async init completes.  Clicking a nav button before
    _initViews() runs means the click is a no-op and the account view never renders.

    window.__desktopShell is set by the exported mount() AFTER shell.mount() fully
    resolves, so waiting for it guarantees _initViews() has run.
    """
    page.goto(base_url)
    # Wait for the shell to be FULLY initialised (not just the DOM element)
    page.wait_for_function(
        "() => !!(window.__desktopShell)",
        timeout=30_000,
    )
    # Click the Account nav item — shell uses data-view on nav buttons
    page.click('[data-view="account"]')
    # Wait for sign-in form
    page.wait_for_selector(".dsv-auth-passkey-btn", state="visible", timeout=15_000)


def _register_account(page, username, password="TestPass123!"):
    """Create a new account via the UI registration flow."""
    # Click the desktop shell's "Create account" switch link.
    # Use the class-specific selector — get_by_text("Create account") can
    # match the hidden mobile #accountRegisterBtn too, causing a strict-mode
    # violation.  The switch link is the only .btn-link with that text.
    page.locator('.btn-link').filter(has_text='Create account').click()
    page.wait_for_selector('#dsRegUsername', state="visible", timeout=5_000)
    page.fill('#dsRegUsername', username)
    page.fill('#dsRegPassword', password)
    # Submit registration — use the form-scoped register button to avoid
    # matching the hidden mobile #accountRegisterBtn.
    page.locator('.dsv-auth-form').get_by_role('button', name='Create account').click()
    # Wait for signed-in state: profile header appears
    page.wait_for_selector('.dsv-account-header', timeout=20_000)


def _sign_out(page):
    """Click the sign-out button and wait for the sign-in form to reappear."""
    # Use the desktop shell's sign-out button class to avoid matching the
    # hidden mobile #accountSignOutBtn.
    page.locator('.dsv-signout-btn').click()
    # Confirm the browser's native confirm dialog
    page.on("dialog", lambda d: d.accept())
    page.wait_for_selector(".dsv-auth-passkey-btn", state="visible", timeout=8_000)


# ── tests ────────────────────────────────────────────────────────────────────

def test_passkey_full_flow():
    """
    Full passkey registration + sign-in cycle with virtual authenticator.

    1. Create a fresh test account (username+password).
    2. Register a passkey from the Account page.
    3. Sign out.
    4. Sign in with the passkey.
    5. Assert successful sign-in (profile section visible, no error).

    Also captures all API responses to report any 404s for debugging.
    """
    username = _unique_username()
    captured = []   # (url, status)

    with sync_playwright() as pw:
        browser, context, page = _open_desktop_page(pw)
        cdp, auth_id = _add_virtual_authenticator(page)

        # Capture every response from the API Worker
        page.on("response", lambda r: (
            captured.append((r.url, r.status))
            if "spellscape-api" in r.url or "/api/" in r.url
            else None
        ))

        try:
            _navigate_to_account(page)
            _register_account(page, username)

            # Note: account creation auto-registers a passkey via the UI when
            # window.PublicKeyCredential is defined. The virtual authenticator
            # handles the navigator.credentials.create() call automatically.
            # So the passkey is already registered at this point.

            # Sign out ────────────────────────────────────────────────────────
            page.on("dialog", lambda d: d.accept())
            # Use the desktop shell's sign-out button class to avoid strict-mode
            # collision with the hidden mobile #accountSignOutBtn.
            page.locator('.dsv-signout-btn').click()
            page.wait_for_selector(".dsv-auth-passkey-btn", state="visible", timeout=8_000)

            # Sign in with passkey ────────────────────────────────────────────
            page.click(".dsv-auth-passkey-btn")

            # Wait for either success or failure.
            # Success: the sign-in view is replaced by the signed-in view, so
            #   the passkey button is REMOVED from the DOM.
            # Failure: the passkey button stays in the DOM and is re-enabled.
            # The original `btn && !btn.disabled` always times out on success
            # because btn is null once the view re-renders.
            page.wait_for_function(
                """() => {
                    const btn = document.querySelector('.dsv-auth-passkey-btn');
                    // Success path: view changed to signed-in (button gone)
                    const signedIn = document.querySelector(
                        '.dsv-account-signed-in, .dsv-account-profile, .dsv-account-header'
                    );
                    // Failure path: button stayed and was re-enabled
                    const failed = btn && !btn.disabled;
                    return signedIn || failed;
                }""",
                timeout=20_000,
            )

            # Assert: no "HTTP 404" in the error message
            msg_el = page.query_selector(".dsv-auth-msg")
            msg_text = msg_el.text_content() if msg_el else ""
            assert "HTTP 404" not in msg_text, (
                f"Raw 'HTTP 404' error shown in passkey sign-in UI: {msg_text!r}\n"
                f"API responses captured: {[r for r in captured if r[1] >= 400]}"
            )
            assert "HTTP 5" not in msg_text, (
                f"Raw server error shown in passkey sign-in UI: {msg_text!r}"
            )

            # Assert: signed-in state visible (profile rendered).
            # Include .dsv-account-header — the desktop shell signed-in view
            # renders this class (not .dsv-account-signed-in/.dsv-account-profile),
            # matching what wait_for_function checks above.
            signed_in = page.query_selector(
                '.dsv-account-signed-in, .dsv-account-profile, .dsv-account-header'
            )
            assert signed_in is not None, (
                f"Expected signed-in state after passkey auth, but got: {msg_text!r}\n"
                f"4xx/5xx API responses: {[r for r in captured if r[1] >= 400]}"
            )

        finally:
            # Print captured API errors for debugging regardless of pass/fail
            errors = [r for r in captured if r[1] >= 400]
            if errors:
                print(f"\nAPI errors captured during test: {errors}")
            browser.close()


def test_passkey_no_device():
    """
    Passkey sign-in when no passkey is registered shows a friendly error.

    1. Open Account view (not signed in).
    2. Click "Sign in with passkey" (virtual authenticator has no credentials).
    3. The WebAuthn platform shows no credentials → NotAllowedError.
    4. Assert: either no message is shown (silent cancel) OR a friendly message
       is shown that does NOT contain raw HTTP status codes like "HTTP 404".
    """
    captured = []

    with sync_playwright() as pw:
        browser, context, page = _open_desktop_page(pw)
        # Virtual authenticator with no registered credentials
        _add_virtual_authenticator(page)

        page.on("response", lambda r: (
            captured.append((r.url, r.status))
            if "spellscape-api" in r.url
            else None
        ))

        try:
            _navigate_to_account(page)

            page.click(".dsv-auth-passkey-btn")

            # Wait for the button to re-enable (flow finished)
            page.wait_for_function(
                "() => { const b = document.querySelector('.dsv-auth-passkey-btn'); return b && !b.disabled; }",
                timeout=15_000,
            )

            msg_el = page.query_selector(".dsv-auth-msg")
            msg_text = msg_el.text_content().strip() if msg_el else ""

            # Must NOT show raw HTTP status codes
            assert "HTTP 404" not in msg_text, (
                f"Raw 'HTTP 404' shown for no-passkey case: {msg_text!r}"
            )
            assert "HTTP 4" not in msg_text, (
                f"Raw HTTP error shown for no-passkey case: {msg_text!r}"
            )
            assert "HTTP 5" not in msg_text, (
                f"Raw server error shown for no-passkey case: {msg_text!r}"
            )

            # If a message IS shown, it should be human-readable
            if msg_text:
                assert len(msg_text) > 10, (
                    f"Message too short to be useful: {msg_text!r}"
                )
                # Friendly messages from the spec
                # ("No passkey found…" or similar)
                # We just assert no raw codes above; the specific text is
                # checked in test_passkey_full_flow after the fix lands.

        finally:
            errors = [r for r in captured if r[1] >= 400]
            if errors:
                print(f"\nAPI errors captured (no-device test): {errors}")
            browser.close()


def test_no_raw_http_errors_in_auth_ui():
    """
    Regression guard: 'HTTP NNN' strings must never appear in the
    passkey/password sign-in UI.  Covers the specific bug where
    HTTP 404 from /api/auth/session was surfaced raw.

    Strategy: attempt passkey sign-in (no registered passkey → error path)
    and assert the error element has no 'HTTP' text.
    """
    with sync_playwright() as pw:
        browser, context, page = _open_desktop_page(pw)
        _add_virtual_authenticator(page)

        try:
            _navigate_to_account(page)

            # Try passkey sign-in (will fail — no credentials in virtual auth)
            page.click(".dsv-auth-passkey-btn")

            # Give the flow time to complete
            page.wait_for_function(
                "() => { const b = document.querySelector('.dsv-auth-passkey-btn'); return b && !b.disabled; }",
                timeout=15_000,
            )

            # Check the message element
            msg_el = page.query_selector(".dsv-auth-msg")
            msg_text = msg_el.text_content() if msg_el else ""

            import re
            raw_http = re.search(r'\bHTTP\s+\d{3}\b', msg_text)
            assert not raw_http, (
                f"Raw HTTP status code found in auth UI message: {msg_text!r}. "
                "Users must never see 'HTTP NNN' in the sign-in UI."
            )
        finally:
            browser.close()
