/**
 * DesktopShell — full desktop layout (sidebar + content area).
 *
 * Mounts when viewport >= 1024px.  Hides the mobile HTML (#mobileShell),
 * builds desktop HTML dynamically, and manages routing between views.
 *
 * Views: deck | search | mydecks | community | account
 * Right panels: chat (ResizablePanel), stats drawer (ResizablePanel)
 *
 * @module desktop/shell
 */

'use strict';

import { ResizablePanel }     from './components/resizable.js';
import { DeckView }           from './views/deck.js';
import { SearchView }         from './views/search.js';
import { MyDecksView }        from './views/mydecks.js';
import { CommunityView }      from './views/community.js';
import { AccountView }        from './views/account.js';
import { getSession }         from '../api.js';

// ── Nav items ────────────────────────────────────────────────────────────────
const NAV_ITEMS = [
  {
    id:    'deck',
    label: 'Deck',
    icon:  `<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18"
              viewBox="0 0 24 24" fill="none" stroke="currentColor"
              stroke-width="2" stroke-linecap="round" stroke-linejoin="round"
              aria-hidden="true">
              <polygon points="12 2 2 7 12 12 22 7 12 2"/>
              <polyline points="2 17 12 22 22 17"/>
              <polyline points="2 12 12 17 22 12"/>
            </svg>`,
  },
  {
    id:    'search',
    label: 'Card search',
    icon:  `<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18"
              viewBox="0 0 24 24" fill="none" stroke="currentColor"
              stroke-width="2" stroke-linecap="round" stroke-linejoin="round"
              aria-hidden="true">
              <circle cx="11" cy="11" r="8"/>
              <path d="m21 21-4.35-4.35"/>
            </svg>`,
  },
  {
    id:    'mydecks',
    label: 'My decks',
    icon:  `<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18"
              viewBox="0 0 24 24" fill="none" stroke="currentColor"
              stroke-width="2" stroke-linecap="round" stroke-linejoin="round"
              aria-hidden="true">
              <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/>
              <polyline points="14 2 14 8 20 8"/>
              <line x1="16" y1="13" x2="8" y2="13"/>
              <line x1="16" y1="17" x2="8" y2="17"/>
              <line x1="10" y1="9" x2="8" y2="9"/>
            </svg>`,
  },
  {
    id:    'community',
    label: 'Community',
    icon:  `<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18"
              viewBox="0 0 24 24" fill="none" stroke="currentColor"
              stroke-width="2" stroke-linecap="round" stroke-linejoin="round"
              aria-hidden="true">
              <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/>
              <circle cx="9" cy="7" r="4"/>
              <path d="M23 21v-2a4 4 0 0 0-3-3.87"/>
              <path d="M16 3.13a4 4 0 0 1 0 7.75"/>
            </svg>`,
    children: [
      { id: 'community-popular', label: 'Popular',
        icon: `<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13"
          viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"
          stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M12 21s-7-4.4-9.5-9A5.5 5.5 0 0 1 12 6a5.5 5.5 0 0 1 9.5 6c-2.5 4.6-9.5 9-9.5 9z"/>
        </svg>` },
      { id: 'community-recent',  label: 'Recent',
        icon: `<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13"
          viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"
          stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M12 3a9 9 0 1 0 0 18a9 9 0 0 0 0-18zM12 7v5l3 2"/>
        </svg>` },
      { id: 'community-meta',    label: 'Meta',
        icon: `<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13"
          viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"
          stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M8 21h8M12 17v4M7 4h10v5a5 5 0 0 1-10 0zM7 6H4v2a3 3 0 0 0 3 3M17 6h3v2a3 3 0 1 1-3 3"/>
        </svg>` },
      { id: 'community-search',  label: 'Search',
        icon: `<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13"
          viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"
          stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M11 4a7 7 0 1 0 0 14a7 7 0 0 0 0-14zM20 20l-3.5-3.5"/>
        </svg>` },
    ],
  },
];

