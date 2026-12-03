/**
 * Desktop My Decks view.
 *
 * Table with: deck name, colors (mana SVGs), format, cards, last edited,
 * actions (Active deck badge or "Set active", delete).
 * Sort by name or last edited via header buttons with chevrons.
 * Filters: color multi-select, format select.
 * Footer: "X of N decks". New deck, Import buttons.
 *
 * @module desktop/views/mydecks
 */

'use strict';

import { loadCloudDecks, deleteCloudDeck, saveCloudDeck } from '../../api.js';
import { parseDecklist }                                   from '../../parser.js';
import { fetchAllCards }                                   from '../../api.js';
import { manaSymbol }                                      from '../../cards.js';

export class MyDecksView {
  constructor(shell) {
    this.shell   = shell;
    this._decks  = [];    // raw cloud deck objects
    this._sort   = 'edited'; // 'name' | 'edited'
    this._sortDir = 'desc';
    this._colorFilter  = new Set();
    this._formatFilter = '';
    this._nameQuery    = '';
  }

  render() {
    this._root = document.createElement('div');
    this._root.className = 'dsv-mydecks';

    // Header
    const hdr = document.createElement('div');
    hdr.className = 'dsv-mydecks-header';
    hdr.innerHTML = '<h2 class="dsv-section-title">My Decks</h2>';

    const actions = document.createElement('div');
    actions.className = 'dsv-mydecks-actions';

    const newBtn = document.createElement('button');
    newBtn.className   = 'btn-primary';
    newBtn.textContent = 'New deck';
    newBtn.addEventListener('click', () => this._newDeck());

    const importBtn = document.createElement('button');
    importBtn.className   = 'btn-ghost';
    importBtn.textContent = 'Import';
    importBtn.addEventListener('click', () => {
      // Navigate to deck view (which has the import panel)
      this.shell._navigate('deck');
    });

    actions.append(newBtn, importBtn);
    hdr.appendChild(actions);
    this._root.appendChild(hdr);

    // Filter bar
    const filterBar = document.createElement('div');
    filterBar.className = 'dsv-mydecks-filters';

    // Color multi-select
    const colorPips = document.createElement('div');
    colorPips.className = 'dsv-color-pips';
    for (const sym of ['W', 'U', 'B', 'R', 'G', 'M']) {
      const pip = document.createElement('button');
      pip.className = `dsv-color-pip color-pip-${sym.toLowerCase()}`;
      pip.dataset.color = sym;
      pip.setAttribute('aria-pressed', 'false');
      pip.setAttribute('aria-label', sym === 'M' ? 'Multicolor' : sym);
      const img = sym === 'M' ? manaSymbol('M', 'sm') : manaSymbol(sym, 'sm');
      pip.appendChild(img);
      pip.addEventListener('click', () => {
        const on = this._colorFilter.has(sym);
        if (on) this._colorFilter.delete(sym); else this._colorFilter.add(sym);
        pip.classList.toggle('active', !on);
        pip.setAttribute('aria-pressed', String(!on));
        // Dim inactive pips when any filter is active
        const hasActive = this._colorFilter.size > 0;
        colorPips.querySelectorAll('.dsv-color-pip').forEach(p => {
          p.style.opacity = (hasActive && !p.classList.contains('active')) ? '0.45' : '';
        });
        this._applyFilters();
      });
      colorPips.appendChild(pip);
    }

    const fmtSel = document.createElement('select');
    fmtSel.className = 'dsv-format-select';
    fmtSel.setAttribute('aria-label', 'Format filter');
    for (const [v, l] of [
      ['', 'Any format'], ['standard', 'Standard'], ['pioneer', 'Pioneer'],
      ['modern', 'Modern'], ['commander', 'Commander'],
    ]) {
      const o = document.createElement('option');
      o.value = v; o.textContent = l;
      fmtSel.appendChild(o);
    }
    fmtSel.addEventListener('change', () => {
      this._formatFilter = fmtSel.value;
      this._applyFilters();
    });

    // Name search filter
    const nameFilterWrap = document.createElement('label');
    nameFilterWrap.className = 'dsv-mydecks-name-filter-wrap';
    nameFilterWrap.setAttribute('aria-label', 'Filter decks by name');
    nameFilterWrap.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13"
      viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"
      stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <circle cx="11" cy="11" r="8"/><path d="m21 21-4.35-4.35"/>
    </svg>`;
    this._nameFilterInput = document.createElement('input');
    this._nameFilterInput.type        = 'text';
    this._nameFilterInput.placeholder = 'Filter decks';
    this._nameFilterInput.className   = 'dsv-mydecks-name-filter';
    this._nameFilterInput.setAttribute('autocomplete', 'off');
    this._nameFilterInput.addEventListener('input', () => {
      this._nameQuery = this._nameFilterInput.value.trim().toLowerCase();
      this._applyFilters();
    });
    nameFilterWrap.appendChild(this._nameFilterInput);

    filterBar.append(colorPips, fmtSel, nameFilterWrap);
    this._root.appendChild(filterBar);

    // Status line
    this._statusEl = document.createElement('div');
    this._statusEl.className = 'dsv-mydecks-status';
    this._statusEl.setAttribute('aria-live', 'polite');
    this._root.appendChild(this._statusEl);

    // Table
    const tableWrap = document.createElement('div');
    tableWrap.className = 'dsv-mydecks-table-wrap';

    this._table = document.createElement('table');
    this._table.className = 'dsv-mydecks-table';

    // Table head
    const thead = document.createElement('thead');
    thead.innerHTML = `<tr>
      <th class="dsv-th">
        <button class="dsv-sort-btn" data-sort="name">
          Name
          <span class="dsv-sort-icon" data-sort="name" aria-hidden="true"></span>
        </button>
      </th>
      <th class="dsv-th">Colors</th>
      <th class="dsv-th">Format</th>
      <th class="dsv-th">Cards</th>
      <th class="dsv-th">
        <button class="dsv-sort-btn" data-sort="edited">
          Last edited
          <span class="dsv-sort-icon" data-sort="edited" aria-hidden="true"></span>
        </button>
      </th>
      <th class="dsv-th">Actions</th>
    </tr>`;
    thead.querySelectorAll('.dsv-sort-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const col = btn.dataset.sort;
        if (this._sort === col) {
          this._sortDir = this._sortDir === 'asc' ? 'desc' : 'asc';
        } else {
          this._sort    = col;
          this._sortDir = col === 'edited' ? 'desc' : 'asc';
        }
        this._applyFilters();
        this._updateSortIcons();
      });
    });

    this._tbody = document.createElement('tbody');
    this._table.append(thead, this._tbody);
    tableWrap.appendChild(this._table);
    this._root.appendChild(tableWrap);

    // Loading indicator
    this._loadingEl = document.createElement('div');
    this._loadingEl.className   = 'dsv-loading';
    this._loadingEl.textContent = 'Loading decks…';
    this._root.appendChild(this._loadingEl);

    this._updateSortIcons();

    // Load decks
    this._loadDecks();

    return this._root;
  }

  async _loadDecks() {
    const session = this.shell.getSession();
    if (!session) {
      this._loadingEl.textContent = 'Sign in to view your decks.';
      return;
    }
    try {
      this._decks = await loadCloudDecks();
      this._loadingEl.hidden = true;
      this.shell.refreshMyDecksBadge(this._decks.length);
      this._applyFilters();
    } catch (err) {
      this._loadingEl.textContent = 'Error loading decks: ' + err.message;
    }
  }

  _applyFilters() {
    let decks = [...this._decks];

    // Name filter
    if (this._nameQuery) {
      decks = decks.filter(d => (d.name || '').toLowerCase().includes(this._nameQuery));
    }

    // Color filter: deck must contain ALL selected
    if (this._colorFilter.size > 0) {
      decks = decks.filter(d => {
        const dc = d.colors || [];
        if (this._colorFilter.has('M') && dc.length < 2) return false;
        for (const c of this._colorFilter) {
          if (c === 'M') continue;
          if (!dc.includes(c)) return false;
        }
        return true;
      });
    }

    // Format filter
    if (this._formatFilter) {
      decks = decks.filter(d => !d.format || d.format === this._formatFilter);
    }

    // Sort
    decks.sort((a, b) => {
      let va, vb;
      if (this._sort === 'name') {
        va = (a.name || '').toLowerCase();
        vb = (b.name || '').toLowerCase();
        return this._sortDir === 'asc' ? va.localeCompare(vb) : vb.localeCompare(va);
      } else {
        va = new Date(a.updated_at || a.created_at || 0).getTime();
        vb = new Date(b.updated_at || b.created_at || 0).getTime();
        return this._sortDir === 'asc' ? va - vb : vb - va;
      }
    });

    this._statusEl.textContent = `${decks.length} of ${this._decks.length} decks`;
    this._renderRows(decks);
  }

  _renderRows(decks) {
    this._tbody.innerHTML = '';

    if (decks.length === 0) {
      const tr = document.createElement('tr');
      const td = document.createElement('td');
      td.colSpan = 6;
      td.className   = 'dsv-empty-row';
      td.textContent = 'No decks yet. Create one to get started.';
      tr.appendChild(td);
      this._tbody.appendChild(tr);
      return;
    }

    const activeDeck = this.shell.getActiveDeck();

    for (const deck of decks) {
      const isActive = activeDeck?.savedId === deck.id;
      const tr = document.createElement('tr');
      tr.className = isActive ? 'dsv-deck-row active-deck' : 'dsv-deck-row';

      // Name
      const nameTd = document.createElement('td');
      nameTd.className = 'dsv-td dsv-deck-name';
      nameTd.textContent = deck.name || 'Untitled';

      // Colors
      const colorTd = document.createElement('td');
      colorTd.className = 'dsv-td dsv-deck-colors';
      for (const c of (deck.colors || [])) {
        colorTd.appendChild(manaSymbol(c, 'sm'));
      }
      if (!deck.colors || deck.colors.length === 0) {
        colorTd.textContent = '—';
      }

      // Format
      const fmtTd = document.createElement('td');
      fmtTd.className   = 'dsv-td';
      fmtTd.textContent = deck.format || '—';

      // Cards
      const cardsTd = document.createElement('td');
      cardsTd.className   = 'dsv-td';
      cardsTd.textContent = deck.card_count ?? '—';

      // Last edited
      const editTd = document.createElement('td');
      editTd.className   = 'dsv-td';
      editTd.textContent = deck.updated_at
        ? new Date(deck.updated_at).toLocaleDateString()
        : '—';

      // Actions
      const actTd = document.createElement('td');
      actTd.className = 'dsv-td dsv-deck-actions-cell';

      if (isActive) {
        const badge = document.createElement('span');
        badge.className   = 'dsv-active-badge';
        badge.textContent = 'Active';
        actTd.appendChild(badge);
      } else {
        const setBtn = document.createElement('button');
        setBtn.className   = 'btn-ghost dsv-set-active-btn';
        setBtn.textContent = 'Set active';
        setBtn.addEventListener('click', () => this._setActive(deck));
        actTd.appendChild(setBtn);
      }

      const delBtn = document.createElement('button');
      delBtn.className   = 'btn-ghost dsv-delete-btn';
      delBtn.setAttribute('aria-label', `Delete ${deck.name}`);
      delBtn.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14"
        viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"
        stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <polyline points="3 6 5 6 21 6"/>
        <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/>
      </svg>`;
      delBtn.addEventListener('click', () => this._deleteDeck(deck));
      actTd.appendChild(delBtn);

      tr.append(nameTd, colorTd, fmtTd, cardsTd, editTd, actTd);

      // Click row → load deck into Deck view
      tr.addEventListener('click', (e) => {
        if (e.target.closest('button')) return;
        this._openDeck(deck);
      });
      tr.style.cursor = 'pointer';

      this._tbody.appendChild(tr);
    }
  }

  _updateSortIcons() {
    const UP_SVG   = `<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m18 15-6-6-6 6"/></svg>`;
    const DOWN_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>`;
    const BOTH_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="10" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m7 9 5-5 5 5"/><path d="m7 15 5 5 5-5"/></svg>`;
    this._table?.querySelectorAll('.dsv-sort-icon').forEach(icon => {
      const col      = icon.dataset.sort;
      const isActive = col === this._sort;
      const isAsc    = this._sortDir === 'asc';
      if (isActive) {
        icon.innerHTML       = isAsc ? UP_SVG : DOWN_SVG;
        icon.style.opacity   = '1';
      } else {
        icon.innerHTML       = BOTH_SVG;
        icon.style.opacity   = '0.35';
      }
    });
  }

  async _openDeck(deck) {
    // Load the deck and navigate to deck view
    const text = deck.decklist || '';
    if (!text) return;

    const parsed = parseDecklist(text);
    const all    = [...(parsed.commander || []), ...parsed.main, ...parsed.sideboard];
    try {
      const { cardMap } = await fetchAllCards(all);
      const activeDeck  = {
        text, parsed, cardMap,
        name:    deck.name || parsed.name || 'Untitled',
        format:  deck.format || '',
        savedId: deck.id,
      };
      this.shell.setActiveDeck(activeDeck);
      this.shell._navigate('deck');
    } catch { /* silent */ }
  }

  async _setActive(deck) {
    await this._openDeck(deck);
  }

  async _deleteDeck(deck) {
    if (!confirm(`Delete "${deck.name}"?`)) return;
    try {
      await deleteCloudDeck(deck.id);
      this._decks = this._decks.filter(d => d.id !== deck.id);
      this.shell.refreshMyDecksBadge(this._decks.length);
      this._applyFilters();
    } catch (err) {
      alert('Error deleting deck: ' + err.message);
    }
  }

  async _newDeck() {
    // Show a simple inline new-deck form
    const name = prompt('New deck name:', 'Untitled deck');
    if (name === null) return;
    const format = prompt('Format (optional):', '');
    try {
      const r = await saveCloudDeck({
        name:     name || 'Untitled deck',
        format:   format || '',
        decklist: 'Deck\n',
        colors:   [],
      });
      if (r.id) {
        this._decks.unshift(r);
        this.shell.refreshMyDecksBadge(this._decks.length);
        this._applyFilters();
      }
    } catch (err) {
      alert('Error creating deck: ' + err.message);
    }
  }
}
