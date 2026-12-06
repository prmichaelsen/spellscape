/**
 * Desktop Community view.
 *
 * Tabs: Popular | Recent | Meta | Search
 * Popular/Recent: deck cards with like button, author, colors.
 * Meta: P10 archetype data with share-of-field bars + "Load sample list"
 *   + magic.gg credit.
 * Search: free-text search across shared decks.
 *
 * @module desktop/views/community
 */

'use strict';

import {
  loadCommunityDecks,
  loadSharedDeck,
  loadMetaDecks,
  toggleLike,
} from '../../api.js';
import { parseDecklist }  from '../../parser.js';
import { fetchAllCards }  from '../../api.js';
import { manaSymbol }     from '../../cards.js';

const TABS = [
  { id: 'popular', label: 'Popular' },
  { id: 'recent',  label: 'Recent'  },
  { id: 'meta',    label: 'Meta'    },
  { id: 'search',  label: 'Search'  },
];

export class CommunityView {
  constructor(shell) {
    this.shell = shell;
    this._currentTab  = 'popular';
    this._searchQuery = '';
    this._metaDecks   = null;
  }

  render({ communityTab } = {}) {
    if (communityTab) this._currentTab = communityTab;

    this._root = document.createElement('div');
    this._root.className = 'dsv-community';

    // Header
    const hdr = document.createElement('div');
    hdr.className = 'dsv-community-header';
    hdr.innerHTML = '<h2 class="dsv-section-title">Community</h2>';
    this._root.appendChild(hdr);

    // Tab bar
    const tabBar = document.createElement('div');
    tabBar.className = 'dsv-tab-bar';
    tabBar.setAttribute('role', 'tablist');

    for (const tab of TABS) {
      const btn = document.createElement('button');
      btn.className = 'dsv-tab-btn';
      btn.setAttribute('role', 'tab');
      btn.dataset.tab = tab.id;
      btn.textContent  = tab.label;
      btn.setAttribute('aria-selected', tab.id === this._currentTab ? 'true' : 'false');
      btn.addEventListener('click', () => {
        this._switchTab(tab.id);
      });
      tabBar.appendChild(btn);
    }

    this._root.appendChild(tabBar);

    // Content area
    this._tabContent = document.createElement('div');
    this._tabContent.className = 'dsv-tab-content';
    this._root.appendChild(this._tabContent);

    this._renderTab(this._currentTab);

    return this._root;
  }

  _switchTab(tabId) {
    this._currentTab = tabId;
    this._root.querySelectorAll('.dsv-tab-btn').forEach(btn => {
      const active = btn.dataset.tab === tabId;
      btn.setAttribute('aria-selected', String(active));
      btn.classList.toggle('active', active);
    });
    this._renderTab(tabId);
  }

  _renderTab(tabId) {
    this._tabContent.innerHTML = '';
    switch (tabId) {
      case 'popular': return this._renderFeed('popular');
      case 'recent':  return this._renderFeed('recent');
      case 'meta':    return this._renderMeta();
      case 'search':  return this._renderSearch();
    }
  }

  // ── Popular / Recent feed ─────────────────────────────────────────────────

  async _renderFeed(sort) {
    const loading = this._makeLoading('Loading decks…');
    this._tabContent.appendChild(loading);

    let data;
    try {
      data = await loadCommunityDecks(sort, 1);
    } catch (err) {
      loading.textContent = 'Error loading community decks: ' + err.message;
      return;
    }

    loading.remove();

    const decks = data.decks || data;
    if (!decks.length) {
      const empty = document.createElement('p');
      empty.className   = 'dsv-empty-msg';
      empty.textContent = 'No community decks yet.';
      this._tabContent.appendChild(empty);
      return;
    }

    const grid = document.createElement('div');
    grid.className = 'dsv-community-grid';

    for (const deck of decks) {
      grid.appendChild(this._makeDeckCard(deck));
    }

    this._tabContent.appendChild(grid);

    // Pagination / load more
    if (data.hasMore || (data.total && decks.length < data.total)) {
      let page = 1;
      const moreBtn = document.createElement('button');
      moreBtn.className   = 'btn-ghost dsv-load-more';
      moreBtn.textContent = 'Load more';
      moreBtn.addEventListener('click', async () => {
        page++;
        moreBtn.disabled = true;
        moreBtn.textContent = 'Loading…';
        try {
          const more = await loadCommunityDecks(sort, page);
          const moreDecks = more.decks || more;
          for (const d of moreDecks) grid.appendChild(this._makeDeckCard(d));
          if (!more.hasMore && (!more.total || grid.children.length >= more.total)) {
            moreBtn.remove();
          } else {
            moreBtn.disabled = false;
            moreBtn.textContent = 'Load more';
          }
        } catch {
          moreBtn.textContent = 'Load more';
          moreBtn.disabled = false;
        }
      });
      this._tabContent.appendChild(moreBtn);
    }
  }