const NAV_ACCOUNT = {
  id:    'account',
  label: 'Account',
  icon:  `<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18"
            viewBox="0 0 24 24" fill="none" stroke="currentColor"
            stroke-width="2" stroke-linecap="round" stroke-linejoin="round"
            aria-hidden="true">
            <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/>
            <circle cx="12" cy="7" r="4"/>
          </svg>`,
};

// ── Brand icon ───────────────────────────────────────────────────────────────
// Use the shipped favicon (assets/icons/favicon.svg — fanned hand with purple
// left card) instead of a generic hand outline.
const BRAND_ICON_HTML = `<img
  src="assets/icons/favicon.svg"
  alt=""
  aria-hidden="true"
  width="28"
  height="28"
  class="ds-brand-icon"
>`;

// ── Shell class ──────────────────────────────────────────────────────────────
export class DesktopShell {
  constructor() {
    this._currentView  = 'deck';
    this._communityTab = 'popular';
    this._session      = null;
    this._activeDeck   = null;  // { text, parsed, cardMap, name, format, savedId }
    this._deckCount    = 0;
    this._chatOpen     = false;
    this._statsOpen    = false;

    this._views = {};
    this._chatPanel  = null;
    this._statsPanel = null;
  }

  // ── Lifecycle ──────────────────────────────────────────────────────────────

  async mount() {
    // Hide the mobile shell
    const mob = document.getElementById('mobileShell');
    if (mob) mob.hidden = true;

    // Build the desktop layout
    this._buildLayout();

    // Load session
    this._session = await getSession();

    // Initialise views
    this._initViews();

    // Navigate to default view
    this._navigate('deck');

    // Update sidebar badge
    this._refreshDeckBadge();

    // Load deck from URL hash (e.g. shared links)
    this._loadHashDeck();
    window.addEventListener('hashchange', () => this._loadHashDeck());
  }

  // ── Layout ─────────────────────────────────────────────────────────────────

  _buildLayout() {
    // Top-level desktop wrapper
    this.root = document.createElement('div');
    this.root.id        = 'desktopShell';
    this.root.className = 'ds-root';

    // Sidebar
    this.sidebar = document.createElement('nav');
    this.sidebar.className = 'ds-sidebar';
    this.sidebar.setAttribute('aria-label', 'Main navigation');
    this._buildSidebar();

    // Content area (flex: 1)
    this.contentArea = document.createElement('div');
    this.contentArea.className = 'ds-content';

    // Main column (stretches, holds the active view)
    this.mainCol = document.createElement('div');
    this.mainCol.className = 'ds-main-col';

    // Right panels (chat + stats, hidden by default)
    this._chatPanel  = new ResizablePanel({ key: 'chat',  defaultWidth: 360 });
    this._statsPanel = new ResizablePanel({ key: 'stats', defaultWidth: 360 });
    this._chatPanel.el.classList.add('ds-right-panel');
    this._statsPanel.el.classList.add('ds-right-panel');
    this._chatPanel.setVisible(false);
    this._statsPanel.setVisible(false);

    this.contentArea.append(this.mainCol, this._chatPanel.el, this._statsPanel.el);
    this.root.append(this.sidebar, this.contentArea);

    // Card preview overlay (shared)
    this._buildPreviewOverlay();

    document.body.appendChild(this.root);
  }

