/**
 * Desktop Card Search view.
 *
 * Presents a full-page card browser:
 *  - Works with or without an active deck
 *  - With active deck: "Adding to <deck> · change" banner, add controls on tap
 *  - Without active deck: "Browsing without a deck" notice, hold still previews
 *  - Advanced filters: mana value chips, type, subtype typeahead, set typeahead,
 *    current Scryfall query display, Clear filters button
 *
 * @module desktop/views/search
 */

'use strict';

import { searchScryfall, aiCardSearch }  from '../../api.js';
import { getImageUrl, manaSymbol }       from '../../cards.js';
import { serializeDecklist }             from '../../parser.js';

const FORMATS = [
  ['', 'Any format'], ['standard', 'Standard'], ['pioneer', 'Pioneer'],
  ['modern', 'Modern'], ['legacy', 'Legacy'], ['commander', 'Commander'],
  ['historic', 'Historic'], ['timeless', 'Timeless'],
];

export class SearchView {
  constructor(shell) {
    this.shell      = shell;
    this._nextUrl    = null;
    this._loading    = false;
    this._advOpen    = false;
    this._colors     = new Set();
    this._format     = '';
    this._mvFilter   = new Set();   // mana value chips
    this._typeFilter = new Set();   // type button chips
    this._subtypes   = new Set();   // subtype tag pills
  }

