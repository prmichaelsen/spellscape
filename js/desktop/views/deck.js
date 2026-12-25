/**
 * Desktop Deck View.
 *
 * Renders the deck import form and, once a deck is loaded, the
 * Arena-style mana-value column layout with:
 *  - Deck title + format pill + summary line
 *  - Action row: Stats, Export, Deck chat toggle
 *  - Filter bar: search + AI button + ColorFilter + FormatSelect + Filters
 *  - Column layout (mana-value buckets + Lands) with stacked card tiles
 *  - Sideboard section below ("N of 15", tap → move to main)
 *
 * @module desktop/views/deck
 */

'use strict';

import { parseDecklist, serializeDecklist } from '../../parser.js';
import { fetchAllCards, aiChatSend, getAiUsage,
         saveCloudDeck, updateCloudDeck }            from '../../api.js';
import { getImageUrl, isLand, getColumnKey,
         COLUMN_KEYS, getColumnLabel, computeStats, manaSymbol }
  from '../../cards.js';

const SAMPLE_DECK = `Deck
16 Mountain
4 Rockface Village
4 Hired Claw
4 Emberheart Challenger
3 Hexing Squelcher
4 Slickshot Show-Off
4 Razorkin Needlehead
4 Pompous Battlemage
3 Nova Hellkite
4 Burst Lightning
4 Lightning Strike
2 Boltwave

Sideboard
4 Magebane Lizard
4 Fire Magic
4 Soul-Guide Lantern
3 Sunspine Lynx`;

export class DeckView {
  constructor(shell) {
    this.shell      = shell;
    this._cardMap   = new Map();
    this._colors    = new Set();     // active color filters (W U B R G)
    this._format    = '';
    this._chatMsgs  = [];            // AI chat history
    this._chatEl    = null;          // built once
    this._chatLoading = false;
    // Cloud deck id of the currently open deck, or null for a fresh import.
    // Set when a deck is opened from My Decks; preserved on re-import so that
    // pasting new content updates the same cloud record.
    this._openDeckSavedId = null;
  }

  // ── Entry point ─────────────────────────────────────────────────────────────

  render() {
    this._root = document.createElement('div');
    this._root.className = 'dsv-deck';

    window._setDeckHost({
      deckId: () => this.shell.getActiveDeck()?.savedId ?? null,
      text:   () => this.shell.getActiveDeck()?.text ?? '',
      format: () => this._format,
      apply:  text => this.loadFromText(text),
    });

    // Import panel (shown when no deck loaded)
    this._importPanel = this._buildImportPanel();
    this._root.appendChild(this._importPanel);

    // Deck display (shown when deck loaded)
    this._deckPanel = document.createElement('div');
    this._deckPanel.className = 'dsv-deck-panel';
    this._deckPanel.hidden = true;
    this._root.appendChild(this._deckPanel);

    // Restore from shell if already loaded
    const existing = this.shell.getActiveDeck();
    if (existing) {
      this._cardMap = existing.cardMap;
      // Restore saved-id tracking so re-import updates the same cloud record.
      this._openDeckSavedId = existing.savedId || null;
      this._renderDeck(existing);
    }

    return this._root;
  }

  // ── Import panel ─────────────────────────────────────────────────────────────

  _buildImportPanel() {
    const panel = document.createElement('div');
    panel.className = 'dsv-import-panel';

    const inner = document.createElement('div');
    inner.className = 'dsv-import-inner';

    // Label
    const lbl = document.createElement('label');
    lbl.className   = 'dsv-import-label';
    lbl.htmlFor     = 'dsImportInput';
    lbl.textContent = 'Paste an MTG Arena decklist';

    // Textarea
    this._importInput = document.createElement('textarea');
    this._importInput.id          = 'dsImportInput';
    this._importInput.className   = 'dsv-import-textarea';
    this._importInput.rows        = 12;
    this._importInput.placeholder = 'Deck\n4 Lightning Strike\n16 Mountain\n\nSideboard\n2 Negate';
    this._importInput.spellcheck  = false;
    this._importInput.setAttribute('autocorrect',    'off');
    this._importInput.setAttribute('autocapitalize', 'off');

    // Auto-load on paste
    this._importInput.addEventListener('paste', () => {
      setTimeout(() => this._onImport(), 50);
    });

    // Actions
    const actions = document.createElement('div');
    actions.className = 'dsv-import-actions';

    const loadBtn = document.createElement('button');
    loadBtn.className   = 'btn-primary';
    loadBtn.textContent = 'Load Deck';
    loadBtn.addEventListener('click', () => this._onImport());

    const sampleBtn = document.createElement('button');
    sampleBtn.className   = 'btn-ghost';
    sampleBtn.textContent = 'Load sample deck';
    sampleBtn.addEventListener('click', () => {
      this._importInput.value = SAMPLE_DECK;
      this._onImport();
    });

    actions.append(loadBtn, sampleBtn);

    // Status
    this._importStatus = document.createElement('div');
    this._importStatus.className = 'dsv-import-status';
    this._importStatus.setAttribute('aria-live', 'polite');

    inner.append(lbl, this._importInput, actions, this._importStatus);
    panel.appendChild(inner);
    return panel;
  }

  /**
   * Public API: load a deck from raw decklist text (e.g. from URL hash).
   * Idempotent — safe to call before or after render().
   */
  loadFromText(text) {
    if (!text || !text.trim()) return;
    if (this._importInput) {
      this._importInput.value = text;
    }
    this._onImport();
  }

  async _onImport() {
    const text = this._importInput.value.trim();
    if (!text) return;

    this._importStatus.textContent = 'Loading cards from Scryfall…';
    this._importStatus.className   = 'dsv-import-status loading';

    const parsed = parseDecklist(text);
    const allEntries = [
      ...parsed.commander, ...parsed.main, ...parsed.sideboard, ...parsed.companion,
    ];

    if (allEntries.length === 0) {
      this._importStatus.textContent = 'No cards found — check the decklist format.';
      this._importStatus.className   = 'dsv-import-status error';
      return;
    }

    // Capture the current savedId before overwriting the active deck.
    const prevSavedId = this._openDeckSavedId;

    try {
      const { cardMap, notFound } = await fetchAllCards(allEntries);
      this._cardMap = cardMap;

      if (notFound.length > 0) {
        this._importStatus.textContent =
          `Loaded. ${notFound.length} card(s) not found: ${notFound.slice(0, 5).join(', ')}${notFound.length > 5 ? '…' : ''}`;
        this._importStatus.className = 'dsv-import-status warn';
      } else {
        this._importStatus.textContent = '';
      }

      const keptName = prevSavedId ? this.shell.getActiveDeck()?.name : null;
      const deck = {
        text:    text,
        parsed:  parsed,
        cardMap: this._cardMap,
        name:    parsed.name || keptName || 'Untitled',
        format:  this._format,
        // Preserve cloud id so this deck stays linked to its cloud record.
        savedId: prevSavedId || null,
      };

      this.shell.setActiveDeck(deck);
      this._renderDeck(deck);

      // Handle save-after-import or in-place cloud update.
      if (prevSavedId) {
        // Deck was already in the cloud — update it in-place.
        this._updateCloudDeckInPlace(prevSavedId, text, parsed.name);
      } else {
        // Brand new deck — show save bar for authenticated users.
        const session = this.shell.getSession();
        if (session) this._showDsSaveDeckBar(text, parsed);
      }
    } catch (err) {
      this._importStatus.textContent = 'Error loading cards: ' + err.message;
      this._importStatus.className   = 'dsv-import-status error';
    }
  }

