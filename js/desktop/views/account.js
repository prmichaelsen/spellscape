/**
 * Desktop Account view.
 *
 * Sections:
 *  - Profile (username)
 *  - AI usage bar (used / limit)
 *  - Passkeys list (add, remove)
 *  - No email recovery note
 *  - Sign out button
 *
 * @module desktop/views/account
 */

'use strict';

import {
  getSession,
  signOut,
  getAiUsage,
  listPasskeys,
  deletePasskey,
  getPasskeyRegisterOptions,
  verifyPasskeyRegister,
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
    const msg = document.createElement('p');
    msg.className   = 'dsv-account-msg';
    msg.textContent = 'You are not signed in.';
    this._root.appendChild(msg);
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