  render() {
    this._root = document.createElement('div');
    this._root.className = 'dsv-search';

    // Active deck banner
    this._deckBanner = document.createElement('div');
    this._deckBanner.className = 'dsv-search-banner';
    this._refreshBanner();
    this._root.appendChild(this._deckBanner);

    // Search bar
    const bar = document.createElement('div');
    bar.className = 'dsv-search-bar';

    const queryWrap = document.createElement('div');
    queryWrap.className = 'dsv-search-query-wrap';

    this._queryInput = document.createElement('textarea');
    this._queryInput.id          = 'dsSearchQuery';
    this._queryInput.rows        = 1;
    this._queryInput.placeholder = 'Search: lightning bolt, t:creature c:r mv<=2 …';
    this._queryInput.className   = 'dsv-search-query';
    this._queryInput.setAttribute('aria-label', 'Scryfall card search');
    this._queryInput.setAttribute('autocomplete', 'off');
    this._queryInput.setAttribute('spellcheck',   'false');
    this._queryInput.setAttribute('autocapitalize', 'off');
    this._queryInput.setAttribute('enterkeyhint',   'search');
    this._queryInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); this._search(); }
    });

    const clearBtn = document.createElement('button');
    clearBtn.className = 'dsv-search-clear';
    clearBtn.setAttribute('aria-label', 'Clear search');
    clearBtn.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14"
      viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"
      stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>
    </svg>`;
    clearBtn.addEventListener('click', () => {
      this._queryInput.value = '';
      this._queryDisplay.hidden = true;
      this._results.innerHTML  = '';
      this._moreBtn.hidden     = true;
      this._nextUrl            = null;
    });

    queryWrap.append(this._queryInput, clearBtn);

    const searchBtn = document.createElement('button');
    searchBtn.className = 'btn-ghost dsv-search-btn';
    searchBtn.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="15" height="15"
      viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"
      stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <circle cx="11" cy="11" r="8"/><path d="m21 21-4.35-4.35"/>
    </svg>`;
    searchBtn.setAttribute('aria-label', 'Search cards');
    searchBtn.addEventListener('click', () => this._search());

    const aiBtn = document.createElement('button');
    aiBtn.className = 'btn-ghost dsv-ai-btn';
    aiBtn.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="15" height="15"
      viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"
      stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z"/>
    </svg>
    <span>AI Search</span>`;
    aiBtn.setAttribute('aria-label', 'AI card search');
    aiBtn.addEventListener('click', () => this._aiSearch());

    const filterToggle = document.createElement('button');
    filterToggle.className = 'btn-ghost dsv-filter-toggle';
    filterToggle.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="15" height="15"
      viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"
      stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <line x1="4" y1="6" x2="20" y2="6"/>
      <line x1="8" y1="12" x2="16" y2="12"/>
      <line x1="11" y1="18" x2="13" y2="18"/>
    </svg>`;
    filterToggle.setAttribute('aria-label', 'Advanced filters');
    filterToggle.setAttribute('aria-expanded', 'false');
    filterToggle.addEventListener('click', () => {
      this._advOpen = !this._advOpen;
      this._advFilters.hidden = !this._advOpen;
      filterToggle.setAttribute('aria-expanded', String(this._advOpen));
      filterToggle.classList.toggle('active', this._advOpen);
    });

    bar.append(queryWrap, searchBtn, aiBtn, filterToggle);

    // Color filter row
    const colorRow = document.createElement('div');
    colorRow.className = 'dsv-search-color-row';
    for (const sym of ['W', 'U', 'B', 'R', 'G', 'C', 'M']) {
      const pip = document.createElement('button');
      pip.className = `dsv-color-pip color-pip-${sym.toLowerCase()}`;
      pip.dataset.color = sym;
      pip.setAttribute('aria-label', sym);
      pip.setAttribute('aria-pressed', 'false');
      const img = manaSymbol(sym, 'sm');
      pip.appendChild(img);
      pip.addEventListener('click', () => {
        const on = this._colors.has(sym);
        if (on) this._colors.delete(sym); else this._colors.add(sym);
        pip.setAttribute('aria-pressed', String(!on));
        pip.classList.toggle('active', !on);
        // Dim inactive pips when any filter is active
        const hasActive = this._colors.size > 0;
        colorRow.querySelectorAll('.dsv-color-pip').forEach(p => {
          p.style.opacity = (hasActive && !p.classList.contains('active')) ? '0.45' : '';
        });
      });
      colorRow.appendChild(pip);
    }

    const fmtSel = document.createElement('select');
    fmtSel.className = 'dsv-format-select';
    fmtSel.setAttribute('aria-label', 'Format filter');
    for (const [v, l] of FORMATS) {
      const o = document.createElement('option');
      o.value = v; o.textContent = l;
      fmtSel.appendChild(o);
    }
    fmtSel.addEventListener('change', () => { this._format = fmtSel.value; });
    colorRow.appendChild(fmtSel);
    bar.appendChild(colorRow);

    // Advanced filters
    this._advFilters = document.createElement('div');
    this._advFilters.className = 'dsv-adv-filters';
    this._advFilters.hidden    = true;

    // 4-column grid: MV chips | Type chips | Subtype tag input | Set input
    const advGrid = document.createElement('div');
    advGrid.className = 'dsv-adv-grid';

    // Col 1: Mana value chips
    const mvCol = document.createElement('div');
    mvCol.className = 'dsv-adv-col';
    const mvColLbl = document.createElement('div');
    mvColLbl.className   = 'dsv-adv-label';
    mvColLbl.textContent = 'Mana value';
    const mvChips = document.createElement('div');
    mvChips.className = 'dsv-adv-chips';
    for (const v of ['0','1','2','3','4','5','6+']) {
      const chip = document.createElement('button');
      chip.className   = 'dsv-mv-chip';
      chip.textContent = v;
      chip.addEventListener('click', () => {
        const on = this._mvFilter.has(v);
        if (on) this._mvFilter.delete(v); else this._mvFilter.add(v);
        chip.classList.toggle('active', !on);
      });
      mvChips.appendChild(chip);
    }
    mvCol.append(mvColLbl, mvChips);
    advGrid.appendChild(mvCol);

    // Col 2: Type chips (Creature/Instant/…)
    const typeCol = document.createElement('div');
    typeCol.className = 'dsv-adv-col';
    const typeColLbl = document.createElement('div');
    typeColLbl.className   = 'dsv-adv-label';
    typeColLbl.textContent = 'Type (any of)';
    this._typeChipsEl = document.createElement('div');
    this._typeChipsEl.className = 'dsv-adv-chips';
    for (const type of ['Creature','Instant','Sorcery','Enchantment','Artifact','Planeswalker','Land']) {
      const chip = document.createElement('button');
      chip.className   = 'dsv-type-chip';
      chip.textContent = type;
      chip.addEventListener('click', () => {
        const on = this._typeFilter.has(type);
        if (on) this._typeFilter.delete(type); else this._typeFilter.add(type);
        chip.classList.toggle('active', !on);
      });
      this._typeChipsEl.appendChild(chip);
    }
    typeCol.append(typeColLbl, this._typeChipsEl);
    advGrid.appendChild(typeCol);

    // Col 3: Subtype tag input (pill tags + text input)
    const subtypeCol = document.createElement('div');
    subtypeCol.className = 'dsv-adv-col';
    const subtypeColLbl = document.createElement('div');
    subtypeColLbl.className   = 'dsv-adv-label';
    subtypeColLbl.textContent = 'Subtype';
    this._subtypeWrap = document.createElement('div');
    this._subtypeWrap.className = 'dsv-subtype-tags';
    this._subtypeInput = document.createElement('input');
    this._subtypeInput.type        = 'text';
    this._subtypeInput.placeholder = 'e.g. Goblin';
    this._subtypeInput.className   = 'dsv-subtype-input';
    this._subtypeInput.setAttribute('aria-label', 'Subtype filter');

    const addSubtype = (val) => {
      if (!val || this._subtypes.has(val)) return;
      this._subtypes.add(val);
      const tag = document.createElement('span');
      tag.className = 'dsv-subtype-tag';
      tag.dataset.sub = val;
      const tagText = document.createTextNode(val + ' ');
      const removeBtn = document.createElement('button');
      removeBtn.className = 'dsv-subtype-tag-remove';
      removeBtn.setAttribute('aria-label', `Remove ${val}`);
      removeBtn.textContent = 'x';
      removeBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this._subtypes.delete(val);
        tag.remove();
      });
      tag.append(tagText, removeBtn);
      this._subtypeWrap.insertBefore(tag, this._subtypeInput);
    };

    this._subtypeInput.addEventListener('keydown', (e) => {
      const v = this._subtypeInput.value.trim();
      if ((e.key === 'Enter' || e.key === ',') && v) {
        e.preventDefault();
        addSubtype(v);
        this._subtypeInput.value = '';
      } else if (e.key === 'Backspace' && !this._subtypeInput.value && this._subtypes.size > 0) {
        const last = [...this._subtypes].pop();
        this._subtypes.delete(last);
        this._subtypeWrap.querySelector(`[data-sub="${CSS.escape(last)}"]`)?.remove();
      }
    });
    this._subtypeWrap.addEventListener('click', () => this._subtypeInput.focus());
    this._subtypeWrap.appendChild(this._subtypeInput);
    subtypeCol.append(subtypeColLbl, this._subtypeWrap);
    advGrid.appendChild(subtypeCol);

    // Col 4: Set input
    const setCol = document.createElement('div');
    setCol.className = 'dsv-adv-col';
    const setColLbl = document.createElement('div');
    setColLbl.className   = 'dsv-adv-label';
    setColLbl.textContent = 'Set';
    this._setInput = document.createElement('input');
    this._setInput.type        = 'text';
    this._setInput.placeholder = 'e.g. MH3';
    this._setInput.className   = 'dsv-adv-input';
    this._setInput.setAttribute('aria-label', 'Set filter');
    setCol.append(setColLbl, this._setInput);
    advGrid.appendChild(setCol);

    this._advFilters.appendChild(advGrid);

    // Bottom row: query display + clear button
    const advQueryRow = document.createElement('div');
    advQueryRow.className = 'dsv-adv-query-row';
    this._queryDisplay = document.createElement('div');
    this._queryDisplay.className = 'dsv-adv-query-display';
    this._queryDisplay.hidden    = true;
    const clearFiltersBtn = document.createElement('button');
    clearFiltersBtn.className   = 'btn-ghost';
    clearFiltersBtn.textContent = 'Clear filters';
    clearFiltersBtn.addEventListener('click', () => this._clearAdvFilters());
    advQueryRow.append(this._queryDisplay, clearFiltersBtn);
    this._advFilters.appendChild(advQueryRow);

    bar.appendChild(this._advFilters);

    // Status
    this._status = document.createElement('div');
    this._status.className = 'dsv-search-status';
    this._status.hidden    = true;

    // Results
    this._results = document.createElement('div');
    this._results.className = 'dsv-search-results';
    this._results.setAttribute('aria-live', 'polite');
    this._results.setAttribute('aria-label', 'Search results');

    // More button
    this._moreBtn = document.createElement('button');
    this._moreBtn.className   = 'btn-ghost dsv-load-more';
    this._moreBtn.textContent = 'Load more results';
    this._moreBtn.hidden      = true;
    this._moreBtn.addEventListener('click', () => this._loadMore());

    this._root.append(bar, this._status, this._results, this._moreBtn);
    return this._root;
  }

  _refreshBanner() {
    const deck = this.shell.getActiveDeck();
    if (deck) {
      this._deckBanner.hidden = false;
      this._deckBanner.innerHTML = `Adding to
        <strong>${deck.name}</strong>
        <button class="dsv-banner-change btn-ghost">change</button>`;
      this._deckBanner.querySelector('.dsv-banner-change')
        ?.addEventListener('click', () => this.shell._navigate('mydecks'));
    } else {
      this._deckBanner.hidden = false;
      this._deckBanner.innerHTML =
        'Browsing without a deck. Set an active deck to add cards.';
      this._deckBanner.className = 'dsv-search-banner dsv-search-banner--no-deck';
    }
  }

  _buildQuery() {
    const parts = [this._queryInput.value.trim()];

    if (this._colors.size > 0) {
      parts.push(`c:${[...this._colors].join('')}`);
    }
    if (this._format) {
      parts.push(`f:${this._format}`);
    }
    if (this._mvFilter.size > 0) {
      const mvParts = [...this._mvFilter].map(v =>
        v === '6+' ? 'cmc>=6' : `cmc=${v}`
      );
      parts.push(`(${mvParts.join(' OR ')})`);
    }
    if (this._typeFilter.size > 0) {
      if (this._typeFilter.size === 1) {
        parts.push(`t:${[...this._typeFilter][0]}`);
      } else {
        parts.push(`(${[...this._typeFilter].map(t => `t:${t}`).join(' OR ')})`);
      }
    }
    if (this._subtypes.size > 0) {
      for (const sub of this._subtypes) parts.push(`t:${sub}`);
    }
    if (this._setInput?.value.trim()) {
      parts.push(`e:${this._setInput.value.trim()}`);
    }

    return parts.filter(Boolean).join(' ');
  }

  async _search() {
    const q = this._buildQuery();
    if (!q) return;

    this._queryDisplay.textContent = q;
    this._queryDisplay.hidden      = false;
    this._nextUrl  = null;
    this._results.innerHTML = '';
    this._moreBtn.hidden    = true;
    this._setStatus('Searching…', 'loading');

    try {
      const { cards, total, nextUrl } = await searchScryfall(q);
      this._nextUrl = nextUrl;
      this._setStatus(`${total.toLocaleString()} cards`, '');
      this._appendResults(cards);
      this._moreBtn.hidden = !nextUrl;
    } catch (err) {
      this._setStatus('Error: ' + err.message, 'error');
    }
  }

  async _loadMore() {
    if (!this._nextUrl || this._loading) return;
    this._loading = true;
    this._moreBtn.disabled = true;
    try {
      const { cards, nextUrl } = await searchScryfall(null, this._nextUrl);
      this._nextUrl = nextUrl;
      this._appendResults(cards);
      this._moreBtn.hidden   = !nextUrl;
      this._moreBtn.disabled = false;
    } catch (err) {
      this._setStatus('Error loading more: ' + err.message, 'error');
    } finally {
      this._loading = false;
    }
  }

  async _aiSearch() {
    const session = this.shell.getSession();
    if (!session) {
      this._setStatus('Sign in to use AI Search', 'error');
      return;
    }
    const q = this._queryInput.value.trim();
    if (!q) {
      this._setStatus('Enter a search description', 'error');
      return;
    }
    this._setStatus('Asking AI…', 'loading');
    try {
      const deck = this.shell.getActiveDeck();
      const r    = await aiCardSearch(q, deck?.text || '');
      if (r.error) { this._setStatus('AI error: ' + r.error, 'error'); return; }
      this._results.innerHTML = '';
      this._appendResults(r.cards || [], r.reasoning);
      this._setStatus(`${(r.cards || []).length} AI recommendations`, '');
    } catch (err) {
      this._setStatus('Error: ' + err.message, 'error');
    }
  }

  _clearAdvFilters() {
    this._colors.clear();
    this._mvFilter.clear();
    this._typeFilter.clear();
    this._subtypes.clear();
    this._format = '';
    if (this._setInput)    this._setInput.value    = '';
    if (this._subtypeInput) this._subtypeInput.value = '';
    if (this._subtypeWrap) {
      this._subtypeWrap.querySelectorAll('.dsv-subtype-tag').forEach(t => t.remove());
    }
    this._root.querySelectorAll('.dsv-color-pip, .dsv-mv-chip, .dsv-type-chip').forEach(el => {
      el.classList.remove('active');
      el.setAttribute('aria-pressed', 'false');
    });
  }

  _appendResults(cards, reasoning) {
    const deck = this.shell.getActiveDeck();
    for (const card of cards) {
      const tile = this._makeSearchTile(card, deck, reasoning?.[card.id]);
      this._results.appendChild(tile);
    }
  }

  _makeSearchTile(card, deck, reason) {
    const url = getImageUrl(card);
    const wrapper = document.createElement('div');
    wrapper.className = 'dsv-search-tile';

    // Card image wrapper (provides aspect-ratio + border-radius)
    const imgWrap = document.createElement('div');
    imgWrap.className = 'dsv-search-tile-img-wrap';

    const img = document.createElement('img');
    img.className = 'dsv-card-img';
    img.alt       = card.name;
    img.setAttribute('loading', 'lazy');
    img.setAttribute('draggable', 'false');
    if (url) img.src = url;
    else imgWrap.classList.add('img-error');
    img.addEventListener('error', () => imgWrap.classList.add('img-error'));

    const nameEl = document.createElement('div');
    nameEl.className   = 'dsv-card-name-label';
    nameEl.textContent = card.name;

    imgWrap.append(img, nameEl);

    // Add button overlay (only when deck is active)
    if (deck) {
      const addBtn = document.createElement('button');
      addBtn.className = 'dsv-search-add-btn';
      addBtn.setAttribute('aria-label', `Add ${card.name} to deck`);
      addBtn.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14"
        viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"
        stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <line x1="12" y1="5" x2="12" y2="19"/>
        <line x1="5" y1="12" x2="19" y2="12"/>
      </svg>`;
      addBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this._addCardToDeck(card, deck);
      });
      imgWrap.appendChild(addBtn);
    }

    // Color dots row below the card
    const dots = document.createElement('div');
    dots.className = 'dsv-search-tile-dots';
    const COLOR_HEX = { W: '#f5f0de', U: '#3b82f6', B: '#5b21b6', R: '#ef4444', G: '#22c55e' };
    for (const c of (card.colors || [])) {
      if (!COLOR_HEX[c]) continue;
      const dot = document.createElement('span');
      dot.className        = 'dsv-search-tile-dot';
      dot.style.background = COLOR_HEX[c];
      dots.appendChild(dot);
    }

    wrapper.append(imgWrap, dots);

    // Hold → preview
    let holdTimer = null, holdFired = false, sx = 0, sy = 0;
    wrapper.addEventListener('pointerdown', (e) => {
      sx = e.clientX; sy = e.clientY; holdFired = false;
      holdTimer = setTimeout(() => {
        holdTimer = null; holdFired = true;
        this.shell.showPreview(url, card.name);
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

    return wrapper;
  }

  _addCardToDeck(card, deck) {
    const existing = deck.parsed.main.find(
      e => e.name.toLowerCase() === card.name.toLowerCase()
    );
    if (existing) {
      existing.qty++;
    } else {
      deck.parsed.main.push({ qty: 1, name: card.name, setCode: null, collectorNumber: null });
    }

    // Update card map
    deck.cardMap.set(card.name.toLowerCase(), card);

    // Regenerate deck text
    deck.text = serializeDecklist(deck.parsed);

    this.shell.setActiveDeck(deck);
  }

  _setStatus(msg, type) {
    this._status.textContent = msg;
    this._status.hidden      = !msg;
    this._status.className   = `dsv-search-status${type ? ' ' + type : ''}`;
  }
}
