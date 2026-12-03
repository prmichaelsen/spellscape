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
import { fetchAllCards, aiChatSend, getAiUsage }   from '../../api.js';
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
  }

  // ── Entry point ─────────────────────────────────────────────────────────────

  render() {
    this._root = document.createElement('div');
    this._root.className = 'dsv-deck';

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

      const deck = {
        text:    text,
        parsed:  parsed,
        cardMap: this._cardMap,
        name:    parsed.name || 'Untitled',
        format:  this._format,
      };

      this.shell.setActiveDeck(deck);
      this._renderDeck(deck);
    } catch (err) {
      this._importStatus.textContent = 'Error loading cards: ' + err.message;
      this._importStatus.className   = 'dsv-import-status error';
    }
  }

  // ── Deck display ───────────────────────────────────────────────────────────

  _renderDeck(deck) {
    this._importPanel.hidden = true;
    this._deckPanel.hidden   = false;
    this._deckPanel.innerHTML = '';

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

    // Color filter pips (W U B R G + C + M)
    const colors = document.createElement('div');
    colors.className = 'dsv-color-pips';

    for (const sym of ['W', 'U', 'B', 'R', 'G']) {
      const pip = document.createElement('button');
      pip.className = `dsv-color-pip color-pip-${sym.toLowerCase()}`;
      pip.dataset.color = sym;
      pip.setAttribute('aria-label', sym);
      pip.setAttribute('aria-pressed', 'false');
      pip.setAttribute('title', { W:'White', U:'Blue', B:'Black', R:'Red', G:'Green' }[sym]);
      const img = manaSymbol(sym, 'sm');
      pip.appendChild(img);
      pip.addEventListener('click', () => {
        const active = this._colors.has(sym);
        if (active) { this._colors.delete(sym); pip.setAttribute('aria-pressed', 'false'); }
        else        { this._colors.add(sym);    pip.setAttribute('aria-pressed', 'true');  }
        pip.classList.toggle('active', !active);
        this._applyFilters();
      });
      colors.appendChild(pip);
    }
    bar.appendChild(colors);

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

    return bar;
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
    deck.name = deck.parsed.name || 'Untitled';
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

    const closeBtn = document.createElement('button');
    closeBtn.className = 'dsv-stats-close btn-ghost';
    closeBtn.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"
      viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"
      stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>
    </svg>`;
    closeBtn.setAttribute('aria-label', 'Close stats');
    closeBtn.addEventListener('click', () => this.shell.closeStats());
    el.appendChild(closeBtn);

    const rows = [
      ['Avg. mana value', stats.avgMv],
      ['Lands',           `${stats.landCount} — ${stats.landAdvice}`],
      ['Est. price',      `$${stats.estimatedPrice}`],
    ];
    const table = document.createElement('div');
    table.className = 'dsv-stats-table';
    for (const [k, v] of rows) {
      const row = document.createElement('div');
      row.className = 'dsv-stats-row';
      row.innerHTML = `<span class="dsv-stats-key">${k}</span>
                       <span class="dsv-stats-val">${v}</span>`;
      table.appendChild(row);
    }
    el.appendChild(table);

    // Mana curve
    const curveEl = document.createElement('div');
    curveEl.className = 'dsv-curve';
    const maxBar = Math.max(1, ...Object.values(stats.curve));
    for (const [mv, cnt] of Object.entries(stats.curve)) {
      if (!cnt) continue;
      const bar = document.createElement('div');
      bar.className = 'dsv-curve-bar-wrap';
      const barInner = document.createElement('div');
      barInner.className = 'dsv-curve-bar';
      barInner.style.height = `${Math.round((cnt / maxBar) * 80)}px`;
      const lbl = document.createElement('div');
      lbl.className   = 'dsv-curve-lbl';
      lbl.textContent = mv;
      bar.append(barInner, lbl);
      curveEl.appendChild(bar);
    }
    el.appendChild(curveEl);

    // Type breakdown
    const typeEl = document.createElement('div');
    typeEl.className = 'dsv-stats-types';
    for (const [type, cnt] of Object.entries(stats.typeCounts)) {
      if (!cnt) continue;
      const row = document.createElement('div');
      row.className = 'dsv-stats-type-row';
      row.innerHTML = `<span>${type}</span><span>${cnt}</span>`;
      typeEl.appendChild(row);
    }
    el.appendChild(typeEl);

    // Color counts
    const colorEl = document.createElement('div');
    colorEl.className = 'dsv-stats-colors';
    for (const [sym, cnt] of Object.entries(stats.colorCounts)) {
      if (!cnt) continue;
      const wrap = document.createElement('div');
      wrap.className = 'dsv-stats-color';
      const img = manaSymbol(sym, 'sm');
      const c   = document.createElement('span');
      c.textContent = cnt;
      wrap.append(img, c);
      colorEl.appendChild(wrap);
    }
    el.appendChild(colorEl);

    this.shell.openStats(el);
  }

  // ── Export ─────────────────────────────────────────────────────────────────

  _openExport(deck) {
    // Simple export modal — Arena text format
    const modal = document.createElement('div');
    modal.className = 'ds-modal-backdrop';

    const inner = document.createElement('div');
    inner.className = 'ds-modal';

    const header = document.createElement('div');
    header.className = 'ds-modal-header';
    header.innerHTML = `<span>Export deck</span>`;

    const closeBtn = document.createElement('button');
    closeBtn.className = 'bmc-close';
    closeBtn.setAttribute('aria-label', 'Close');
    closeBtn.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"
      viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"
      stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>
    </svg>`;
    closeBtn.addEventListener('click', () => modal.remove());
    header.appendChild(closeBtn);

    const textarea = document.createElement('textarea');
    textarea.className   = 'ds-export-textarea';
    textarea.rows        = 20;
    textarea.readOnly    = true;
    textarea.value       = deck.text || serializeDecklist(deck.parsed);

    const copyBtn = document.createElement('button');
    copyBtn.className   = 'btn-primary';
    copyBtn.textContent = 'Copy for Arena';
    copyBtn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(textarea.value);
        copyBtn.textContent = 'Copied!';
        setTimeout(() => { copyBtn.textContent = 'Copy for Arena'; }, 1500);
      } catch { /* fallback: select all */ textarea.select(); }
    });

    inner.append(header, textarea, copyBtn);
    modal.appendChild(inner);
    modal.addEventListener('click', (e) => { if (e.target === modal) modal.remove(); });
    document.body.appendChild(modal);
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
