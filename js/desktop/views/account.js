/**
 * Desktop Account view.
 *
 * Signed-out: passkey sign-in + username/password sign-in + create account.
 * Signed-in: profile, AI usage, passkeys list, sign out.
 *
 * @module desktop/views/account
 */

'use strict';

import {
  getSession,
  signOut,
  signInWithPassword,
  registerAccount,
  getAiUsage,
  listPasskeys,
  deletePasskey,
  getPasskeyRegisterOptions,
  verifyPasskeyRegister,
  getPasskeyAuthOptions,
  verifyPasskeyAuth,
} from '../../api.js';

export class AccountView {
  constructor(shell) {
    this.shell = shell;
  }

  render() {
    this._root = document.createElement('div');
    this._root.className = 'dsv-account';

    const session = this.shell.getSession();
    if (!session) {
      this._renderSignedOut();
    } else {
      this._renderSignedIn(session);
    }

    return this._root;
  }

  // ── Signed out ────────────────────────────────────────────────────────────

  _renderSignedOut() {
    this._authView = 'signin';   // 'signin' | 'register'
    this._authRoot = document.createElement('div');
    this._authRoot.className = 'dsv-account-auth';
    this._root.appendChild(this._authRoot);
    this._buildSignInView();
  }

  _buildSignInView() {
    this._authRoot.innerHTML = '';
    this._authView = 'signin';

    const hdr = document.createElement('h2');
    hdr.className   = 'dsv-section-title';
    hdr.textContent = 'Sign in';
    this._authRoot.appendChild(hdr);

    // Passkey button (primary)
    const passkeyBtn = document.createElement('button');
    passkeyBtn.className   = 'btn-primary dsv-auth-passkey-btn';
    passkeyBtn.textContent = 'Sign in with passkey';
    passkeyBtn.addEventListener('click', () => this._doPasskeySignIn(passkeyBtn));

    // Error / status message
    const msg = document.createElement('p');
    msg.className = 'dsv-auth-msg';
    msg.setAttribute('aria-live', 'polite');
    this._authMsg = msg;

    // Divider
    const divider = document.createElement('div');
    divider.className = 'dsv-auth-divider';
    divider.innerHTML = '<span>or</span>';

    // Username/password form
    const form = document.createElement('div');
    form.className = 'dsv-auth-form';

    const unLbl = document.createElement('label');
    unLbl.className   = 'dsv-auth-label';
    unLbl.htmlFor     = 'dsAuthUsername';
    unLbl.textContent = 'Username';

    this._authUsername = document.createElement('input');
    this._authUsername.type        = 'text';
    this._authUsername.id          = 'dsAuthUsername';
    this._authUsername.className   = 'dsv-auth-input';
    this._authUsername.placeholder = 'Username';
    this._authUsername.autocomplete = 'username';

    const pwLbl = document.createElement('label');
    pwLbl.className   = 'dsv-auth-label';
    pwLbl.htmlFor     = 'dsAuthPassword';
    pwLbl.textContent = 'Password';

    this._authPassword = document.createElement('input');
    this._authPassword.type        = 'password';
    this._authPassword.id          = 'dsAuthPassword';
    this._authPassword.className   = 'dsv-auth-input';
    this._authPassword.placeholder = 'Password';
    this._authPassword.autocomplete = 'current-password';

    // Allow Enter to submit
    this._authPassword.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') this._doPasswordSignIn(signInBtn);
    });

    const signInBtn = document.createElement('button');
    signInBtn.className   = 'btn-primary';
    signInBtn.textContent = 'Sign in';
    signInBtn.addEventListener('click', () => this._doPasswordSignIn(signInBtn));

    form.append(unLbl, this._authUsername, pwLbl, this._authPassword, signInBtn);

    // Switch to register
    const switchRow = document.createElement('div');
    switchRow.className = 'dsv-auth-switch';

    const switchLink = document.createElement('button');
    switchLink.className   = 'btn-link';
    switchLink.textContent = 'Create account';
    switchLink.addEventListener('click', () => this._buildRegisterView());
    switchRow.appendChild(switchLink);

    this._authRoot.append(passkeyBtn, msg, divider, form, switchRow);
  }

  _buildRegisterView() {
    this._authRoot.innerHTML = '';
    this._authView = 'register';

    const hdr = document.createElement('h2');
    hdr.className   = 'dsv-section-title';
    hdr.textContent = 'Create account';
    this._authRoot.appendChild(hdr);

    const msg = document.createElement('p');
    msg.className = 'dsv-auth-msg';
    msg.setAttribute('aria-live', 'polite');
    this._authMsg = msg;

    const form = document.createElement('div');
    form.className = 'dsv-auth-form';

    // Username + availability
    const unLbl = document.createElement('label');
    unLbl.className   = 'dsv-auth-label';
    unLbl.htmlFor     = 'dsRegUsername';
    unLbl.textContent = 'Username';

    this._regUsername = document.createElement('input');
    this._regUsername.type        = 'text';
    this._regUsername.id          = 'dsRegUsername';
    this._regUsername.className   = 'dsv-auth-input';
    this._regUsername.placeholder = 'Choose a username';
    this._regUsername.autocomplete = 'username';

    const availEl = document.createElement('span');
    availEl.className = 'dsv-username-avail';

    // Debounced availability check
    let _availTimer = null;
    this._regUsername.addEventListener('input', () => {
      clearTimeout(_availTimer);
      const v = this._regUsername.value.trim();
      if (v.length < 2) { availEl.textContent = ''; availEl.className = 'dsv-username-avail'; return; }
      availEl.textContent = 'Checking…';
      availEl.className = 'dsv-username-avail checking';
      _availTimer = setTimeout(async () => {
        if (this._regUsername.value.trim() !== v) return;
        try {
          const { API_BASE } = await import('../../api.js');
          const res = await window.netFetch(`${API_BASE}/api/auth/is-username-available`, {
            method:  'POST',
            headers: { 'Content-Type': 'application/json' },
            body:    JSON.stringify({ username: v }),
          });
          const data = await res.json();
          if (this._regUsername.value.trim() !== v) return;
          availEl.textContent = data.available ? 'Available' : 'Taken';
          availEl.className   = `dsv-username-avail ${data.available ? 'available' : 'taken'}`;
        } catch (_) {
          availEl.textContent = '';
          availEl.className = 'dsv-username-avail';
        }
      }, 400);
    });

    // Optional password
    const pwLbl = document.createElement('label');
    pwLbl.className   = 'dsv-auth-label';
    pwLbl.htmlFor     = 'dsRegPassword';
    pwLbl.textContent = 'Password (optional — you can sign in with a passkey instead)';

    this._regPassword = document.createElement('input');
    this._regPassword.type        = 'password';
    this._regPassword.id          = 'dsRegPassword';
    this._regPassword.className   = 'dsv-auth-input';
    this._regPassword.placeholder = 'Leave blank to use passkey only';
    this._regPassword.autocomplete = 'new-password';

    const registerBtn = document.createElement('button');
    registerBtn.className   = 'btn-primary';
    registerBtn.textContent = 'Create account';
    registerBtn.addEventListener('click', () => this._doRegister(registerBtn));

    form.append(unLbl, this._regUsername, availEl, pwLbl, this._regPassword, registerBtn);

    // Note about no email
    const noteEl = document.createElement('p');
    noteEl.className   = 'dsv-account-note';
    noteEl.textContent = 'No email required. If you lose all passkeys and your password, account recovery is not possible.';

    // Switch back to sign in
    const switchRow = document.createElement('div');
    switchRow.className = 'dsv-auth-switch';

    const switchLink = document.createElement('button');
    switchLink.className   = 'btn-link';
    switchLink.textContent = '← Sign in';
    switchLink.addEventListener('click', () => this._buildSignInView());
    switchRow.appendChild(switchLink);

    this._authRoot.append(msg, form, noteEl, switchRow);
  }

  // ── Auth actions ──────────────────────────────────────────────────────────

  _setMsg(text, isError = true) {
    if (!this._authMsg) return;
    this._authMsg.textContent = text;
    this._authMsg.className = `dsv-auth-msg${isError ? ' error' : ' ok'}`;
  }

  async _doPasskeySignIn(btn) {
    btn.disabled = true;
    btn.textContent = 'Waiting for passkey…';
    this._setMsg('', false);
    try {
      await window._simpleWebAuthnReady;
      if (!window.startAuthentication) {
        this._setMsg('Passkey library not loaded'); return;
      }
      const opts = await getPasskeyAuthOptions();
      if (opts.error) { this._setMsg(opts.error); return; }

      let cred;
      try {
        cred = await window.startAuthentication({ optionsJSON: opts.options });
      } catch (e) {
        if (e.name === 'NotAllowedError') {
          // No passkey registered on this device, or the user cancelled.
          this._setMsg(
            'No passkey found for this account on this device. ' +
            'Sign in with your password, then add a passkey in Account.',
          );
        } else {
          this._setMsg(e.message || 'Passkey sign-in failed');
        }
        return;
      }

      const r = await verifyPasskeyAuth(cred);
      if (r.error) { this._setMsg(r.error); return; }

      await this._onAuthSuccess();
    } finally {
      btn.disabled = false;
      btn.textContent = 'Sign in with passkey';
    }
  }

  async _doPasswordSignIn(btn) {
    const username = this._authUsername?.value.trim();
    const password = this._authPassword?.value;
    if (!username) { this._setMsg('Enter a username'); return; }
    if (!password) { this._setMsg('Enter a password'); return; }
    btn.disabled = true;
    btn.textContent = 'Signing in…';
    this._setMsg('', false);
    try {
      const r = await signInWithPassword(username, password);
      if (r.error) { this._setMsg(r.error || 'Sign-in failed'); return; }
      await this._onAuthSuccess();
    } finally {
      btn.disabled = false;
      btn.textContent = 'Sign in';
    }
  }

  async _doRegister(btn) {
    const username = this._regUsername?.value.trim();
    const password = this._regPassword?.value || '';
    if (!username) { this._setMsg('Choose a username'); return; }
    if (username.length < 2) { this._setMsg('Username too short (min 2 chars)'); return; }
    btn.disabled = true;
    btn.textContent = 'Creating account…';
    this._setMsg('', false);
    try {
      const r = await registerAccount(username, password || undefined);
      if (r.error) { this._setMsg(r.error || 'Registration failed'); return; }

      // After registration, offer a passkey if the browser supports it
      if (window.PublicKeyCredential) {
        this._setMsg('Account created! Adding a passkey for fast sign-in…', false);
        try {
          await window._simpleWebAuthnReady;
          if (window.startRegistration) {
            const opts = await getPasskeyRegisterOptions();
            if (!opts.error) {
              const cred = await window.startRegistration({ optionsJSON: opts.options });
              await verifyPasskeyRegister(cred);
            }
          }
        } catch (_) { /* passkey registration is optional */ }
      }

      await this._onAuthSuccess();
    } finally {
      btn.disabled = false;
      btn.textContent = 'Create account';
    }
  }

  async _onAuthSuccess() {
    const session = await getSession();
    if (session) {
      this.shell.setSession(session);
      this._root.innerHTML = '';
      this._renderSignedIn(session);
    } else {
      this._setMsg('Signed in — please reload if the page looks wrong.', false);
    }
  }

  // ── Signed in ─────────────────────────────────────────────────────────────

  _renderSignedIn(session) {
    // Header
    const hdr = document.createElement('div');
    hdr.className = 'dsv-account-header';
    hdr.innerHTML = '<h2 class="dsv-section-title">Account</h2>';
    this._root.appendChild(hdr);

    // Profile card
    const profileCard = document.createElement('div');
    profileCard.className = 'dsv-account-card';

    const avatarEl = document.createElement('div');
    avatarEl.className = 'dsv-account-avatar';
    avatarEl.setAttribute('aria-hidden', 'true');
    // Hand / user icon
    avatarEl.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"
      viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"
      stroke-linecap="round" stroke-linejoin="round">
      <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/>
      <circle cx="12" cy="7" r="4"/>
    </svg>`;

    const profileInfo = document.createElement('div');
    profileInfo.className = 'dsv-account-profile-info';

    const usernameEl = document.createElement('div');
    usernameEl.className   = 'dsv-account-username';
    usernameEl.textContent = session.username || session.user?.username || 'User';

    const taglineEl = document.createElement('div');
    taglineEl.className   = 'dsv-account-tagline';
    taglineEl.textContent = 'Spellscape account';

    profileInfo.append(usernameEl, taglineEl);
    profileCard.append(avatarEl, profileInfo);
    this._root.appendChild(profileCard);

    // AI usage section (async load)
    this._aiSection = document.createElement('div');
    this._aiSection.className = 'dsv-account-section';
    this._aiSection.innerHTML = '<h3 class="dsv-account-section-title">AI usage</h3>';
    this._root.appendChild(this._aiSection);

    const aiLoading = document.createElement('div');
    aiLoading.className   = 'dsv-loading';
    aiLoading.textContent = 'Loading…';
    this._aiSection.appendChild(aiLoading);

    getAiUsage().then(usage => {
      aiLoading.remove();
      this._renderAiUsage(usage);
    }).catch(() => {
      aiLoading.textContent = 'Could not load usage.';
    });

    // Passkeys section
    this._passkeySection = document.createElement('div');
    this._passkeySection.className = 'dsv-account-section';
    const passHdr = document.createElement('div');
    passHdr.className = 'dsv-account-section-row';

    const passTitleEl = document.createElement('h3');
    passTitleEl.className   = 'dsv-account-section-title';
    passTitleEl.textContent = 'Passkeys';

    const addPasskeyBtn = document.createElement('button');
    addPasskeyBtn.className   = 'btn-ghost';
    addPasskeyBtn.textContent = 'Add passkey';
    addPasskeyBtn.addEventListener('click', () => this._addPasskey());

    passHdr.append(passTitleEl, addPasskeyBtn);
    this._passkeySection.appendChild(passHdr);
    this._root.appendChild(this._passkeySection);

    this._passkeyList = document.createElement('div');
    this._passkeyList.className = 'dsv-passkey-list';
    this._passkeySection.appendChild(this._passkeyList);

    this._loadPasskeys();

    // No email recovery note
    const noteEl = document.createElement('p');
    noteEl.className = 'dsv-account-note';
    noteEl.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14"
      viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"
      stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="10"/>
      <line x1="12" y1="8" x2="12" y2="12"/>
      <line x1="12" y1="16" x2="12.01" y2="16"/>
    </svg>
    Spellscape accounts do not use email — if you lose all your passkeys,
    account recovery is not possible. Keep at least two passkeys registered.`;
    this._root.appendChild(noteEl);

    // Sign out
    const signOutSection = document.createElement('div');
    signOutSection.className = 'dsv-account-section';

    const signOutBtn = document.createElement('button');
    signOutBtn.className   = 'btn-ghost dsv-signout-btn';
    signOutBtn.textContent = 'Sign out';
    signOutBtn.addEventListener('click', () => this._signOut());

    signOutSection.appendChild(signOutBtn);
    this._root.appendChild(signOutSection);
  }

  // ── AI usage bar ──────────────────────────────────────────────────────────

  _renderAiUsage(usage) {
    if (!usage) return;

    const used  = usage.used  ?? usage.queries_used     ?? 0;
    const limit = usage.limit ?? usage.queries_limit     ?? usage.total ?? 100;
    const pct   = limit > 0 ? Math.min(100, Math.round((used / limit) * 100)) : 0;

    const bar = document.createElement('div');
    bar.className = 'dsv-ai-usage-bar';

    const labelRow = document.createElement('div');
    labelRow.className = 'dsv-ai-usage-label';
    labelRow.innerHTML = `<span>${used} of ${limit} AI queries used</span><span>${pct}%</span>`;

    const track = document.createElement('div');
    track.className = 'dsv-ai-usage-track';

    const fill = document.createElement('div');
    fill.className = 'dsv-ai-usage-fill';
    fill.style.width = `${pct}%`;
    if (pct >= 90) fill.classList.add('usage-high');
    else if (pct >= 70) fill.classList.add('usage-mid');

    track.appendChild(fill);
    bar.append(labelRow, track);
    this._aiSection.appendChild(bar);

    if (usage.resets_at) {
      const resetEl = document.createElement('div');
      resetEl.className   = 'dsv-ai-usage-reset';
      resetEl.textContent = `Resets ${new Date(usage.resets_at).toLocaleDateString()}`;
      this._aiSection.appendChild(resetEl);
    }
  }

  // ── Passkeys ──────────────────────────────────────────────────────────────

  async _loadPasskeys() {
    const session = this.shell.getSession();
    if (!session) return;

    this._passkeyList.innerHTML = '';
    const loading = document.createElement('div');
    loading.className   = 'dsv-loading';
    loading.textContent = 'Loading passkeys…';
    this._passkeyList.appendChild(loading);

    try {
      const keys = await listPasskeys();
      loading.remove();
      if (!keys.length) {
        const empty = document.createElement('p');
        empty.className   = 'dsv-empty-msg';
        empty.textContent = 'No passkeys registered.';
        this._passkeyList.appendChild(empty);
        return;
      }
      for (const key of keys) {
        this._passkeyList.appendChild(this._makePasskeyRow(key));
      }
    } catch (err) {
      loading.textContent = 'Could not load passkeys: ' + err.message;
    }
  }

  _makePasskeyRow(key) {
    const row = document.createElement('div');
    row.className = 'dsv-passkey-row';

    // Icon: key SVG
    const icon = document.createElement('span');
    icon.className = 'dsv-passkey-icon';
    icon.setAttribute('aria-hidden', 'true');
    icon.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"
      viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"
      stroke-linecap="round" stroke-linejoin="round">
      <circle cx="7.5" cy="15.5" r="5.5"/>
      <path d="M21 2l-9.6 9.6"/>
      <path d="M15.5 7.5l3 3L22 7l-3-3"/>
    </svg>`;

    const nameEl = document.createElement('div');
    nameEl.className = 'dsv-passkey-name';

    const displayName = document.createElement('span');
    displayName.className   = 'dsv-passkey-display-name';
    displayName.textContent = key.name || key.credential_id?.slice(0, 12) + '…' || 'Passkey';

    const dateEl = document.createElement('span');
    dateEl.className   = 'dsv-passkey-date';
    dateEl.textContent = key.created_at
      ? `Added ${new Date(key.created_at).toLocaleDateString()}`
      : '';

    nameEl.append(displayName, dateEl);

    const removeBtn = document.createElement('button');
    removeBtn.className   = 'btn-ghost dsv-passkey-remove-btn';
    removeBtn.setAttribute('aria-label', `Remove passkey ${displayName.textContent}`);
    removeBtn.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14"
      viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"
      stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <line x1="18" y1="6" x2="6" y2="18"/>
      <line x1="6" y1="6" x2="18" y2="18"/>
    </svg>`;
    removeBtn.addEventListener('click', () => this._removePasskey(key));

    row.append(icon, nameEl, removeBtn);
    return row;
  }

  async _addPasskey() {
    if (!window.PublicKeyCredential) {
      alert('Your browser does not support passkeys.');
      return;
    }
    try {
      const opts = await getPasskeyRegisterOptions();
      const cred = await navigator.credentials.create({
        publicKey: opts,
      });
      await verifyPasskeyRegister(cred);
      await this._loadPasskeys();
    } catch (err) {
      if (err.name !== 'NotAllowedError') {
        alert('Failed to add passkey: ' + (err.message || err));
      }
    }
  }

  async _removePasskey(key) {
    if (!confirm('Remove this passkey? You will lose access if this is your only passkey.')) {
      return;
    }
    try {
      await deletePasskey(key.id || key.credential_id);
      await this._loadPasskeys();
    } catch (err) {
      alert('Failed to remove passkey: ' + err.message);
    }
  }

  // ── Sign out ──────────────────────────────────────────────────────────────

  async _signOut() {
    if (!confirm('Sign out?')) return;
    try {
      await signOut();
      this.shell.setSession(null);
      // Re-render as signed out
      this._root.innerHTML = '';
      this._renderSignedOut();
    } catch (err) {
      alert('Sign out failed: ' + err.message);
    }
  }
}