  _buildSidebar() {
    // Brand
    const brand = document.createElement('div');
    brand.className = 'ds-brand';
    brand.innerHTML = `
      ${BRAND_ICON_HTML}
      <span class="ds-brand-name">Spellscape</span>
    `;
    this.sidebar.appendChild(brand);

    // Nav items
    const nav = document.createElement('ul');
    nav.className = 'ds-nav';
    nav.setAttribute('role', 'list');

    for (const item of NAV_ITEMS) {
      const li = document.createElement('li');
      li.className = 'ds-nav-item';

      const btn = this._makeNavBtn(item);
      li.appendChild(btn);

      // Children (Community sub-items)
      if (item.children) {
        const sub = document.createElement('ul');
        sub.className = 'ds-nav-sub';
        sub.setAttribute('role', 'list');
        sub.hidden = true;

        for (const child of item.children) {
          const cli = document.createElement('li');
          const cbtn = document.createElement('button');
          cbtn.className = 'ds-nav-sub-btn';
          cbtn.dataset.view = child.id;
          cbtn.innerHTML = `
            <span class="ds-nav-sub-icon">${child.icon || ''}</span>
            <span>${child.label}</span>
          `;
          cbtn.addEventListener('click', () => this._navigate(child.id));
          cli.appendChild(cbtn);
          sub.appendChild(cli);
        }
        li.appendChild(sub);
        // Store reference
        btn._subMenu = sub;
      }

      nav.appendChild(li);
    }

    // Divider before Account
    const div = document.createElement('li');
    div.className = 'ds-nav-divider';
    div.setAttribute('role', 'separator');
    nav.appendChild(div);

    // Account
    const accLi = document.createElement('li');
    accLi.className = 'ds-nav-item';
    accLi.appendChild(this._makeNavBtn(NAV_ACCOUNT));
    nav.appendChild(accLi);

    this.sidebar.appendChild(nav);
    this._navEl = nav;
  }

  _makeNavBtn(item) {
    const btn = document.createElement('button');
    btn.className     = 'ds-nav-btn';
    btn.dataset.view  = item.id;
    btn.setAttribute('aria-label', item.label);
    btn.innerHTML = `
      <span class="ds-nav-icon">${item.icon}</span>
      <span class="ds-nav-label">${item.label}</span>
      ${item.id === 'deck'    ? `<span class="ds-nav-badge" id="dsDeckBadge" hidden></span>` : ''}
      ${item.id === 'mydecks' ? `<span class="ds-nav-badge" id="dsMyDecksBadge" hidden></span>` : ''}
      ${item.children         ? `<span class="ds-nav-chevron" aria-hidden="true"></span>` : ''}
    `;
    btn.addEventListener('click', () => {
      if (item.id === 'community' && btn._subMenu) {
        const open = !btn._subMenu.hidden;
        btn._subMenu.hidden = open;
        btn.classList.toggle('sub-open', !open);
      } else {
        this._navigate(item.id);
      }
    });
    return btn;
  }