  // Update existing cloud deck after a re-import, non-blocking.
  async _updateCloudDeckInPlace(savedId, text, name) {
    try {
      await updateCloudDeck(savedId, { decklist: text, ...(name && { name }) });
      this._showDsSavedFlash();
    } catch { /* non-fatal; user can re-save manually */ }
  }

  // Flash a "Saved" indicator at the top of the deck panel.
  _showDsSavedFlash() {
    const bar = this._dsSaveDeckBar;
    if (!bar) return;
    bar.innerHTML = '';
    const msg = document.createElement('span');
    msg.className   = 'dsv-save-deck-saved';
    msg.textContent = 'Saved to My Decks';
    bar.appendChild(msg);
    bar.hidden = false;
    setTimeout(() => { bar.hidden = true; }, 2000);
  }

  // Show save-after-import bar for authenticated users (desktop).
  _showDsSaveDeckBar(text, parsed) {
    if (!this._dsSaveDeckBar) {
      this._dsSaveDeckBar = document.createElement('div');
      this._dsSaveDeckBar.className = 'dsv-save-deck-bar';
      // Insert before the deck panel content
      this._deckPanel.prepend(this._dsSaveDeckBar);
    }
    const bar = this._dsSaveDeckBar;
    bar.innerHTML = '';
    bar.hidden = false;

    const deckName = parsed?.name || 'Untitled';

    const label = document.createElement('span');
    label.className   = 'dsv-save-label';
    label.textContent = 'Save deck:';

    const nameInput = document.createElement('input');
    nameInput.type        = 'text';
    nameInput.className   = 'dsv-save-name-input';
    nameInput.placeholder = 'Deck name';
    nameInput.value       = deckName;
    nameInput.setAttribute('aria-label', 'Deck name');

    const saveBtn = document.createElement('button');
    saveBtn.className   = 'btn-primary dsv-save-btn';
    saveBtn.textContent = 'Save to My Decks';

    saveBtn.addEventListener('click', async () => {
      saveBtn.disabled    = true;
      saveBtn.textContent = 'Saving…';
      const name = nameInput.value.trim() || deckName;
      try {
        const data = await saveCloudDeck({ name, text });
        if (data?.id) {
          this._openDeckSavedId = data.id;
          const activeDeck = this.shell.getActiveDeck();
          if (activeDeck) { activeDeck.savedId = data.id; }
          this._addHistoryButtons();
          this._showDsSavedFlash();
          // Refresh My Decks badge
          this.shell.refreshMyDecksBadge?.((this.shell.getActiveDeck()?.savedId ? 1 : 0));
        } else {
          saveBtn.textContent = 'Error — retry';
          saveBtn.disabled    = false;
        }
      } catch {
        saveBtn.textContent = 'Error — retry';
        saveBtn.disabled    = false;
      }
    });

    bar.append(label, nameInput, saveBtn);
  }

  // ── Deck display ───────────────────────────────────────────────────────────

  _renderDeck(deck) {
    this._importPanel.hidden = true;
    this._deckPanel.hidden   = false;
    this._deckPanel.innerHTML = '';
    // Reset save-bar reference on every re-render; re-created on demand.
    this._dsSaveDeckBar = null;
    // Sync saved-id from deck object (set when opened from My Decks).
    this._openDeckSavedId = deck.savedId || null;

    const { parsed, name, format } = deck;
    const main      = parsed.main      || [];
    const sideboard = parsed.sideboard || [];
    const commander = parsed.commander || [];
    const allMain   = [...commander, ...main];

    // ── Header row ────────────────────────────────────────────────────────
    const header = document.createElement('div');
    header.className = 'dsv-deck-header';

    const titleWrap = document.createElement('div');
    titleWrap.className = 'dsv-deck-title-wrap';

    const titleEl = document.createElement('div');
    titleEl.className   = 'dsv-deck-title';
    titleEl.textContent = name;

    const summary = document.createElement('div');
    summary.className = 'dsv-deck-summary';
    const totalCards = allMain.reduce((s, e) => s + e.qty, 0);
    const stats      = computeStats(allMain, this._cardMap);
    summary.textContent =
      `${totalCards} cards · avg MV ${stats.avgMv} · ~$${stats.estimatedPrice}`;

    titleWrap.append(titleEl, summary);

    if (format) {
      const pill = document.createElement('span');
      pill.className   = 'dsv-format-pill';
      pill.textContent = format;
      titleWrap.appendChild(pill);
    }

    // Action buttons
    const actions = document.createElement('div');
    actions.className = 'dsv-deck-actions';

    const statsBtn = this._makeActionBtn('Stats', `<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14"
      viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"
      stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <line x1="18" y1="20" x2="18" y2="10"/>
      <line x1="12" y1="20" x2="12" y2="4"/>
      <line x1="6" y1="20" x2="6" y2="14"/>
    </svg>`);
    statsBtn.addEventListener('click', () => this._openStats(allMain));

    const exportBtn = this._makeActionBtn('Export', `<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14"
      viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"
      stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>
      <polyline points="7 10 12 15 17 10"/>
      <line x1="12" y1="15" x2="12" y2="3"/>
    </svg>`);
    exportBtn.addEventListener('click', () => this._openExport(deck));

    this._chatToggleBtn = this._makeActionBtn('AI Chat', `<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14"
      viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"
      stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>
    </svg>`);
    this._chatToggleBtn.addEventListener('click', () => this._toggleChat(deck));

    const editBtn = this._makeActionBtn('Edit', `<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14"
      viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"
      stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/>
      <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/>
    </svg>`);
    editBtn.addEventListener('click', () => {
      this._deckPanel.hidden   = false;
      this._importPanel.hidden = false;
      this._importInput.value  = deck.text || '';
      this._importPanel.scrollIntoView({ behavior: 'smooth' });
    });

    actions.append(statsBtn, exportBtn, this._chatToggleBtn, editBtn);
    this._actionsEl = actions;
    if (deck.savedId) this._addHistoryButtons();
    header.append(titleWrap, actions);

    // ── Filter bar ────────────────────────────────────────────────────────
    const filterBar = this._buildFilterBar();

    // ── Columns ───────────────────────────────────────────────────────────
    const colsWrap = document.createElement('div');
    colsWrap.className = 'dsv-columns-scroll';

    const colsArea = document.createElement('div');
    colsArea.className = 'dsv-columns-area';
    colsWrap.appendChild(colsArea);

    this._renderColumns(allMain, colsArea);

    // ── Sideboard ─────────────────────────────────────────────────────────
    let sbSection = null;
    if (sideboard.length > 0) {
      sbSection = this._buildSideboardSection(sideboard);
    }

    this._deckPanel.append(header, filterBar, colsWrap);
    if (sbSection) this._deckPanel.appendChild(sbSection);
  }