  _makeDeckCard(deck) {
    const card = document.createElement('div');
    card.className = 'dsv-community-card';

    // Header row: name + format
    const topRow = document.createElement('div');
    topRow.className = 'dsv-community-card-top';

    const nameEl = document.createElement('span');
    nameEl.className   = 'dsv-community-card-name';
    nameEl.textContent = deck.name || 'Untitled';

    const fmtEl = document.createElement('span');
    fmtEl.className   = 'dsv-format-pill';
    fmtEl.textContent = deck.format || '';

    topRow.append(nameEl, fmtEl);
    card.appendChild(topRow);

    // Colors + card count
    const metaRow = document.createElement('div');
    metaRow.className = 'dsv-community-card-meta';

    const colorsEl = document.createElement('span');
    colorsEl.className = 'dsv-community-card-colors';
    for (const c of (deck.colors || [])) {
      colorsEl.appendChild(manaSymbol(c, 'sm'));
    }

    const countEl = document.createElement('span');
    countEl.className   = 'dsv-community-card-count';
    countEl.textContent = deck.card_count ? `${deck.card_count} cards` : '';

    metaRow.append(colorsEl, countEl);
    card.appendChild(metaRow);

    // Author
    const authorEl = document.createElement('div');
    authorEl.className   = 'dsv-community-card-author';
    authorEl.textContent = deck.author ? `by ${deck.author}` : '';
    card.appendChild(authorEl);

    // Footer: like button + Open button
    const footer = document.createElement('div');
    footer.className = 'dsv-community-card-footer';

    const likeBtn = document.createElement('button');
    likeBtn.className = 'btn-ghost dsv-like-btn';
    likeBtn.setAttribute('aria-label', `Like ${deck.name}`);
    const liked = deck.liked_by_user;
    likeBtn.innerHTML = `
      <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14"
        viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"
        stroke-linecap="round" stroke-linejoin="round"
        fill="${liked ? 'currentColor' : 'none'}"
        aria-hidden="true">
        <path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/>
      </svg>
      <span class="dsv-like-count">${deck.like_count ?? 0}</span>
    `;
    likeBtn.classList.toggle('liked', !!liked);

    likeBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const session = this.shell.getSession();
      if (!session) {
        alert('Sign in to like decks.');
        return;
      }
      try {
        const r = await toggleLike(deck.id);
        deck.like_count = r.likes ?? (deck.like_count || 0);
        deck.liked_by_user = !deck.liked_by_user;
        likeBtn.querySelector('.dsv-like-count').textContent = deck.like_count;
        const isLiked = deck.liked_by_user;
        likeBtn.querySelector('svg').setAttribute('fill', isLiked ? 'currentColor' : 'none');
        likeBtn.classList.toggle('liked', isLiked);
      } catch { /* silent */ }
    });

    const openBtn = document.createElement('button');
    openBtn.className   = 'btn-ghost dsv-open-deck-btn';
    openBtn.textContent = 'Open';
    openBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this._openDeck(deck);
    });

    footer.append(likeBtn, openBtn);
    card.appendChild(footer);

    // Whole card click also opens
    card.addEventListener('click', () => this._openDeck(deck));
    card.style.cursor = 'pointer';

    return card;
  }

  async _openDeck(deck) {
    // If deck has slug, fetch full decklist from API
    const slug = deck.slug;
    let text   = deck.decklist;

    if (!text && slug) {
      try {
        const full = await loadSharedDeck(slug);
        text = full.decklist || full.text || '';
      } catch { return; }
    }

    if (!text) return;

    const parsed = parseDecklist(text);
    const all    = [...(parsed.commander || []), ...parsed.main, ...parsed.sideboard];
    try {
      const { cardMap } = await fetchAllCards(all);
      this.shell.setActiveDeck({
        text, parsed, cardMap,
        name:   deck.name || parsed.name || 'Untitled',
        format: deck.format || '',
      });
      this.shell._navigate('deck');
    } catch { /* silent */ }
  }

  // ── Meta ──────────────────────────────────────────────────────────────────

  async _renderMeta() {
    const loading = this._makeLoading('Loading meta data…');
    this._tabContent.appendChild(loading);

    if (!this._metaDecks) {
      try {
        this._metaDecks = await loadMetaDecks();
      } catch (err) {
        loading.textContent = 'Error loading meta: ' + err.message;
        return;
      }
    }

    loading.remove();

    const { snapshot, archetypes = [], total_decklists = 0 } = this._metaDecks;

    if (!archetypes.length) {
      const empty = document.createElement('p');
      empty.className   = 'dsv-empty-msg';
      empty.textContent = 'No meta data available yet. Check back Sunday.';
      this._tabContent.appendChild(empty);
      return;
    }

    // Header: credit + date + deck count
    const header = document.createElement('div');
    header.className = 'dsv-meta-header';

    const dateLabel = this._metaDateLabel(snapshot);
    const credit = document.createElement('p');
    credit.className = 'dsv-meta-credit';
    credit.innerHTML =
      `Standard · ${dateLabel} · ${total_decklists} decks · ` +
      `data via <a href="https://magic.gg" target="_blank" rel="noopener">magic.gg</a>`;
    header.appendChild(credit);
    this._tabContent.appendChild(header);

    // Max share for normalizing bars
    const maxShare = archetypes[0]?.share ?? 1;

    const list = document.createElement('div');
    list.className = 'dsv-meta-list';

    for (const arch of archetypes) {
      const share = arch.share ?? 0;
      const item  = document.createElement('div');
      item.className = 'dsv-meta-item';

      // Top row: archetype name + share %
      const topRow = document.createElement('div');
      topRow.className = 'dsv-meta-item-top';

      const nameEl = document.createElement('span');
      nameEl.className   = 'dsv-meta-item-name';
      // Format the archetype name: short key cards, truncated if long
      const keyCards = arch.key_cards || [];
      nameEl.textContent = keyCards.length
        ? keyCards.slice(0, 2).join(' / ')
        : arch.name || 'Unknown';
      if (keyCards.length > 2) {
        nameEl.title = arch.name || keyCards.join(' / ');
      }

      const shareEl = document.createElement('span');
      shareEl.className   = 'dsv-meta-item-share';
      shareEl.textContent = share > 0 ? `${(share * 100).toFixed(0)}%` : '';

      topRow.append(nameEl, shareEl);
      item.appendChild(topRow);

      // Share bar
      const bar = document.createElement('div');
      bar.className = 'dsv-meta-bar';
      const fill = document.createElement('div');
      fill.className = 'dsv-meta-bar-fill';
      fill.style.width = maxShare > 0 ? `${(share / maxShare) * 100}%` : '0%';
      bar.appendChild(fill);
      item.appendChild(bar);

      // Deck count + key cards
      const subRow = document.createElement('div');
      subRow.className = 'dsv-meta-item-cards';
      subRow.textContent =
        `${arch.deck_count} deck${arch.deck_count === 1 ? '' : 's'}` +
        (keyCards.length > 2 ? ` · ${keyCards.slice(2).join(', ')}` : '');
      item.appendChild(subRow);

      // Load sample list button
      if (arch.sample_decklist) {
        const loadBtn = document.createElement('button');
        loadBtn.className   = 'btn-ghost dsv-meta-load-btn';
        loadBtn.textContent = 'Load sample';
        loadBtn.addEventListener('click', () => {
          const text = arch.sample_decklist;
          if (!text) return;
          const parsed = parseDecklist(text);
          this.shell.setActiveDeck({
            text,
            parsed,
            cardMap: new Map(),
            name:   arch.sample_name || arch.name || 'Meta deck',
            format: 'Standard',
          });
          this.shell._navigate('deck');
        });
        item.appendChild(loadBtn);
      }

      list.appendChild(item);
    }

    this._tabContent.appendChild(list);
  }

  /** Extract top 4 non-land card names from Arena deck text. */
  _metaKeyCards(deckText) {
    const lines = deckText.split('\n');
    const cards = [];
    let inMain = false;
    for (const raw of lines) {
      const line = raw.trim();
      if (!line) continue;
      const up = line.toUpperCase();
      if (up === 'DECK' || up === 'MAIN') { inMain = true; continue; }
      if (up === 'SIDEBOARD' || up === 'COMMANDER' || up === 'COMPANION') {
        inMain = false;
        continue;
      }
      if (!inMain) continue;
      const m = line.match(/^(\d+)\s+(.+?)(?:\s+\([A-Za-z0-9]+\))?$/);
      if (!m) continue;
      const qty  = parseInt(m[1], 10);
      const name = m[2].trim();
      const BASIC = /^(Plains|Island|Swamp|Mountain|Forest|Wastes)$/i;
      if (BASIC.test(name)) continue;
      cards.push({ qty, name });
    }
    cards.sort((a, b) => b.qty - a.qty);
    return cards.slice(0, 4).map(c => c.name);
  }

  /** Format a human-readable date label from snapshot metadata. */
  _metaDateLabel(snapshot) {
    if (!snapshot) return 'Recent';
    const src = snapshot.source_url;
    if (src) {
      const m = src.match(/decklists[-–](\w+)-(\d+)-(\d{4})(?:[^0-9]|$)/);
      if (m) {
        const months = {
          january:'Jan', february:'Feb', march:'Mar', april:'Apr',
          may:'May', june:'Jun', july:'Jul', august:'Aug',
          september:'Sep', october:'Oct', november:'Nov', december:'Dec',
        };
        const mon = months[m[1].toLowerCase()] || m[1];
        return `${mon} ${parseInt(m[2], 10)}, ${m[3]}`;
      }
    }
    if (snapshot.fetched_at) {
      return new Date(snapshot.fetched_at).toLocaleDateString('en-US', {
        month: 'short', day: 'numeric', year: 'numeric',
      });
    }
    return 'Recent';
  }

  // ── Search ────────────────────────────────────────────────────────────────

  _renderSearch() {
    const wrap = document.createElement('div');
    wrap.className = 'dsv-community-search';

    // Search bar
    const searchBar = document.createElement('div');
    searchBar.className = 'dsv-search-bar';

    const input = document.createElement('input');
    input.type        = 'text';
    input.className   = 'dsv-search-input';
    input.placeholder = 'Search community decks…';
    input.style.fontSize = '16px'; // iOS autozoom prevention

    const searchBtn = document.createElement('button');
    searchBtn.className   = 'btn-primary';
    searchBtn.textContent = 'Search';

    const doSearch = async () => {
      const q = input.value.trim();
      if (!q) return;
      this._searchQuery = q;
      results.innerHTML = '';
      const loading = this._makeLoading('Searching…');
      results.appendChild(loading);
      try {
        const data = await loadCommunityDecks('popular', 1, q);
        loading.remove();
        const decks = data.decks || data;
        if (!decks.length) {
          const empty = document.createElement('p');
          empty.className   = 'dsv-empty-msg';
          empty.textContent = 'No results found.';
          results.appendChild(empty);
          return;
        }
        const grid = document.createElement('div');
        grid.className = 'dsv-community-grid';
        for (const d of decks) grid.appendChild(this._makeDeckCard(d));
        results.appendChild(grid);
      } catch (err) {
        loading.textContent = 'Error: ' + err.message;
      }
    };

    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') doSearch();
    });
    searchBtn.addEventListener('click', doSearch);

    searchBar.append(input, searchBtn);
    wrap.appendChild(searchBar);

    const results = document.createElement('div');
    results.className = 'dsv-community-search-results';
    wrap.appendChild(results);

    this._tabContent.appendChild(wrap);
  }

  // ── Utilities ─────────────────────────────────────────────────────────────

  _makeLoading(text) {
    const el = document.createElement('div');
    el.className   = 'dsv-loading';
    el.textContent = text;
    return el;
  }
}