  _buildPreviewOverlay() {
    this._previewOverlay = document.createElement('div');
    this._previewOverlay.className = 'ds-preview-overlay';
    this._previewOverlay.setAttribute('role', 'dialog');
    this._previewOverlay.setAttribute('aria-modal', 'true');
    this._previewOverlay.setAttribute('aria-label', 'Card preview');
    this._previewOverlay.hidden = true;

    const inner = document.createElement('div');
    inner.className = 'ds-preview-inner';

    this._previewImg = document.createElement('img');
    this._previewImg.className = 'ds-preview-img';
    this._previewImg.setAttribute('draggable', 'false');

    inner.appendChild(this._previewImg);
    this._previewOverlay.appendChild(inner);

    this._previewOverlay.addEventListener('click', () => this.hidePreview());
    this._previewOverlay.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') this.hidePreview();
    });

    document.body.appendChild(this._previewOverlay);
  }

  // ── Hash / URL deck loading ────────────────────────────────────────────────

  /**
   * Decode a deck from the URL hash and load it into the deck view.
   * Hash format: base64(encodeURIComponent(decklistText))  — same as mobile.
   * Falls back to plain decodeURIComponent for legacy links.
   */
  _loadHashDeck() {
    const h = window.location.hash.slice(1);
    if (!h) return;
    let text;
    try { text = decodeURIComponent(atob(h)); }
    catch (e) {
      try { text = decodeURIComponent(h); }
      catch (e2) { return; }
    }
    if (!text || !text.trim()) return;

    const deckView = this._views.deck;
    if (!deckView) return;

    // Switch to deck view, then load
    if (this._currentView !== 'deck') this._navigate('deck');
    deckView.loadFromText(text);
  }

  // ── View management ────────────────────────────────────────────────────────

  _initViews() {
    this._views.deck      = new DeckView(this);
    this._views.search    = new SearchView(this);
    this._views.mydecks   = new MyDecksView(this);
    this._views.community = new CommunityView(this);
    this._views.account   = new AccountView(this);
  }

  _navigate(viewId) {
    // Resolve community sub-views
    let view = viewId;
    let communityTab = null;

    if (viewId.startsWith('community-')) {
      communityTab = viewId.replace('community-', '');
      view = 'community';
    }

    this._currentView = view;
    if (communityTab) this._communityTab = communityTab;

    // Update nav active state
    this._navEl.querySelectorAll('.ds-nav-btn, .ds-nav-sub-btn').forEach(btn => {
      const matches = btn.dataset.view === viewId ||
                      (btn.dataset.view === 'community' && viewId === 'community') ||
                      (btn.dataset.view === view && !communityTab);
      btn.classList.toggle('active', matches);
    });

    // Show/hide sub-menu for community
    const commBtn = this._navEl.querySelector('[data-view="community"]');
    if (commBtn?._subMenu) {
      if (view === 'community') {
        commBtn._subMenu.hidden = false;
        commBtn.classList.add('sub-open');
      }
    }

    // Clear and mount the view
    this.mainCol.innerHTML = '';
    const v = this._views[view];
    if (v) {
      const el = v.render({ communityTab: this._communityTab });
      if (el) this.mainCol.appendChild(el);
    }

    // Chat panel only on deck view
    if (view !== 'deck') {
      this._chatPanel.setVisible(false);
      this._chatOpen = false;
    }
  }

  // ── Chat panel ─────────────────────────────────────────────────────────────

  toggleChat(chatEl) {
    this._chatOpen = !this._chatOpen;
    this._chatPanel.setVisible(this._chatOpen);
    if (this._chatOpen && chatEl) {
      this._chatPanel.setContent(chatEl);
    }
    return this._chatOpen;
  }

  // ── Stats panel ────────────────────────────────────────────────────────────

  openStats(statsEl) {
    this._statsPanel.setContent(statsEl);
    this._statsPanel.setVisible(true);
    this._statsOpen = true;
  }

  closeStats() {
    this._statsPanel.setVisible(false);
    this._statsOpen = false;
  }

  // ── Card preview ───────────────────────────────────────────────────────────

  showPreview(url, name) {
    if (!url) return;
    this._previewImg.src = url;
    this._previewImg.alt = name || '';
    this._previewOverlay.hidden = false;
    document.body.classList.add('modal-open');
  }

  hidePreview() {
    this._previewOverlay.hidden = true;
    document.body.classList.remove('modal-open');
  }

  // ── Shared state ───────────────────────────────────────────────────────────

  setActiveDeck(deck) {
    this._activeDeck = deck;
    this._refreshDeckBadge();
    // If we're not on deck view already, stay where we are
    // (unless explicitly navigating)
  }

  getActiveDeck() {
    return this._activeDeck;
  }

  getSession() {
    return this._session;
  }

  setSession(session) {
    this._session = session;
  }

  _refreshDeckBadge() {
    const badge = document.getElementById('dsDeckBadge');
    if (!badge) return;
    if (this._activeDeck) {
      const count = (this._activeDeck.parsed?.main || [])
        .reduce((s, e) => s + e.qty, 0);
      if (count > 0) {
        badge.textContent = String(count);
        badge.hidden = false;
      } else {
        badge.hidden = true;
      }
    } else {
      badge.hidden = true;
    }
  }

  refreshMyDecksBadge(count) {
    const badge = document.getElementById('dsMyDecksBadge');
    if (!badge) return;
    if (count > 0) {
      badge.textContent = String(count);
      badge.hidden = false;
    } else {
      badge.hidden = true;
    }
  }
}

/** Mount the desktop shell. Called from main.js when viewport >= 1024px. */
export async function mount() {
  const shell = new DesktopShell();
  await shell.mount();
  window.__desktopShell = shell; // debug / test access
}