  // Version history needs a saved deck. The dialogs are app.js's, shared with
  // the phone layout.
  _addHistoryButtons() {
    const svg = paths => `<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14"
      viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"
      stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
    const commitBtn = this._makeActionBtn('Commit', svg(
      '<circle cx="12" cy="12" r="3"/><line x1="3" y1="12" x2="9" y2="12"/>' +
      '<line x1="15" y1="12" x2="21" y2="12"/>'));
    commitBtn.addEventListener('click', () => window._openDeckCommit());
    const historyBtn = this._makeActionBtn('History', svg(
      '<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/>' +
      '<path d="M3 3v5h5"/><path d="M12 7v5l4 2"/>'));
    historyBtn.addEventListener('click',
      () => window._openDeckHistory(this.shell.getActiveDeck().savedId));
    this._actionsEl.append(commitBtn, historyBtn);
  }

  _makeActionBtn(label, iconSvg) {
    const btn = document.createElement('button');
    btn.className = 'dsv-action-btn btn-ghost';
    btn.innerHTML = `${iconSvg}<span>${label}</span>`;
    return btn;
  }

  // ── Filter bar ─────────────────────────────────────────────────────────────

  _buildFilterBar() {
    const bar = document.createElement('div');
    bar.className = 'dsv-filter-bar';

    // Search
    const searchWrap = document.createElement('div');
    searchWrap.className = 'dsv-filter-search-wrap';
    this._filterSearch = document.createElement('input');
    this._filterSearch.type        = 'text';
    this._filterSearch.placeholder = 'Filter cards…';
    this._filterSearch.className   = 'dsv-filter-search';
    this._filterSearch.setAttribute('aria-label', 'Filter deck cards');
    this._filterSearch.addEventListener('input', () => this._applyFilters());
    searchWrap.appendChild(this._filterSearch);
    bar.appendChild(searchWrap);

    // Color pips W U B R G C M
    const pipsEl = document.createElement('div');
    pipsEl.className = 'dsv-color-pips';
    const COLOR_NAMES = { W:'White', U:'Blue', B:'Black', R:'Red', G:'Green', C:'Colorless', M:'Multicolor' };
    for (const sym of ['W','U','B','R','G','C','M']) {
      const pip = document.createElement('button');
      pip.className = `dsv-color-pip color-pip-${sym.toLowerCase()}`;
      pip.dataset.color = sym;
      pip.setAttribute('aria-label', COLOR_NAMES[sym]);
      pip.setAttribute('aria-pressed', 'false');
      pip.appendChild(manaSymbol(sym, 'sm'));
      pip.addEventListener('click', () => {
        const active = this._colors.has(sym);
        if (active) { this._colors.delete(sym); pip.setAttribute('aria-pressed','false'); }
        else        { this._colors.add(sym);    pip.setAttribute('aria-pressed','true'); }
        pip.classList.toggle('active', !active);
        this._updatePipOpacity(pipsEl);
        this._applyFilters();
      });
      pipsEl.appendChild(pip);
    }
    bar.appendChild(pipsEl);

    // Land button with 8-toggle popover
    const landWrap = document.createElement('div');
    landWrap.className = 'dsv-land-wrap';
    const landBtn = document.createElement('button');
    landBtn.className = 'dsv-land-btn';
    landBtn.setAttribute('aria-label', 'Land types');
    landBtn.setAttribute('aria-expanded', 'false');
    landBtn.appendChild(manaSymbol('Land', 'sm'));
    const landPop = document.createElement('div');
    landPop.className = 'dsv-land-popover';
    landPop.hidden = true;
    for (const sym of ['W','U','B','R','G','C','M','Land']) {
      const tog = document.createElement('button');
      tog.className = `dsv-land-toggle dsv-color-pip color-pip-${sym.toLowerCase()}`;
      tog.setAttribute('aria-label', sym);
      tog.setAttribute('aria-pressed', 'false');
      tog.appendChild(manaSymbol(sym, 'sm'));
      tog.addEventListener('click', (e) => {
        e.stopPropagation();
        const on = tog.classList.toggle('active');
        tog.setAttribute('aria-pressed', String(on));
        this._applyFilters();
      });
      landPop.appendChild(tog);
    }
    landBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      landPop.hidden = !landPop.hidden;
      landBtn.setAttribute('aria-expanded', String(!landPop.hidden));
    });
    document.addEventListener('click', () => {
      if (!landPop.hidden) {
        landPop.hidden = true;
        landBtn.setAttribute('aria-expanded', 'false');
      }
    });
    landWrap.append(landBtn, landPop);
    bar.appendChild(landWrap);

    // Format select
    this._formatSelect = document.createElement('select');
    this._formatSelect.className = 'dsv-format-select';
    this._formatSelect.setAttribute('aria-label', 'Format filter');
    for (const [v, l] of [
      ['', 'Any format'], ['standard', 'Standard'], ['pioneer', 'Pioneer'],
      ['modern', 'Modern'], ['legacy', 'Legacy'], ['commander', 'Commander'],
      ['historic', 'Historic'], ['timeless', 'Timeless'],
    ]) {
      const opt = document.createElement('option');
      opt.value = v; opt.textContent = l;
      this._formatSelect.appendChild(opt);
    }
    this._formatSelect.addEventListener('change', () => {
      this._format = this._formatSelect.value;
      this._applyFilters();
    });
    bar.appendChild(this._formatSelect);

    // Filters button with active-count badge
    this._filtersBadgeEl = document.createElement('span');
    this._filtersBadgeEl.className = 'dsv-filters-badge';
    this._filtersBadgeEl.hidden = true;
    const filtersBtn = document.createElement('button');
    filtersBtn.className = 'btn-ghost dsv-filters-btn';
    filtersBtn.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13"
      viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"
      stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <line x1="4" y1="6" x2="20" y2="6"/><line x1="8" y1="12" x2="16" y2="12"/>
      <line x1="11" y1="18" x2="13" y2="18"/>
    </svg><span>Filters</span>`;
    filtersBtn.appendChild(this._filtersBadgeEl);
    bar.appendChild(filtersBtn);

    // AI button (star / sparkle icon)
    const aiFbtn = document.createElement('button');
    aiFbtn.className = 'btn-ghost dsv-ai-filter-btn';
    aiFbtn.setAttribute('aria-label', 'AI');
    aiFbtn.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13"
      viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"
      stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z"/>
    </svg><span>AI</span>`;
    bar.appendChild(aiFbtn);

    return bar;
  }

  _updatePipOpacity(container) {
    const hasActive = this._colors.size > 0;
    container.querySelectorAll('.dsv-color-pip').forEach(pip => {
      pip.style.opacity = (hasActive && !pip.classList.contains('active')) ? '0.45' : '';
    });
  }

  _applyFilters() {
    if (!this._colsArea) return;
    const q = (this._filterSearch?.value || '').toLowerCase();

    this._colsArea.querySelectorAll('.dsv-card-entry').forEach(el => {
      const name = (el.dataset.name || '').toLowerCase();
      const cols = (el.dataset.colors || '').split(',');

      let visible = true;
      if (q && !name.includes(q)) visible = false;
      if (this._colors.size > 0) {
        const hasColor = [...this._colors].some(c => cols.includes(c));
        if (!hasColor) visible = false;
      }

      el.style.display = visible ? '' : 'none';
    });
  }

  // ── Column rendering ────────────────────────────────────────────────────────

  _renderColumns(mainEntries, container) {
    this._colsArea = container;

    // Group by mana value
    const groups = {};
    for (const k of COLUMN_KEYS) groups[k] = [];
    for (const entry of mainEntries) {
      const card = this._cardMap.get(entry.name.toLowerCase());
      groups[getColumnKey(card)].push({ entry, card });
    }

    for (const key of COLUMN_KEYS) {
      if (groups[key].length === 0) continue;

      const col = document.createElement('div');
      col.className = 'dsv-column';

      const colHeader = document.createElement('div');
      colHeader.className   = 'dsv-col-header';
      colHeader.textContent = getColumnLabel(key);
      col.appendChild(colHeader);

      const stack = document.createElement('div');
      stack.className = 'dsv-card-stack';

      for (const { entry, card } of groups[key]) {
        const tile = this._makeCardTile(entry, card, false);
        stack.appendChild(tile);
      }

      col.appendChild(stack);
      container.appendChild(col);
    }
  }

  _makeCardTile(entry, card, isSb) {
    const url = getImageUrl(card);

    const wrapper = document.createElement('div');
    wrapper.className     = 'dsv-card-entry';
    wrapper.dataset.name  = entry.name;
    wrapper.dataset.colors = (card?.colors || []).join(',');

    // Card image
    const img = document.createElement('img');
    img.className = 'dsv-card-img';
    img.alt       = entry.name;
    img.setAttribute('loading', 'lazy');
    img.setAttribute('draggable', 'false');
    if (url) img.src = url;
    else     wrapper.classList.add('img-error');
    img.addEventListener('error', () => { wrapper.classList.add('img-error'); img.src = ''; });

    // Quantity badge
    const badge = document.createElement('div');
    badge.className   = 'dsv-qty-badge';
    badge.textContent = `x${entry.qty}`;

    // Name label (shown when no image)
    const nameEl = document.createElement('div');
    nameEl.className   = 'dsv-card-name-label';
    nameEl.textContent = entry.name;

    wrapper.append(img, badge, nameEl);

    // Hold → preview
    let holdTimer = null, holdFired = false, sx = 0, sy = 0;
    wrapper.addEventListener('pointerdown', (e) => {
      sx = e.clientX; sy = e.clientY; holdFired = false;
      holdTimer = setTimeout(() => {
        holdTimer = null; holdFired = true;
        this.shell.showPreview(url, entry.name);
      }, 450);
    }, { passive: true });
    wrapper.addEventListener('pointermove', (e) => {
      if (!holdTimer) return;
      if (Math.abs(e.clientX - sx) > 8 || Math.abs(e.clientY - sy) > 8) {
        clearTimeout(holdTimer); holdTimer = null;
      }
    }, { passive: true });
    wrapper.addEventListener('pointerup', () => {
      if (holdTimer) { clearTimeout(holdTimer); holdTimer = null; }
    });

    // Tap → inline +/- controls
    wrapper.addEventListener('click', () => {
      if (holdFired) { holdFired = false; return; }
      this._toggleCardControls(wrapper, entry, card, isSb);
    });

    return wrapper;
  }

  _toggleCardControls(wrapper, entry, card, isSb) {
    // Deselect if already selected
    if (wrapper.classList.contains('card-selected')) {
      wrapper.classList.remove('card-selected');
      wrapper.querySelector('.dsv-ctrl-overlay')?.remove();
      return;
    }

    // Deselect others
    this._colsArea?.querySelectorAll('.card-selected').forEach(el => {
      el.classList.remove('card-selected');
      el.querySelector('.dsv-ctrl-overlay')?.remove();
    });

    wrapper.classList.add('card-selected');

    const overlay = document.createElement('div');
    overlay.className = 'dsv-ctrl-overlay';

    const minusBtn = document.createElement('button');
    minusBtn.className = 'dsv-ctrl-btn';
    minusBtn.setAttribute('aria-label', `Remove ${entry.name}`);
    minusBtn.textContent = '−';
    minusBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this._adjustQty(entry.name, isSb, -1);
    });

    const qtyEl = document.createElement('span');
    qtyEl.className   = 'dsv-ctrl-qty';
    qtyEl.textContent = `x${entry.qty}`;

    const plusBtn = document.createElement('button');
    plusBtn.className = 'dsv-ctrl-btn';
    plusBtn.setAttribute('aria-label', `Add ${entry.name}`);
    plusBtn.textContent = '+';
    plusBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this._adjustQty(entry.name, isSb, +1);
    });

    overlay.append(minusBtn, qtyEl, plusBtn);
    wrapper.appendChild(overlay);
  }

  _adjustQty(name, isSb, delta) {
    const deck = this.shell.getActiveDeck();
    if (!deck) return;
    const list = isSb ? deck.parsed.sideboard : deck.parsed.main;
    const idx  = list.findIndex(e => e.name === name);
    if (idx < 0) return;

    list[idx].qty += delta;
    if (list[idx].qty <= 0) list.splice(idx, 1);

    // Regenerate deck text
    deck.text = serializeDecklist(deck.parsed);
    deck.name = deck.parsed.name || deck.name || 'Untitled';
    this.shell.setActiveDeck(deck);
    this._renderDeck(deck);
  }

  // ── Sideboard ─────────────────────────────────────────────────────────────

  _buildSideboardSection(sbEntries) {
    const section = document.createElement('div');
    section.className = 'dsv-sb-section';

    const header = document.createElement('div');
    header.className = 'dsv-sb-header';

    const totalSb = sbEntries.reduce((s, e) => s + e.qty, 0);
    const label   = document.createElement('span');
    label.className   = 'dsv-sb-label';
    label.textContent = 'Sideboard';

    const count = document.createElement('span');
    count.className   = 'dsv-sb-count';
    count.textContent = `${totalSb} of 15`;

    header.append(label, count);
    section.appendChild(header);

    const sbCards = document.createElement('div');
    sbCards.className = 'dsv-sb-cards';

    for (const entry of sbEntries) {
      const card = this._cardMap.get(entry.name.toLowerCase());
      const tile = this._makeCardTile(entry, card, true);
      tile.classList.add('dsv-sb-card');
      sbCards.appendChild(tile);
    }

    section.appendChild(sbCards);
    return section;
  }

  // ── Stats drawer ───────────────────────────────────────────────────────────

  _openStats(mainEntries) {
    const stats = computeStats(mainEntries, this._cardMap);
    const el    = document.createElement('div');
    el.className = 'dsv-stats-panel';

    // Header: "Deck stats" title + close button
    const statsHdr = document.createElement('div');
    statsHdr.className = 'dsv-stats-hdr';
    const statsTitle = document.createElement('span');
    statsTitle.className = 'dsv-stats-hdr-title';
    statsTitle.textContent = 'Deck stats';
    const closeBtn = document.createElement('button');
    closeBtn.className = 'dsv-stats-close btn-ghost';
    closeBtn.setAttribute('aria-label', 'Close stats');
    closeBtn.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"
      viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"
      stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>
    </svg>`;
    closeBtn.addEventListener('click', () => this.shell.closeStats());
    statsHdr.append(statsTitle, closeBtn);
    el.appendChild(statsHdr);

    // 3 stat tiles: AVG MV, LANDS, PRICE
    const tiles = document.createElement('div');
    tiles.className = 'dsv-stat-tiles';

    const tileData = [
      { label: 'AVG MV',  value: stats.avgMv,            advice: null },
      { label: 'LANDS',   value: stats.landCount,         advice: stats.landAdvice },
      { label: 'PRICE',   value: `$${stats.estimatedPrice}`, advice: null },
    ];
    for (const { label, value, advice } of tileData) {
      const tile = document.createElement('div');
      tile.className = 'dsv-stat-tile';
      const lbl = document.createElement('div');
      lbl.className = 'dsv-stat-tile-label';
      lbl.textContent = label;
      const val = document.createElement('div');
      val.className = 'dsv-stat-tile-value';
      val.textContent = String(value);
      tile.append(lbl, val);
      if (advice) {
        const adv = document.createElement('div');
        adv.className = 'dsv-stat-tile-advice';
        adv.textContent = advice;
        tile.appendChild(adv);
      }
      tiles.appendChild(tile);
    }
    el.appendChild(tiles);

    // Mana curve
    const curveSection = document.createElement('div');
    curveSection.className = 'dsv-stats-section';
    const curveLbl = document.createElement('div');
    curveLbl.className = 'dsv-stats-section-label';
    curveLbl.textContent = 'Mana curve';
    curveSection.appendChild(curveLbl);

    const curveEl = document.createElement('div');
    curveEl.className = 'dsv-curve-wrap';
    const curveInner = document.createElement('div');
    curveInner.className = 'dsv-curve';
    const maxBar = Math.max(1, ...Object.values(stats.curve));
    for (const [mv, cnt] of Object.entries(stats.curve)) {
      if (!cnt) continue;
      const col = document.createElement('div');
      col.className = 'dsv-curve-col';
      const countLbl = document.createElement('div');
      countLbl.className = 'dsv-curve-cnt';
      countLbl.textContent = cnt;
      const bar = document.createElement('div');
      bar.className = 'dsv-curve-bar';
      bar.style.height = `${Math.round((cnt / maxBar) * 100)}px`;
      const lbl = document.createElement('div');
      lbl.className = 'dsv-curve-label';
      lbl.textContent = mv;
      col.append(countLbl, bar, lbl);
      curveInner.appendChild(col);
    }
    curveEl.appendChild(curveInner);
    curveSection.appendChild(curveEl);
    el.appendChild(curveSection);

    // Type breakdown
    const typeSection = document.createElement('div');
    typeSection.className = 'dsv-stats-section';
    const typeLbl = document.createElement('div');
    typeLbl.className = 'dsv-stats-section-label';
    typeLbl.textContent = 'Types';
    typeSection.appendChild(typeLbl);
    const totalCards = mainEntries.reduce((s, e) => s + e.qty, 0);
    const typeList = document.createElement('div');
    typeList.className = 'dsv-stats-type-list';
    for (const [type, cnt] of Object.entries(stats.typeCounts)) {
      if (!cnt) continue;
      const row = document.createElement('div');
      row.className = 'dsv-stats-type-row';
      const name = document.createElement('span');
      name.className = 'dsv-stats-type-name';
      name.textContent = type;
      const bar = document.createElement('div');
      bar.className = 'dsv-stats-type-bar';
      bar.style.width = `${Math.round((cnt / (totalCards || 1)) * 100)}px`;
      const count = document.createElement('span');
      count.className = 'dsv-stats-type-count';
      count.textContent = cnt;
      row.append(name, bar, count);
      typeList.appendChild(row);
    }
    typeSection.appendChild(typeList);
    el.appendChild(typeSection);

    // Colors
    const colorSection = document.createElement('div');
    colorSection.className = 'dsv-stats-section';
    const colorLbl = document.createElement('div');
    colorLbl.className = 'dsv-stats-section-label';
    colorLbl.textContent = 'Colors';
    colorSection.appendChild(colorLbl);
    const colorRow = document.createElement('div');
    colorRow.className = 'dsv-stats-colors';
    for (const [sym, cnt] of Object.entries(stats.colorCounts)) {
      if (!cnt) continue;
      const item = document.createElement('span');
      item.className = 'dsv-stats-color-item';
      item.append(manaSymbol(sym, 'sm'));
      const c = document.createElement('span');
      c.textContent = cnt;
      item.appendChild(c);
      colorRow.appendChild(item);
    }
    colorSection.appendChild(colorRow);
    el.appendChild(colorSection);

    // Legality section
    const LEGAL_FORMATS = ['standard','pioneer','modern','legacy','commander','historic','timeless'];
    const legalitySection = document.createElement('div');
    legalitySection.className = 'dsv-stats-section';
    const legalityLbl = document.createElement('div');
    legalityLbl.className = 'dsv-stats-section-label';
    legalityLbl.textContent = 'Legality';
    legalitySection.appendChild(legalityLbl);
    const legalityRow = document.createElement('div');
    legalityRow.className = 'dsv-stats-legality-row';
    for (const fmt of LEGAL_FORMATS) {
      let illegal = false;
      for (const entry of mainEntries) {
        const card = this._cardMap.get(entry.name.toLowerCase());
        if (!card?.legalities) continue;
        if (card.legalities[fmt] && card.legalities[fmt] !== 'legal') {
          illegal = true; break;
        }
      }
      const badge = document.createElement('span');
      badge.className = illegal
        ? 'dsv-legality-badge dsv-legality-illegal'
        : 'dsv-legality-badge dsv-legality-legal';
      badge.textContent = fmt.charAt(0).toUpperCase() + fmt.slice(1);
      legalityRow.appendChild(badge);
    }
    legalitySection.appendChild(legalityRow);
    el.appendChild(legalitySection);

    this.shell.openStats(el);
  }

  // ── Export ─────────────────────────────────────────────────────────────────

  _openExport(deck) {
    const backdrop = document.createElement('div');
    backdrop.className = 'ds-modal-backdrop';
    backdrop.addEventListener('click', (e) => { if (e.target === backdrop) backdrop.remove(); });

    const modal = document.createElement('div');
    modal.className = 'ds-modal ds-export-modal';

    // Header
    const hdr = document.createElement('div');
    hdr.className = 'ds-modal-header';
    const titleEl = document.createElement('span');
    titleEl.className = 'ds-modal-title';
    titleEl.textContent = 'Export deck';
    const closeBtn = document.createElement('button');
    closeBtn.className = 'btn-ghost ds-modal-close';
    closeBtn.setAttribute('aria-label', 'Close');
    closeBtn.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"
      viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"
      stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>
    </svg>`;
    closeBtn.addEventListener('click', () => backdrop.remove());
    hdr.append(titleEl, closeBtn);
    modal.appendChild(hdr);

    // Tab bar
    const tabBar = document.createElement('div');
    tabBar.className = 'ds-export-tabs';
    const tabContent = document.createElement('div');
    tabContent.className = 'ds-export-tab-content';

    let currentTab = 'Image';
    const TABS = ['Image', 'Text', 'Share link'];

    const renderTabContent = (tab) => {
      tabContent.innerHTML = '';
      if (tab === 'Image')       tabContent.appendChild(this._buildExportImageTab(deck));
      else if (tab === 'Text')   tabContent.appendChild(this._buildExportTextTab(deck));
      else                       tabContent.appendChild(this._buildExportShareTab(deck));
    };

    for (const tab of TABS) {
      const btn = document.createElement('button');
      btn.className = `ds-export-tab-btn${tab === currentTab ? ' active' : ''}`;
      btn.textContent = tab;
      btn.dataset.tab = tab;
      btn.addEventListener('click', () => {
        currentTab = tab;
        tabBar.querySelectorAll('.ds-export-tab-btn').forEach(b => {
          b.classList.toggle('active', b.dataset.tab === tab);
        });
        renderTabContent(tab);
      });
      tabBar.appendChild(btn);
    }

    modal.append(tabBar, tabContent);
    backdrop.appendChild(modal);
    document.body.appendChild(backdrop);
    renderTabContent(currentTab);
  }

  _buildExportImageTab(deck) {
    const wrap = document.createElement('div');
    wrap.className = 'ds-export-image-wrap';

    // Layout toggle row: Stacked | Grid
    const layoutRow = document.createElement('div');
    layoutRow.className = 'ds-export-layout-row';

    let _layout = 'stacked';
    const stackedBtn = document.createElement('button');
    stackedBtn.className = 'ds-layout-btn active';
    stackedBtn.setAttribute('aria-pressed', 'true');
    stackedBtn.textContent = 'Stacked';
    const gridBtn = document.createElement('button');
    gridBtn.className = 'ds-layout-btn';
    gridBtn.setAttribute('aria-pressed', 'false');
    gridBtn.textContent = 'Grid';
    layoutRow.append(stackedBtn, gridBtn);
    wrap.appendChild(layoutRow);

    // Grid column count (hidden initially)
    const colWrap = document.createElement('div');
    colWrap.className = 'ds-export-cols-wrap';
    colWrap.hidden = true;
    const colLabel = document.createElement('span');
    colLabel.textContent = 'Columns';
    let _cols = 8;
    const colMinus = document.createElement('button');
    colMinus.className = 'ds-col-btn btn-ghost';
    colMinus.textContent = '−';
    const colInput = document.createElement('input');
    colInput.type = 'number'; colInput.min = '1'; colInput.max = '12'; colInput.value = '8';
    colInput.style.cssText = 'width:2.8em;text-align:center;font-size:16px;background:var(--elevated);border:1px solid var(--border);border-radius:4px;color:var(--text)';
    const colPlus = document.createElement('button');
    colPlus.className = 'ds-col-btn btn-ghost';
    colPlus.textContent = '+';
    colWrap.append(colLabel, colMinus, colInput, colPlus);
    wrap.appendChild(colWrap);

    // Include sideboard
    const sbLabel = document.createElement('label');
    sbLabel.className = 'ds-export-sb-label';
    const sbCheck = document.createElement('input');
    sbCheck.type = 'checkbox'; sbCheck.checked = true;
    sbLabel.append(sbCheck, document.createTextNode(' Include sideboard'));
    wrap.appendChild(sbLabel);

    // Preview area
    const previewWrap = document.createElement('div');
    previewWrap.className = 'ds-export-preview-wrap';
    const loadingEl = document.createElement('div');
    loadingEl.className = 'ds-export-loading';
    loadingEl.textContent = 'Generating image…';
    const previewImg = document.createElement('img');
    previewImg.className = 'ds-export-preview-img';
    previewImg.hidden = true;
    const errorEl = document.createElement('p');
    errorEl.className = 'ds-export-error';
    errorEl.hidden = true;
    previewWrap.append(loadingEl, previewImg, errorEl);
    wrap.appendChild(previewWrap);

    // Actions
    const actionsRow = document.createElement('div');
    actionsRow.className = 'ds-export-actions';
    actionsRow.hidden = true;
    const saveBtn = document.createElement('button');
    saveBtn.className = 'btn-ghost';
    saveBtn.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13"
      viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"
      stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>
      <polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/>
    </svg> Save image`;
    const copyImgBtn = document.createElement('button');
    copyImgBtn.className = 'btn-primary';
    copyImgBtn.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13"
      viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"
      stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <rect x="9" y="9" width="13" height="13" rx="2" ry="2"/>
      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>
    </svg> Copy image`;
    actionsRow.append(copyImgBtn, saveBtn);
    wrap.appendChild(actionsRow);

    let _lastBlob = null;
    let _renderToken = 0;

    const renderPreview = async () => {
      const token = ++_renderToken;
      loadingEl.hidden = false;
      loadingEl.textContent = 'Generating image…';
      previewImg.hidden = true;
      errorEl.hidden = true;
      actionsRow.hidden = true;
      if (previewImg.src.startsWith('blob:')) URL.revokeObjectURL(previewImg.src);
      _lastBlob = null;

      const main = deck.parsed?.main || [];
      const sb   = deck.parsed?.sideboard || [];
      const totalQty = main.reduce((s, e) => s + e.qty, 0);
      const meta = { deckName: deck.name || 'Deck', username: '', cardCount: totalQty };
      const opts = { includeSideboard: sbCheck.checked, numCols: _cols };

      try {
        const fn = _layout === 'grid'
          ? window.generateGridImage
          : window.generateDeckImage;
        if (!fn) {
          loadingEl.textContent = 'Image generation not available on desktop.';
          return;
        }
        const blob = await fn(main, sb, deck.cardMap, meta, opts);
        if (_renderToken !== token) return;
        _lastBlob = blob;
        previewImg.onload = () => { loadingEl.hidden = true; };
        previewImg.src = URL.createObjectURL(blob);
        previewImg.hidden = false;
        actionsRow.hidden = false;
      } catch(err) {
        if (_renderToken !== token) return;
        loadingEl.textContent = 'Error: ' + err.message;
      }
    };

    function setLayout(l) {
      _layout = l;
      stackedBtn.classList.toggle('active', l === 'stacked');
      stackedBtn.setAttribute('aria-pressed', String(l === 'stacked'));
      gridBtn.classList.toggle('active', l === 'grid');
      gridBtn.setAttribute('aria-pressed', String(l === 'grid'));
      colWrap.hidden = l !== 'grid';
      renderPreview();
    }

    stackedBtn.addEventListener('click', () => setLayout('stacked'));
    gridBtn.addEventListener('click',    () => setLayout('grid'));
    colMinus.addEventListener('click', () => {
      _cols = Math.max(1, _cols - 1); colInput.value = _cols; renderPreview();
    });
    colPlus.addEventListener('click', () => {
      _cols = Math.min(12, _cols + 1); colInput.value = _cols; renderPreview();
    });
    colInput.addEventListener('change', () => {
      _cols = Math.max(1, Math.min(12, parseInt(colInput.value) || 8));
      colInput.value = _cols; renderPreview();
    });
    sbCheck.addEventListener('change', renderPreview);

    saveBtn.addEventListener('click', () => {
      if (!_lastBlob) return;
      const a = document.createElement('a');
      a.href = URL.createObjectURL(_lastBlob);
      a.download = `${(deck.name || 'deck').replace(/[^a-z0-9]/gi, '-')}.png`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    });

    copyImgBtn.addEventListener('click', async () => {
      if (!_lastBlob) return;
      try {
        await navigator.clipboard.write([
          new ClipboardItem({ 'image/png': _lastBlob }),
        ]);
        copyImgBtn.textContent = 'Copied!';
        setTimeout(() => {
          copyImgBtn.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13"
            viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"
            stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <rect x="9" y="9" width="13" height="13" rx="2" ry="2"/>
            <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>
          </svg> Copy image`;
        }, 1500);
      } catch { /* Clipboard API not available */ }
    });

    // Kick off render immediately
    renderPreview();
    return wrap;
  }

  _buildExportTextTab(deck) {
    const wrap = document.createElement('div');
    wrap.className = 'ds-export-text-wrap';

    // Arena / Plain toggle
    const toggleRow = document.createElement('div');
    toggleRow.className = 'ds-export-layout-row';
    let _textFmt = 'arena';
    const arenaBtn = document.createElement('button');
    arenaBtn.className = 'ds-layout-btn active';
    arenaBtn.setAttribute('aria-pressed', 'true');
    arenaBtn.textContent = 'MTG Arena';
    const plainBtn = document.createElement('button');
    plainBtn.className = 'ds-layout-btn';
    plainBtn.setAttribute('aria-pressed', 'false');
    plainBtn.textContent = 'Plain list';
    toggleRow.append(arenaBtn, plainBtn);
    wrap.appendChild(toggleRow);

    const deckText = deck.text || serializeDecklist(deck.parsed);
    const pre = document.createElement('pre');
    pre.className = 'ds-export-pre';
    pre.textContent = deckText;
    wrap.appendChild(pre);

    const copyBtn = document.createElement('button');
    copyBtn.className = 'btn-primary';
    copyBtn.textContent = 'Copy for Arena';
    copyBtn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(pre.textContent);
        copyBtn.textContent = 'Copied!';
        setTimeout(() => { copyBtn.textContent = 'Copy for Arena'; }, 1500);
      } catch { /* fallback */ const ta = document.createElement('textarea'); ta.value = pre.textContent; document.body.appendChild(ta); ta.select(); document.execCommand('copy'); ta.remove(); }
    });
    wrap.appendChild(copyBtn);

    function setFmt(fmt) {
      _textFmt = fmt;
      arenaBtn.classList.toggle('active', fmt === 'arena');
      arenaBtn.setAttribute('aria-pressed', String(fmt === 'arena'));
      plainBtn.classList.toggle('active', fmt === 'plain');
      plainBtn.setAttribute('aria-pressed', String(fmt === 'plain'));
      if (fmt === 'plain') {
        // Strip set/collector codes from Arena format
        pre.textContent = deckText.split('\n')
          .map(l => l.replace(/\s+\([A-Z0-9]+\)\s+\d+$/, ''))
          .join('\n');
      } else {
        pre.textContent = deckText;
      }
    }
    arenaBtn.addEventListener('click', () => setFmt('arena'));
    plainBtn.addEventListener('click', () => setFmt('plain'));

    return wrap;
  }

  _buildExportShareTab(deck) {
    const wrap = document.createElement('div');
    wrap.className = 'ds-export-share-wrap';

    const desc = document.createElement('p');
    desc.className = 'ds-export-share-desc';
    desc.textContent = 'Share this deck with a link. Anyone with the link can view the decklist.';
    wrap.appendChild(desc);

    const urlDisplay = document.createElement('div');
    urlDisplay.className = 'ds-export-share-url';
    const h = window.location.hash;
    urlDisplay.textContent = h
      ? window.location.origin + window.location.pathname + h
      : '(Load the deck first)';
    wrap.appendChild(urlDisplay);

    const copyLinkBtn = document.createElement('button');
    copyLinkBtn.className = 'btn-primary';
    copyLinkBtn.textContent = 'Copy link';
    copyLinkBtn.addEventListener('click', async () => {
      const url = urlDisplay.textContent;
      if (!url || url.startsWith('(')) return;
      try {
        await navigator.clipboard.writeText(url);
        copyLinkBtn.textContent = 'Copied!';
        setTimeout(() => { copyLinkBtn.textContent = 'Copy link'; }, 1500);
      } catch { /* fallback */ }
    });
    wrap.appendChild(copyLinkBtn);

    return wrap;
  }

  // ── Chat ───────────────────────────────────────────────────────────────────

  _toggleChat(deck) {
    if (!this._chatEl) {
      this._chatEl = this._buildChatPanel(deck);
    }
    const open = this.shell.toggleChat(this._chatEl);
    this._chatToggleBtn?.classList.toggle('active', open);
  }

  _buildChatPanel(deck) {
    const el = document.createElement('div');
    el.className = 'dsv-chat';

    // Usage
    this._chatUsageEl = document.createElement('div');
    this._chatUsageEl.className = 'dsv-chat-usage';
    this._chatUsageEl.hidden    = true;
    el.appendChild(this._chatUsageEl);

    this._refreshChatUsage();

    // Messages
    this._chatMessagesEl = document.createElement('div');
    this._chatMessagesEl.className = 'dsv-chat-messages';
    this._chatMessagesEl.setAttribute('role', 'log');
    this._chatMessagesEl.setAttribute('aria-live', 'polite');

    // Welcome message
    this._appendChatMsg('assistant',
      'Ask me about your deck — card suggestions, strategy, matchups, sideboard advice.');

    el.appendChild(this._chatMessagesEl);

    // Typing indicator
    this._typingEl = document.createElement('div');
    this._typingEl.className = 'dsv-chat-typing';
    this._typingEl.hidden    = true;
    this._typingEl.innerHTML = `<div class="ai-chat-typing-dots">
      <span></span><span></span><span></span>
    </div>`;
    el.appendChild(this._typingEl);

    // Composer
    const composer = document.createElement('div');
    composer.className = 'dsv-chat-composer';

    this._chatInput = document.createElement('textarea');
    this._chatInput.className   = 'dsv-chat-input';
    this._chatInput.rows        = 1;
    this._chatInput.maxLength   = 1000;
    this._chatInput.placeholder = 'Ask about your deck…';
    this._chatInput.setAttribute('aria-label', 'Chat message');
    this._chatInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        this._sendChatMsg(deck);
      }
    });

    const sendBtn = document.createElement('button');
    sendBtn.className = 'dsv-chat-send';
    sendBtn.setAttribute('aria-label', 'Send');
    sendBtn.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"
      viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"
      stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="m22 2-7 20-4-9-9-4Z"/>
      <path d="M22 2 11 13"/>
    </svg>`;
    sendBtn.addEventListener('click', () => this._sendChatMsg(deck));

    // AI remaining footer
    const footer = document.createElement('div');
    footer.className = 'dsv-chat-footer';
    this._chatRemainingEl = document.createElement('span');
    this._chatRemainingEl.className = 'dsv-chat-remaining';
    footer.appendChild(this._chatRemainingEl);

    composer.append(this._chatInput, sendBtn);
    el.append(composer, footer);
    return el;
  }

  async _refreshChatUsage() {
    try {
      const r = await getAiUsage();
      if (r?.budget_remaining_usd !== undefined) {
        const rem = parseFloat(r.budget_remaining_usd).toFixed(2);
        if (this._chatRemainingEl) {
          this._chatRemainingEl.textContent = `$${rem} of AI left this month`;
        }
      }
    } catch { /* non-fatal */ }
  }

  async _sendChatMsg(deck) {
    if (this._chatLoading) return;
    const session = this.shell.getSession();
    if (!session) {
      this._appendChatMsg('assistant', 'Sign in to use AI Chat.');
      return;
    }

    const text = this._chatInput.value.trim();
    if (!text) return;

    this._chatInput.value = '';
    this._appendChatMsg('user', text);
    this._chatMsgs.push({ role: 'user', content: text });

    this._chatLoading = true;
    this._typingEl.hidden = false;
    this._chatMessagesEl.scrollTop = this._chatMessagesEl.scrollHeight;

    try {
      const r = await aiChatSend(
        this._chatMsgs.slice(-10),
        deck.text || '',
        deck.format || '',
      );
      this._typingEl.hidden = true;
      this._chatLoading     = false;

      if (r.error) {
        this._appendChatMsg('assistant', `Error: ${r.error}`);
        return;
      }
      const reply = r.message || r.content || '';
      this._chatMsgs.push({ role: 'assistant', content: reply });
      this._appendChatMsg('assistant', reply);

      if (r.usage) {
        const rem = parseFloat(r.usage.budget_remaining_usd ?? 0).toFixed(2);
        if (this._chatRemainingEl) {
          this._chatRemainingEl.textContent = `$${rem} of AI left this month`;
        }
      }
    } catch (err) {
      this._typingEl.hidden = true;
      this._chatLoading     = false;
      this._appendChatMsg('assistant', 'Error: ' + err.message);
    }
  }

  _appendChatMsg(role, text) {
    const msg = document.createElement('div');
    msg.className = `dsv-chat-msg dsv-chat-msg--${role}`;
    msg.textContent = text;
    this._chatMessagesEl.appendChild(msg);
    this._chatMessagesEl.scrollTop = this._chatMessagesEl.scrollHeight;
  }
}
