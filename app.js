'use strict';

// ── Phase detection ──────────────────────────────────────────────────────────
// ?p=N enables all features from P0 through PN.
// No parameter → P0 (public default). One constant to raise the default later.
const DEFAULT_PHASE = 9;
const PHASE = (() => {
  try {
    const raw = new URLSearchParams(location.search).get('p');
    const n = raw !== null ? parseInt(raw, 10) : DEFAULT_PHASE;
    return isNaN(n) ? DEFAULT_PHASE : Math.max(0, Math.min(n, 10));
  } catch (e) { return DEFAULT_PHASE; }
})();
// Add html.phase-N for every N from 1 to PHASE so CSS gates work cumulatively.
for (let i = 1; i <= PHASE; i++) {
  document.documentElement.classList.add('phase-' + i);
}

// ── Sample deck (shown on first visit) ──────────────────────────────────────
const SAMPLE_DECK = `Deck
16 Mountain
4 Rockface Village
4 Hired Claw
4 Emberheart Challenger
3 Hexing Squelcher
2 Spider-Punk
4 Slickshot Show-Off
4 Razorkin Needlehead
4 Pompous Battlemage
3 Nova Hellkite
4 Burst Lightning
2 Shock
4 Lightning Strike
2 Boltwave

Sideboard
4 Magebane Lizard
4 Fire Magic
4 Soul-Guide Lantern
2 Sunspine Lynx
1 Nova Hellkite`;

// ── Card-size preference ──────────────────────────────────────────────────────
const CARD_SIZE_KEY = 'spellscape-card-size';
// Named sizes map to card widths in px
const CARD_SIZES = { s: 130, m: 185, l: 260 };

function computeAutoCardWidth() {
  const w = window.innerWidth;
  if (w <= 640)  return 130;
  if (w <= 1024) return 165;
  if (w <= 1600) return 210;
  return 260;
}

function getCardSizePref() {
  try { return localStorage.getItem(CARD_SIZE_KEY) || 'auto'; } catch (e) { return 'auto'; }
}

function applyCardWidth(cw) {
  const ch  = Math.round(cw * 680 / 488);
  const rev = Math.max(40, Math.round(cw * 48 / 130)); // scale reveal (min 40)
  document.documentElement.style.setProperty('--cw',  cw + 'px');
  document.documentElement.style.setProperty('--ch',  ch + 'px');
  document.documentElement.style.setProperty('--rev', rev + 'px');
}

function resolveCardWidth(pref) {
  if (pref && CARD_SIZES[pref]) return CARD_SIZES[pref];
  return computeAutoCardWidth(); // 'auto' or unknown
}

// Apply on startup
applyCardWidth(resolveCardWidth(getCardSizePref()));

// Recompute on resize for 'auto' mode
let _cwResizeTimer = null;
window.addEventListener('resize', () => {
  clearTimeout(_cwResizeTimer);
  _cwResizeTimer = setTimeout(() => {
    if (getCardSizePref() === 'auto') {
      applyCardWidth(computeAutoCardWidth());
      // Sync active button state
      syncCardSizeBtns('auto');
    }
  }, 200);
});

function syncCardSizeBtns(active) {
  document.querySelectorAll('.card-size-opt').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.size === active);
  });
}

// ── Layout preference ────────────────────────────────────────────────────────
const LAYOUT_KEY = 'spellscape-deck-layout';

function getDefaultLayout() {
  try {
    const saved = localStorage.getItem(LAYOUT_KEY);
    if (saved === 'grid' || saved === 'row') return saved;
  } catch (e) { /* private browsing or quota */ }
  return window.matchMedia('(max-width: 600px)').matches ? 'grid' : 'row';
}

let currentLayout = getDefaultLayout();

function applyLayout(layout) {
  const prev = currentLayout;
  currentLayout = layout;
  const area = document.getElementById('columnsArea');
  if (area) area.classList.toggle('layout-grid', layout === 'grid');
  document.querySelectorAll('.settings-opt[data-layout]').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.layout === layout);
  });
  try { localStorage.setItem(LAYOUT_KEY, layout); } catch (e) { /* ignore */ }

  // P3: switching to/from list view requires a full re-render
  if (PHASE >= 3 && _lastMainEntries && (layout === 'list' || prev === 'list')) {
    renderMainDeck(_lastMainEntries, _lastCardMap);
  }
}

// ── New deck state ───────────────────────────────────────────────────────────
// When set, this name overrides the parsed deck name in the top bar.
// Set by initNewDeck(); cleared when user manually loads a named deck.
let _currentDeckName = null;
// Local library ID of the deck that is currently open/displayed.
// Null = no saved entry yet (brand new). Set whenever a deck is opened from
// My Decks or saved for the first time; cleared when "New deck" is created.
let _openDeckId = null;

// ── P9: Archetype detection state ────────────────────────────────────────────
let _archetypePopover    = null;   // Popover instance for archetype summary
let _archetypeDebounce   = null;   // debounce timer
let _archetypeChipEl     = null;   // chip element in deckInfo
let _archetypeData       = null;   // { archetype, macro_role, summary, key_cards }
let _archetypeLastHash   = null;   // deck hash for cache

// ── P7: live state ───────────────────────────────────────────────────────────
// Cumulative card data — merged from every Scryfall fetch (collection or search)
let _liveCardMap = new Map();
// Official rulings cache (card.id → ruling[]) — avoids re-fetching Scryfall
const _rulingsCache = new Map();
// Other printings cache (card.name → print[]) — avoids re-fetching Scryfall
const _printingsCache = new Map();
// Current selected format for search filtering + illegal-card highlighting
let _selectedFormat = (() => {
  try { return localStorage.getItem('spellscape-format') || ''; } catch (e) { return ''; }
})();
// Pagination URL for browser search
let _browserNextPage = null;

// ── Network deadline: every request ends ─────────────────────────────────────
// fetch() with an abort after 15s, or 120s for AI generation. The signal also
// covers reading the body. js/ modules use this through window.netFetch.
// window._NET_TIMEOUT_MS overrides the deadline (tests set it small).
function netFetch(url, opts = {}) {
  const slow = /\/api\/ai\/(?!usage|chat-history)|\/commits\/draft-message/.test(url);
  const ctrl = new AbortController();
  setTimeout(() => ctrl.abort(new DOMException('Request timed out', 'TimeoutError')),
    window._NET_TIMEOUT_MS || (slow ? 120000 : 15000));
  return fetch(url, { signal: ctrl.signal, ...opts });
}

// ── Scryfall ─────────────────────────────────────────────────────────────────
const SCRYFALL_COLLECTION = 'https://api.scryfall.com/cards/collection';

async function scryfallCollectionFetch(identifiers) {
  const res = await netFetch(SCRYFALL_COLLECTION, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ identifiers }),
  });
  if (!res.ok) throw new Error(`Scryfall ${res.status}: ${res.statusText}`);
  return res.json();
}

async function fetchAllCards(entries) {
  // Deduplicate by name (case-insensitive) — same card can appear in main + sideboard
  const seen = new Set();
  const unique = [];
  for (const e of entries) {
    const key = e.name.toLowerCase();
    if (!seen.has(key)) { seen.add(key); unique.push(e); }
  }

  // Multi-part card names (Rooms, split, adventure, DFC) look like
  // "Central Elevator // Promising Stairs". Scryfall's /cards/collection
  // does NOT match the full name — it returns them in not_found. Send
  // only the front face (text before ' // ') as the lookup identifier;
  // Scryfall returns the card with its full name, which the indexing
  // below maps back to both the full name and the front face.
  const identifiers = unique.map(e =>
    e.setCode && e.collectorNumber
      ? { set: e.setCode.toLowerCase(), collector_number: e.collectorNumber }
      : { name: e.name.includes(' // ') ? e.name.split(' // ')[0].trim() : e.name }
  );

  const cardMap = new Map(); // name-lowercase → card
  const notFound = [];

  for (let i = 0; i < identifiers.length; i += 75) {
    const batch = identifiers.slice(i, i + 75);
    try {
      const data = await scryfallCollectionFetch(batch);
      if (data.data) {
        for (const card of data.data) {
          cardMap.set(card.name.toLowerCase(), card);
          // Also index by front face name for double-faced cards
          if (card.name.includes(' // ')) {
            const front = card.name.split(' // ')[0].toLowerCase();
            if (!cardMap.has(front)) cardMap.set(front, card);
          }
        }
      }
      if (data.not_found) {
        for (const nf of data.not_found) {
          notFound.push(nf.name || `${nf.set}/${nf.collector_number}`);
        }
      }
    } catch (err) {
      throw err;
    }
    // Polite pause between batches
    if (i + 75 < identifiers.length) {
      await new Promise(r => setTimeout(r, 120));
    }
  }

  return { cardMap, notFound };
}

// ── Decklist parser ──────────────────────────────────────────────────────────
function parseDecklist(text) {
  const result = { name: '', main: [], sideboard: [], commander: [], companion: [] };
  let section = 'main';

  for (const rawLine of text.split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;

    const upper = line.toUpperCase();
    if (upper === 'DECK')      { section = 'main';      continue; }
    if (upper === 'SIDEBOARD') { section = 'sideboard'; continue; }
    if (upper === 'COMMANDER') { section = 'commander'; continue; }
    if (upper === 'COMPANION') { section = 'companion'; continue; }
    if (upper === 'ABOUT')     { continue; }
    if (/^name\s+/i.test(line)) { result.name = line.replace(/^name\s+/i, '').trim(); continue; }

    // "4 Lightning Strike" or "4 Lightning Strike (FDN) 196" or "4 Lightning Strike (FDN) 196 *F*"
    const m = line.match(/^(\d+)\s+(.+?)(?:\s+\(([A-Za-z0-9_]+)\)\s+([0-9]+[a-z]?))?(?:\s+\*[^*]+\*)?$/);
    if (!m) continue;

    const qty  = parseInt(m[1], 10);
    const name = m[2].trim();
    const setCode         = m[3] || null;
    const collectorNumber = m[4] || null;

    if (qty < 1 || !name) continue;

    const entry = { qty, name, setCode, collectorNumber };
    if (section === 'main')      result.main.push(entry);
    else if (section === 'sideboard') result.sideboard.push(entry);
    else if (section === 'commander') result.commander.push(entry);
    else if (section === 'companion') result.companion.push(entry);
  }

  return result;
}

// ── Card utilities ───────────────────────────────────────────────────────────
function getImageUrl(card) {
  if (!card) return null;
  if (card.image_uris?.normal) return card.image_uris.normal;
  // Double-faced: use front face image
  if (card.card_faces?.[0]?.image_uris?.normal) return card.card_faces[0].image_uris.normal;
  return null;
}

function isLand(card) {
  return card ? (card.type_line || '').includes('Land') : false;
}

function getColumnKey(card) {
  if (!card)       return '1';   // unknown card → put in 1-drop column
  if (isLand(card)) return 'land';
  const cmc = Math.floor(card.cmc ?? 0);
  if (cmc <= 1)   return '1';
  if (cmc >= 6)   return '6+';
  return String(cmc);
}

// ── P5: Mana symbol renderer ─────────────────────────────────────────────────
// Parses {W}/{U}/{B}/{R}/{G}/{C}/{X}/{T}/{1}/{2}… in text and renders each
// as a colored inline circle.  Single-color symbols get their WUBRG color;
// everything else (generic, tap, hybrid, phyrexian) gets gray.
const MANA_COLOR_BG   = { W:'#f5f0de', U:'#3b82f6', B:'#2a1f38', R:'#ef4444', G:'#22c55e' };
const MANA_COLOR_TEXT = { W:'rgba(0,0,0,.8)', U:'#fff', B:'#c8b8d0', R:'#fff', G:'rgba(0,0,0,.8)' };
// Plain letter labels for special mana symbols — no emoji/unicode dingbats
const MANA_LABEL = { T:'T', Q:'Q', E:'E', S:'S', P:'P' };

function renderManaText(text, container) {
  // Split on {…} groups, keeping them as tokens
  const parts = text.split(/(\{[^}]+\})/g);
  for (const part of parts) {
    if (!part) continue;
    if (/^\{[^}]+\}$/.test(part)) {
      const raw = part.slice(1, -1);           // inner: "W", "2/W", "T", …
      const upper = raw.toUpperCase();
      const span = document.createElement('span');
      span.className = 'mana-sym';
      span.setAttribute('aria-label', raw);
      span.setAttribute('title', '{' + raw + '}');

      // Apply color for single WUBRG symbols
      const single = upper.length === 1 ? upper : null;
      if (single && MANA_COLOR_BG[single]) {
        span.style.background = MANA_COLOR_BG[single];
        span.style.color      = MANA_COLOR_TEXT[single];
        span.style.borderColor = 'rgba(255,255,255,.18)';
      }

      // Pick display label: special glyphs, short abbreviation, or the raw
      const shortLabel = MANA_LABEL[upper] || (raw.length > 2 ? raw.slice(0, 2) : raw);
      span.textContent = shortLabel;
      container.appendChild(span);
    } else {
      container.appendChild(document.createTextNode(part));
    }
  }
}

// ── Mana symbol image helper ──────────────────────────────────────────────────
// Returns an <img> element backed by a Scryfall SVG committed to assets/mana/.
// sym: 'W', 'U', 'B', 'R', 'G', 'C', 'M' (multicolor), 'Land',
//      or a digit string '0'..'7' / '7+'.
// size: 'sm' | 'md' (default) | 'lg'
function manaSymbol(sym, size) {
  const upper = String(sym).toUpperCase();
  const filename = {
    W: 'W', U: 'U', B: 'B', R: 'R', G: 'G',
    C: 'C', M: 'M', LAND: 'Land',
    '0':'0','1':'1','2':'2','3':'3','4':'4','5':'5','6':'6',
    '7':'7','7+':'7','8':'8','T':'T',
  }[upper === '7+' ? '7+' : upper] || null;

  const img = document.createElement('img');
  if (filename) {
    img.src = `assets/mana/${filename}.svg`;
  } else {
    // Generic: try numeric or fallback to colored circle via CSS
    img.src = `assets/mana/${upper}.svg`;
  }
  const names = {
    W: 'White', U: 'Blue', B: 'Black', R: 'Red', G: 'Green',
    C: 'Colorless', M: 'Multicolor', LAND: 'Land',
  };
  img.alt = names[upper] || upper;
  img.setAttribute('aria-label', names[upper] || upper);
  img.className = size === 'sm' ? 'mana-sym-img-sm' :
                  size === 'lg' ? 'mana-sym-img-lg' :
                  'mana-sym-img';
  img.setAttribute('draggable', 'false');
  return img;
}

// ── Preview ──────────────────────────────────────────────────────────────────
let previewOpen = false;
let _previewTrigger = null; // element that opened the preview (for focus return)
let _previewOpenedAt = 0;  // timestamp; prevents hold-release from closing immediately
let _previewGen = 0;        // generation counter; async fills abort when stale

// ── Keyword data (lazy-loaded from data/keywords.json) ───────────────────────
let _kwData = null;
async function loadKeywords() {
  if (_kwData) return _kwData;
  try {
    const r = await netFetch('data/keywords.json');
    _kwData = await r.json();
  } catch {
    _kwData = {};
  }
  return _kwData;
}

// Lucide-style inline SVG icons for keyword panel (14×14, stroke-based)
const _KW_SVG = (() => {
  const s = p => `<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${p}</svg>`;
  return {
    'flying':
      s('<path d="M20.24 12.24a6 6 0 0 0-8.49-8.49L5 10.5V19h8.5z"/><line x1="16" y1="8" x2="2" y2="22"/><line x1="17.5" y1="15" x2="9" y2="15"/>'),
    'haste':
      s('<polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/>'),
    'deathtouch':
      s('<circle cx="9" cy="12" r="1"/><circle cx="15" cy="12" r="1"/><path d="M8 20v2h8v-2"/><path d="m12.5 17-.5-1-.5 1h1z"/><path d="M16 20a2 2 0 0 0 1.56-3.25 8 8 0 1 0-11.12 0A2 2 0 0 0 8 20"/>'),
    'lifelink':
      s('<path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/>'),
    'first-strike':
      s('<polyline points="14.5 17.5 3 6 3 3 6 3 17.5 14.5"/><line x1="13" y1="19" x2="19" y2="13"/><line x1="16" y1="16" x2="20" y2="20"/><line x1="19" y1="21" x2="21" y2="19"/>'),
    'trample':
      s('<polyline points="23 6 13.5 15.5 8.5 10.5 1 18"/><polyline points="17 6 23 6 23 12"/>'),
    'vigilance':
      s('<path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7z"/><circle cx="12" cy="12" r="3"/>'),
    'reach':
      s('<circle cx="12" cy="12" r="10"/><line x1="22" y1="12" x2="18" y2="12"/><line x1="6" y1="12" x2="2" y2="12"/><line x1="12" y1="6" x2="12" y2="2"/><line x1="12" y1="22" x2="12" y2="18"/>'),
    'defender':
      s('<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>'),
    'hexproof':
      s('<rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>'),
    'indestructible':
      s('<polygon points="6 3 18 3 22 9 12 22 2 9 6 3"/><line x1="2" y1="9" x2="22" y2="9"/><line x1="12" y1="22" x2="6" y2="3"/><line x1="12" y1="22" x2="18" y2="3"/>'),
    'menace':
      s('<path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 3z"/>'),
    'equip':
      s('<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/>'),
    'cycling':
      s('<polyline points="1 4 1 10 7 10"/><polyline points="23 20 23 14 17 14"/><path d="M20.49 9A9 9 0 0 0 5.64 5.64L1 10m22 4-4.64 4.36A9 9 0 0 1 3.51 15"/>'),
    'generic':
      s('<circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="1" fill="currentColor"/>'),
  };
})();

function _kwIconSvg(key) {
  return _KW_SVG[key] || _KW_SVG['generic'];
}

function showPreview(url, name, card, aiReasoning) {
  if (!url) return;
  // P5: remember which element triggered the preview so we can return focus
  if (PHASE >= 5) _previewTrigger = document.activeElement;

  _previewGen++; // invalidate any previous async fill
  const gen = _previewGen;

  const overlay = document.getElementById('previewOverlay');
  const img     = document.getElementById('previewImg');
  img.src = url;
  img.alt = name || '';

  // P3: keyword definitions + related tokens (async)
  const details = document.getElementById('previewDetails');
  if (details) {
    details.innerHTML = '';
    details.hidden = true;
    if (PHASE >= 3 && card) {
      _renderPreviewAsync(card, details, aiReasoning, gen);
    }
  }

  overlay.hidden = false;
  previewOpen = true;
  _previewOpenedAt = Date.now();
  document.body.classList.add('modal-open');

  // P5: move focus into the overlay so keyboard users can read and Tab/Escape
  if (PHASE >= 5) {
    img.setAttribute('tabindex', '0');
    img.focus();
  }
}

function hidePreview() {
  _previewGen++; // abort any in-flight async fill
  document.getElementById('previewOverlay').hidden = true;
  const details = document.getElementById('previewDetails');
  if (details) { details.innerHTML = ''; details.hidden = true; }
  previewOpen = false;
  document.body.classList.remove('modal-open');

  // P5: return focus to the element that opened the preview
  if (PHASE >= 5 && _previewTrigger && _previewTrigger.isConnected) {
    _previewTrigger.focus();
    _previewTrigger = null;
  }
}

// Render a fetched rulings array into `container`.
// Called immediately if cached, or after a Scryfall rulings fetch.
function _renderRulings(rulings, container) {
  if (!rulings || rulings.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'pd-rulings-empty';
    empty.textContent = 'No official rulings.';
    container.appendChild(empty);
    return;
  }
  for (const r of rulings) {
    const entry = document.createElement('div');
    entry.className = 'pd-ruling-entry';
    const date = document.createElement('div');
    date.className = 'pd-ruling-date';
    date.textContent = r.published_at || '';
    const text = document.createElement('div');
    text.className = 'pd-ruling-text';
    text.textContent = r.comment || '';
    entry.appendChild(date);
    entry.appendChild(text);
    container.appendChild(entry);
  }
}

// Renders a list of card printings sorted by price into `container`.
function _renderPrintings(prints, container) {
  if (!prints || prints.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'pd-prints-empty';
    empty.textContent = 'No other printings found.';
    container.appendChild(empty);
    return;
  }
  const shown = prints.slice(0, 8);
  shown.forEach((p, i) => {
    const entry = document.createElement('div');
    entry.className = 'pd-print-entry' + (i === 0 ? ' pd-print-cheapest' : '');
    const setEl = document.createElement('div');
    setEl.className = 'pd-print-set';
    const year = p.released_at ? p.released_at.slice(0, 4) : '';
    setEl.textContent = p.set_name + (year ? ' (' + year + ')' : '');
    const priceEl = document.createElement('div');
    priceEl.className = 'pd-print-price';
    const usd = parseFloat(p.prices?.usd ?? '');
    if (!isNaN(usd)) {
      priceEl.textContent = '$' + usd.toFixed(2);
      if (i === 0 && usd < 1) {
        const badge = document.createElement('span');
        badge.className = 'pd-print-budget-badge';
        badge.textContent = 'budget';
        priceEl.appendChild(badge);
      }
    } else {
      priceEl.textContent = '—';
    }
    entry.appendChild(setEl);
    entry.appendChild(priceEl);
    container.appendChild(entry);
  });
  if (prints.length > 8) {
    const more = document.createElement('div');
    more.className = 'pd-prints-more';
    more.textContent = '+' + (prints.length - 8) + ' more printings';
    container.appendChild(more);
  }
}

// P3: keyword definitions + related tokens panel (async).
// Replaces oracle-text repeat with definitions for card.keywords and
// game-term matches in oracle text, plus token images from all_parts.
// Never shows oracle text, flavor text, type line, mana cost, or stats
// (those are already visible on the card image).
async function _renderPreviewAsync(card, panel, aiReasoning, gen) {
  const kwData = await loadKeywords();
  if (_previewGen !== gen) return; // preview was closed or changed

  panel.innerHTML = '';
  const face   = card.card_faces?.[0] || card;
  const oracle = [face.oracle_text, card.oracle_text].filter(Boolean).join('\n');

  // ── 1. AI reasoning section (from AI recommendations) ──────────────────
  if (aiReasoning) {
    const sec = document.createElement('div');
    sec.className = 'pd-ai-reason';
    const lbl = document.createElement('div');
    lbl.className = 'pd-ai-reason-label';
    lbl.textContent = 'Why this card';
    const txt = document.createElement('div');
    txt.className = 'pd-ai-reason-text';
    txt.textContent = aiReasoning;
    sec.appendChild(lbl);
    sec.appendChild(txt);
    panel.appendChild(sec);
  }

  // ── 1b. "Explain this card" button (P9.1 — signed-in, allowlisted users)
  if (PHASE >= 9 && _p8User && !aiReasoning) {
    const wrap = document.createElement('div');
    wrap.className = 'pd-explain-wrap';

    const btn = document.createElement('button');
    btn.className = 'pd-explain-btn';
    btn.setAttribute('type', 'button');
    btn.setAttribute('aria-label', 'Explain this card in my deck');
    btn.innerHTML =
      '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" ' +
      'stroke="currentColor" stroke-width="2" stroke-linecap="round" ' +
      'stroke-linejoin="round" aria-hidden="true">' +
      '<circle cx="12" cy="12" r="10"/>' +
      '<path d="M12 16v-4"/><path d="M12 8h.01"/>' +
      '</svg>Explain this card';
    wrap.appendChild(btn);
    panel.appendChild(wrap);

    // Result container (hidden until explain fires)
    const resultSec = document.createElement('div');
    resultSec.className = 'pd-ai-reason';
    resultSec.hidden = true;
    const resultLbl = document.createElement('div');
    resultLbl.className = 'pd-ai-reason-label';
    resultLbl.textContent = 'Card explained';
    const resultTxt = document.createElement('div');
    resultTxt.className = 'pd-ai-reason-text';
    resultSec.appendChild(resultLbl);
    resultSec.appendChild(resultTxt);
    panel.appendChild(resultSec);

    btn.addEventListener('click', async (e) => {
      e.stopPropagation(); // prevent bubble to previewOverlay's dismiss handler
      if (_previewGen !== gen) return;
      btn.disabled = true;
      btn.textContent = 'Thinking…';

      // Build deck context from current deck state
      const deck = (_lastMainEntries || []).slice(0, 60).map(e => ({
        name:  e.name,
        count: e.qty ?? e.count ?? 1,
      }));

      let explanation = null;
      try {
        const r = await apiCall('/api/ai/explain', {
          method: 'POST',
          body: {
            card_name: card.name,
            deck,
            archetype: _archetypeData?.archetype ?? '',
          },
        });
        if (_previewGen !== gen) return;
        if (r.ok && r.data?.explanation) {
          explanation = r.data.explanation;
        } else {
          const msg = r.data?.error || 'Could not explain this card right now.';
          showToast(msg);
        }
      } catch {
        if (_previewGen !== gen) return;
        showToast('Explain request failed. Try again.');
      }

      if (_previewGen !== gen) return;
      if (explanation) {
        resultTxt.textContent = explanation;
        resultSec.hidden = false;
        wrap.hidden = true;   // hide button row once result shows
        panel.hidden = false; // ensure panel visible
      } else {
        btn.disabled = false;
        btn.innerHTML =
          '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" ' +
          'stroke="currentColor" stroke-width="2" stroke-linecap="round" ' +
          'stroke-linejoin="round" aria-hidden="true">' +
          '<circle cx="12" cy="12" r="10"/>' +
          '<path d="M12 16v-4"/><path d="M12 8h.01"/>' +
          '</svg>Explain this card';
      }
    });
  }

  // ── 2. Keyword definitions ──────────────────────────────────────────────
  const shownKeys = new Set();
  const toShow    = [];

  // From card.keywords (official keyword abilities, e.g. Flying, Haste)
  for (const kw of (card.keywords || [])) {
    const entry = kwData[kw];
    if (entry) toShow.push({ name: kw, ...entry });
    shownKeys.add(kw.toLowerCase());
  }

  // From oracle text — only game terms (cat === 't', e.g. Treasure, Food)
  if (oracle) {
    for (const [term, entry] of Object.entries(kwData)) {
      if (entry.cat !== 't') continue;
      if (shownKeys.has(term.toLowerCase())) continue;
      const pat = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (new RegExp(`\\b${pat}\\b`, 'i').test(oracle)) {
        toShow.push({ name: term, ...entry });
        shownKeys.add(term.toLowerCase());
      }
    }
  }

  if (toShow.length > 0) {
    const sec = document.createElement('div');
    sec.className = 'pd-kw-section';
    for (const item of toShow) {
      const row  = document.createElement('div');
      row.className = 'pd-kw-row';
      const icon = document.createElement('span');
      icon.className = 'pd-kw-icon';
      icon.innerHTML = _kwIconSvg(item.icon || 'generic');
      const body = document.createElement('span');
      body.className = 'pd-kw-body';
      const nm = document.createElement('span');
      nm.className = 'pd-kw-name';
      nm.textContent = item.name;
      const df = document.createElement('span');
      df.className = 'pd-kw-def';
      df.textContent = item.def;
      body.appendChild(nm);
      body.appendChild(df);
      row.appendChild(icon);
      row.appendChild(body);
      sec.appendChild(row);
    }
    panel.appendChild(sec);
  }

  // ── 3. Related tokens from all_parts ───────────────────────────────────
  const tokenParts = (card.all_parts || []).filter(p =>
    (p.component === 'token' || p.component === 'combo_piece') &&
    p.uri !== card.uri
  );
  if (tokenParts.length > 0) {
    const sec = document.createElement('div');
    sec.className = 'pd-token-section';
    const hdr = document.createElement('div');
    hdr.className = 'pd-section-header';
    hdr.textContent = 'Related Tokens';
    sec.appendChild(hdr);
    const grid = document.createElement('div');
    grid.className = 'pd-token-grid';
    sec.appendChild(grid);
    panel.appendChild(sec);

    // Fetch token cards sequentially (rate-friendly)
    (async () => {
      for (const part of tokenParts) {
        if (_previewGen !== gen) return;
        try {
          const r = await netFetch(part.uri + '?format=json');
          if (!r.ok || _previewGen !== gen) continue;
          const tc = await r.json();
          if (_previewGen !== gen) return;
          const imgUrl = tc.image_uris?.normal ||
                         tc.card_faces?.[0]?.image_uris?.normal;
          if (!imgUrl) continue;
          const img = document.createElement('img');
          img.className = 'pd-token-img';
          img.src = imgUrl;
          img.alt = tc.name || part.name;
          img.setAttribute('draggable', 'false');
          grid.appendChild(img);
        } catch { /* skip failed token */ }
      }
    })();
  }

  // ── 4. Official Rulings (load on demand, Scryfall API, cached) ────────────
  if (card.id) {
    const sec = document.createElement('div');
    sec.className = 'pd-rulings-section';

    const hdr = document.createElement('div');
    hdr.className = 'pd-section-header';
    hdr.textContent = 'Official Rulings';
    sec.appendChild(hdr);

    const body = document.createElement('div');
    body.className = 'pd-rulings-body';
    sec.appendChild(body);
    panel.appendChild(sec);

    if (_rulingsCache.has(card.id)) {
      _renderRulings(_rulingsCache.get(card.id), body);
    } else {
      _mountScryfallLoader({
        body,
        btnClass: 'pd-rulings-load-btn',
        errClass: 'pd-rulings-empty',
        label: 'View rulings',
        noun: 'rulings',
        url: `https://api.scryfall.com/cards/${card.id}/rulings?format=json`,
        isStale: () => _previewGen !== gen,
        onLoaded: (rulings) => {
          _rulingsCache.set(card.id, rulings);
          body.innerHTML = '';
          _renderRulings(rulings, body);
        },
      });
    }
  }

  // ── 5. Other Printings (load on demand, Scryfall search, cached by name) ──
  if (card.name) {
    const sec = document.createElement('div');
    sec.className = 'pd-prints-section';

    const hdr = document.createElement('div');
    hdr.className = 'pd-section-header';
    hdr.textContent = 'Other Printings';
    sec.appendChild(hdr);

    const body = document.createElement('div');
    body.className = 'pd-prints-body';
    sec.appendChild(body);
    panel.appendChild(sec);

    if (_printingsCache.has(card.name)) {
      _renderPrintings(_printingsCache.get(card.name), body);
    } else {
      const q = encodeURIComponent('!"' + card.name + '"');
      _mountScryfallLoader({
        body,
        btnClass: 'pd-prints-load-btn',
        errClass: 'pd-prints-empty',
        label: 'View printings',
        noun: 'printings',
        url: 'https://api.scryfall.com/cards/search?q=' + q +
             '&unique=prints&order=usd&format=json',
        isStale: () => _previewGen !== gen,
        onLoaded: (prints) => {
          _printingsCache.set(card.name, prints);
          body.innerHTML = '';
          _renderPrintings(prints, body);
        },
      });
    }
  }

  // Show panel only if there's content
  if (_previewGen === gen && panel.children.length > 0) {
    panel.hidden = false;
  }
}

// ── P7: Global card selection state ──────────────────────────────────────────
// Only one card selected at a time. Click elsewhere deselects.
let _selectedCardWrapper = null;

function _deselectCard() {
  if (!_selectedCardWrapper) return;
  _selectedCardWrapper.classList.remove('card-selected');
  const ctrl = _selectedCardWrapper.querySelector('.deck-ctrl-overlay');
  if (ctrl) ctrl.remove();
  _selectedCardWrapper = null;
}

function _selectCard(wrapper, entry, card, isSb) {
  // Deselect any previous selection
  if (_selectedCardWrapper && _selectedCardWrapper !== wrapper) _deselectCard();
  if (_selectedCardWrapper === wrapper) {
    // Second tap on same card — deselect
    _deselectCard();
    return;
  }

  _selectedCardWrapper = wrapper;
  wrapper.classList.add('card-selected');

  // Build the inline control overlay
  const overlay = document.createElement('div');
  overlay.className = 'deck-ctrl-overlay';

  const ctrlRow = document.createElement('div');
  ctrlRow.className = 'deck-ctrl-row';

  const minusBtn = document.createElement('button');
  minusBtn.className = 'deck-ctrl-btn deck-ctrl-minus';
  minusBtn.setAttribute('aria-label', `Remove ${entry.name}`);
  minusBtn.textContent = '−'; // minus sign
  minusBtn.addEventListener('click', (ev) => {
    ev.stopPropagation();
    _deselectCard();
    deckRemoveCard(entry.name, isSb);
    // After rerender, re-select if card still exists
    requestAnimationFrame(() => _reSelectAfterRender(entry.name, isSb));
  });

  const qtyDisplay = document.createElement('div');
  qtyDisplay.className = 'deck-ctrl-qty';
  qtyDisplay.textContent = `x${entry.qty}`;
  qtyDisplay.setAttribute('aria-label', `${entry.qty} copies`);

  const plusBtn = document.createElement('button');
  plusBtn.className = 'deck-ctrl-btn deck-ctrl-plus';
  plusBtn.setAttribute('aria-label', `Add ${entry.name}`);
  plusBtn.textContent = '+';
  plusBtn.addEventListener('click', (ev) => {
    ev.stopPropagation();
    _deselectCard();
    deckAddCard(entry.name, card, isSb);
    requestAnimationFrame(() => _reSelectAfterRender(entry.name, isSb));
  });

  ctrlRow.append(minusBtn, qtyDisplay, plusBtn);
  overlay.appendChild(ctrlRow);

  // Move-to button
  const moveBtn = document.createElement('button');
  moveBtn.className = 'deck-ctrl-move';
  if (isSb) {
    moveBtn.textContent = 'Move to Main';
    moveBtn.setAttribute('aria-label', `Move ${entry.name} to main deck`);
    moveBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      _deselectCard();
      deckRemoveCard(entry.name, true);
      deckAddCard(entry.name, card, false);
    });
  } else {
    moveBtn.textContent = 'To SB';
    moveBtn.setAttribute('aria-label', `Move ${entry.name} to sideboard`);
    moveBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      _deselectCard();
      deckRemoveCard(entry.name, false);
      deckAddCard(entry.name, card, true);
    });
  }
  overlay.appendChild(moveBtn);

  wrapper.appendChild(overlay);
}

function _reSelectAfterRender(name, isSb) {
  // After rerenderDeck(), find the new wrapper by data-name and re-select it
  const container = isSb ? document.getElementById('sideboardCards') : document.getElementById('columnsArea');
  if (!container) return;
  const esc = name.replace(/"/g, '\\"');
  const newWrapper = container.querySelector(`.card-entry[data-name="${esc}"]`);
  if (!newWrapper) return; // card was removed (qty hit 0)
  const dl = parseDecklist(document.getElementById('decklistInput')?.value || '');
  const entries = isSb ? (dl.sideboard || []) : [...(dl.commander || []), ...dl.main];
  const newEntry = entries.find(e => e.name === name);
  const newCard = _liveCardMap.get(name.toLowerCase());
  if (newEntry && newCard) _selectCard(newWrapper, newEntry, newCard, isSb);
}

// Global click → deselect any selected card
document.addEventListener('click', (e) => {
  if (!_selectedCardWrapper) return;
  if (!e.target.closest('.card-entry.card-selected')) _deselectCard();
}, { passive: true });

// ── DOM builders ─────────────────────────────────────────────────────────────
function makeCardEntry(entry, card) {
  const url = getImageUrl(card);

  const wrapper = document.createElement('div');
  wrapper.className = 'card-entry';

  const img = document.createElement('img');
  img.className = 'card-img';
  img.alt = entry.name;
  img.setAttribute('loading', 'lazy');
  img.setAttribute('draggable', 'false');
  if (url) {
    img.src = url;
  } else {
    wrapper.classList.add('img-error');
  }
  img.addEventListener('error', () => {
    wrapper.classList.add('img-error');
    img.src = '';
  });

  const nameLabel = document.createElement('div');
  nameLabel.className = 'card-name-label';
  nameLabel.textContent = entry.name;

  const badge = document.createElement('div');
  badge.className = 'qty-badge';
  badge.textContent = `x${entry.qty}`;

  wrapper.append(img, nameLabel, badge);
  // Store card name on wrapper for _reSelectAfterRender()
  wrapper.dataset.name = entry.name;

  if (PHASE >= 7) {
    // Arena-style tap controls:
    //   tap   → select card (glow + inline -/qty/+ row)
    //   hold  → open full preview (400ms, cancel if pointer moves >8px)
    //   tap selected again → deselect

    let _holdTimer = null;
    let _holdFired = false;
    let _holdStartX = 0, _holdStartY = 0;

    wrapper.addEventListener('pointerdown', (e) => {
      _holdStartX = e.clientX;
      _holdStartY = e.clientY;
      _holdFired = false;
      _holdTimer = setTimeout(() => {
        _holdTimer = null;
        _holdFired = true;
        _deselectCard();
        showPreview(url, entry.name, card);
      }, 450);
    }, { passive: true });

    wrapper.addEventListener('pointermove', (e) => {
      if (!_holdTimer) return;
      const dx = Math.abs(e.clientX - _holdStartX);
      const dy = Math.abs(e.clientY - _holdStartY);
      if (dx > 8 || dy > 8) { clearTimeout(_holdTimer); _holdTimer = null; }
    }, { passive: true });

    const _cancelHold = () => { clearTimeout(_holdTimer); _holdTimer = null; };
    wrapper.addEventListener('pointerup', _cancelHold, { passive: true });
    wrapper.addEventListener('pointercancel', _cancelHold, { passive: true });

    wrapper.addEventListener('click', (e) => {
      if (_holdFired) { _holdFired = false; return; }
      e.stopPropagation();
      const isSb = wrapper.closest('#sideboardCards') !== null;
      _selectCard(wrapper, entry, card, isSb);
    });

    // Keyboard: Enter/Space to select, +/- to adjust, p to preview, Esc to deselect
    wrapper.setAttribute('tabindex', '0');
    wrapper.addEventListener('keydown', (e) => {
      const isSb = wrapper.closest('#sideboardCards') !== null;
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        _selectCard(wrapper, entry, card, isSb);
      } else if (e.key === '+' || e.key === '=') {
        e.preventDefault();
        deckAddCard(entry.name, card, isSb);
      } else if (e.key === '-' || e.key === '_') {
        e.preventDefault();
        deckRemoveCard(entry.name, isSb);
      } else if (e.key === 'p' || e.key === 'P') {
        e.preventDefault();
        showPreview(url, entry.name, card);
      } else if (e.key === 'Escape') {
        _deselectCard();
      }
    });
  } else {
    wrapper.addEventListener('click', () => showPreview(url, entry.name, card));
  }

  // P4: collection ownership badge (bottom-left corner)
  if (PHASE >= 4) {
    const cb = document.createElement('button');
    const ownedNow = getCollectionStatus(entry.name);
    cb.className = 'collect-badge' + (ownedNow ? ' owned' : '');
    cb.type = 'button';
    cb.setAttribute('aria-label', `Mark ${entry.name} as owned`);
    // SVG check for owned; dash for not-owned (no emoji)
    function cbSvg(owned) {
      return owned
        ? '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>'
        : '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="5" y1="12" x2="19" y2="12"/></svg>';
    }
    cb.innerHTML = cbSvg(ownedNow);
    cb.addEventListener('click', e => {
      e.stopPropagation();
      toggleCollectionCard(entry.name);
      const owned = getCollectionStatus(entry.name);
      cb.classList.toggle('owned', owned);
      cb.innerHTML = cbSvg(owned);
    });
    wrapper.appendChild(cb);
  }

  return wrapper;
}

function makeSideboardEntry(entry, card) {
  const url = getImageUrl(card);

  const wrapper = document.createElement('div');
  wrapper.className = 'sb-card-entry';

  const img = document.createElement('img');
  img.className = 'sb-card-img';
  img.alt = entry.name;
  img.setAttribute('loading', 'lazy');
  img.setAttribute('draggable', 'false');
  if (url) img.src = url;
  img.addEventListener('error', () => { img.src = ''; img.style.opacity = '.3'; });

  const info = document.createElement('div');
  info.className = 'sb-card-info';

  const nameEl = document.createElement('span');
  nameEl.className = 'sb-card-name';
  nameEl.textContent = entry.name;

  const qtyEl = document.createElement('span');
  qtyEl.className = 'sb-qty';
  qtyEl.textContent = `x${entry.qty}`;

  info.append(nameEl, qtyEl);
  wrapper.append(img, info);
  wrapper.addEventListener('click', () => showPreview(url, entry.name, card));
  return wrapper;
}

// ── Render main deck ─────────────────────────────────────────────────────────
const COLUMN_KEYS   = ['1', '2', '3', '4', '5', '6+', 'land'];
const COLUMN_LABELS = { '1':'1', '2':'2', '3':'3', '4':'4', '5':'5', '6+':'6+', 'land':'Lands' };

// P3: state kept so applyLayout can re-render on list toggle, and for canvas export
let _lastMainEntries = null;
let _lastSbEntries   = null;
let _lastCardMap     = null;
let _lastDeckName    = '';

function renderMainDeck(mainEntries, cardMap) {
  _lastMainEntries = mainEntries;
  _lastCardMap     = cardMap;

  // Sync upgrade path trigger button visibility (P9.1)
  if (typeof window._upgradeSyncTrigger === 'function') window._upgradeSyncTrigger();

  if (PHASE >= 3 && currentLayout === 'list') {
    renderMainDeckList(mainEntries, cardMap);
  } else {
    renderMainDeckImages(mainEntries, cardMap);
  }
}

function renderMainDeckImages(mainEntries, cardMap) {
  const groups = {};
  for (const k of COLUMN_KEYS) groups[k] = [];

  for (const entry of mainEntries) {
    const card = cardMap.get(entry.name.toLowerCase());
    const key  = getColumnKey(card);
    groups[key].push({ entry, card });
  }

  const area = document.getElementById('columnsArea');
  area.innerHTML = '';
  area.classList.remove('layout-list');

  for (const key of COLUMN_KEYS) {
    const items = groups[key];
    if (items.length === 0) continue;

    const col = document.createElement('div');
    col.className = 'mana-column';

    const hdr = document.createElement('div');
    hdr.className = 'col-header';
    hdr.textContent = COLUMN_LABELS[key];

    const totalQty = items.reduce((s, { entry }) => s + entry.qty, 0);
    const cnt = document.createElement('div');
    cnt.className = 'col-count';
    cnt.textContent = String(totalQty);

    const stack = document.createElement('div');
    stack.className = 'card-stack';
    for (const { entry, card } of items) {
      stack.appendChild(makeCardEntry(entry, card));
    }

    col.append(hdr, cnt, stack);
    area.appendChild(col);
  }
}

// P3: compact text list view
function renderMainDeckList(mainEntries, cardMap) {
  const groups = {};
  for (const k of COLUMN_KEYS) groups[k] = [];

  for (const entry of mainEntries) {
    const card = cardMap.get(entry.name.toLowerCase());
    const key  = getColumnKey(card);
    groups[key].push({ entry, card });
  }

  const area = document.getElementById('columnsArea');
  area.innerHTML = '';
  area.classList.add('layout-list');
  area.classList.remove('layout-grid');

  for (const key of COLUMN_KEYS) {
    const items = groups[key];
    if (items.length === 0) continue;

    const col = document.createElement('div');
    col.className = 'list-column';

    const totalQty = items.reduce((s, { entry }) => s + entry.qty, 0);
    const hdr = document.createElement('div');
    hdr.className = 'list-col-header';
    hdr.textContent = `${COLUMN_LABELS[key]}  ·  ${totalQty}`;
    col.appendChild(hdr);

    for (const { entry, card } of items) {
      const row = document.createElement('div');
      const url = getImageUrl(card);
      row.className = 'list-card-row' + (url ? ' clickable' : '');

      const qty = document.createElement('span');
      qty.className = 'list-qty';
      qty.textContent = entry.qty;

      const name = document.createElement('span');
      name.className = 'list-name';
      name.textContent = entry.name;

      row.append(qty, name);
      if (url) row.addEventListener('click', () => showPreview(url, entry.name, card));
      col.appendChild(row);
    }
    area.appendChild(col);
  }
}

// ── Render sideboard ─────────────────────────────────────────────────────────
function renderSideboard(sbEntries, cardMap) {
  _lastSbEntries = sbEntries;  // keep for canvas export
  // Sync sideboard guide trigger button visibility (P9.1)
  if (typeof window._sbGuideSyncTrigger === 'function') window._sbGuideSyncTrigger();

  const aside       = document.getElementById('sideboardAside');
  const countLabel  = document.getElementById('sideboardCountLabel');
  const cardsEl     = document.getElementById('sideboardCards');

  if (sbEntries.length === 0) {
    aside.hidden = true;
    return;
  }

  const totalQty = sbEntries.reduce((s, e) => s + e.qty, 0);
  countLabel.textContent = `· ${totalQty} Cards`;
  cardsEl.innerHTML = '';
  for (const entry of sbEntries) {
    const card = cardMap.get(entry.name.toLowerCase());
    cardsEl.appendChild(makeSideboardEntry(entry, card));
  }
  aside.hidden = false;
}

// ── Update deck info in top bar ──────────────────────────────────────────────
function updateDeckInfo(decklist) {
  // _currentDeckName overrides the parsed name when user set it via "New deck"
  const displayName = _currentDeckName !== null ? _currentDeckName : (decklist.name || '');
  _lastDeckName = displayName || decklist.name || '';  // keep for canvas export
  const info = document.getElementById('deckInfo');
  const totalQty = decklist.main.reduce((s, e) => s + e.qty, 0);
  info.innerHTML = '';

  if (displayName) {
    const nameEl = document.createElement('button');
    nameEl.className = 'deck-name deck-name-btn';
    nameEl.textContent = displayName;
    nameEl.setAttribute('aria-label', 'Rename deck — tap to edit');
    nameEl.setAttribute('title', 'Tap to rename');
    nameEl.addEventListener('click', () => {
      const current = _currentDeckName !== null ? _currentDeckName : (decklist.name || '');
      const next = prompt('Rename deck:', current);
      if (next !== null && next.trim()) {
        _currentDeckName = next.trim();
        updateDeckInfo(decklist);
      }
    });
    info.appendChild(nameEl);
  }

  const countEl = document.createElement('span');
  countEl.className = 'deck-count';
  countEl.textContent = `${totalQty} Cards`;
  info.appendChild(countEl);

  // P9: archetype chip (only when archetype data is loaded)
  if (PHASE >= 9 && _archetypeData) {
    _archetypeChipEl = _buildArchetypeChip(_archetypeData);
    info.appendChild(_archetypeChipEl);
  }
}

// ── P9: Archetype chip helpers ───────────────────────────────────────────────

function _deckHash(mainEntries) {
  // Simple stable hash of sorted card names + counts
  const str = mainEntries
    .map(e => `${e.name.toLowerCase()}:${e.qty}`)
    .sort()
    .join('|');
  let h = 0x811c9dc5 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

function _buildArchetypeChip(data) {
  const chip = document.createElement('button');
  chip.className = 'archetype-chip';
  chip.type = 'button';
  chip.setAttribute('aria-label', `Deck archetype: ${data.archetype}`);
  chip.textContent = data.archetype;

  // Build panel content
  const panelContent = document.createElement('div');
  panelContent.className = 'archetype-panel';
  const title = document.createElement('div');
  title.className = 'archetype-panel-title';
  title.textContent = data.archetype;
  const summary = document.createElement('div');
  summary.className = 'archetype-panel-summary';
  summary.textContent = data.summary;
  panelContent.appendChild(title);
  panelContent.appendChild(summary);
  if (data.key_cards && data.key_cards.length > 0) {
    const cardsRow = document.createElement('div');
    cardsRow.className = 'archetype-panel-cards';
    for (const name of data.key_cards.slice(0, 6)) {
      const tag = document.createElement('span');
      tag.className = 'archetype-card-tag';
      tag.textContent = name;
      cardsRow.appendChild(tag);
    }
    panelContent.appendChild(cardsRow);
  }

  const pop = new Popover({
    anchor: chip,
    content: panelContent,
    preferSide: 'bottom',
    preferAlign: 'start',
    id: 'archetypePopoverWrap',
    onClose: () => chip.classList.remove('active'),
  });
  _archetypePopover = pop;
  chip.addEventListener('click', () => pop.toggle());
  return chip;
}

async function _fetchArchetype(mainEntries, format) {
  if (PHASE < 9) return;
  if (mainEntries.reduce((s, e) => s + (e.qty || 0), 0) < 40) return; // skip tiny decks

  const hash = _deckHash(mainEntries);
  if (hash === _archetypeLastHash) return; // same deck; nothing to do

  _archetypeLastHash = hash;
  _archetypeData     = null;
  _archetypeChipEl   = null;

  try {
    const deck = mainEntries.map(e => ({ name: e.name, count: e.qty }));
    const r = await apiCall('/api/ai/archetype', {
      method: 'POST',
      body: { deck, format: format || '' },
    });
    if (!r.ok || !r.data) return;
    _archetypeData = r.data;
    // Inject chip into existing deckInfo if it's already rendered
    const info = document.getElementById('deckInfo');
    if (info) {
      const existing = info.querySelector('.archetype-chip');
      if (existing) existing.remove();
      const chip = _buildArchetypeChip(_archetypeData);
      info.appendChild(chip);
    }
  } catch (_) { /* non-fatal */ }
}

// Clear archetype when deck changes (new deck, import)
function _clearArchetype() {
  _archetypeData     = null;
  _archetypeLastHash = null;
  if (_archetypePopover) { _archetypePopover.close(); _archetypePopover = null; }
  const info = document.getElementById('deckInfo');
  if (info) {
    const chip = info.querySelector('.archetype-chip');
    if (chip) chip.remove();
  }
}

// ── P1 + P2: Deck stats strip ────────────────────────────────────────────────
const COLOR_META = {
  W: { name: 'White',     hex: '#f5f0e0' },
  U: { name: 'Blue',      hex: '#3b82f6' },
  B: { name: 'Black',     hex: '#6d6875' },
  R: { name: 'Red',       hex: '#ef4444' },
  G: { name: 'Green',     hex: '#22c55e' },
  C: { name: 'Colorless', hex: '#94a3b8' },
};

function makeBlock(labelText) {
  const block = document.createElement('div');
  block.className = 'stats-block';
  const label = document.createElement('span');
  label.className = 'stats-label';
  label.textContent = labelText;
  block.appendChild(label);
  return block;
}

// P1: Mana curve histogram
function makeCurveBlock(mainEntries, cardMap) {
  const keys = ['1','2','3','4','5','6+'];
  const curve = Object.fromEntries(keys.map(k => [k, 0]));
  for (const entry of mainEntries) {
    const card = cardMap.get(entry.name.toLowerCase());
    if (!card || isLand(card)) continue;
    const cmc = Math.floor(card.cmc ?? 0);
    const key = cmc <= 1 ? '1' : cmc >= 6 ? '6+' : String(cmc);
    curve[key] += entry.qty;
  }
  const maxCount = Math.max(1, ...Object.values(curve));

  const block = makeBlock('Curve');
  const bars = document.createElement('div');
  bars.className = 'curve-bars';
  bars.setAttribute('aria-label', 'Mana curve');
  for (const [key, count] of Object.entries(curve)) {
    const pct = Math.round((count / maxCount) * 100);
    const bar = document.createElement('div');
    bar.className = 'curve-bar';
    bar.setAttribute('title', `${key} drop: ${count} card${count === 1 ? '' : 's'}`);
    const fill = document.createElement('div');
    fill.className = 'curve-bar-fill';
    fill.style.height = pct + '%';
    const lbl = document.createElement('div');
    lbl.className = 'curve-bar-label';
    lbl.textContent = key;
    bar.append(fill, lbl);
    bars.appendChild(bar);
  }
  block.appendChild(bars);
  return block;
}

// P1: Color distribution pips
function makeColorBlock(mainEntries, cardMap) {
  const counts = {};
  for (const entry of mainEntries) {
    const card = cardMap.get(entry.name.toLowerCase());
    if (!card || isLand(card)) continue;
    const colors = card.colors || [];
    if (colors.length === 0) {
      counts['C'] = (counts['C'] || 0) + entry.qty;
    } else {
      for (const c of colors) counts[c] = (counts[c] || 0) + entry.qty;
    }
  }

  const block = makeBlock('Colors');
  const pips = document.createElement('div');
  pips.className = 'color-pips';
  pips.setAttribute('aria-label', 'Color distribution');
  for (const [key, meta] of Object.entries(COLOR_META)) {
    const count = counts[key] || 0;
    if (count === 0) continue;
    const pip = document.createElement('div');
    pip.className = 'color-pip';
    pip.setAttribute('title', `${meta.name}: ${count} card${count === 1 ? '' : 's'}`);
    // Use real mana symbol SVG
    pip.appendChild(manaSymbol(key, 'sm'));
    pips.appendChild(pip);
  }
  block.appendChild(pips);
  return block;
}

// P2: Total deck price (Scryfall USD, already in fetched data)
function makePriceBlock(mainEntries, cardMap) {
  let total = 0;
  let missing = 0;
  for (const entry of mainEntries) {
    const card = cardMap.get(entry.name.toLowerCase());
    const price = parseFloat(card?.prices?.usd ?? '');
    if (isNaN(price)) { missing++; continue; }
    total += price * entry.qty;
  }

  const block = makeBlock('Price');
  const val = document.createElement('div');
  val.className = 'stats-price' + (missing > 0 ? ' partial' : '');
  val.textContent = (missing > 0 ? '~' : '') + '$' + total.toFixed(2);
  if (missing > 0) {
    val.setAttribute('title',
      `${missing} card${missing === 1 ? '' : 's'} missing price data`);
  }
  block.appendChild(val);
  return block;
}

// P2: Format legality (using Scryfall legalities, already in fetched data)
const LEGALITY_FORMATS = ['standard','pioneer','modern'];
const LEGALITY_LABELS  = { standard: 'Std', pioneer: 'Pio', modern: 'Mod' };

function makeLegalityBlock(mainEntries, cardMap) {
  const status = Object.fromEntries(LEGALITY_FORMATS.map(f => [f, 'legal']));
  for (const entry of mainEntries) {
    const card = cardMap.get(entry.name.toLowerCase());
    if (!card) continue;
    const leg = card.legalities || {};
    for (const fmt of LEGALITY_FORMATS) {
      if (leg[fmt] === 'banned')    status[fmt] = 'banned';
      else if (leg[fmt] !== 'legal' && status[fmt] === 'legal')
        status[fmt] = leg[fmt] || 'not_legal';
    }
  }

  const block = makeBlock('Legal');
  const badges = document.createElement('div');
  badges.className = 'legality-badges';
  for (const fmt of LEGALITY_FORMATS) {
    const badge = document.createElement('span');
    const s = status[fmt];
    badge.className = 'legality-badge ' +
      (s === 'legal' ? 'legal' : s === 'banned' ? 'banned' : 'not-legal');
    badge.textContent = LEGALITY_LABELS[fmt];
    badge.setAttribute('title',
      `${fmt.charAt(0).toUpperCase() + fmt.slice(1)}: ${s.replace(/_/g,' ')}`);
    badges.appendChild(badge);
  }
  block.appendChild(badges);
  return block;
}

// P1: Average mana value
function makeAvgCmcBlock(mainEntries, cardMap) {
  let totalCmc = 0, spellCount = 0;
  for (const entry of mainEntries) {
    const card = cardMap.get(entry.name.toLowerCase());
    if (!card || isLand(card)) continue;
    totalCmc  += (card.cmc ?? 0) * entry.qty;
    spellCount += entry.qty;
  }
  const avg = spellCount > 0 ? (totalCmc / spellCount).toFixed(2) : '—';
  const block = makeBlock('Avg MV');
  const val = document.createElement('div');
  val.className = 'stats-avg-cmc';
  val.textContent = avg;
  block.appendChild(val);
  return block;
}

// P5: Mana base advisor — compares actual land count to a heuristic target
// based on the avg CMC of non-land spells in a 60-card deck.
function makeManaBaseBlock(mainEntries, cardMap) {
  let landCount = 0, totalCmc = 0, spellCount = 0;
  for (const entry of mainEntries) {
    const card = cardMap.get(entry.name.toLowerCase());
    if (isLand(card)) { landCount += entry.qty; continue; }
    if (!card) continue;
    totalCmc  += (card.cmc ?? 0) * entry.qty;
    spellCount += entry.qty;
  }
  const avg = spellCount > 0 ? totalCmc / spellCount : 0;

  // Heuristic target ranges for 60-card decks
  let lo, hi;
  if (avg < 1.5)      { lo = 18; hi = 20; }
  else if (avg < 2.0) { lo = 20; hi = 22; }
  else if (avg < 2.5) { lo = 22; hi = 24; }
  else if (avg < 3.0) { lo = 24; hi = 26; }
  else if (avg < 3.5) { lo = 25; hi = 27; }
  else                { lo = 26; hi = 28; }

  const block = makeBlock('Lands');
  const val = document.createElement('div');
  val.className = 'stats-mana-base';
  val.setAttribute('title',
    `Recommended ${lo}–${hi} lands for avg MV ${avg.toFixed(1)} (non-lands)`);

  if (landCount < lo) {
    val.textContent = `${landCount} · need ~${lo}`;
    val.classList.add('warn');
  } else if (landCount > hi) {
    val.textContent = `${landCount} · try ~${hi}`;
    val.classList.add('warn');
  } else {
    val.textContent = String(landCount);
    val.classList.add('ok');
  }
  block.appendChild(val);
  return block;
}

// Master stats renderer — builds strip from scratch each call
function renderStats(mainEntries, cardMap) {
  const strip = document.getElementById('statsStrip');
  if (!strip) return;
  strip.innerHTML = '';

  strip.appendChild(makeCurveBlock(mainEntries, cardMap));
  strip.appendChild(makeColorBlock(mainEntries, cardMap));
  strip.appendChild(makeAvgCmcBlock(mainEntries, cardMap));  // P1

  if (PHASE >= 2) {
    strip.appendChild(makePriceBlock(mainEntries, cardMap));
    strip.appendChild(makeLegalityBlock(mainEntries, cardMap));
  }

  if (PHASE >= 5) {
    strip.appendChild(makeManaBaseBlock(mainEntries, cardMap));
  }

  strip.hidden = false;
}

// ── My Decks library (localStorage) ──────────────────────────────────────────
const LIBRARY_KEY = 'spellscape-my-decks';
const LIBRARY_MAX = 100;

function getDeckLibrary() {
  try { return JSON.parse(localStorage.getItem(LIBRARY_KEY) || '[]'); }
  catch (e) { return []; }
}

// Delete the chat history for a deck from localStorage.
// Called when a deck is deleted from the library so storage stays clean.
function deleteDeckChatHistory(deckId) {
  if (!deckId) return;
  try { localStorage.removeItem(`spellscape_chat_${deckId}`); } catch (e) {}
}

// Save/update a deck in the library after a successful load.
// openId: existing library entry id to update in-place (null = create new).
// cardMap: Scryfall card map (used to extract color identity).
// Returns the library entry id (new or existing).
function saveDeckToLibrary(text, decklist, cardMap, openId) {
  try {
    const name = (_currentDeckName !== null ? _currentDeckName : decklist.name) ||
      (decklist.main[0]
        ? `${decklist.main[0].qty}× ${decklist.main[0].name} …`
        : 'Unnamed deck');
    const mainEntries = [...decklist.commander, ...decklist.main];
    const cardCount = mainEntries.reduce((s, e) => s + e.qty, 0);
    // Extract color identity (skip pure lands — same logic as _applyDeckColors)
    const COLOR_SORT = { W: 0, U: 1, B: 2, R: 3, G: 4 };
    const deckColors = new Set();
    if (cardMap) {
      for (const entry of mainEntries) {
        const card = cardMap.get(entry.name.toLowerCase());
        if (!card) continue;
        const tl = (card.type_line || '').toLowerCase();
        if (tl.startsWith('land') || tl.startsWith('basic land')) continue;
        const ci = card.color_identity || card.colors || [];
        for (const c of ci) deckColors.add(c.toUpperCase());
      }
    }
    const colors = [...deckColors].sort(
      (a, b) => (COLOR_SORT[a] ?? 5) - (COLOR_SORT[b] ?? 5)
    );
    const existing = getDeckLibrary();
    // Match by id when updating in-place, otherwise fall back to text match.
    const idx = openId
      ? existing.findIndex(d => d.id === openId)
      : existing.findIndex(d => d.text === text);
    const prevEntry = idx >= 0 ? existing[idx] : null;
    const entry = {
      id: prevEntry?.id || ('deck-' + Date.now()),
      // Keep the user-visible name stable on in-place updates.
      name: prevEntry?.name || name,
      text,
      format: _selectedFormat || '',
      cardCount,
      colors,
      savedAt: Date.now(),
    };
    if (idx >= 0) existing.splice(idx, 1);
    existing.unshift(entry);
    localStorage.setItem(LIBRARY_KEY, JSON.stringify(existing.slice(0, LIBRARY_MAX)));
    return entry.id;
  } catch (e) { return null; /* private browsing or quota */ }
}

// ── P2: Recent decks (localStorage) ─────────────────────────────────────────
const RECENT_KEY = 'spellscape-recent-decks';
const RECENT_MAX = 5;

function saveRecentDeck(text, decklist) {
  try {
    const name = decklist.name ||
      (decklist.main[0]
        ? `${decklist.main[0].qty}× ${decklist.main[0].name} …`
        : 'Unnamed deck');
    const existing = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]');
    const filtered  = existing.filter(d => d.text !== text);
    filtered.unshift({ name, text, at: new Date().toISOString() });
    localStorage.setItem(RECENT_KEY,
      JSON.stringify(filtered.slice(0, RECENT_MAX)));
    renderRecentDecks();
  } catch (e) { /* private browsing or quota */ }
}

function renderRecentDecks() {
  const container = document.getElementById('recentDecks');
  const listEl    = document.getElementById('recentList');
  if (!container || !listEl) return;
  let recents = [];
  try { recents = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]'); }
  catch (e) { /* ignore */ }
  if (recents.length === 0) { container.hidden = true; return; }

  listEl.innerHTML = '';
  for (const deck of recents) {
    const btn = document.createElement('button');
    btn.className = 'recent-deck-btn';
    btn.textContent = deck.name;
    btn.setAttribute('title', new Date(deck.at).toLocaleDateString());
    btn.addEventListener('click', () => {
      document.getElementById('decklistInput').value = deck.text;
      loadDeck(deck.text);
    });
    listEl.appendChild(btn);
  }
  container.hidden = false;
}

// ── P4: Collection tracking (localStorage) ──────────────────────────────────
const COLLECTION_KEY = 'spellscape-collection';
let _collectionCache = null;

function getCollection() {
  if (!_collectionCache) {
    try { _collectionCache = JSON.parse(localStorage.getItem(COLLECTION_KEY) || '{}'); }
    catch (e) { _collectionCache = {}; }
  }
  return _collectionCache;
}
function persistCollection() {
  try { localStorage.setItem(COLLECTION_KEY, JSON.stringify(_collectionCache)); }
  catch (e) { /* private browsing */ }
}
function getCollectionStatus(cardName) { return !!getCollection()[cardName.toLowerCase()]; }
function toggleCollectionCard(cardName) {
  const col = getCollection();
  const key = cardName.toLowerCase();
  if (col[key]) delete col[key];
  else col[key] = true;
  persistCollection();
}

// ── URL hash ─────────────────────────────────────────────────────────────────
function encodeHash(text) {
  try { return '#' + btoa(encodeURIComponent(text)); }
  catch (e) { return '#' + encodeURIComponent(text); }
}

function decodeHash() {
  const h = window.location.hash.slice(1);
  if (!h) return null;
  try { return decodeURIComponent(atob(h)); }
  catch (e) {
    try { return decodeURIComponent(h); }
    catch (e2) { return null; }
  }
}

function pushHash(text) {
  history.replaceState(null, '', encodeHash(text));
}

// ── Load deck ────────────────────────────────────────────────────────────────
async function loadDeck(text) {
  const loadBtn     = document.getElementById('loadBtn');
  const loadingBar  = document.getElementById('loadingBar');
  const errorBar    = document.getElementById('errorBar');
  const notFoundBar = document.getElementById('notFoundBar');
  const deckLayout  = document.getElementById('deckLayout');
  const importPanel = document.getElementById('importPanel');
  const editBtn     = document.getElementById('editBtn');

  errorBar.hidden    = true;
  notFoundBar.hidden = true;

  const decklist = parseDecklist(text);
  const allEntries = [
    ...decklist.main,
    ...decklist.sideboard,
    ...decklist.commander,
    ...decklist.companion,
  ];

  if (allEntries.length === 0) {
    errorBar.textContent = 'No cards found — check the decklist format.';
    errorBar.hidden = false;
    return;
  }

  loadBtn.disabled  = true;
  loadingBar.hidden = false;

  try {
    const { cardMap, notFound } = await fetchAllCards(allEntries);
    loadingBar.hidden = true;

    // P7: merge fetched cards into the live card map
    for (const [k, v] of cardMap) _liveCardMap.set(k, v);

    if (notFound.length > 0) {
      const _nfMax = 3;
      const _nfShown = notFound.slice(0, _nfMax).join(', ');
      const _nfExtra = notFound.length - _nfMax;
      let _nfMsg = `Couldn't find ${notFound.length} card${notFound.length === 1 ? '' : 's'}: ${_nfShown}`;
      if (_nfExtra > 0) _nfMsg += ` and ${_nfExtra} more`;
      _nfMsg += ' — they may be misspelled or too new for Scryfall.';
      notFoundBar.textContent = _nfMsg;
      notFoundBar.hidden = false;
    }

    // Combine commander into main for display (v1: no separate commander row)
    const mainEntries = [...decklist.commander, ...decklist.main];
    // Combine companion into sideboard for display
    const sbEntries   = [...decklist.companion, ...decklist.sideboard];

    renderMainDeck(mainEntries, cardMap);
    renderSideboard(sbEntries, cardMap);
    updateDeckInfo({ ...decklist, main: mainEntries });
    if (PHASE >= 1) renderStats(mainEntries, cardMap);
    // P9: schedule archetype detection (3s debounce; only for 40+ card decks)
    if (PHASE >= 9) {
      _clearArchetype();
      clearTimeout(_archetypeDebounce);
      _archetypeDebounce = setTimeout(() => {
        _fetchArchetype(mainEntries, _selectedFormat);
      }, 3000);
    }
    if (PHASE >= 7) {
      // Preselect color filter based on deck's color identity
      _applyDeckColors(mainEntries, cardMap);
      applyFormatHighlighting();
      updateIllegalWarning(mainEntries);
      updateBrowserDiamonds();
    }

    deckLayout.hidden = false;
    importPanel.classList.add('import-hidden');
    editBtn.hidden = false;
    if (PHASE >= 2) {
      const copyBtn = document.getElementById('copyBtn');
      if (copyBtn) copyBtn.hidden = false;
      saveRecentDeck(text, decklist);
    }
    // Save to My Decks library: update in-place if a saved deck is open,
    // otherwise show the save-after-import bar so the user can name & save.
    if (_openDeckId !== null) {
      _openDeckId = saveDeckToLibrary(text, decklist, cardMap, _openDeckId);
      _showSaveDeckBar(false /* isNew */);
    } else {
      _showSaveDeckBar(true /* isNew */, text, decklist, cardMap);
    }

    pushHash(text);

  } catch (err) {
    loadingBar.hidden = true;
    errorBar.textContent = `Error loading cards: ${err.message}`;
    errorBar.hidden = false;
  } finally {
    loadBtn.disabled = false;
  }
}

// ── Save-deck bar ────────────────────────────────────────────────────────────
// isNew=true: brand new deck (no library entry yet) — show name + Save button.
// isNew=false: deck was updated in-place — flash "Saved" briefly then hide.
function _showSaveDeckBar(isNew, text, decklist, cardMap) {
  const bar = document.getElementById('saveDeckBar');
  if (!bar) return;
  bar.innerHTML = '';

  if (!isNew) {
    // Flash "Saved" for existing deck update
    bar.hidden = false;
    const saved = document.createElement('span');
    saved.className = 'save-deck-saved';
    saved.textContent = 'Saved to My Decks';
    bar.appendChild(saved);
    setTimeout(() => { bar.hidden = true; }, 2000);
    return;
  }

  // Brand new deck — show name input and Save button
  const deckName = (_currentDeckName !== null ? _currentDeckName : decklist?.name) || '';
  bar.hidden = false;

  const label = document.createElement('span');
  label.className = 'save-deck-label';
  label.textContent = 'Save deck:';

  const nameInput = document.createElement('input');
  nameInput.type = 'text';
  nameInput.className = 'save-deck-name-input';
  nameInput.placeholder = 'Deck name';
  nameInput.value = deckName;
  nameInput.setAttribute('aria-label', 'Deck name');

  const saveBtn = document.createElement('button');
  saveBtn.className = 'btn-primary save-deck-btn';
  saveBtn.textContent = 'Save to My Decks';

  saveBtn.addEventListener('click', () => {
    const entered = nameInput.value.trim();
    if (entered) _currentDeckName = entered;
    const src = text || document.getElementById('decklistInput')?.value?.trim() || '';
    if (!src) return;
    const dl = decklist || parseDecklist(src);
    _openDeckId = saveDeckToLibrary(src, dl, cardMap || _lastCardMap, null);
    // Show saved state
    bar.innerHTML = '';
    const saved = document.createElement('span');
    saved.className = 'save-deck-saved';
    saved.textContent = 'Saved to My Decks';
    bar.appendChild(saved);
    setTimeout(() => { bar.hidden = true; }, 2000);
    // Update deck name in top bar if user entered a name
    if (entered) updateDeckInfo(dl);
  });

  bar.append(label, nameInput, saveBtn);
}

// ── Init ─────────────────────────────────────────────────────────────────────
function initApp() {
  // On desktop (>= 1024px) the desktop shell handles everything.
  // main.js (ES module) will mount DesktopShell after this DOMContentLoaded
  // callback returns, so we bail out early to avoid duplicate initialization.
  if (window.matchMedia('(min-width: 1024px)').matches) return;

  const input         = document.getElementById('decklistInput');
  const loadBtn       = document.getElementById('loadBtn');
  const previewOverlay = document.getElementById('previewOverlay');
  const editBtn       = document.getElementById('editBtn');
  const importPanel   = document.getElementById('importPanel');
  const sbToggle      = document.getElementById('sideboardToggle');
  const sbAside       = document.getElementById('sideboardAside');

  // Check for shared deck URL param (?share=username/slug) first.
  // loadSharedDeckFromUrl handles deck load internally, so skip normal seed.
  const shareParam = new URLSearchParams(location.search).get('share');
  if (shareParam) {
    // Show loading state while fetching
    input.value = '';
    loadSharedDeckFromUrl();
  } else {
    // Seed textarea from URL hash or sample deck
    const fromHash = decodeHash();
    const initial  = fromHash || SAMPLE_DECK;
    input.value    = initial;

    // Load immediately on page open
    loadDeck(initial);
  }

  // Manual load
  loadBtn.addEventListener('click', () => {
    const t = input.value.trim();
    if (t) loadDeck(t);
  });

  // Auto-load on paste
  input.addEventListener('paste', () => {
    setTimeout(() => {
      const t = input.value.trim();
      if (t) loadDeck(t);
    }, 60);
  });

  // Ctrl/Cmd+Enter to load from textarea
  input.addEventListener('keydown', e => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      const t = input.value.trim();
      if (t) loadDeck(t);
    }
  });

  // Preview overlay — tap anywhere (card, panels, backdrop) to dismiss.
  // Guard: ignore events fired within 300ms of opening so a press-and-hold
  // release does not immediately close the preview it just opened.
  previewOverlay.addEventListener('click', () => {
    if (Date.now() - _previewOpenedAt < 300) return;
    hidePreview();
  });
  // Buttons inside the preview (future keyword panel controls etc.) must stop
  // propagation so they don't also close the overlay.
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && previewOpen) hidePreview();
  });

  // Edit deck toggle
  editBtn.addEventListener('click', () => {
    importPanel.classList.toggle('import-hidden');
  });

  // Sideboard expand/collapse
  sbToggle.addEventListener('click', () => {
    sbAside.classList.toggle('collapsed');
  });

  // ── Settings panel (via Popover) ────────────────────────────
  const settingsBtn   = document.getElementById('settingsBtn');
  const settingsPanel = document.getElementById('settingsPanel');

  const _settingsPopover = new Popover({
    anchor: settingsBtn,
    content: settingsPanel,
    preferSide: 'bottom',
    preferAlign: 'end',
    id: 'settingsPopoverWrap',
  });
  settingsBtn.addEventListener('click', () => _settingsPopover.toggle());

  document.querySelectorAll('.settings-opt[data-layout]').forEach(btn => {
    btn.addEventListener('click', () => {
      applyLayout(btn.dataset.layout);
      _settingsPopover.close();
    });
  });

  // Card-size buttons
  document.querySelectorAll('.card-size-opt').forEach(btn => {
    btn.addEventListener('click', () => {
      const size = btn.dataset.size;
      try { localStorage.setItem(CARD_SIZE_KEY, size); } catch (err) { /* ignore */ }
      applyCardWidth(resolveCardWidth(size));
      syncCardSizeBtns(size);
      _settingsPopover.close();
    });
  });
  // Reflect saved size in buttons on load
  syncCardSizeBtns(getCardSizePref());

  // Apply saved/default layout
  applyLayout(currentLayout);

  // Buy Me a Coffee modal
  initBmc();

  // P1: keyboard navigation — left/right arrows scroll the column area
  if (PHASE >= 1) {
    document.addEventListener('keydown', e => {
      if (previewOpen) return;
      if (['TEXTAREA','INPUT','SELECT'].includes(e.target.tagName)) return;
      const layout = document.getElementById('deckLayout');
      if (!layout || layout.hidden) return;
      const area = document.getElementById('columnsArea');
      if (!area) return;
      if (e.key === 'ArrowRight') { e.preventDefault(); area.scrollBy({left: 160, behavior:'smooth'}); }
      if (e.key === 'ArrowLeft')  { e.preventDefault(); area.scrollBy({left:-160, behavior:'smooth'}); }
    });
  }

  // Meta panel (always)
  initMetaPanel();

  // New deck (always)
  initNewDeck();

  // P2 features
  if (PHASE >= 2) initP2();

  // P3 features
  if (PHASE >= 3) initP3();

  // P4 features
  if (PHASE >= 4) initP4();

  // P5 features
  if (PHASE >= 5) initP5();

  // P6 features
  if (PHASE >= 6) initP6();

  // P7 features
  if (PHASE >= 7) initP7();

  // P8 features
  if (PHASE >= 8) initP8();

  // P9 features (AI search + deck generation — gated at p=9)
  if (PHASE >= 9) initP9();

  // More overflow menu (mobile only; always init so the button works at any phase)
  initMoreMenu();

  // My decks library screen (always)
  initMyDecks();
}

// ── P2: Copy deck button + recent decks init ─────────────────────────────────
function initP2() {
  // Copy deck button
  const copyBtn = document.getElementById('copyBtn');
  if (copyBtn) {
    copyBtn.addEventListener('click', () => {
      const text = document.getElementById('decklistInput').value.trim();
      if (!text) return;
      function setCopyLabel(msg) {
        // Update only the .btn-label span to preserve the SVG icon
        const lbl = copyBtn.querySelector('.btn-label');
        if (lbl) lbl.textContent = msg;
        else copyBtn.textContent = msg;
      }
      if (navigator.clipboard?.writeText) {
        navigator.clipboard.writeText(text).then(() => {
          setCopyLabel('Copied!');
          setTimeout(() => setCopyLabel('Copy'), 1500);
        }).catch(() => fallbackCopy(text));
      } else {
        fallbackCopy(text);
      }
    });
  }

  // Show any saved recent decks in the import panel
  renderRecentDecks();
}

// ── P4: Collection mode toggle, service worker registration ──────────────────
function initP4() {
  // Register service worker for offline support and auto-reload on update.
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => { /* non-fatal */ });

    // When a new SW activates (skipWaiting + clients.claim), the old JS
    // stays in memory on this page. Reload once so users always run the
    // latest app shell. Guard flag prevents reload loops.
    let _swReloading = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (_swReloading) return;
      _swReloading = true;
      window.location.reload();
    });
  }

  // Collection mode toggle in settings
  const toggle = document.getElementById('collectToggle');
  let collectMode = false;
  try { collectMode = localStorage.getItem('spellscape-collect-mode') === 'on'; }
  catch (e) { /* ignore */ }

  function applyCollectMode(on) {
    collectMode = on;
    document.documentElement.classList.toggle('collect-mode', on);
    if (toggle) {
      toggle.textContent = on ? 'On' : 'Off';
      toggle.classList.toggle('active', on);
    }
    try { localStorage.setItem('spellscape-collect-mode', on ? 'on' : 'off'); }
    catch (e) { /* ignore */ }
  }
  applyCollectMode(collectMode);

  if (toggle) {
    toggle.addEventListener('click', e => {
      e.stopPropagation();
      applyCollectMode(!collectMode);
    });
  }

  // Show P4 feature elements (settings section)
  document.querySelectorAll('.p4-feature').forEach(el => {
    el.style.removeProperty('display');
  });
}

function fallbackCopy(text) {
  const ta = document.getElementById('decklistInput');
  ta.select();
  ta.setSelectionRange(0, text.length);
  try { document.execCommand('copy'); } catch (e) { /* ignore */ }
}

// ── P3: Get Image modal + oracle-text preview init ────────────────────────────
function initP3() {
  // Show all P3-gated elements (List layout option, Share section)
  document.querySelectorAll('.p3-feature').forEach(el => {
    el.style.removeProperty('display');
  });

  // Wire Get Image modal
  initGetImageModal();
}

// ── P5: In-app card search + accessibility ────────────────────────────────────
function initP5() {
  // Show the search button in the top bar
  const searchBtn = document.getElementById('searchBtn');
  if (searchBtn) searchBtn.hidden = false;

  const searchModal   = document.getElementById('searchModal');
  const searchClose   = document.getElementById('searchClose');
  const searchInput   = document.getElementById('searchInput');
  const searchResults = document.getElementById('searchResults');

  if (!searchModal || !searchInput) return;

  let searchTimer   = null;
  let _searchTrigger = null;

  // Open
  if (searchBtn) {
    searchBtn.addEventListener('click', () => {
      _searchTrigger = document.activeElement;
      _modalStore.openModal('searchModal', () => searchInput.focus());
    });
  }

  // Close
  function closeSearch() {
    _modalStore.closeModal();
    searchResults.innerHTML = '';
    searchInput.value = '';
    if (_searchTrigger && _searchTrigger.isConnected) {
      _searchTrigger.focus();
      _searchTrigger = null;
    }
  }
  if (searchClose) searchClose.addEventListener('click', closeSearch);
  searchModal.addEventListener('click', e => {
    if (e.target === searchModal) closeSearch();
  });
  // ESC handled globally by _modalStore

  // Autocomplete as user types (Scryfall /cards/autocomplete)
  searchInput.addEventListener('input', () => {
    clearTimeout(searchTimer);
    const q = searchInput.value.trim();
    if (q.length < 2) { searchResults.innerHTML = ''; return; }
    searchResults.innerHTML =
      '<div class="search-result-item search-status">Searching…</div>';
    searchTimer = setTimeout(() => runSearch(q), 350);
  });

  async function runSearch(q) {
    try {
      const res = await netFetch(
        'https://api.scryfall.com/cards/autocomplete?q=' +
        encodeURIComponent(q)
      );
      if (!res.ok) throw new Error(res.statusText);
      const data  = await res.json();
      const names = (data.data || []).slice(0, 15);
      searchResults.innerHTML = '';
      if (names.length === 0) {
        searchResults.innerHTML =
          '<div class="search-result-item search-status">No results</div>';
        return;
      }
      for (const name of names) {
        const item = document.createElement('div');
        item.className = 'search-result-item';
        item.setAttribute('role', 'option');
        item.setAttribute('tabindex', '0');
        item.textContent = name;
        item.addEventListener('click', () => selectResult(name));
        item.addEventListener('keydown', e => {
          if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); selectResult(name); }
        });
        searchResults.appendChild(item);
      }
    } catch (e) {
      searchResults.innerHTML =
        '<div class="search-result-item search-status">Search error — try again</div>';
    }
  }

  async function selectResult(name) {
    closeSearch();
    // Fetch the full card and open the preview overlay
    try {
      const res = await netFetch(
        'https://api.scryfall.com/cards/named?exact=' +
        encodeURIComponent(name)
      );
      if (!res.ok) return;
      const card = await res.json();
      const url  = getImageUrl(card);
      if (url) showPreview(url, card.name, card);
    } catch (e) { /* non-fatal */ }
  }

  // ── Accessibility: focus trap inside preview overlay ────────────
  const overlay = document.getElementById('previewOverlay');
  if (overlay) {
    overlay.addEventListener('keydown', e => {
      if (e.key !== 'Tab') return;
      const focusable = Array.from(
        overlay.querySelectorAll(
          'button, [href], input, [tabindex]:not([tabindex="-1"])'
        )
      ).filter(el => !el.disabled && !el.hidden);
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last  = focusable[focusable.length - 1];
      if (e.shiftKey) {
        if (document.activeElement === first) {
          last.focus(); e.preventDefault();
        }
      } else {
        if (document.activeElement === last) {
          first.focus(); e.preventDefault();
        }
      }
    });
  }
}

// ── Modal store (one modal open at a time) ────────────────────────────────────
// Route all modal show/hide through openModal / closeModal.
// Never set .hidden directly or call .showModal() on a modal outside this store;
// the test/test_modal_store.py enforces this invariant.
const _modalStore = (() => {
  let _currentId = null;

  function _doShow(el) {
    if (el.tagName === 'DIALOG') el.showModal();
    else el.hidden = false;
  }

  function _doHide(el) {
    if (el.tagName === 'DIALOG') { try { el.close(); } catch (e) {} }
    else el.hidden = true;
  }

  function openModal(id, initFn) {
    // Close the currently open modal first (single-modal invariant)
    if (_currentId && _currentId !== id) {
      const prev = document.getElementById(_currentId);
      if (prev) _doHide(prev);
    }
    _currentId = id;
    const el = document.getElementById(id);
    if (!el) return;
    _doShow(el);
    // Lock body scroll while any modal is open
    document.body.classList.add('modal-open');
    if (typeof initFn === 'function') initFn();
  }

  function closeModal() {
    if (!_currentId) return;
    const el = document.getElementById(_currentId);
    if (el) _doHide(el);
    _currentId = null;
    // Unlock body scroll
    document.body.classList.remove('modal-open');
  }

  function getCurrentId() { return _currentId; }

  // Global ESC key handler (capture phase: fires before inner handlers).
  // Only fires when a modal is open; leaves ESC free otherwise.
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && _currentId) {
      e.stopPropagation();
      closeModal();
    }
  }, { capture: true });

  return { openModal, closeModal, getCurrentId };
})();

// ── Popover store (at most one open at a time) ────────────────────────────────
const _popoverStore = (() => {
  let _current = null;
  function register(pop) {
    if (_current && _current !== pop) _current.close();
    _current = pop;
  }
  function unregister(pop) { if (_current === pop) _current = null; }
  function closeAll() { if (_current) _current.close(); }
  // ESC handling at capture phase (fires before any inner handlers)
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && _current) { e.stopPropagation(); _current.close(); }
  }, { capture: true });
  return { register, unregister, closeAll };
})();

// ── Popover ──────────────────────────────────────────────────────────────────
// Viewport-aware popover. Stays on screen by measuring anchor + content +
// visualViewport. Becomes a full-width bottom sheet on narrow screens.
// Migrates all existing panels to this component; migrate new ones here too.
//
// Usage:
//   const pop = new Popover({ anchor, content, preferSide:'bottom',
//                              preferAlign:'end', onClose: fn });
//   anchor.addEventListener('click', () => pop.toggle());
class Popover {
  constructor(opts) {
    this._anchor   = opts.anchor;
    this._content  = opts.content;
    this._side     = opts.preferSide   || 'bottom';
    this._align    = opts.preferAlign  || 'start';
    this._sheetBp  = opts.sheetBreakpoint ?? 480;
    this._onClose  = opts.onClose      || null;
    this._id       = opts.id           || ('pop-' + Math.random().toString(36).slice(2));
    this._el       = null;
    this._backdrop = null;
    this._open     = false;
    this._ro       = null;
    this._onOut    = this._handleOut.bind(this);
    this._onScr    = this._pos.bind(this);
    this._onRes    = this._pos.bind(this);
  }

  get isOpen() { return this._open; }
  toggle() { if (this._open) this.close(); else this.open(); }

  open() {
    if (this._open) return;
    _popoverStore.register(this);
    this._content.removeAttribute('hidden');

    this._el = document.createElement('div');
    this._el.className = 'popover-wrap';
    this._el.setAttribute('role', 'dialog');
    this._el.setAttribute('aria-modal', 'false');
    this._el.id = this._id;
    this._el.appendChild(this._content);
    document.body.appendChild(this._el);

    this._anchor.setAttribute('aria-expanded', 'true');
    this._anchor.setAttribute('aria-controls', this._id);
    this._anchor.classList.add('active');

    this._open = true;
    this._pos();

    // Focus first focusable element inside popover
    const f = this._el.querySelector(
      'button:not([disabled]),[href],input:not([disabled]),select,[tabindex]:not([tabindex="-1"])'
    );
    if (f) requestAnimationFrame(() => f.focus());

    // Outside-click: tiny delay so this open-click doesn't immediately close
    setTimeout(() => document.addEventListener('click', this._onOut, { capture: true }), 60);
    document.addEventListener('scroll', this._onScr, { passive: true, capture: true });
    window.addEventListener('resize', this._onRes);
    if (window.visualViewport) {
      window.visualViewport.addEventListener('resize', this._onRes);
      window.visualViewport.addEventListener('scroll', this._onRes);
    }
    this._ro = new ResizeObserver(() => this._pos());
    this._ro.observe(this._content);
  }

  close() {
    if (!this._open) return;
    this._open = false;
    _popoverStore.unregister(this);

    if (this._el) {
      if (this._content.parentNode === this._el) this._el.removeChild(this._content);
      if (this._el.parentNode) this._el.parentNode.removeChild(this._el);
      this._el = null;
    }
    if (this._backdrop) {
      if (this._backdrop.parentNode) this._backdrop.parentNode.removeChild(this._backdrop);
      this._backdrop = null;
    }

    this._anchor.setAttribute('aria-expanded', 'false');
    this._anchor.removeAttribute('aria-controls');
    this._anchor.classList.remove('active');
    this._anchor.focus();

    document.removeEventListener('click', this._onOut, { capture: true });
    document.removeEventListener('scroll', this._onScr, { capture: true });
    window.removeEventListener('resize', this._onRes);
    if (window.visualViewport) {
      window.visualViewport.removeEventListener('resize', this._onRes);
      window.visualViewport.removeEventListener('scroll', this._onRes);
    }
    if (this._ro) { this._ro.disconnect(); this._ro = null; }
    if (this._onClose) this._onClose();
  }

  _vp() {
    if (window.visualViewport) {
      const vv = window.visualViewport;
      return { l: vv.offsetLeft, t: vv.offsetTop, w: vv.width, h: vv.height };
    }
    return { l: 0, t: 0, w: window.innerWidth, h: window.innerHeight };
  }

  _pos() {
    if (!this._el || !this._open) return;
    const M  = 8;
    const vp = this._vp();
    const a  = this._anchor.getBoundingClientRect();
    const cW0 = this._content.offsetWidth  || 160;
    const cH0 = this._content.offsetHeight || 100;

    // Bottom-sheet mode on narrow viewports
    if (vp.w < this._sheetBp && cW0 >= vp.w - M * 2) {
      this._applySheet(vp, M); return;
    }

    const cW = this._content.scrollWidth  || cW0;
    const cH = this._content.scrollHeight || cH0;

    let side = this._side;
    if (side === 'bottom' && cH > vp.t + vp.h - a.bottom && cH <= a.top - vp.t) side = 'top';
    if (side === 'top'    && cH > a.top - vp.t && cH <= vp.t + vp.h - a.bottom) side = 'bottom';

    let left, top;
    if (side === 'bottom' || side === 'top') {
      if      (this._align === 'end')    left = a.right  - cW;
      else if (this._align === 'center') left = a.left + (a.width - cW) / 2;
      else                               left = a.left;
      left = Math.max(vp.l + M, Math.min(left, vp.l + vp.w - cW - M));
      top  = side === 'bottom' ? a.bottom + 6 : a.top - cH - 6;
    } else {
      left = side === 'right' ? a.right + 6 : a.left - cW - 6;
      top  = a.top;
      left = Math.max(vp.l + M, Math.min(left, vp.l + vp.w - cW - M));
    }
    top = Math.max(vp.t + M, Math.min(top, vp.t + vp.h - cH - M));

    Object.assign(this._el.style, {
      position: 'fixed', left: left + 'px', top: top + 'px',
      bottom: '', width: '', zIndex: '1000',
      maxHeight: (vp.t + vp.h - top - M) + 'px', overflowY: 'auto',
    });
    this._el.classList.remove('popover-sheet');
    if (this._backdrop) { this._backdrop.remove(); this._backdrop = null; }
  }

  _applySheet(vp, M) {
    Object.assign(this._el.style, {
      position: 'fixed', left: (vp.l + M) + 'px', top: '',
      bottom: M + 'px', width: (vp.w - M * 2) + 'px',
      maxHeight: Math.round(vp.h * 0.65) + 'px', overflowY: 'auto', zIndex: '1000',
    });
    this._el.classList.add('popover-sheet');
    if (!this._backdrop) {
      this._backdrop = document.createElement('div');
      this._backdrop.className = 'popover-backdrop';
      this._backdrop.addEventListener('click', () => this.close());
      document.body.insertBefore(this._backdrop, this._el);
    }
  }

  _handleOut(e) {
    if (!this._el) return;
    if (this._el.contains(e.target)) return;
    if (this._anchor.contains(e.target)) return;
    this.close();
  }
}

// ── Buy Me a Coffee modal ────────────────────────────────────────────────────
function initBmc() {
  const dlg  = document.getElementById('bmcDialog');
  const link = document.getElementById('bmcLink');
  if (!dlg || !dlg.showModal || !link) return;

  // Modal only on github.io (widget allows cross-origin framing there)
  const canFrame =
    /github\.io$/.test(location.hostname) || location.protocol === 'file:';

  if (canFrame) {
    link.addEventListener('click', e => {
      e.preventDefault();
      const frame = document.getElementById('bmcFrame');
      if (!frame.src) {
        const desc  = encodeURIComponent('Support Spellscape');
        const color = encodeURIComponent('#9b5de5');
        frame.src =
          `https://www.buymeacoffee.com/widget/page/prmichaelsen` +
          `?description=${desc}&color=${color}`;
      }
      _modalStore.openModal('bmcDialog');
    });
  }
  // On non-github.io origins the link opens a new tab (default href behavior).

  document.getElementById('bmcClose').addEventListener('click', () => _modalStore.closeModal());
  dlg.addEventListener('click', e => { if (e.target === dlg) _modalStore.closeModal(); });
}

// ── P6: Cloud backend ─────────────────────────────────────────────────────────
// Backend: https://spellscape-api.michaelsenpatrick.workers.dev
// Anonymous device_id (16-char hex) stored in localStorage.
// Collection and decks sync to Cloudflare D1 via the spellscape-api Worker.

const API_BASE    = 'https://spellscape-api.michaelsenpatrick.workers.dev';
const DEVICE_KEY  = 'spellscape-device-id';

// Return the stored device_id (or null if not yet registered)
function getDeviceId() {
  try { return localStorage.getItem(DEVICE_KEY) || null; }
  catch (e) { return null; }
}

// Register with backend if no device_id yet; return device_id string.
async function ensureDevice() {
  const existing = getDeviceId();
  const body = existing ? JSON.stringify({ device_id: existing }) : '{}';
  const res = await netFetch(`${API_BASE}/devices`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body,
  });
  if (!res.ok) throw new Error('Device registration failed');
  const data = await res.json();
  try { localStorage.setItem(DEVICE_KEY, data.device_id); } catch (e) { /* ignore */ }
  return data.device_id;
}

// Push local collection to cloud (full replace)
async function pushCollectionToCloud(deviceId) {
  const col = getCollection();                   // { "name": true, … }
  const cards = Object.keys(col).map(k => {
    // Keys are lowercase; find original-case names from the cache
    return k;
  });
  await netFetch(`${API_BASE}/collection/${deviceId}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ cards }),
  });
}

// Pull cloud collection and merge into local (additive merge)
async function pullCollectionFromCloud(deviceId) {
  const res = await netFetch(`${API_BASE}/collection/${deviceId}`);
  if (!res.ok) return;
  const data = await res.json();
  const col = getCollection();
  let changed = false;
  for (const name of (data.cards || [])) {
    const key = name.toLowerCase();
    if (!col[key]) { col[key] = true; changed = true; }
  }
  if (changed) persistCollection();
}

// Debounced cloud push — fires 3s after the last card toggle
let _cloudPushTimer = null;

// ── Cross-module chat sync hooks ──────────────────────────────────────────────
// When the user loads or saves a cloud deck, we track its UUID so the AI chat
// uses the same key on every device. initP9 populates these hooks once the
// chat module is live. Before that, they are safe no-ops.

// UUID + text of the deck currently loaded from cloud (null if editing manually
// or if no cloud deck has been loaded this session).
let _currentCloudDeckId   = null;
let _currentCloudDeckText = null;

// The showing layout tells version history which deck is open. These defaults
// are the phone layout's; the desktop deck view replaces them.
let _deckHost = {
  deckId: () => _currentCloudDeckId,
  text:   () => document.getElementById('decklistInput')?.value ?? '',
  format: () => document.getElementById('formatSelect')?.value ?? '',
  apply:  text => {
    document.getElementById('decklistInput').value = text;
    loadDeck(text);
  },
};
window._setDeckHost = host => { _deckHost = host; };

// async (cloudDeckId: string) => void
// Uploads the current in-memory chat to D1 under cloudDeckId, then deletes
// the old key when it differs. Populated by initP9.
let _syncChatToKey = null;

// () => void — re-marks illegal cards in rendered chat slots when the
// selected format changes. Populated by initP9.
let _refreshChatLegality = () => {};
function scheduledCloudPush() {
  clearTimeout(_cloudPushTimer);
  _cloudPushTimer = setTimeout(async () => {
    try {
      const id = await ensureDevice();
      await pushCollectionToCloud(id);
    } catch (e) { /* non-fatal; local collection is the source of truth */ }
  }, 3000);
}

// ── P6: Cloud deck list ───────────────────────────────────────────────────────
let _cloudDecks = [];

async function loadCloudDecks() {
  try {
    const id = await ensureDevice();
    const res = await netFetch(`${API_BASE}/decks/${id}`);
    if (!res.ok) return;
    const data = await res.json();
    _cloudDecks = data.decks || [];
    renderCloudDecks();
  } catch (e) { /* non-fatal */ }
}

function renderCloudDecks() {
  const container = document.getElementById('cloudDecks');
  const listEl    = document.getElementById('cloudDeckList');
  if (!container || !listEl) return;
  if (_cloudDecks.length === 0) { container.hidden = true; return; }

  listEl.innerHTML = '';
  for (const deck of _cloudDecks) {
    const row = document.createElement('div');
    row.className = 'cloud-deck-row';

    const btn = document.createElement('button');
    btn.className = 'recent-deck-btn';
    btn.textContent = deck.name;
    btn.setAttribute('title', new Date(deck.updated_at).toLocaleDateString());
    btn.addEventListener('click', async () => {
      // Try in-memory cache first (deck saved this session)
      const cached = _cloudDecksText[deck.id];
      if (cached) {
        // Track this cloud deck so the chat module uses its UUID as the key.
        _currentCloudDeckId   = deck.id;
        _currentCloudDeckText = cached;
        // Cloud deck open: clear local library tracking so paste triggers
        // cloud upsert (via saveCurrentDeckToCloud) rather than local entry.
        _openDeckId = null;
        document.getElementById('decklistInput').value = cached;
        loadDeck(cached);
        return;
      }
      // Fall back to fetching full deck from Worker
      try {
        const id  = await ensureDevice();
        const res = await netFetch(`${API_BASE}/decks/${id}/${deck.id}`);
        if (!res.ok) return;
        const data = await res.json();
        if (data.text) {
          _cloudDecksText[deck.id] = data.text;
          // Track this cloud deck so the chat module uses its UUID as the key.
          _currentCloudDeckId   = deck.id;
          _currentCloudDeckText = data.text;
          _openDeckId = null;
          document.getElementById('decklistInput').value = data.text;
          loadDeck(data.text);
        }
      } catch (e) { /* non-fatal */ }
    });

    // Store text if we have it in memory
    const inMemory = _cloudDecksText[deck.id];
    if (inMemory) btn.dataset.text = inMemory;

    // Share button — only shown for authenticated users (they have a username)
    if (_p8User) {
      const shareBtn = document.createElement('button');
      shareBtn.className = 'cloud-deck-share' + (deck.is_public ? ' shared' : '');
      shareBtn.setAttribute('aria-label', (deck.is_public ? 'Sharing — ' : 'Share ') + deck.name);
      shareBtn.setAttribute('title', deck.is_public ? 'Shared publicly — click to manage' : 'Share publicly');
      shareBtn.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><line x1="8.59" y1="13.51" x2="15.42" y2="17.49"/><line x1="15.41" y1="6.51" x2="8.59" y2="10.49"/></svg>';
      shareBtn.addEventListener('click', () => openShareDeckModal(deck));
      row.appendChild(shareBtn);
    }

    const delBtn = document.createElement('button');
    delBtn.className = 'cloud-deck-del';
    delBtn.setAttribute('aria-label', 'Delete ' + deck.name);
    delBtn.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>';
    delBtn.addEventListener('click', async () => {
      const id = getDeviceId();
      if (!id) return;
      try {
        await netFetch(`${API_BASE}/decks/${id}/${deck.id}`, { method: 'DELETE' });
        // Delete server-side chat history for this deck (best-effort).
        apiCall(`/api/ai/chat-history/${deck.id}`, { method: 'DELETE' }).catch(() => {});
        // Delete local chat history for this deck.
        deleteDeckChatHistory(deck.id);
        _cloudDecks = _cloudDecks.filter(d => d.id !== deck.id);
        delete _cloudDecksText[deck.id];
        renderCloudDecks();
      } catch (e) { /* non-fatal */ }
    });

    // History button — only for authenticated users (they have UUIDs for decks)
    if (_p8User && /^[0-9a-f-]{36}$/.test(deck.id)) {
      const histBtn = document.createElement('button');
      histBtn.className = 'cloud-deck-history';
      histBtn.setAttribute('aria-label', 'View history of ' + deck.name);
      histBtn.setAttribute('title', 'View history');
      histBtn.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>';
      histBtn.addEventListener('click', () => {
        if (typeof window._openDeckHistory === 'function') {
          window._openDeckHistory(deck.id);
        }
      });
      row.appendChild(histBtn);
    }

    row.append(btn, delBtn);
    listEl.appendChild(row);
  }
  container.hidden = false;
}

// Cache of deck text by deck_id (populated on save)
const _cloudDecksText = {};

// ── Share deck modal ─────────────────────────────────────────────────────────

function _slugify(name) {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60) || 'deck';
}

function openShareDeckModal(deck) {
  const modal      = document.getElementById('shareDeckModal');
  const nameEl     = document.getElementById('shareDeckName');
  const slugInput  = document.getElementById('shareDeckSlug');
  const linkRow    = document.getElementById('shareDeckLinkRow');
  const linkInput  = document.getElementById('shareDeckLink');
  const copyBtn    = document.getElementById('shareDeckCopy');
  const statusEl   = document.getElementById('shareDeckStatus');
  const publishBtn = document.getElementById('shareDeckPublish');
  const privateBtn = document.getElementById('shareDeckMakePrivate');
  const closeBtn   = document.getElementById('shareDeckClose');
  if (!modal || !nameEl || !slugInput) return;

  nameEl.textContent = deck.name;
  slugInput.value = deck.slug || _slugify(deck.name);
  statusEl.hidden = true;
  statusEl.textContent = '';

  if (deck.is_public && deck.slug && _p8User) {
    const url = `https://prmichaelsen.github.io/spellscape/?share=${encodeURIComponent(_p8User.username)}/${encodeURIComponent(deck.slug)}`;
    linkInput.value = url;
    linkRow.hidden = false;
    slugInput.disabled = false;
    publishBtn.textContent = 'Update slug';
    privateBtn.hidden = false;
  } else {
    linkRow.hidden = true;
    slugInput.disabled = false;
    publishBtn.textContent = 'Share publicly';
    privateBtn.hidden = true;
  }

  // Replace publish button listener (avoid stacking)
  const newPublish = publishBtn.cloneNode(true);
  publishBtn.parentNode.replaceChild(newPublish, publishBtn);
  newPublish.addEventListener('click', async () => {
    newPublish.disabled = true;
    statusEl.hidden = false;
    statusEl.textContent = 'Saving…';
    statusEl.className = 'share-deck-status';
    const r = await apiCall(`/api/deck/${deck.id}/publish`, {
      method: 'PUT',
      body: { is_public: true, slug: slugInput.value.trim() },
    });
    newPublish.disabled = false;
    if (!r.ok) {
      statusEl.textContent = r.error || 'Could not share deck.';
      statusEl.className = 'share-deck-status error';
      return;
    }
    // Update local deck record
    const idx = _cloudDecks.findIndex(d => d.id === deck.id);
    if (idx >= 0) {
      _cloudDecks[idx] = { ..._cloudDecks[idx], is_public: 1, slug: r.data.slug };
      deck.is_public = 1;
      deck.slug = r.data.slug;
    }
    if (r.data.share_url) {
      linkInput.value = r.data.share_url;
      linkRow.hidden = false;
    }
    newPublish.textContent = 'Update slug';
    privateBtn.hidden = false;
    statusEl.textContent = 'Shared! Copy link above.';
    statusEl.className = 'share-deck-status ok';
    renderCloudDecks();
  });

  // Replace private button listener
  const newPrivate = privateBtn.cloneNode(true);
  privateBtn.parentNode.replaceChild(newPrivate, privateBtn);
  newPrivate.addEventListener('click', async () => {
    newPrivate.disabled = true;
    const r = await apiCall(`/api/deck/${deck.id}/publish`, {
      method: 'PUT',
      body: { is_public: false },
    });
    newPrivate.disabled = false;
    if (!r.ok) {
      statusEl.hidden = false;
      statusEl.textContent = r.error || 'Could not make private.';
      statusEl.className = 'share-deck-status error';
      return;
    }
    const idx = _cloudDecks.findIndex(d => d.id === deck.id);
    if (idx >= 0) {
      _cloudDecks[idx] = { ..._cloudDecks[idx], is_public: 0, slug: null };
      deck.is_public = 0;
      deck.slug = null;
    }
    linkRow.hidden = true;
    newPrivate.hidden = true;
    document.getElementById('shareDeckPublish').textContent = 'Share publicly';
    statusEl.hidden = false;
    statusEl.textContent = 'Deck is now private.';
    statusEl.className = 'share-deck-status ok';
    renderCloudDecks();
  });

  // Copy link
  copyBtn.addEventListener('click', () => {
    if (!linkInput.value) return;
    navigator.clipboard?.writeText(linkInput.value).then(() => {
      const orig = copyBtn.textContent.trim();
      copyBtn.textContent = 'Copied!';
      setTimeout(() => { copyBtn.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg> Copy'; }, 1800);
    }).catch(() => {
      linkInput.select();
      document.execCommand('copy');
    });
  });

  closeBtn.onclick = () => { modal.hidden = true; };
  modal.addEventListener('click', e => { if (e.target === modal) modal.hidden = true; });

  // ESC to close (listener is idempotent: checks hidden state)
  if (!modal._escHandlerAttached) {
    modal._escHandlerAttached = true;
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape' && !modal.hidden) {
        e.stopPropagation();
        modal.hidden = true;
      }
    });
  }

  modal.hidden = false;
  slugInput.focus();
}

// Current shared deck being viewed (for like toggle).
let _sharedDeckContext = null; // { username, slug, liked, like_count }

// Load a shared deck by username + slug, show persistent banner, return success bool.
async function loadSharedDeck(username, slug) {
  try {
    const r = await apiCall(`/api/shared/${encodeURIComponent(username)}/${encodeURIComponent(slug)}`);
    if (!r.ok || !r.data?.deck?.text) return false;
    const deck = r.data.deck;
    const input = document.getElementById('decklistInput');
    if (input) input.value = deck.text;
    loadDeck(deck.text);

    // Store context for like toggle
    _sharedDeckContext = { username, slug, liked: false, like_count: deck.like_count ?? 0 };

    // Remove any existing shared deck banner before inserting a new one
    document.querySelectorAll('.shared-deck-banner').forEach(el => el.remove());

    const banner = document.createElement('div');
    banner.className = 'shared-deck-banner';

    const textSpan = document.createElement('span');
    textSpan.className = 'shared-deck-banner-text';
    textSpan.textContent = `Viewing "${deck.name}" by ${deck.username}`;

    const likeBtn = document.createElement('button');
    likeBtn.className = 'shared-deck-like-btn';
    likeBtn.setAttribute('aria-label', 'Like this deck');

    const heartSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    heartSvg.setAttribute('width', '14');
    heartSvg.setAttribute('height', '14');
    heartSvg.setAttribute('viewBox', '0 0 24 24');
    heartSvg.setAttribute('fill', 'none');
    heartSvg.setAttribute('stroke', 'currentColor');
    heartSvg.setAttribute('stroke-width', '2');
    heartSvg.setAttribute('stroke-linecap', 'round');
    heartSvg.setAttribute('stroke-linejoin', 'round');
    const heartPath = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    heartPath.setAttribute('d', 'M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z');
    heartSvg.appendChild(heartPath);

    const countSpan = document.createElement('span');
    countSpan.className = 'shared-deck-like-count';
    countSpan.textContent = String(_sharedDeckContext.like_count || '');

    likeBtn.append(heartSvg, countSpan);
    likeBtn.addEventListener('click', () => toggleSharedDeckLike(likeBtn, countSpan));

    const closeBtn = document.createElement('button');
    closeBtn.className = 'shared-deck-close-btn';
    closeBtn.setAttribute('aria-label', 'Dismiss banner');
    const closeSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    closeSvg.setAttribute('width', '14');
    closeSvg.setAttribute('height', '14');
    closeSvg.setAttribute('viewBox', '0 0 24 24');
    closeSvg.setAttribute('fill', 'none');
    closeSvg.setAttribute('stroke', 'currentColor');
    closeSvg.setAttribute('stroke-width', '2');
    closeSvg.setAttribute('stroke-linecap', 'round');
    closeSvg.setAttribute('stroke-linejoin', 'round');
    const closeLine1 = document.createElementNS('http://www.w3.org/2000/svg', 'line');
    closeLine1.setAttribute('x1', '18'); closeLine1.setAttribute('y1', '6');
    closeLine1.setAttribute('x2', '6');  closeLine1.setAttribute('y2', '18');
    const closeLine2 = document.createElementNS('http://www.w3.org/2000/svg', 'line');
    closeLine2.setAttribute('x1', '6');  closeLine2.setAttribute('y1', '6');
    closeLine2.setAttribute('x2', '18'); closeLine2.setAttribute('y2', '18');
    closeSvg.append(closeLine1, closeLine2);
    closeBtn.appendChild(closeSvg);
    closeBtn.addEventListener('click', () => {
      banner.remove();
      _sharedDeckContext = null;
    });

    banner.append(textSpan, likeBtn, closeBtn);
    document.querySelector('.top-bar')?.after(banner);
    return true;
  } catch (e) {
    return false;
  }
}

// Toggle like on the currently-viewed shared deck.
async function toggleSharedDeckLike(likeBtn, countSpan) {
  if (!_sharedDeckContext) return;
  const { username, slug } = _sharedDeckContext;
  likeBtn.disabled = true;
  try {
    const deviceId = getDeviceId() || await ensureDevice();
    const r = await apiCall(
      `/api/shared/${encodeURIComponent(username)}/${encodeURIComponent(slug)}/like`,
      { method: 'POST', body: { device_id: deviceId } }
    );
    if (!r.ok) return;
    _sharedDeckContext.liked      = r.data.liked;
    _sharedDeckContext.like_count = r.data.like_count;
    likeBtn.classList.toggle('liked', r.data.liked);
    countSpan.textContent = String(r.data.like_count || '');
  } finally {
    likeBtn.disabled = false;
  }
}

// Load a shared deck from ?share=username/slug URL param
async function loadSharedDeckFromUrl() {
  const shareParam = new URLSearchParams(location.search).get('share');
  if (!shareParam) return false;
  const slash = shareParam.indexOf('/');
  if (slash < 1) return false;
  const username = shareParam.slice(0, slash);
  const slug     = shareParam.slice(slash + 1);
  if (!username || !slug) return false;
  return loadSharedDeck(username, slug);
}

// ── Community decks (P8: browse recently shared public decks) ─────────────────

let _communityDecks = [];
let _communitySort  = 'recent'; // 'recent' | 'popular'

async function loadCommunityDecks() {
  try {
    const path = _communitySort === 'popular'
      ? '/api/shared/recent?sort=likes'
      : '/api/shared/recent';
    const r = await apiCall(path);
    if (!r.ok) return;
    _communityDecks = r.data?.decks || [];
    renderCommunityDecks();
  } catch (e) { /* non-fatal */ }
}

function setCommunitySort(sort) {
  _communitySort = sort;
  document.querySelectorAll('.community-sort-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.sort === sort);
  });
  loadCommunityDecks();
}

function renderCommunityDecks() {
  const container = document.getElementById('communityDecks');
  const listEl    = document.getElementById('communityDeckList');
  if (!container || !listEl) return;
  if (_communityDecks.length === 0) { container.hidden = true; return; }

  listEl.innerHTML = '';
  for (const deck of _communityDecks) {
    const row = document.createElement('div');
    row.className = 'cloud-deck-row community-deck-row';

    const btn = document.createElement('button');
    btn.className = 'recent-deck-btn';
    btn.setAttribute('aria-label', `Load ${deck.name} by ${deck.username}`);

    const nameSpan = document.createElement('span');
    nameSpan.className = 'community-deck-name';
    nameSpan.textContent = deck.name;

    const metaRow = document.createElement('span');
    metaRow.className = 'community-deck-meta';

    const userSpan = document.createElement('span');
    userSpan.className = 'community-deck-username';
    userSpan.textContent = `by ${deck.username}`;
    metaRow.appendChild(userSpan);

    if (deck.like_count > 0) {
      const likesBadge = document.createElement('span');
      likesBadge.className = 'community-deck-likes';

      const badgeHeart = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      badgeHeart.setAttribute('width', '10');
      badgeHeart.setAttribute('height', '10');
      badgeHeart.setAttribute('viewBox', '0 0 24 24');
      badgeHeart.setAttribute('fill', 'currentColor');
      badgeHeart.setAttribute('stroke', 'none');
      badgeHeart.setAttribute('aria-hidden', 'true');
      const badgePath = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      badgePath.setAttribute('d', 'M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z');
      badgeHeart.appendChild(badgePath);

      likesBadge.append(badgeHeart, String(deck.like_count));
      metaRow.appendChild(likesBadge);
    }

    btn.append(nameSpan, metaRow);
    btn.addEventListener('click', () => loadSharedDeck(deck.username, deck.slug));
    row.appendChild(btn);
    listEl.appendChild(row);
  }
  container.hidden = false;
}

async function saveCurrentDeckToCloud() {
  const textarea = document.getElementById('decklistInput');
  const text = textarea?.value?.trim();
  if (!text) return;

  const decklist = parseDecklist(text);
  const name = decklist.name ||
    (decklist.main[0] ? `${decklist.main[0].qty}× ${decklist.main[0].name} …` : 'Untitled');

  try {
    const id = await ensureDevice();
    // If the current deck already has a cloud record, pass its id so the
    // POST endpoint upserts (ON CONFLICT DO UPDATE) rather than inserting a new row.
    const payload = { name, text };
    if (_currentCloudDeckId) payload.id = _currentCloudDeckId;
    const res = await netFetch(`${API_BASE}/decks/${id}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!res.ok) throw new Error('Save failed');
    const data = await res.json();
    _cloudDecksText[data.id] = text;

    // Track this deck as the current cloud deck for the chat module.
    // After the chat module initialises, it uses this UUID so chats follow
    // the user across devices.
    _currentCloudDeckId   = data.id;
    _currentCloudDeckText = text;

    // Upload any existing in-memory chat under the cloud deck UUID (best-effort).
    if (typeof _syncChatToKey === 'function') {
      _syncChatToKey(data.id).catch(() => {});
    }

    // Flash "Saved!" on the button
    const btn = document.getElementById('cloudSaveBtn');
    if (btn) {
      const orig = btn.textContent;
      btn.textContent = 'Saved!';
      setTimeout(() => { btn.textContent = orig; }, 1500);
    }
    await loadCloudDecks();
  } catch (e) {
    const btn = document.getElementById('cloudSaveBtn');
    if (btn) {
      btn.textContent = 'Error';
      setTimeout(() => { btn.textContent = 'Save to cloud'; }, 1500);
    }
  }
}

// ── P6: main init ─────────────────────────────────────────────────────────────
function initP6() {
  // Show P6 feature elements
  document.querySelectorAll('.p6-feature').forEach(el => {
    el.style.removeProperty('display');
  });

  // Cloud save button
  const cloudSaveBtn = document.getElementById('cloudSaveBtn');
  if (cloudSaveBtn) {
    cloudSaveBtn.addEventListener('click', e => {
      e.stopPropagation();
      saveCurrentDeckToCloud();
    });
  }

  // Patch collection toggle — after every card toggle, schedule cloud push
  const origToggle = toggleCollectionCard;
  window._toggleCollectionCard = origToggle; // keep reference
  // We override by wrapping the button's click handler instead, to avoid
  // replacing the function that's already closed over. Use a mutation-safe
  // approach: listen for 'collect-badge' clicks at document level.
  document.addEventListener('click', e => {
    const cb = e.target.closest('.collect-badge');
    if (cb) scheduledCloudPush();
  }, true /* capture — fires before the badge handler stops propagation */);

  // Pull cloud collection when collection mode is turned on
  const origInitP4 = initP4; // already called; patch the toggle's side-effect
  const toggle = document.getElementById('collectToggle');
  if (toggle) {
    toggle.addEventListener('click', async () => {
      // If going ON, sync from cloud
      const on = document.documentElement.classList.contains('collect-mode');
      if (on) {
        try {
          const id = await ensureDevice();
          await pullCollectionFromCloud(id);
          // Re-render owned badges with merged collection
          document.querySelectorAll('.collect-badge').forEach(cb => {
            const nameLabel = cb.closest('.card-entry')?.querySelector('.card-name-label');
            if (!nameLabel) return;
            const owned = getCollectionStatus(nameLabel.textContent);
            cb.classList.toggle('owned', owned);
            cb.innerHTML = owned
              ? '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>'
              : '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="5" y1="12" x2="19" y2="12"/></svg>';
          });
        } catch (e) { /* non-fatal */ }
      }
    });
  }

  // Load cloud decks on startup
  loadCloudDecks();
}

// ── P7: Deck mutation helpers ─────────────────────────────────────────────────

// Serialize a parsed decklist back to Arena-format text
function serializeDeck(dl) {
  const lines = [];
  if (dl.name) lines.push('Name ' + dl.name);
  if (dl.commander?.length) {
    lines.push('Commander');
    for (const e of dl.commander) {
      lines.push(e.qty + ' ' + e.name + (e.setCode ? ` (${e.setCode}) ${e.collectorNumber}` : ''));
    }
    lines.push('');
  }
  if (dl.companion?.length) {
    lines.push('Companion');
    for (const e of dl.companion) {
      lines.push(e.qty + ' ' + e.name + (e.setCode ? ` (${e.setCode}) ${e.collectorNumber}` : ''));
    }
    lines.push('');
  }
  lines.push('Deck');
  for (const e of dl.main) {
    lines.push(e.qty + ' ' + e.name + (e.setCode ? ` (${e.setCode}) ${e.collectorNumber}` : ''));
  }
  if (dl.sideboard?.length) {
    lines.push('');
    lines.push('Sideboard');
    for (const e of dl.sideboard) {
      lines.push(e.qty + ' ' + e.name + (e.setCode ? ` (${e.setCode}) ${e.collectorNumber}` : ''));
    }
  }
  return lines.join('\n');
}

// Add a card to the live deck (or increment its count)
function deckAddCard(name, card, toSideboard = false) {
  const text = document.getElementById('decklistInput')?.value || '';
  const dl = parseDecklist(text);
  const list = toSideboard ? dl.sideboard : dl.main;
  const lc = name.toLowerCase();
  const existing = list.find(e => e.name.toLowerCase() === lc);

  // 4-copy limit — basic lands and cards with "A deck can have any number" are exempt
  const typeLine = (card?.type_line || '').toLowerCase();
  const oracleText = (card?.oracle_text || card?.card_faces?.[0]?.oracle_text || '').toLowerCase();
  const isUnlimited = typeLine.includes('basic land') ||
    oracleText.includes('a deck can have any number');
  const maxCopies = isUnlimited ? Infinity : 4;

  if (existing) {
    if (existing.qty >= maxCopies) return; // at limit
    existing.qty++;
  } else {
    list.push({ qty: 1, name: card?.name || name, setCode: null, collectorNumber: null });
  }

  // Merge card into live map so re-render doesn't need a fetch
  if (card) _liveCardMap.set(lc, card);

  const newText = serializeDeck(dl);
  const ta = document.getElementById('decklistInput');
  if (ta) ta.value = newText;
  pushHash(newText);
  rerenderDeck();
  updateBrowserDiamonds();
}

// Remove one copy of a card from the live deck
function deckRemoveCard(name, fromSideboard = false) {
  const text = document.getElementById('decklistInput')?.value || '';
  const dl = parseDecklist(text);
  const list = fromSideboard ? dl.sideboard : dl.main;
  const lc = name.toLowerCase();
  const idx = list.findIndex(e => e.name.toLowerCase() === lc);
  if (idx === -1) return;
  if (list[idx].qty > 1) list[idx].qty--;
  else list.splice(idx, 1);

  const newText = serializeDeck(dl);
  const ta = document.getElementById('decklistInput');
  if (ta) ta.value = newText;
  pushHash(newText);
  rerenderDeck();
  updateBrowserDiamonds();
}

// Re-render deck from current textarea + _liveCardMap (no Scryfall fetch)
function rerenderDeck() {
  const text = document.getElementById('decklistInput')?.value || '';
  const dl = parseDecklist(text);
  const mainEntries = [...(dl.commander || []), ...dl.main];
  const sbEntries   = [...(dl.companion || []), ...dl.sideboard];

  renderMainDeck(mainEntries, _liveCardMap);
  renderSideboard(sbEntries, _liveCardMap);
  updateDeckInfo({ ...dl, main: mainEntries });
  if (PHASE >= 1) renderStats(mainEntries, _liveCardMap);
  if (PHASE >= 7) {
    applyFormatHighlighting();
    updateIllegalWarning(mainEntries);
  }
}

// ── P7: Format + illegal card highlighting ───────────────────────────────────

// Apply red glow to deck cards not legal in _selectedFormat
function applyFormatHighlighting() {
  if (!_selectedFormat) {
    document.querySelectorAll('.card-entry.illegal-card, .sb-card-entry.illegal-card')
      .forEach(el => el.classList.remove('illegal-card'));
    return;
  }

  document.querySelectorAll('.card-entry, .sb-card-entry').forEach(wrapper => {
    const nameEl = wrapper.querySelector('.card-name-label, .sb-card-name');
    if (!nameEl) return;
    const card = _liveCardMap.get(nameEl.textContent.toLowerCase());
    if (!card) return;
    const leg = card.legalities?.[_selectedFormat];
    const isIllegal = leg !== 'legal';
    wrapper.classList.toggle('illegal-card', isIllegal);
    if (isIllegal) {
      const reason = leg === 'banned' ? `Banned in ${_selectedFormat}` : `Not legal in ${_selectedFormat}`;
      wrapper.setAttribute('title', reason);
    } else {
      wrapper.removeAttribute('title');
    }
  });
}

// Update the illegal-card warning count in the deck info area
function updateIllegalWarning(mainEntries) {
  let illegalEl = document.getElementById('illegalWarning');
  if (!illegalEl) {
    illegalEl = document.createElement('span');
    illegalEl.id = 'illegalWarning';
    illegalEl.className = 'illegal-warning';
    const info = document.getElementById('deckInfo');
    if (info) info.appendChild(illegalEl);
  }

  if (!_selectedFormat) { illegalEl.hidden = true; return; }

  let count = 0;
  for (const entry of mainEntries) {
    const card = _liveCardMap.get(entry.name.toLowerCase());
    if (!card) continue;
    const leg = card.legalities?.[_selectedFormat];
    if (leg !== 'legal') count += entry.qty;
  }
  if (count === 0) { illegalEl.hidden = true; }
  else {
    illegalEl.textContent = `${count} not legal in ${_selectedFormat}`;
    illegalEl.hidden = false;
  }
}

// ── P7: Browser search ────────────────────────────────────────────────────────

// Shared filter state — single source of truth for all filter UI
// Colors: 'w','u','b','r','g','c','m','land'
// MV chips: '0','1','2','3','4','5','6','7+'
// Rarity: 'c','u','r','m'
// Types: 'creature','instant','sorcery','enchantment','artifact','planeswalker','land','battle'
const _filterState = {
  colors:   new Set(),
  mv:       new Set(),
  rarity:   new Set(),
  types:    new Set(),
  subtypes: new Set(),   // multi-value chips (was string)
  sets:     new Set(),   // multi-value chips (was string)
};
// Deck-default colors set when a deck loads; Reset returns to these
let _deckDefaultColors = new Set();

function _filterStateActiveCount() {
  return _filterState.colors.size + _filterState.mv.size +
         _filterState.rarity.size + _filterState.types.size +
         _filterState.subtypes.size + _filterState.sets.size;
}

function _syncFilterBadge() {
  const btn = document.getElementById('browserFilterToggle');
  if (!btn) return;
  let badge = btn.querySelector('.filter-badge');
  const count = _filterStateActiveCount();
  if (count > 0) {
    if (!badge) { badge = document.createElement('span'); badge.className = 'filter-badge'; btn.appendChild(badge); }
    badge.textContent = count;
  } else {
    if (badge) badge.remove();
  }
}

// ── Query parser: expand bare words to Scryfall name + oracle text ───────────
//
// Rules (per originator directive):
//  1. Tokens already in Scryfall key:value syntax pass through unchanged.
//  2. Bare words expand to (name:w1 name:w2 … OR (o:w1 o:w2 …)).
//  3. A synonym map converts common player slang before the expansion.
//  4. The final Scryfall query is shown in a "Searching: …" line below the box.

// Single-word synonym map.  Applied only to bare words, never inside key:"…".
const _QUERY_SYNONYMS = {
  'counterspell':  'o:"counter target"',
  'counterspells': 'o:"counter target"',
  'counter':       'o:"counter target"',
  'counters':      'o:"counter target"',
  'removal':       '(o:destroy OR o:exile OR o:"damage to target")',
  'boardwipe':     '(o:"destroy all" OR o:"exile all" OR o:"damage to each creature")',
  'wipe':          '(o:"destroy all" OR o:"exile all" OR o:"damage to each creature")',
  'wrath':         '(o:"destroy all" OR o:"exile all" OR o:"damage to each creature")',
  'ramp':          '(o:"add {" OR o:"search your library for a basic land")',
  'draw':          'o:"draw a card"',
  'carddraw':      'o:"draw a card"',
  'burn':          'o:"damage to any target"',
  'tutor':         'o:"search your library"',
  'lifegain':      'o:"gain life"',
  'mill':          'o:mill',
  'flicker':       '(o:exile o:return)',
  'blink':         '(o:exile o:return)',
};

// Multi-word synonym map.  Longer phrases are checked before shorter ones.
const _QUERY_MULTI_SYNONYMS = {
  'counter spell':  'o:"counter target"',
  'counter spells': 'o:"counter target"',
  'counter magic':  'o:"counter target"',
  'board wipe':     '(o:"destroy all" OR o:"exile all" OR o:"damage to each creature")',
  'board wipes':    '(o:"destroy all" OR o:"exile all" OR o:"damage to each creature")',
  'card draw':      'o:"draw a card"',
  'life gain':      'o:"gain life"',
  'mana ramp':      '(o:"add {" OR o:"search your library for a basic land")',
};

/**
 * Tokenize a Scryfall search string.
 * Handles: quoted values attached to keys (o:"counter target"), bare quotes,
 * parenthesised groups, and regular whitespace-delimited words.
 */
function _tokenizeScryfallInput(input) {
  const tokens = [];
  let i = 0;
  while (i < input.length) {
    while (i < input.length && input[i] === ' ') i++;
    if (i >= input.length) break;
    if (input[i] === '(') {
      // Parenthesised group — scan to matching close paren
      let depth = 0, j = i;
      while (j < input.length) {
        if      (input[j] === '(') depth++;
        else if (input[j] === ')') { depth--; if (depth === 0) { j++; break; } }
        j++;
      }
      tokens.push(input.slice(i, j));
      i = j;
    } else if (input[i] === '"') {
      // Bare quoted phrase (not attached to a key) — scan to closing quote
      let j = i + 1;
      while (j < input.length && input[j] !== '"') j++;
      tokens.push(input.slice(i, j + 1));
      i = j + 1;
    } else {
      // Scan to next space; extend through a trailing quoted value
      let j = i;
      while (j < input.length && input[j] !== ' ') j++;
      let token = input.slice(i, j);
      // Handle key:"value with spaces" — extend to closing quote
      if (/^-?[a-zA-Z_]+:"/.test(token) && !token.endsWith('"')) {
        const q = input.indexOf('"', j);
        if (q !== -1) { token = input.slice(i, q + 1); i = q + 1; }
        else i = j;
      } else {
        i = j;
      }
      if (token) tokens.push(token);
    }
  }
  return tokens;
}

/**
 * Returns true if `token` is already valid Scryfall syntax and should pass
 * through the expander unchanged.
 */
function _isScryfallToken(token) {
  if (!token) return false;
  if (token === 'OR' || token === 'NOT') return true;
  if (token.startsWith('(') || token.endsWith(')')) return true;
  // key:value  key<val  key>=val  key!=val  -key:val
  if (/^-?[a-zA-Z_]+[:<>!=]/.test(token)) return true;
  // !word or !"quoted" (name negation syntax)
  if (token.startsWith('!')) return true;
  return false;
}

function _findSubsequence(words, phrase) {
  for (let i = 0; i <= words.length - phrase.length; i++) {
    let ok = true;
    for (let j = 0; j < phrase.length; j++) {
      if (words[i + j] !== phrase[j]) { ok = false; break; }
    }
    if (ok) return i;
  }
  return -1;
}

function _expandBareTerms(bareWords, barePhrases) {
  if (!bareWords.length && !barePhrases.length) return '';
  const parts = [];
  const rem   = [...bareWords];

  // 1. Multi-word synonyms (longest first to avoid partial matches)
  const multi = Object.entries(_QUERY_MULTI_SYNONYMS)
    .sort((a, b) => b[0].split(' ').length - a[0].split(' ').length);
  for (const [phrase, exp] of multi) {
    const pw  = phrase.split(' ');
    const idx = _findSubsequence(rem.map(w => w.toLowerCase()), pw);
    if (idx !== -1) { parts.push(exp); rem.splice(idx, pw.length); }
  }

  // 2. Single-word synonyms
  const left = [];
  for (const w of rem) {
    const syn = _QUERY_SYNONYMS[w.toLowerCase()];
    if (syn) parts.push(syn); else left.push(w);
  }

  // 3. Bare quoted phrases → (name:"…" OR o:"…")
  for (const p of barePhrases)
    parts.push(`(name:"${p}" OR o:"${p}")`);

  // 4. Remaining bare words → (name:w1 name:w2 … OR o:w1 o:w2 …)
  if (left.length === 1) {
    parts.push(`(name:${left[0]} OR o:${left[0]})`);
  } else if (left.length > 1) {
    const nms = left.map(w => `name:${w}`).join(' ');
    const ors = left.map(w => `o:${w}`).join(' ');
    parts.push(`(${nms} OR (${ors}))`);
  }

  return parts.join(' ');
}

/**
 * Parse a raw user search input and expand bare words to Scryfall syntax.
 * Returns { scryfallQuery, hasExpansion, originalBase }.
 * Tokens already in Scryfall key:value syntax are left unchanged.
 */
function expandQueryForScryfall(rawInput) {
  if (!rawInput) return { scryfallQuery: '', hasExpansion: false, originalBase: '' };
  const tokens       = _tokenizeScryfallInput(rawInput.trim());
  const scryfallParts = [], bareWords = [], barePhrases = [];
  for (const tok of tokens) {
    if (_isScryfallToken(tok)) {
      scryfallParts.push(tok);
    } else if (tok.startsWith('"') && tok.endsWith('"') && tok.length > 2) {
      barePhrases.push(tok.slice(1, -1));
    } else {
      bareWords.push(tok);
    }
  }
  const hasExpansion = bareWords.length > 0 || barePhrases.length > 0;
  const expansion    = _expandBareTerms(bareWords, barePhrases);
  const parts        = [...scryfallParts];
  if (expansion) parts.unshift(expansion);
  return { scryfallQuery: parts.join(' '), hasExpansion, originalBase: rawInput };
}

// ── Build a Scryfall query from the main input + _filterState ─────────────────
function buildBrowserQuery() {
  // textarea may have newlines — treat them as spaces
  const rawBase = (document.getElementById('browserQuery')?.value || '').replace(/\n/g, ' ').trim();
  const { scryfallQuery: expandedBase } = expandQueryForScryfall(rawBase);
  const parts = expandedBase ? [expandedBase] : [];

  // Color filter: WUBRG → c:WUBRG, colorless → c:c, multicolor → c:m, land → t:land
  const normalColors = [..._filterState.colors].filter(c => !['c','m','land'].includes(c));
  if (normalColors.length > 0) parts.push('c:' + normalColors.map(c => c.toUpperCase()).join(''));
  if (_filterState.colors.has('c')) parts.push('c:c');
  if (_filterState.colors.has('m')) parts.push('c:m');
  if (_filterState.colors.has('land')) parts.push('t:land');

  // Mana value chips
  const mvList = [..._filterState.mv];
  if (mvList.length > 0) {
    if (mvList.includes('7+')) {
      const others = mvList.filter(v => v !== '7+');
      const mvParts = others.map(v => `mv=${v}`);
      mvParts.push('mv>=7');
      parts.push('(' + mvParts.join(' OR ') + ')');
    } else {
      parts.push('(' + mvList.map(v => `mv=${v}`).join(' OR ') + ')');
    }
  }

  // Rarity
  if (_filterState.rarity.size > 0) {
    parts.push('(' + [..._filterState.rarity].map(r => `r:${r}`).join(' OR ') + ')');
  }

  // Types (match ANY)
  const types = [..._filterState.types];
  if (types.length > 0) {
    parts.push('(' + types.map(t => `t:${t}`).join(' OR ') + ')');
  }

  // Subtypes (each chip ORs: t:goblin OR t:zombie)
  if (_filterState.subtypes.size > 0) {
    if (_filterState.subtypes.size === 1) {
      parts.push('t:' + [..._filterState.subtypes][0]);
    } else {
      parts.push('(' + [..._filterState.subtypes].map(s => 't:' + s).join(' OR ') + ')');
    }
  }

  // Format
  if (_selectedFormat) parts.push('f:' + _selectedFormat);

  // Sets (each chip ORs: e:fdn OR e:dsk)
  if (_filterState.sets.size > 0) {
    if (_filterState.sets.size === 1) {
      parts.push('e:' + [..._filterState.sets][0]);
    } else {
      parts.push('(' + [..._filterState.sets].map(s => 'e:' + s).join(' OR ') + ')');
    }
  }

  // Show the built query in the browser search input so user can see/edit
  const q = parts.join(' ');
  _syncFilterBadge();
  return q;
}

let _browserSearchTimer = null;

// Tracks last-built query state for zero-results UX (Try without Format, Ask AI)
let _lastBuiltQuery           = '';
let _lastBuiltQueryHasFormat  = false;
let _lastRawSearchText        = '';

/** Render a zero-results / error panel with one-tap recovery actions. */
function _showZeroOrError(resultsEl, msg) {
  resultsEl.innerHTML = '';
  const panel = document.createElement('div');
  panel.className = 'browser-no-results';

  const msgEl = document.createElement('div');
  msgEl.className = 'browser-no-results-msg';
  msgEl.textContent = msg;
  panel.appendChild(msgEl);

  const actions = document.createElement('div');
  actions.className = 'browser-no-results-actions';

  if (_lastBuiltQueryHasFormat && _selectedFormat) {
    const fmtLabel = _selectedFormat.charAt(0).toUpperCase() + _selectedFormat.slice(1);
    const tryBtn   = document.createElement('button');
    tryBtn.type    = 'button';
    tryBtn.className = 'btn-ghost browser-no-results-btn';
    tryBtn.textContent = `Try without ${fmtLabel}`;
    tryBtn.addEventListener('click', () => {
      _selectedFormat = '';
      const fmtSel = document.getElementById('formatSelect');
      if (fmtSel) fmtSel.value = '';
      triggerBrowserSearch();
    });
    actions.appendChild(tryBtn);
  }

  if (_lastRawSearchText && PHASE >= 9) {
    const aiBtn    = document.createElement('button');
    aiBtn.type     = 'button';
    aiBtn.className = 'btn-ghost browser-no-results-btn';
    aiBtn.textContent = 'Ask AI instead';
    aiBtn.addEventListener('click', () => {
      const aiInputEl = document.getElementById('aiSearchInput');
      if (aiInputEl) aiInputEl.value = _lastRawSearchText;
      document.getElementById('browserAiBtn')?.click();
    });
    actions.appendChild(aiBtn);
  }

  if (actions.children.length > 0) panel.appendChild(actions);
  resultsEl.appendChild(panel);
}

async function runBrowserSearch(url) {
  const statusEl  = document.getElementById('browserStatus');
  const resultsEl = document.getElementById('browserResults');
  const nextBtn   = document.getElementById('browserNextPageBtn');

  statusEl.textContent = 'Searching…';
  statusEl.hidden = false;
  if (nextBtn) nextBtn.hidden = true;

  try {
    const res = await netFetch(url);
    const data = await res.json();

    statusEl.hidden = true;

    if (!res.ok) {
      _showZeroOrError(resultsEl, 'No cards match — try different words or filters.');
      _browserNextPage = null;
      if (nextBtn) nextBtn.hidden = true;
      return;
    }

    const cards = data.data || [];
    if (cards.length === 0) {
      _showZeroOrError(resultsEl, 'No cards match.');
      _browserNextPage = null;
      if (nextBtn) nextBtn.hidden = true;
      return;
    }

    // Merge new cards into live map
    for (const card of cards) _liveCardMap.set(card.name.toLowerCase(), card);

    renderBrowserResults(cards, false /* append = false */);
    _browserNextPage = data.next_page || null;
    if (nextBtn) nextBtn.hidden = !_browserNextPage;

  } catch (e) {
    statusEl.textContent = 'Search error — check your connection';
    statusEl.hidden = false;
    _browserNextPage = null;
  }
}

// Get copy count of a card in the main deck
function getDeckCopyCount(name) {
  const text = document.getElementById('decklistInput')?.value || '';
  const dl = parseDecklist(text);
  const lc = name.toLowerCase();
  const entry = dl.main.find(e => e.name.toLowerCase() === lc) ||
    dl.commander?.find(e => e.name.toLowerCase() === lc);
  return entry ? entry.qty : 0;
}

// Make diamond indicators for a browser card
function makeDiamonds(copyCount, maxCopies) {
  const row = document.createElement('div');
  row.className = 'card-diamonds';
  for (let i = 0; i < maxCopies; i++) {
    const d = document.createElement('div');
    d.className = 'diamond' + (i < copyCount ? ' filled' : '');
    row.appendChild(d);
  }
  return row;
}

// Whether the search-hint has been dismissed (user added at least once)
let _browserHintDismissed = false;
// Currently tapped browser card slot showing add controls (one at a time)
let _browserActiveAddSlot = null;

function renderBrowserResults(cards, append = false) {
  const resultsEl = document.getElementById('browserResults');
  if (!append) {
    resultsEl.innerHTML = '';
    // Show hint above results on first render
    let hintEl = document.getElementById('browserResultsHint');
    if (!hintEl) {
      hintEl = document.createElement('div');
      hintEl.id = 'browserResultsHint';
      hintEl.className = 'browser-results-hint';
      hintEl.textContent = 'Tap to select · hold to preview';
      resultsEl.parentNode.insertBefore(hintEl, resultsEl);
    }
    hintEl.hidden = _browserHintDismissed;
  }

  for (const card of cards) {
    const slot = document.createElement('div');
    slot.className = 'browser-card-slot';
    slot.dataset.name = card.name;

    const typeLine = (card.type_line || '').toLowerCase();
    const oracleText = (card.oracle_text || card.card_faces?.[0]?.oracle_text || '').toLowerCase();
    const isUnlimited = typeLine.includes('basic land') ||
      oracleText.includes('a deck can have any number');
    const maxCopies = isUnlimited ? Infinity : 4;

    const copyCount = getDeckCopyCount(card.name);
    const diamonds = makeDiamonds(copyCount, Math.min(maxCopies, 4));

    const img = document.createElement('img');
    img.className = 'browser-card-img';
    img.alt = card.name;
    img.setAttribute('loading', 'lazy');
    img.setAttribute('draggable', 'false');
    const url = getImageUrl(card);
    if (url) img.src = url;
    img.addEventListener('error', () => { img.style.opacity = '.3'; });

    const nameLabel = document.createElement('div');
    nameLabel.className = 'browser-card-name';
    nameLabel.textContent = card.name;

    // Count badge (how many already in deck)
    const countBadge = document.createElement('div');
    countBadge.className = 'browser-card-count' + (copyCount > 0 ? ' visible' : '');
    countBadge.textContent = `×${copyCount}`;

    // ── Add controls overlay (tap to show, +/- to add/remove) ────────────
    const addCtrl = document.createElement('div');
    addCtrl.className = 'add-controls';

    const minusBtn = document.createElement('button');
    minusBtn.type = 'button';
    minusBtn.className = 'add-ctrl-btn';
    minusBtn.setAttribute('aria-label', 'Remove one copy');
    minusBtn.innerHTML =
      '<svg width="16" height="16" viewBox="0 0 24 24" fill="none"' +
      ' stroke="currentColor" stroke-width="2.5" stroke-linecap="round"' +
      ' aria-hidden="true"><line x1="5" y1="12" x2="19" y2="12"/></svg>';

    const ctrlCount = document.createElement('span');
    ctrlCount.className = 'add-ctrl-count';
    ctrlCount.textContent = copyCount;

    const plusBtn = document.createElement('button');
    plusBtn.type = 'button';
    plusBtn.className = 'add-ctrl-btn';
    plusBtn.setAttribute('aria-label', 'Add one copy');
    plusBtn.innerHTML =
      '<svg width="16" height="16" viewBox="0 0 24 24" fill="none"' +
      ' stroke="currentColor" stroke-width="2.5" stroke-linecap="round"' +
      ' aria-hidden="true">' +
      '<line x1="12" y1="5" x2="12" y2="19"/>' +
      '<line x1="5" y1="12" x2="19" y2="12"/></svg>';

    addCtrl.append(minusBtn, ctrlCount, plusBtn);
    slot.append(diamonds, img, nameLabel, countBadge, addCtrl);

    plusBtn.addEventListener('click', e => {
      e.stopPropagation();
      const atLimit = getDeckCopyCount(card.name) >= maxCopies;
      if (!atLimit) {
        deckAddCard(card.name, card, false);
        const newCount = getDeckCopyCount(card.name);
        const newDiamonds = makeDiamonds(newCount, Math.min(maxCopies, 4));
        slot.replaceChild(newDiamonds, slot.querySelector('.card-diamonds'));
        countBadge.textContent = `×${newCount}`;
        countBadge.classList.toggle('visible', newCount > 0);
        ctrlCount.textContent = newCount;
        if (!_browserHintDismissed) {
          _browserHintDismissed = true;
          const hintEl = document.getElementById('browserResultsHint');
          if (hintEl) hintEl.hidden = true;
        }
      } else {
        plusBtn.style.color = '#ef4444';
        setTimeout(() => { plusBtn.style.color = ''; }, 350);
      }
    });

    minusBtn.addEventListener('click', e => {
      e.stopPropagation();
      const currentCount = getDeckCopyCount(card.name);
      if (currentCount > 0) {
        deckRemoveCard(card.name, false);
        const newCount = getDeckCopyCount(card.name);
        const newDiamonds = makeDiamonds(newCount, Math.min(maxCopies, 4));
        slot.replaceChild(newDiamonds, slot.querySelector('.card-diamonds'));
        countBadge.textContent = `×${newCount}`;
        countBadge.classList.toggle('visible', newCount > 0);
        ctrlCount.textContent = newCount;
      }
    });

    // ── Shared long-press handler (same pattern as deck cards) ────────────
    let _bHoldTimer = null;
    let _bHoldFired = false;
    let _bHoldStartX = 0, _bHoldStartY = 0;

    slot.addEventListener('pointerdown', e => {
      _bHoldStartX = e.clientX; _bHoldStartY = e.clientY;
      _bHoldFired = false;
      slot.classList.add('hold-active');
      _bHoldTimer = setTimeout(() => {
        _bHoldTimer = null;
        _bHoldFired = true;
        slot.classList.remove('hold-active');
        showPreview(url, card.name, card);
      }, 400);
    }, { passive: true });

    slot.addEventListener('pointermove', e => {
      if (!_bHoldTimer) return;
      const dx = Math.abs(e.clientX - _bHoldStartX);
      const dy = Math.abs(e.clientY - _bHoldStartY);
      if (dx > 8 || dy > 8) {
        clearTimeout(_bHoldTimer);
        _bHoldTimer = null;
        slot.classList.remove('hold-active');
      }
    }, { passive: true });

    const _cancelBHold = () => {
      clearTimeout(_bHoldTimer);
      _bHoldTimer = null;
      slot.classList.remove('hold-active');
    };
    slot.addEventListener('pointerup', _cancelBHold, { passive: true });
    slot.addEventListener('pointercancel', _cancelBHold, { passive: true });

    // Right-click on desktop → preview
    slot.addEventListener('contextmenu', e => {
      e.preventDefault();
      showPreview(url, card.name, card);
    });

    // Tap = show add controls (not direct add)
    slot.addEventListener('click', () => {
      if (_bHoldFired) { _bHoldFired = false; return; }
      // Deactivate any other active slot in the browser grid
      if (_browserActiveAddSlot && _browserActiveAddSlot !== slot) {
        _browserActiveAddSlot.classList.remove('add-active');
      }
      _browserActiveAddSlot = slot;
      slot.classList.add('add-active');
      ctrlCount.textContent = getDeckCopyCount(card.name);
      // Dismiss hint on first tap
      if (!_browserHintDismissed) {
        _browserHintDismissed = true;
        const hintEl = document.getElementById('browserResultsHint');
        if (hintEl) hintEl.hidden = true;
      }
    });

    // Show illegal glow on browser card too if format is set
    if (_selectedFormat && card.legalities) {
      const leg = card.legalities[_selectedFormat];
      if (leg !== 'legal') slot.classList.add('illegal-card');
    }

    resultsEl.appendChild(slot);
  }
}

// Update all diamonds, count badges, and add-controls counts in browser/AI
// result cards to reflect current deck state.
function updateBrowserDiamonds() {
  document.querySelectorAll('.browser-card-slot').forEach(slot => {
    const name = slot.dataset.name;
    if (!name) return;
    const card = _liveCardMap.get(name.toLowerCase());
    const typeLine = (card?.type_line || '').toLowerCase();
    const isUnlimited = typeLine.includes('basic land');
    const maxCopies = isUnlimited ? Infinity : 4;
    const copyCount = getDeckCopyCount(name);
    const newDiamonds = makeDiamonds(copyCount, Math.min(maxCopies, 4));
    const existing = slot.querySelector('.card-diamonds');
    if (existing) slot.replaceChild(newDiamonds, existing);
    // Update count badge
    const badge = slot.querySelector('.browser-card-count');
    if (badge) {
      badge.textContent = `×${copyCount}`;
      badge.classList.toggle('visible', copyCount > 0);
    }
    // Keep add-controls count in sync when visible
    const ctrlCount = slot.querySelector('.add-ctrl-count');
    if (ctrlCount) ctrlCount.textContent = copyCount;
  });
}

// ── P7: Stats modal ───────────────────────────────────────────────────────────

function renderFullStats() {
  const body = document.getElementById('statsModalBody');
  if (!body) return;
  body.innerHTML = '';

  const text = document.getElementById('decklistInput')?.value || '';
  const dl = parseDecklist(text);
  const mainEntries = [...(dl.commander || []), ...dl.main];
  const cardMap = _liveCardMap;

  // Format selector row — compact select control instead of multi-row chips
  const fmtSection = document.createElement('div');
  fmtSection.className = 'stats-section stats-fmt-section';
  const fmtLabel = document.createElement('label');
  fmtLabel.className = 'stats-section-title';
  fmtLabel.textContent = 'Format';
  fmtLabel.setAttribute('for', 'statsFmtSelect');
  const fmtSel = document.createElement('select');
  fmtSel.id = 'statsFmtSelect';
  fmtSel.className = 'stats-fmt-select';
  const fmtOptions = ['', 'standard', 'pioneer', 'modern', 'legacy', 'vintage', 'pauper', 'commander', 'historic', 'alchemy', 'brawl', 'timeless'];
  const fmtLabels = { '': 'Any format', standard: 'Standard', pioneer: 'Pioneer', modern: 'Modern', legacy: 'Legacy', vintage: 'Vintage', pauper: 'Pauper', commander: 'Commander', historic: 'Historic', alchemy: 'Alchemy', brawl: 'Brawl', timeless: 'Timeless' };
  for (const fmt of fmtOptions) {
    const opt = document.createElement('option');
    opt.value = fmt;
    opt.textContent = fmtLabels[fmt];
    if (fmt === _selectedFormat) opt.selected = true;
    fmtSel.appendChild(opt);
  }
  fmtSel.addEventListener('change', () => {
    _selectedFormat = fmtSel.value;
    try { localStorage.setItem('spellscape-format', _selectedFormat); } catch (e) { /* ignore */ }
    const sel = document.getElementById('formatSelect');
    if (sel) sel.value = _selectedFormat;
    renderFullStats();
    applyFormatHighlighting();
    updateIllegalWarning(mainEntries);
    updateBrowserDiamonds();
    _refreshChatLegality();
  });
  fmtSection.append(fmtLabel, fmtSel);
  body.appendChild(fmtSection);

  // Counts section: total, creatures, non-creatures
  const totalQty = mainEntries.reduce((s, e) => s + e.qty, 0);
  let creatureCount = 0, nonCreatureCount = 0, landCount = 0;
  for (const entry of mainEntries) {
    const card = cardMap.get(entry.name.toLowerCase());
    if (!card) continue;
    const tl = card.type_line || '';
    if (tl.includes('Land')) landCount += entry.qty;
    else if (tl.includes('Creature')) creatureCount += entry.qty;
    else nonCreatureCount += entry.qty;
  }

  const countSection = document.createElement('div');
  countSection.className = 'stats-section stats-counts-row';
  const makeCountBlock = (label, count, colorClass) => {
    const b = document.createElement('div');
    b.className = 'stats-count-block';
    const val = document.createElement('div');
    val.className = 'stats-count-val ' + colorClass;
    val.textContent = count;
    const lbl = document.createElement('div');
    lbl.className = 'stats-count-lbl';
    lbl.textContent = label;
    b.append(val, lbl);
    return b;
  };
  countSection.append(
    makeCountBlock('Cards', totalQty, ''),
    makeCountBlock('Creatures', creatureCount, 'count-creature'),
    makeCountBlock('Non-Creatures', nonCreatureCount, 'count-noncreature'),
    makeCountBlock('Lands', landCount, 'count-land')
  );
  body.appendChild(countSection);

  // Mana curve section: stacked bars (creatures + non-creatures)
  const curveSection = document.createElement('div');
  curveSection.className = 'stats-section';
  const curveTitleRow = document.createElement('div');
  curveTitleRow.className = 'stats-section-title';
  let totalCmc = 0, spellCount = 0;
  for (const entry of mainEntries) {
    const card = cardMap.get(entry.name.toLowerCase());
    if (!card || isLand(card)) continue;
    totalCmc += (card.cmc ?? 0) * entry.qty;
    spellCount += entry.qty;
  }
  const avgCmc = spellCount > 0 ? (totalCmc / spellCount).toFixed(1) : '—';
  curveTitleRow.textContent = `Mana Curve  ·  avg ${avgCmc}`;
  curveSection.appendChild(curveTitleRow);

  // Include 0-drops
  const keys = ['0', '1', '2', '3', '4', '5', '6+'];
  const curveCreatures    = Object.fromEntries(keys.map(k => [k, 0]));
  const curveNonCreatures = Object.fromEntries(keys.map(k => [k, 0]));
  for (const entry of mainEntries) {
    const card = cardMap.get(entry.name.toLowerCase());
    if (!card || isLand(card)) continue;
    const cmc = Math.floor(card.cmc ?? 0);
    const key = cmc === 0 ? '0' : cmc === 1 ? '1' : cmc >= 6 ? '6+' : String(cmc);
    if ((card.type_line || '').includes('Creature')) curveCreatures[key] += entry.qty;
    else curveNonCreatures[key] += entry.qty;
  }

  // Build the wrap (legend + plot)
  const curveWrap = document.createElement('div');
  curveWrap.className = 'stats-curve-wrap';

  // Legend
  const legendRow = document.createElement('div');
  legendRow.className = 'stats-curve-legend';
  const makeLegendItem = (cls, text) => {
    const item = document.createElement('div');
    item.className = 'stats-curve-legend-item';
    const swatch = document.createElement('div');
    swatch.className = `legend-swatch ${cls}`;
    const lbl = document.createElement('span');
    lbl.textContent = text;
    item.append(swatch, lbl);
    return item;
  };
  legendRow.append(
    makeLegendItem('creature', 'Creatures'),
    makeLegendItem('noncreature', 'Non-creatures'),
  );
  curveWrap.appendChild(legendRow);

  // Fixed-height plot area; bars never overflow into header
  const PLOT_H = 104; // available height inside the col after padding
  const maxBar = Math.max(1, ...keys.map(k => curveCreatures[k] + curveNonCreatures[k]));

  const plotEl = document.createElement('div');
  plotEl.className = 'stats-curve-plot';
  const barsWrap = document.createElement('div');
  barsWrap.className = 'stats-curve-bars';

  for (const k of keys) {
    const total  = curveCreatures[k] + curveNonCreatures[k];
    const cr  = curveCreatures[k];
    const ncr = curveNonCreatures[k];
    const col = document.createElement('div');
    col.className = 'stats-curve-col';
    col.setAttribute('title', `${k} drop: ${total} (${cr} creature, ${ncr} non-creature)`);

    // Count label (absolute, top of col, 16px reserved by padding-top)
    const cnt = document.createElement('div');
    cnt.className = 'stats-curve-count';
    cnt.textContent = total > 0 ? String(total) : '0';

    // Bar — height in px so iOS resolves fills correctly
    const bar = document.createElement('div');
    const barH = total === 0 ? 2 : Math.max(2, Math.round((total / maxBar) * PLOT_H));
    bar.style.height = barH + 'px';
    if (total === 0) {
      bar.className = 'stats-curve-bar empty-bucket';
    } else {
      bar.className = 'stats-curve-bar';
      // non-creature on bottom (column-reverse stacks), creature on top
      if (ncr > 0) {
        const fillNcr = document.createElement('div');
        fillNcr.className = 'bar-fill bar-noncreature';
        fillNcr.style.flex = String(ncr);
        bar.appendChild(fillNcr);
      }
      if (cr > 0) {
        const fillCr = document.createElement('div');
        fillCr.className = 'bar-fill bar-creature';
        fillCr.style.flex = String(cr);
        bar.appendChild(fillCr);
      }
    }

    // MV label (absolute, bottom of col, 18px reserved by padding-bottom)
    const lbl = document.createElement('div');
    lbl.className = 'stats-curve-label';
    lbl.textContent = k;

    col.append(cnt, bar, lbl);
    barsWrap.appendChild(col);
  }
  plotEl.appendChild(barsWrap);
  curveWrap.appendChild(plotEl);
  curveSection.appendChild(curveWrap);
  body.appendChild(curveSection);

  // Color counts section
  const colorSection = document.createElement('div');
  colorSection.className = 'stats-section';
  const colorTitle = document.createElement('div');
  colorTitle.className = 'stats-section-title';
  colorTitle.textContent = 'Mana Colors';
  colorSection.appendChild(colorTitle);

  const colorCounts = {};
  for (const entry of mainEntries) {
    const card = cardMap.get(entry.name.toLowerCase());
    if (!card || isLand(card)) continue;
    const colors = card.colors || [];
    if (colors.length === 0) colorCounts['C'] = (colorCounts['C'] || 0) + entry.qty;
    else for (const c of colors) colorCounts[c] = (colorCounts[c] || 0) + entry.qty;
  }
  const totalColorCards = Object.values(colorCounts).reduce((a, b) => a + b, 0) || 1;
  const colorRow = document.createElement('div');
  colorRow.className = 'stats-color-row';
  for (const [key, meta] of Object.entries(COLOR_META)) {
    const count = colorCounts[key] || 0;
    if (count === 0) continue;
    const chip = document.createElement('div');
    chip.className = 'stats-color-chip';
    chip.setAttribute('title', `${meta.name}: ${count} cards (${Math.round(count / totalColorCards * 100)}%)`);
    // Use real mana symbol SVG
    chip.appendChild(manaSymbol(key, 'md'));
    const cnt = document.createElement('span');
    cnt.className = 'color-cnt';
    cnt.textContent = `${count}`;
    const pct = document.createElement('span');
    pct.className = 'color-pct';
    pct.textContent = `${Math.round(count / totalColorCards * 100)}%`;
    chip.append(cnt, pct);
    colorRow.appendChild(chip);
  }
  colorSection.appendChild(colorRow);
  body.appendChild(colorSection);

  // Type breakdown section
  const typeSection = document.createElement('div');
  typeSection.className = 'stats-section';
  const typeTitle = document.createElement('div');
  typeTitle.className = 'stats-section-title';
  typeTitle.textContent = 'Types';
  typeSection.appendChild(typeTitle);

  const typeCounts = {}; // main type → count
  const subtypeCounts = {}; // main type → { subtype → count }
  for (const entry of mainEntries) {
    const card = cardMap.get(entry.name.toLowerCase());
    if (!card) continue;
    const tl = card.type_line || '';
    // Split on "—" to get main types vs subtypes
    const [mainPart, subPart] = tl.split('—').map(s => s.trim());
    const mainTypes = mainPart.split(/\s+/).filter(t =>
      ['Creature', 'Sorcery', 'Instant', 'Enchantment', 'Artifact', 'Planeswalker', 'Land', 'Battle'].includes(t)
    );
    for (const mt of mainTypes) {
      typeCounts[mt] = (typeCounts[mt] || 0) + entry.qty;
      if (subPart) {
        if (!subtypeCounts[mt]) subtypeCounts[mt] = {};
        for (const st of subPart.split(/\s+/)) {
          if (!st || st.length < 2) continue;
          subtypeCounts[mt][st] = (subtypeCounts[mt][st] || 0) + entry.qty;
        }
      }
    }
  }

  const typeList = document.createElement('div');
  typeList.className = 'stats-type-list';
  const typeOrder = ['Creature', 'Sorcery', 'Instant', 'Enchantment', 'Artifact', 'Planeswalker', 'Land', 'Battle'];
  const totalMain = mainEntries.reduce((s, e) => s + e.qty, 0);
  const maxTypeCount = Math.max(...typeOrder.map(t => typeCounts[t] || 0), 1);
  for (const mt of typeOrder) {
    if (!typeCounts[mt]) continue;
    const count = typeCounts[mt];
    const pct = Math.max(4, Math.round((count / maxTypeCount) * 100));

    const row = document.createElement('div');
    row.className = 'stats-type-row';

    // Bar background
    const bar = document.createElement('div');
    bar.className = 'stats-type-bar';
    bar.style.width = pct + '%';
    row.appendChild(bar);

    const label = document.createElement('span');
    label.className = 'stats-type-name';
    label.textContent = mt;
    const cnt = document.createElement('span');
    cnt.className = 'stats-type-cnt';
    cnt.textContent = count;
    row.append(label, cnt);
    typeList.appendChild(row);

    // Subtypes — collapsed by default if > 4
    if (subtypeCounts[mt]) {
      const sorted = Object.entries(subtypeCounts[mt])
        .sort(([, a], [, b]) => b - a);
      const COLLAPSE_THRESHOLD = 4;
      const always = sorted.slice(0, COLLAPSE_THRESHOLD);
      const extra = sorted.slice(COLLAPSE_THRESHOLD);

      for (const [st, count] of always) {
        const sub = document.createElement('div');
        sub.className = 'stats-subtype-row';
        const slbl = document.createElement('span');
        slbl.className = 'stats-subtype-name';
        slbl.textContent = st;
        const scnt = document.createElement('span');
        scnt.className = 'stats-type-cnt';
        scnt.textContent = count;
        sub.append(slbl, scnt);
        typeList.appendChild(sub);
      }

      if (extra.length > 0) {
        const extraWrap = document.createElement('div');
        extraWrap.className = 'stats-subtype-extra';
        extraWrap.hidden = true;
        for (const [st, count] of extra) {
          const sub = document.createElement('div');
          sub.className = 'stats-subtype-row';
          const slbl = document.createElement('span');
          slbl.className = 'stats-subtype-name';
          slbl.textContent = st;
          const scnt = document.createElement('span');
          scnt.className = 'stats-type-cnt';
          scnt.textContent = count;
          sub.append(slbl, scnt);
          extraWrap.appendChild(sub);
        }
        const toggle = document.createElement('button');
        toggle.className = 'stats-subtype-toggle';
        const updateLabel = () => {
          toggle.textContent = extraWrap.hidden
            ? `Show ${extra.length} more...`
            : 'Show less';
        };
        updateLabel();
        toggle.addEventListener('click', () => {
          extraWrap.hidden = !extraWrap.hidden;
          updateLabel();
        });
        typeList.appendChild(extraWrap);
        typeList.appendChild(toggle);
      }
    }
  }
  typeSection.appendChild(typeList);
  body.appendChild(typeSection);

  // Price + legality section
  const priceSection = document.createElement('div');
  priceSection.className = 'stats-section stats-price-legal-row';

  // Price
  let priceTotal = 0, priceMissing = 0;
  for (const entry of mainEntries) {
    const card = cardMap.get(entry.name.toLowerCase());
    const p = parseFloat(card?.prices?.usd ?? '');
    if (isNaN(p)) priceMissing++;
    else priceTotal += p * entry.qty;
  }
  const priceBlock = document.createElement('div');
  priceBlock.className = 'stats-info-block';
  const priceVal = document.createElement('div');
  priceVal.className = 'stats-info-val';
  priceVal.textContent = (priceMissing > 0 ? '~' : '') + '$' + priceTotal.toFixed(2);
  const priceLbl = document.createElement('div');
  priceLbl.className = 'stats-info-lbl';
  priceLbl.textContent = 'Est. Price';
  priceBlock.append(priceVal, priceLbl);
  priceSection.appendChild(priceBlock);

  // Land advice
  let landAdvisory = '';
  {
    let lc2 = 0, tc2 = 0, cc2 = 0;
    for (const e of mainEntries) {
      const card = cardMap.get(e.name.toLowerCase());
      if (isLand(card)) lc2 += e.qty;
      else if (card) { cc2 += (card.cmc ?? 0) * e.qty; tc2 += e.qty; }
    }
    const avgC = tc2 > 0 ? cc2 / tc2 : 0;
    let lo = 22, hi = 24;
    if (avgC < 1.5) { lo = 18; hi = 20; }
    else if (avgC < 2.0) { lo = 20; hi = 22; }
    else if (avgC < 2.5) { lo = 22; hi = 24; }
    else if (avgC < 3.0) { lo = 24; hi = 26; }
    else if (avgC < 3.5) { lo = 25; hi = 27; }
    else { lo = 26; hi = 28; }
    if (lc2 < lo) landAdvisory = `${lc2} lands — suggest ${lo}–${hi}`;
    else if (lc2 > hi) landAdvisory = `${lc2} lands — try ${lo}–${hi}`;
    else landAdvisory = `${lc2} lands — good`;
  }
  const landBlock = document.createElement('div');
  landBlock.className = 'stats-info-block';
  const landVal = document.createElement('div');
  landVal.className = 'stats-info-val';
  landVal.textContent = landAdvisory.split(' — ')[0];
  const landLbl = document.createElement('div');
  landLbl.className = 'stats-info-lbl';
  landLbl.textContent = landAdvisory.split(' — ')[1] || 'Lands';
  landBlock.append(landVal, landLbl);
  priceSection.appendChild(landBlock);

  body.appendChild(priceSection);

  // Legality section (if format selected)
  if (_selectedFormat) {
    const legSection = document.createElement('div');
    legSection.className = 'stats-section';
    const legTitle = document.createElement('div');
    legTitle.className = 'stats-section-title';
    legTitle.textContent = 'Legality';
    legSection.appendChild(legTitle);

    const illegalCards = [];
    for (const entry of mainEntries) {
      const card = cardMap.get(entry.name.toLowerCase());
      if (!card) continue;
      const leg = card.legalities?.[_selectedFormat];
      if (leg !== 'legal') {
        illegalCards.push({ name: card.name, qty: entry.qty, status: leg });
      }
    }

    if (illegalCards.length === 0) {
      const ok = document.createElement('div');
      ok.className = 'leg-ok';
      ok.textContent = `All cards legal in ${_selectedFormat}`;
      legSection.appendChild(ok);
    } else {
      for (const { name, qty, status } of illegalCards) {
        const row = document.createElement('div');
        row.className = 'leg-illegal-row';
        const nm = document.createElement('span');
        nm.className = 'leg-name';
        nm.textContent = `${qty}× ${name}`;
        const st = document.createElement('span');
        st.className = 'leg-status';
        st.textContent = status === 'banned' ? 'Banned' : 'Not Legal';
        row.append(nm, st);
        legSection.appendChild(row);
      }
    }
    body.appendChild(legSection);
  }
}

// Apply deck color identity to the color filter strip when a deck loads.
// Also sets _deckDefaultColors so the Reset button can restore to these.
function _applyDeckColors(mainEntries, cardMap) {
  const deckColors = new Set();
  for (const entry of mainEntries) {
    const card = cardMap.get(entry.name.toLowerCase());
    if (!card) continue;
    // Skip pure lands from color preselection (they add noise)
    const tl = (card.type_line || '').toLowerCase();
    if (tl.startsWith('land') || tl.startsWith('basic land')) continue;
    const ci = card.color_identity || card.colors || [];
    for (const c of ci) deckColors.add(c.toLowerCase());
  }
  _deckDefaultColors = new Set(deckColors);
  _filterState.colors = new Set(deckColors);
  // Sync all color buttons
  document.querySelectorAll('[data-color-key]').forEach(el => {
    el.setAttribute('aria-pressed', String(_filterState.colors.has(el.dataset.colorKey)));
  });
  _syncFilterBadge();
}

// Stub — called after Reset to sync typeahead chip display
function _syncTypeaheadChips() {
  // Repopulate subtype and set typeahead chip displays from _filterState
  const stComp = _typeaheadInstances.get('subtype');
  const setComp = _typeaheadInstances.get('set');
  if (stComp) stComp.setValues([..._filterState.subtypes]);
  if (setComp) setComp.setValues([..._filterState.sets]);
}
const _typeaheadInstances = new Map();

// ── P7: main init ─────────────────────────────────────────────────────────────

// Build the 8-option color filter strip in a container element.
// Every button syncs to _filterState.colors and re-runs the query.
// mode: 'strip' (compact, Land button opens popover) | 'panel' (all 8 as toggles)
function _buildColorStrip(container, btnClass, imgSize, mode) {
  const COLOR_OPTS = [
    { key: 'w', label: 'White' },
    { key: 'u', label: 'Blue' },
    { key: 'b', label: 'Black' },
    { key: 'r', label: 'Red' },
    { key: 'g', label: 'Green' },
    { key: 'c', label: 'Colorless' },
    { key: 'm', label: 'Multicolor' },
    { key: 'land', label: 'Land' },
  ];
  const isStrip = mode === 'strip';
  const buttons = [];
  for (const opt of COLOR_OPTS) {
    // In compact strip, Land button opens popover instead of toggling
    if (isStrip && opt.key === 'land') {
      const landOpen = document.createElement('button');
      landOpen.type = 'button';
      landOpen.className = 'color-strip-land-open';
      landOpen.setAttribute('aria-label', 'Open color filter');
      landOpen.setAttribute('title', 'More color filters');
      landOpen.id = 'colorStripLandOpen';
      const svgKey = 'Land';
      landOpen.appendChild(manaSymbol(svgKey, imgSize));
      // Chevron
      const chevron = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      chevron.setAttribute('width', '10'); chevron.setAttribute('height', '10');
      chevron.setAttribute('viewBox', '0 0 24 24'); chevron.setAttribute('fill', 'none');
      chevron.setAttribute('stroke', 'currentColor'); chevron.setAttribute('stroke-width', '2.5');
      chevron.setAttribute('stroke-linecap', 'round'); chevron.setAttribute('stroke-linejoin', 'round');
      chevron.setAttribute('aria-hidden', 'true');
      const cp = document.createElementNS('http://www.w3.org/2000/svg', 'polyline');
      cp.setAttribute('points', '6 9 12 15 18 9');
      chevron.appendChild(cp);
      landOpen.appendChild(chevron);
      landOpen.addEventListener('click', e => { e.stopPropagation(); _toggleColorPopover(); });
      buttons.push(landOpen);
      container.appendChild(landOpen);
      continue;
    }
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = btnClass;
    btn.setAttribute('aria-label', opt.label);
    btn.setAttribute('aria-pressed', String(_filterState.colors.has(opt.key)));
    btn.setAttribute('title', opt.label);
    // Map to SVG filename
    const svgKey = { w:'W', u:'U', b:'B', r:'R', g:'G', c:'C', m:'M', land:'Land' }[opt.key];
    btn.appendChild(manaSymbol(svgKey, imgSize));
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (_filterState.colors.has(opt.key)) {
        _filterState.colors.delete(opt.key);
        btn.setAttribute('aria-pressed', 'false');
      } else {
        _filterState.colors.add(opt.key);
        btn.setAttribute('aria-pressed', 'true');
      }
      // Sync all other color buttons with same key (strip ↔ advanced panel ↔ popover)
      document.querySelectorAll(`[data-color-key="${opt.key}"]`).forEach(el => {
        el.setAttribute('aria-pressed', String(_filterState.colors.has(opt.key)));
      });
      triggerBrowserSearch();
    });
    btn.dataset.colorKey = opt.key;
    buttons.push(btn);
    container.appendChild(btn);
  }
  return buttons;
}

// ── Color popover (all 8 toggles) ─────────────────────────────────────────
let _colorPopoverEl = null;

function _buildColorPopover() {
  if (_colorPopoverEl) return _colorPopoverEl;
  const pop = document.createElement('div');
  pop.className = 'color-popover';
  pop.id = 'colorPopover';
  pop.hidden = true;
  const COLOR_OPTS_ALL = [
    { key: 'w', label: 'White' },
    { key: 'u', label: 'Blue' },
    { key: 'b', label: 'Black' },
    { key: 'r', label: 'Red' },
    { key: 'g', label: 'Green' },
    { key: 'c', label: 'Colorless' },
    { key: 'm', label: 'Multicolor' },
    { key: 'land', label: 'Land' },
  ];
  for (const opt of COLOR_OPTS_ALL) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'color-popover-btn';
    btn.setAttribute('aria-label', opt.label);
    btn.setAttribute('aria-pressed', String(_filterState.colors.has(opt.key)));
    btn.setAttribute('title', opt.label);
    btn.dataset.colorKey = opt.key;
    const svgKey = { w:'W', u:'U', b:'B', r:'R', g:'G', c:'C', m:'M', land:'Land' }[opt.key];
    btn.appendChild(manaSymbol(svgKey, 'md'));
    const lbl = document.createElement('span');
    lbl.textContent = opt.label;
    btn.appendChild(lbl);
    btn.addEventListener('click', e => {
      e.stopPropagation();
      if (_filterState.colors.has(opt.key)) {
        _filterState.colors.delete(opt.key);
      } else {
        _filterState.colors.add(opt.key);
      }
      // Sync all buttons with this color key
      document.querySelectorAll(`[data-color-key="${opt.key}"]`).forEach(el => {
        el.setAttribute('aria-pressed', String(_filterState.colors.has(opt.key)));
      });
      triggerBrowserSearch();
    });
    pop.appendChild(btn);
  }
  _colorPopoverEl = pop;
  return pop;
}

// _colorPopoverInst: Popover instance, lazily created when land button first exists.
let _colorPopoverInst = null;

function _getOrCreateColorPopover() {
  if (_colorPopoverInst) return _colorPopoverInst;
  const anchor = document.getElementById('colorStripLandOpen');
  if (!anchor) return null;
  const content = _colorPopoverEl || _buildColorPopover();
  _colorPopoverInst = new Popover({
    anchor,
    content,
    preferSide: 'bottom',
    preferAlign: 'start',
    id: 'colorPopoverWrap',
    onClose: () => {
      const a = document.getElementById('colorStripLandOpen');
      if (a) a.classList.remove('popover-open');
    },
  });
  return _colorPopoverInst;
}

function _toggleColorPopover() {
  const pop = _getOrCreateColorPopover();
  if (!pop) return;
  pop.toggle();
  const landOpen = document.getElementById('colorStripLandOpen');
  if (landOpen) landOpen.classList.toggle('popover-open', pop.isOpen);
}

function _closeColorPopover() {
  if (_colorPopoverInst && _colorPopoverInst.isOpen) _colorPopoverInst.close();
  const landOpen = document.getElementById('colorStripLandOpen');
  if (landOpen) landOpen.classList.remove('popover-open');
}

// ── Typeahead component ───────────────────────────────────────────────────────
// Creates a reusable typeahead input with chips and a dropdown.
// opts: {
//   id: string,          container ID prefix for ARIA
//   placeholder: string,
//   onSearch: async (query) => [{value, label, group?, iconHtml?}]
//   onChipsChange: (chipValues: string[]) => void
//   fetchData: async () => [{value, label, group?, iconHtml?}]  (called once, cached)
// }
class Typeahead {
  constructor(opts) {
    this.id = opts.id;
    this.placeholder = opts.placeholder || '';
    this.onChipsChange = opts.onChipsChange || (() => {});
    this.fetchData = opts.fetchData;
    this._data = null;        // cached options
    this._fetching = false;
    this._chips = [];         // current selected values (strings)
    this._activeIdx = -1;
    this._open = false;
    this._filteredOpts = [];

    // Build DOM
    this.wrap = document.createElement('div');
    this.wrap.className = 'typeahead-wrap';

    this.field = document.createElement('div');
    this.field.className = 'typeahead-field';
    this.field.setAttribute('role', 'combobox');
    this.field.setAttribute('aria-expanded', 'false');
    this.field.setAttribute('aria-haspopup', 'listbox');
    this.field.id = this.id + '-combo';

    this.input = document.createElement('input');
    this.input.type = 'text';
    this.input.className = 'typeahead-input';
    this.input.placeholder = this.placeholder;
    this.input.autocomplete = 'off';
    this.input.spellcheck = false;
    this.input.setAttribute('autocapitalize', 'off');
    this.input.setAttribute('autocorrect', 'off');
    this.input.setAttribute('role', 'textbox');
    this.input.setAttribute('aria-autocomplete', 'list');
    this.input.setAttribute('aria-controls', this.id + '-listbox');
    this.input.style.fontSize = '16px';

    this.field.appendChild(this.input);
    this.wrap.appendChild(this.field);

    this.dropdown = document.createElement('div');
    this.dropdown.className = 'typeahead-dropdown drop-down';
    this.dropdown.id = this.id + '-listbox';
    this.dropdown.setAttribute('role', 'listbox');
    this.dropdown.hidden = true;
    this.wrap.appendChild(this.dropdown);

    // Field click → focus input
    this.field.addEventListener('click', e => {
      if (e.target !== this.input) this.input.focus();
    });

    // Input events
    this.input.addEventListener('input', () => this._onInput());
    this.input.addEventListener('keydown', e => this._onKeydown(e));
    this.input.addEventListener('focus', () => {
      if (this._data === null && !this._fetching) this._loadData();
    });
    this.input.addEventListener('blur', () => {
      // Delay to allow option clicks to register
      setTimeout(() => this._closeDropdown(), 150);
    });

    // Backspace on empty input removes last chip
    this.input.addEventListener('keydown', e => {
      if (e.key === 'Backspace' && this.input.value === '' && this._chips.length > 0) {
        this._removeChip(this._chips[this._chips.length - 1]);
      }
    });
  }

  async _loadData() {
    if (this._fetching || this._data) return;
    this._fetching = true;
    try {
      this._data = await this.fetchData();
    } catch (e) {
      this._data = [];
    }
    this._fetching = false;
    // If input already has text, show results
    if (this.input.value) this._onInput();
  }

  _onInput() {
    const q = this.input.value.trim();
    if (!q) { this._closeDropdown(); return; }
    if (!this._data) {
      if (!this._fetching) this._loadData();
      return;
    }
    this._filteredOpts = this._filter(q);
    this._renderDropdown();
    this._positionDropdown();
  }

  _filter(q) {
    const lq = q.toLowerCase();
    const already = new Set(this._chips.map(v => v.toLowerCase()));
    const prefix = [], substr = [];
    for (const opt of this._data) {
      if (already.has(opt.value.toLowerCase())) continue;
      const lv = opt.label.toLowerCase();
      if (lv.startsWith(lq)) prefix.push(opt);
      else if (lv.includes(lq)) substr.push(opt);
      if (prefix.length + substr.length >= 8) break;
    }
    return [...prefix, ...substr].slice(0, 8);
  }

  _renderDropdown() {
    this.dropdown.innerHTML = '';
    if (this._filteredOpts.length === 0) {
      const noRes = document.createElement('div');
      noRes.className = 'typeahead-no-results';
      noRes.textContent = 'No matches — press Enter to add as typed';
      this.dropdown.appendChild(noRes);
    } else {
      this._filteredOpts.forEach((opt, i) => {
        const row = document.createElement('div');
        row.className = 'typeahead-option' + (i === this._activeIdx ? ' active' : '');
        row.setAttribute('role', 'option');
        row.dataset.value = opt.value;
        if (opt.iconHtml) {
          const iconEl = document.createElement('span');
          iconEl.className = 'typeahead-option-icon';
          iconEl.innerHTML = opt.iconHtml;
          row.appendChild(iconEl);
        }
        const lbl = document.createElement('span');
        lbl.className = 'typeahead-option-label';
        lbl.textContent = opt.label;
        row.appendChild(lbl);
        if (opt.group) {
          const grp = document.createElement('span');
          grp.className = 'typeahead-option-group';
          grp.textContent = opt.group;
          row.appendChild(grp);
        }
        row.addEventListener('mousedown', e => { e.preventDefault(); this._selectOpt(opt); });
        row.addEventListener('touchend', e => { e.preventDefault(); this._selectOpt(opt); });
        this.dropdown.appendChild(row);
      });
    }
    this.dropdown.hidden = false;
    this.field.setAttribute('aria-expanded', 'true');
    this._open = true;
  }

  _positionDropdown() {
    // Check if dropdown would go below viewport; if so, flip up
    const rect = this.wrap.getBoundingClientRect();
    const spaceBelow = window.innerHeight - rect.bottom;
    const spaceAbove = rect.top;
    if (spaceBelow < 180 && spaceAbove > spaceBelow) {
      this.dropdown.classList.remove('drop-down');
      this.dropdown.classList.add('drop-up');
    } else {
      this.dropdown.classList.remove('drop-up');
      this.dropdown.classList.add('drop-down');
    }
  }

  _closeDropdown() {
    this.dropdown.hidden = true;
    this.field.setAttribute('aria-expanded', 'false');
    this._open = false;
    this._activeIdx = -1;
  }

  _onKeydown(e) {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      this._activeIdx = Math.min(this._activeIdx + 1, this._filteredOpts.length - 1);
      this._highlightActive();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      this._activeIdx = Math.max(this._activeIdx - 1, -1);
      this._highlightActive();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (this._activeIdx >= 0 && this._filteredOpts[this._activeIdx]) {
        this._selectOpt(this._filteredOpts[this._activeIdx]);
      } else if (this.input.value.trim()) {
        // Free-text chip
        this._addChip(this.input.value.trim());
        this.input.value = '';
        this._closeDropdown();
      }
    } else if (e.key === 'Escape') {
      this._closeDropdown();
    }
  }

  _highlightActive() {
    const rows = this.dropdown.querySelectorAll('.typeahead-option');
    rows.forEach((r, i) => r.classList.toggle('active', i === this._activeIdx));
    if (this._activeIdx >= 0 && rows[this._activeIdx]) {
      rows[this._activeIdx].scrollIntoView({ block: 'nearest' });
    }
  }

  _selectOpt(opt) {
    this._addChip(opt.value, opt.label);
    this.input.value = '';
    this._closeDropdown();
    this.input.focus();
  }

  _addChip(value, label) {
    if (this._chips.includes(value)) return;
    this._chips.push(value);
    const chip = document.createElement('div');
    chip.className = 'typeahead-chip';
    chip.dataset.value = value;
    const txt = document.createElement('span');
    txt.textContent = label || value;
    const rm = document.createElement('button');
    rm.className = 'typeahead-chip-remove';
    rm.type = 'button';
    rm.setAttribute('aria-label', `Remove ${label || value}`);
    rm.innerHTML = '<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>';
    rm.addEventListener('click', e => { e.stopPropagation(); this._removeChip(value); });
    chip.append(txt, rm);
    this.field.insertBefore(chip, this.input);
    this.onChipsChange([...this._chips]);
  }

  _removeChip(value) {
    this._chips = this._chips.filter(v => v !== value);
    const el = this.field.querySelector(`.typeahead-chip[data-value="${CSS.escape(value)}"]`);
    if (el) el.remove();
    this.onChipsChange([...this._chips]);
  }

  // Public: set values programmatically (e.g. from Reset)
  setValues(values) {
    // Clear existing chips
    this.field.querySelectorAll('.typeahead-chip').forEach(c => c.remove());
    this._chips = [];
    for (const v of values) this._addChip(v);
  }

  // Return the DOM node to insert
  getElement() { return this.wrap; }
}

// Fetch and cache subtype catalog from Scryfall
const _SUBTYPE_CACHE_KEY = 'spellscape-subtypes-v1';
const _SET_CACHE_KEY     = 'spellscape-sets-v1';
const _CATALOG_TTL_MS    = 7 * 24 * 60 * 60 * 1000; // 1 week

async function _fetchSubtypeOptions() {
  try {
    const cached = JSON.parse(localStorage.getItem(_SUBTYPE_CACHE_KEY) || 'null');
    if (cached && Date.now() - cached.ts < _CATALOG_TTL_MS) return cached.data;
  } catch (e) { /* ignore */ }
  try {
    const kinds = ['creature-types','land-types','artifact-types',
                   'enchantment-types','spell-types','planeswalker-types','battle-types'];
    const groupNames = {
      'creature-types': 'creature',
      'land-types': 'land',
      'artifact-types': 'artifact',
      'enchantment-types': 'enchantment',
      'spell-types': 'spell',
      'planeswalker-types': 'walker',
      'battle-types': 'battle',
    };
    const results = await Promise.all(
      kinds.map(k => netFetch(`https://api.scryfall.com/catalog/${k}`).then(r => r.json()))
    );
    const opts = [];
    for (let i = 0; i < kinds.length; i++) {
      const group = groupNames[kinds[i]];
      for (const name of (results[i].data || [])) {
        opts.push({ value: name, label: name, group });
      }
    }
    // Sort by label for prefix-match quality
    opts.sort((a, b) => a.label.localeCompare(b.label));
    try { localStorage.setItem(_SUBTYPE_CACHE_KEY, JSON.stringify({ ts: Date.now(), data: opts })); } catch (e) { /* ignore */ }
    return opts;
  } catch (e) {
    return [];
  }
}

async function _fetchSetOptions() {
  try {
    const cached = JSON.parse(localStorage.getItem(_SET_CACHE_KEY) || 'null');
    if (cached && Date.now() - cached.ts < _CATALOG_TTL_MS) return cached.data;
  } catch (e) { /* ignore */ }
  try {
    const res = await netFetch('https://api.scryfall.com/sets');
    const data = await res.json();
    const SKIP_TYPES = new Set(['token','memorabilia','minigame','alchemy','funny','promo']);
    const sets = (data.data || [])
      .filter(s => !SKIP_TYPES.has(s.set_type))
      .sort((a, b) => (b.released_at || '').localeCompare(a.released_at || ''));
    const opts = sets.map(s => ({
      value: s.code,
      label: `${s.name} (${s.code.toUpperCase()})`,
      group: s.released_at ? s.released_at.slice(0, 4) : '',
      iconHtml: s.icon_svg_uri
        ? `<img src="${s.icon_svg_uri}" alt="${s.code}" style="width:18px;height:18px;filter:invert(1);opacity:.8">`
        : '',
    }));
    try { localStorage.setItem(_SET_CACHE_KEY, JSON.stringify({ ts: Date.now(), data: opts })); } catch (e) { /* ignore */ }
    return opts;
  } catch (e) {
    return [];
  }
}

// Build an accordion section inside a parent element.
function _makeAccordionSection(title, buildBody) {
  const section = document.createElement('div');
  section.className = 'adv-section';

  const header = document.createElement('button');
  header.type = 'button';
  header.className = 'adv-section-header';
  header.setAttribute('aria-expanded', 'false');
  const titleSpan = document.createElement('span');
  titleSpan.textContent = title;
  const chevron = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  chevron.setAttribute('width', '14'); chevron.setAttribute('height', '14');
  chevron.setAttribute('viewBox', '0 0 24 24');
  chevron.setAttribute('fill', 'none'); chevron.setAttribute('stroke', 'currentColor');
  chevron.setAttribute('stroke-width', '2.5');
  chevron.setAttribute('stroke-linecap', 'round'); chevron.setAttribute('stroke-linejoin', 'round');
  chevron.setAttribute('aria-hidden', 'true');
  const poly = document.createElementNS('http://www.w3.org/2000/svg', 'polyline');
  poly.setAttribute('points', '6 9 12 15 18 9');
  chevron.appendChild(poly);
  header.append(titleSpan, chevron);

  const body = document.createElement('div');
  body.className = 'adv-section-body';
  body.hidden = true;

  header.addEventListener('click', () => {
    const open = body.hidden;
    body.hidden = !open;
    header.setAttribute('aria-expanded', String(open));
  });

  buildBody(body);
  section.append(header, body);
  return section;
}

function initP7() {
  // Show P7 feature elements
  document.querySelectorAll('.p7-feature').forEach(el => {
    if (el.tagName !== 'SCRIPT') el.style.removeProperty('display');
  });

  // Deactivate any active add-controls overlay when clicking outside a card
  document.addEventListener('click', e => {
    if (_browserActiveAddSlot &&
        !_browserActiveAddSlot.contains(e.target)) {
      _browserActiveAddSlot.classList.remove('add-active');
      _browserActiveAddSlot = null;
    }
  }, { passive: true });

  // Hide P5 search button (browser panel replaces it)
  const searchBtn = document.getElementById('searchBtn');
  if (searchBtn) searchBtn.hidden = true;

  // Show stats button
  const statsBtn = document.getElementById('statsBtn');
  if (statsBtn) {
    statsBtn.hidden = false;
    statsBtn.addEventListener('click', () => {
      _modalStore.openModal('statsModal', renderFullStats);
    });
  }

  // Stats modal close
  const statsClose = document.getElementById('statsModalClose');
  const statsModal = document.getElementById('statsModal');
  if (statsClose && statsModal) {
    statsClose.addEventListener('click', () => _modalStore.closeModal());
    statsModal.addEventListener('click', e => {
      if (e.target === statsModal) _modalStore.closeModal();
    });
    // ESC handled globally by _modalStore
  }

  // Show browser panel when deck is visible
  const browserPanel = document.getElementById('browserPanel');
  if (browserPanel) browserPanel.hidden = false;

  // ── 8-option base color filter strip ──────────────────────────────────────
  const colorRow = document.getElementById('browserColorRow');
  if (colorRow) {
    // Clear old 5 hard-coded buttons; formatSelect moves to sibling row
    const fmtSel = document.getElementById('formatSelect');
    colorRow.innerHTML = '';
    _buildColorStrip(colorRow, 'color-strip-btn', 'sm', 'strip');
    // formatSelect goes into its own row AFTER browserColorRow, not inside it
    if (fmtSel) {
      let fmtRow = document.getElementById('browserFormatRow');
      if (!fmtRow) {
        fmtRow = document.createElement('div');
        fmtRow.id = 'browserFormatRow';
        fmtRow.className = 'browser-format-row';
        colorRow.insertAdjacentElement('afterend', fmtRow);
      }
      fmtRow.innerHTML = '';
      fmtRow.appendChild(fmtSel);
    }
  }

  // ── Format selector ────────────────────────────────────────────────────────
  const formatSelect = document.getElementById('formatSelect');
  if (formatSelect) {
    formatSelect.value = _selectedFormat;
    formatSelect.addEventListener('change', () => {
      _selectedFormat = formatSelect.value;
      try { localStorage.setItem('spellscape-format', _selectedFormat); } catch (e) { /* ignore */ }
      const q = buildBrowserQuery();
      if (q) {
        clearTimeout(_browserSearchTimer);
        _browserSearchTimer = null;
        const url = 'https://api.scryfall.com/cards/search?q=' + encodeURIComponent(q) + '&order=name';
        runBrowserSearch(url);
      }
      const text = document.getElementById('decklistInput')?.value || '';
      const dl = parseDecklist(text);
      const mainEntries = [...(dl.commander || []), ...dl.main];
      applyFormatHighlighting();
      updateIllegalWarning(mainEntries);
      _refreshChatLegality();
    });
  }

  // ── Arena advanced filter panel ───────────────────────────────────────────
  const browserAdvanced = document.getElementById('browserAdvanced');
  if (browserAdvanced) {
    browserAdvanced.innerHTML = '';

    // Top section: color toggles (large, shared state with base strip)
    const advTop = document.createElement('div');
    advTop.className = 'adv-top';

    const advColorRow = document.createElement('div');
    advColorRow.className = 'adv-color-row';
    _buildColorStrip(advColorRow, 'adv-chip adv-color-chip', 'md', 'panel');
    advTop.appendChild(advColorRow);

    // Mana value chips: 0 1 2 3 4 5 6 7+
    const advMvRow = document.createElement('div');
    advMvRow.className = 'adv-mv-row';
    for (const mv of ['0','1','2','3','4','5','6','7+']) {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'adv-chip adv-mv-chip';
      chip.setAttribute('aria-label', `Mana value ${mv}`);
      chip.setAttribute('aria-pressed', 'false');
      chip.textContent = mv;
      chip.addEventListener('click', () => {
        if (_filterState.mv.has(mv)) {
          _filterState.mv.delete(mv);
          chip.setAttribute('aria-pressed', 'false');
        } else {
          _filterState.mv.add(mv);
          chip.setAttribute('aria-pressed', 'true');
        }
        triggerBrowserSearch();
      });
      advMvRow.appendChild(chip);
    }
    advTop.appendChild(advMvRow);
    browserAdvanced.appendChild(advTop);

    // Accordion
    const accordion = document.createElement('div');
    accordion.className = 'adv-accordion';

    // Rarity section
    accordion.appendChild(_makeAccordionSection('Rarity', (body) => {
      const grid = document.createElement('div');
      grid.className = 'adv-chip-grid';
      for (const [key, label] of [['c','Common'],['u','Uncommon'],['r','Rare'],['m','Mythic']]) {
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'adv-chip';
        chip.textContent = label;
        chip.setAttribute('aria-pressed', 'false');
        chip.addEventListener('click', () => {
          if (_filterState.rarity.has(key)) {
            _filterState.rarity.delete(key);
            chip.setAttribute('aria-pressed', 'false');
          } else {
            _filterState.rarity.add(key);
            chip.setAttribute('aria-pressed', 'true');
          }
          triggerBrowserSearch();
        });
        grid.appendChild(chip);
      }
      body.appendChild(grid);
    }));

    // Type section — Arena-style: icon left, label, row highlight = selected
    const TYPE_OPTS = [
      'Creature','Instant','Sorcery','Enchantment',
      'Artifact','Planeswalker','Land','Battle',
    ];
    // Hand-rolled SVG icons using currentColor (adapts to selected/unselected)
    const TYPE_ICONS = {
      Creature:    '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="8" r="4"/><path d="M4 20v-1a8 8 0 0 1 16 0v1"/></svg>',
      Instant:     '<svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" stroke="none"><path d="M13 2L3 14h9l-1 8 10-12h-9l1-8z"/></svg>',
      Sorcery:     '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/><path d="m15 5 4 4"/></svg>',
      Enchantment: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z"/></svg>',
      Artifact:    '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4Z"/><path d="m15 5 4 4"/></svg>',
      Planeswalker:'<svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" stroke="none"><path d="M12 2l2.4 7.4H22l-6.2 4.5 2.4 7.3L12 17l-6.2 4.2 2.4-7.3L2 9.4h7.6z"/></svg>',
      Land:        '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 20L12 4l9 16H3z"/><path d="M9 13l3-4 3 4"/></svg>',
      Battle:      '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>',
    };
    accordion.appendChild(_makeAccordionSection('Type', (body) => {
      const typeGrid = document.createElement('div');
      typeGrid.className = 'adv-type-grid';
      for (const t of TYPE_OPTS) {
        const row = document.createElement('button');
        row.type = 'button';
        row.className = 'adv-type-row';
        row.setAttribute('aria-pressed', 'false');
        const iconWrap = document.createElement('span');
        iconWrap.className = 'adv-type-icon';
        iconWrap.setAttribute('aria-hidden', 'true');
        iconWrap.innerHTML = TYPE_ICONS[t] || '';
        const lbl = document.createElement('span');
        lbl.className = 'adv-type-label';
        lbl.textContent = t;
        row.append(iconWrap, lbl);
        const tKey = t.toLowerCase();
        row.addEventListener('click', () => {
          if (_filterState.types.has(tKey)) {
            _filterState.types.delete(tKey);
            row.setAttribute('aria-pressed', 'false');
          } else {
            _filterState.types.add(tKey);
            row.setAttribute('aria-pressed', 'true');
          }
          triggerBrowserSearch();
        });
        typeGrid.appendChild(row);
      }
      // Subtype typeahead
      const sub = document.createElement('div');
      sub.className = 'adv-subtype-row';
      sub.style.flexDirection = 'column';
      sub.style.alignItems = 'stretch';
      sub.style.gap = '4px';
      const subLbl = document.createElement('div');
      subLbl.className = 'adv-subtype-label';
      subLbl.textContent = 'Subtype';
      const subtypeTA = new Typeahead({
        id: 'adv-subtype',
        placeholder: 'goblin, zombie…',
        fetchData: _fetchSubtypeOptions,
        onChipsChange: (vals) => {
          _filterState.subtypes = new Set(vals);
          _syncFilterBadge();
          clearTimeout(_browserSearchTimer);
          _browserSearchTimer = setTimeout(triggerBrowserSearch, 400);
        },
      });
      _typeaheadInstances.set('subtype', subtypeTA);
      sub.append(subLbl, subtypeTA.getElement());
      body.append(typeGrid, sub);
    }));

    // Set section with typeahead
    accordion.appendChild(_makeAccordionSection('Set', (body) => {
      const row = document.createElement('div');
      row.style.display = 'flex';
      row.style.flexDirection = 'column';
      row.style.gap = '4px';
      const lbl = document.createElement('div');
      lbl.className = 'adv-subtype-label';
      lbl.textContent = 'Set';
      const setTA = new Typeahead({
        id: 'adv-set',
        placeholder: 'foundations, fdn…',
        fetchData: _fetchSetOptions,
        onChipsChange: (vals) => {
          _filterState.sets = new Set(vals);
          _syncFilterBadge();
          clearTimeout(_browserSearchTimer);
          _browserSearchTimer = setTimeout(triggerBrowserSearch, 400);
        },
      });
      _typeaheadInstances.set('set', setTA);
      row.append(lbl, setTA.getElement());
      body.appendChild(row);
    }));

    browserAdvanced.appendChild(accordion);

    // Footer: Reset + Apply
    const footer = document.createElement('div');
    footer.className = 'adv-footer';
    const resetBtn = document.createElement('button');
    resetBtn.type = 'button';
    resetBtn.className = 'btn-ghost adv-reset';
    resetBtn.textContent = 'Reset';
    resetBtn.addEventListener('click', () => {
      // Reset to deck's colors (not empty); clear everything else
      _filterState.colors = new Set(_deckDefaultColors);
      _filterState.mv.clear();
      _filterState.rarity.clear();
      _filterState.types.clear();
      _filterState.subtypes.clear();
      _filterState.sets.clear();
      // Sync all color aria-pressed buttons to deck defaults
      document.querySelectorAll('[data-color-key]').forEach(el => {
        el.setAttribute('aria-pressed', String(_filterState.colors.has(el.dataset.colorKey)));
      });
      // Rebuild typeahead chips in the filter panel
      _syncTypeaheadChips();
      triggerBrowserSearch();
      _syncFilterBadge();
    });
    const applyBtn = document.createElement('button');
    applyBtn.type = 'button';
    applyBtn.className = 'btn-primary adv-apply';
    applyBtn.textContent = 'Apply';
    applyBtn.addEventListener('click', () => {
      browserAdvanced.hidden = true;
      const ftBtn = document.getElementById('browserFilterToggle');
      if (ftBtn) { ftBtn.classList.remove('active'); ftBtn.setAttribute('aria-expanded', 'false'); }
      triggerBrowserSearch();
    });
    footer.append(resetBtn, applyBtn);
    browserAdvanced.appendChild(footer);
  }

  // ── Search textarea — auto-growing + clear button ─────────────────────────
  const browserQuery = document.getElementById('browserQuery');
  const browserQueryClear = document.getElementById('browserQueryClear');

  function _resizeBrowserQuery() {
    if (!browserQuery) return;
    browserQuery.style.height = 'auto';
    browserQuery.style.height = browserQuery.scrollHeight + 'px';
  }

  function _syncClearBtn() {
    if (!browserQueryClear) return;
    const hasText = browserQuery.value.length > 0;
    browserQueryClear.classList.toggle('visible', hasText);
  }

  if (browserQuery) {
    browserQuery.addEventListener('input', () => {
      _resizeBrowserQuery();
      _syncClearBtn();
      clearTimeout(_browserSearchTimer);
      const q = browserQuery.value.replace(/\n/g, ' ').trim();
      if (!q && _filterStateActiveCount() === 0 && !_selectedFormat) {
        const resultsEl = document.getElementById('browserResults');
        const statusEl  = document.getElementById('browserStatus');
        const hintEl    = document.getElementById('browserResultsHint');
        if (resultsEl) resultsEl.innerHTML = '';
        if (statusEl)  statusEl.hidden = true;
        if (hintEl) hintEl.hidden = true;
        const wrap = document.getElementById('browserResultsWrap');
        if (wrap) wrap.classList.remove('has-results');
        return;
      }
      _browserSearchTimer = setTimeout(triggerBrowserSearch, 400);
    });
    browserQuery.addEventListener('keydown', e => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        clearTimeout(_browserSearchTimer);
        triggerBrowserSearch();
      }
      if (e.key === 'Escape') {
        browserQuery.value = '';
        _resizeBrowserQuery();
        _syncClearBtn();
      }
    });
  }

  if (browserQueryClear) {
    browserQueryClear.addEventListener('click', () => {
      if (browserQuery) {
        browserQuery.value = '';
        _resizeBrowserQuery();
        _syncClearBtn();
        browserQuery.focus();
        const resultsEl = document.getElementById('browserResults');
        const statusEl  = document.getElementById('browserStatus');
        if (resultsEl) resultsEl.innerHTML = '';
        if (statusEl)  statusEl.hidden = true;
        const wrap = document.getElementById('browserResultsWrap');
        if (wrap) wrap.classList.remove('has-results');
      }
    });
  }

  // ── Search button ──────────────────────────────────────────────────────────
  const browserSearchBtn = document.getElementById('browserSearchBtn');
  if (browserSearchBtn) {
    browserSearchBtn.addEventListener('click', () => {
      clearTimeout(_browserSearchTimer);
      triggerBrowserSearch();
    });
  }

  // ── Advanced filter toggle ─────────────────────────────────────────────────
  const filterToggle = document.getElementById('browserFilterToggle');
  if (filterToggle && browserAdvanced) {
    filterToggle.addEventListener('click', e => {
      e.stopPropagation();
      const open = browserAdvanced.hidden;
      browserAdvanced.hidden = !open;
      filterToggle.classList.toggle('active', open);
      filterToggle.setAttribute('aria-expanded', String(open));
    });
  }

  // ── Load more button ───────────────────────────────────────────────────────
  const nextPageBtn = document.getElementById('browserNextPageBtn');
  if (nextPageBtn) {
    nextPageBtn.addEventListener('click', async () => {
      if (!_browserNextPage) return;
      const url = _browserNextPage;
      _browserNextPage = null;
      nextPageBtn.hidden = true;
      const cards = await fetchNextBrowserPage(url);
      if (cards) renderBrowserResults(cards, true /* append */);
    });
  }

  // Keep browser panel visible
  if (browserPanel) browserPanel.hidden = false;
}

async function fetchNextBrowserPage(url) {
  const statusEl = document.getElementById('browserStatus');
  const nextBtn = document.getElementById('browserNextPageBtn');
  statusEl.textContent = 'Loading…';
  statusEl.hidden = false;
  try {
    const res = await netFetch(url);
    const data = await res.json();
    statusEl.hidden = true;
    if (!res.ok || !data.data) return null;
    for (const card of data.data) _liveCardMap.set(card.name.toLowerCase(), card);
    _browserNextPage = data.next_page || null;
    if (nextBtn) nextBtn.hidden = !_browserNextPage;
    return data.data;
  } catch (e) {
    statusEl.textContent = 'Error loading more results';
    statusEl.hidden = false;
    return null;
  }
}

/** Update the "Searching: …" display line below the search box. */
function _updateQueryDisplay(q) {
  const el = document.getElementById('browserQueryDisplay');
  if (!el) return;
  if (!q) { el.hidden = true; return; }
  el.hidden = false;
  el.innerHTML = '';
  const label = document.createElement('span');
  label.className = 'bqd-label';
  label.textContent = 'Searching: ';
  const query = document.createElement('span');
  query.className = 'bqd-query';
  query.textContent = q;
  el.appendChild(label);
  el.appendChild(query);
  el.title = 'Tap to edit as raw Scryfall syntax';
  el.onclick = () => {
    const textarea = document.getElementById('browserQuery');
    if (!textarea) return;
    // Load full query into textarea; clear filter chips so they don't double-apply
    textarea.value = q;
    _filterState.colors.clear();
    _filterState.mv.clear();
    _filterState.rarity.clear();
    _filterState.types.clear();
    _filterState.subtypes.clear();
    _filterState.sets.clear();
    _selectedFormat = '';
    const fmtSel = document.getElementById('formatSelect');
    if (fmtSel) fmtSel.value = '';
    document.querySelectorAll('[data-color]').forEach(b => {
      b.classList.remove('active');
      b.setAttribute('aria-pressed', 'false');
    });
    document.querySelectorAll('.adv-chip').forEach(b => {
      b.classList.remove('active');
      b.setAttribute('aria-pressed', 'false');
    });
    _syncFilterBadge();
    el.hidden = true;
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
    textarea.focus();
    textarea.select();
  };
}

function triggerBrowserSearch() {
  const q = buildBrowserQuery();
  // Track state for zero-results recovery UI
  _lastBuiltQuery          = q;
  _lastBuiltQueryHasFormat = !!_selectedFormat;
  _lastRawSearchText       = (document.getElementById('browserQuery')?.value || '').replace(/\n/g, ' ').trim();

  _updateQueryDisplay(q);

  const wrap = document.getElementById('browserResultsWrap');
  if (!q) {
    document.getElementById('browserResults').innerHTML = '';
    document.getElementById('browserStatus').hidden = true;
    document.getElementById('browserNextPageBtn').hidden = true;
    if (wrap) wrap.classList.remove('has-results');
    return;
  }
  if (wrap) wrap.classList.add('has-results');
  const url = 'https://api.scryfall.com/cards/search?q=' + encodeURIComponent(q) + '&order=name&unique=cards';
  runBrowserSearch(url);
}

// ── Toast utility ────────────────────────────────────────────────────────────
let _toastTimer = null;
function showToast(msg) {
  let el = document.getElementById('appToast');
  if (!el) {
    el = document.createElement('div');
    el.id = 'appToast';
    el.className = 'toast';
    el.setAttribute('role', 'status');
    el.setAttribute('aria-live', 'polite');
    document.body.appendChild(el);
  }
  el.textContent = msg;
  el.classList.remove('hiding');
  clearTimeout(_toastTimer);
  _toastTimer = setTimeout(() => {
    el.classList.add('hiding');
    setTimeout(() => { if (el.parentNode) el.parentNode.removeChild(el); }, 300);
  }, 2200);
}

// ── P8: Passkey accounts ──────────────────────────────────────────────────────
// (API_BASE is shared with P6, declared there)

// Current session state (populated after sign-in / restored from session cookie)
let _p8User = null; // { id, username } or null

// ── Bearer token helpers (cross-origin iOS Safari ITP workaround) ─────────────
// Store the better-auth session token in localStorage so it can be sent via
// Authorization: Bearer on API calls instead of relying on third-party cookies.
const _AUTH_TOKEN_KEY = 'spellscape-auth-token';

// The desktop modules once kept the token under this key.
const _LEGACY_TOKEN_KEY = 'spellscape-bearer';

function _getAuthToken() {
  try {
    const legacy = localStorage.getItem(_LEGACY_TOKEN_KEY);
    if (legacy) {
      if (!localStorage.getItem(_AUTH_TOKEN_KEY)) localStorage.setItem(_AUTH_TOKEN_KEY, legacy);
      localStorage.removeItem(_LEGACY_TOKEN_KEY);
    }
    return localStorage.getItem(_AUTH_TOKEN_KEY) || null;
  } catch (e) { return null; }
}
function _saveAuthToken(token) {
  try { if (token) localStorage.setItem(_AUTH_TOKEN_KEY, token); } catch (e) {}
}
function _clearAuthToken() {
  try {
    localStorage.removeItem(_AUTH_TOKEN_KEY);
    localStorage.removeItem(_LEGACY_TOKEN_KEY);
  } catch (e) {}
}
// Both layouts read and write the session token through this.
window.authToken = { get: _getAuthToken, save: _saveAuthToken, clear: _clearAuthToken };

// Helper: call API, return { ok, status, data, error, json() }
// json() resolves to the parsed body, or { error } when there was none.
// Pass `body` as an object or an already-stringified string. Automatically attaches Authorization: Bearer if a token is in localStorage,
// and auto-captures the set-auth-token header or token body field on sign-in.
async function apiCall(path, opts = {}) {
  try {
    const token = _getAuthToken();
    const res = await netFetch(API_BASE + path, {
      credentials: 'include',
      ...opts,
      // After ...opts, so a caller's headers add to the token, not replace it.
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { 'Authorization': `Bearer ${token}` } : {}),
        ...(opts.headers || {}),
      },
      body: !opts.body ? undefined
        : typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body),
    });
    // Capture token from better-auth sign-in/register response header
    const headerToken = res.headers.get('set-auth-token');
    if (headerToken) _saveAuthToken(headerToken);

    let data = null;
    try { data = await res.json(); } catch (e) { /* text body — ignore */ }
    // Capture token from passkey-authenticate response body
    if (data?.token) _saveAuthToken(data.token);

    if (res.ok) return _apiResult(true, res.status, data, null);
    return _apiResult(false, res.status, data,
      data?.error || data?.message || res.statusText);
  } catch (e) {
    return _apiResult(false, 0, null, e.message || 'Network error');
  }
}

function _apiResult(ok, status, data, error) {
  return { ok, status, data, error, json: async () => data ?? { error } };
}

// Show/hide the three account views
function showAccountView(view) {
  const views = ['accountViewSignedIn', 'accountViewSignIn', 'accountViewRegister'];
  for (const id of views) {
    const el = document.getElementById(id);
    if (el) el.hidden = (id !== view);
  }
  const titleEl = document.getElementById('accountModalTitle');
  if (titleEl) {
    titleEl.textContent =
      view === 'accountViewSignedIn' ? 'Account' :
      view === 'accountViewRegister' ? 'Create account' : 'Sign in';
  }
}

function setAccountMsg(id, msg, ok = false) {
  const el = document.getElementById(id);
  if (!el) return;
  el.textContent = msg;
  el.className = 'account-msg' + (ok ? ' ok' : '');
}

// Update the top-bar account button to reflect sign-in state
function updateAccountBtn() {
  const btn = document.getElementById('accountBtn');
  if (!btn) return;
  btn.setAttribute('title', _p8User ? `Account (${_p8User.username})` : 'Account');
  btn.setAttribute('aria-label', _p8User ? `Account (${_p8User.username})` : 'Account');
  // Fill icon when signed in
  const svg = btn.querySelector('svg');
  if (svg) svg.style.fill = _p8User ? 'currentColor' : 'none';
}

// Try to restore session on page load (session cookie may already be set)
async function maybeRestoreSession() {
  const r = await apiCall('/api/auth/get-session');
  if (r.ok && r.data?.user) {
    _p8User = { id: r.data.user.id, username: r.data.user.username || r.data.user.name };
    updateAccountBtn();
  }
}

// Sign out
async function signOut() {
  await apiCall('/api/auth/sign-out', { method: 'POST' });
  _p8User = null;
  _clearAuthToken();
  updateAccountBtn();
}

// Username + password sign-in via better-auth
async function signInWithPassword(username, password) {
  const r = await apiCall('/api/auth/sign-in/username', {
    method: 'POST',
    body: { username, password },
  });
  if (!r.ok) return { ok: false, error: r.error };
  _p8User = { id: r.data?.user?.id, username: r.data?.user?.username || username };
  updateAccountBtn();
  return { ok: true };
}

// Register new account.
//
// better-auth's username plugin does NOT add /sign-up/username — sign-up
// goes through /sign-up/email. We use a synthetic .invalid address
// (username@users.spellscape.invalid) so no real email is needed or ever
// sent. If no password is supplied, generate a random one the user never
// sees; they will sign in via passkey after registration.
async function registerAccount(username, password) {
  const syntheticEmail = `${username.toLowerCase().replace(/[^a-z0-9._-]/g, '')}@users.spellscape.invalid`;
  const finalPassword  = password || (
    // 24-char random password from crypto — user never sees it
    Array.from(crypto.getRandomValues(new Uint8Array(18)),
      b => b.toString(36).padStart(2, '0')).join('').slice(0, 24)
  );
  const r = await apiCall('/api/auth/sign-up/email', {
    method: 'POST',
    body: { email: syntheticEmail, password: finalPassword, name: username, username },
  });
  if (!r.ok) return { ok: false, error: r.error };
  _p8User = { id: r.data?.user?.id, username: r.data?.user?.username || username };
  updateAccountBtn();
  return { ok: true };
}

// Passkey: register a new credential for the signed-in user
async function registerPasskey() {
  if (!_p8User) return { ok: false, error: 'Sign in first' };
  await window._simpleWebAuthnReady;
  if (!window.startRegistration) return { ok: false, error: 'Passkey library not loaded' };

  // Get options from server
  const optsRes = await apiCall('/api/passkey/register-options', { method: 'POST' });
  if (!optsRes.ok) return { ok: false, error: optsRes.error };

  // Browser prompt
  // optsRes.data is { options: { ... } } — unwrap to pass the options object directly.
  let cred;
  try {
    cred = await window.startRegistration({ optionsJSON: optsRes.data.options });
  } catch (e) {
    if (e.name === 'NotAllowedError') return { ok: false, error: 'Cancelled' };
    return { ok: false, error: e.message };
  }

  // Send to server — API expects { credential: RegistrationResponseJSON }
  const verifyRes = await apiCall('/api/passkey/register', {
    method: 'POST',
    body: { credential: cred },
  });
  if (!verifyRes.ok) return { ok: false, error: verifyRes.error };
  return { ok: true };
}

// Passkey: sign in
async function authenticateWithPasskey() {
  await window._simpleWebAuthnReady;
  if (!window.startAuthentication) return { ok: false, error: 'Passkey library not loaded' };

  // Get options (no credentials — resident key / discoverable)
  const optsRes = await apiCall('/api/passkey/auth-options', { method: 'POST' });
  if (!optsRes.ok) return { ok: false, error: optsRes.error };

  let cred;
  try {
    // optsRes.data is { options: { ... } } — unwrap to pass the options object directly.
    cred = await window.startAuthentication({ optionsJSON: optsRes.data.options });
  } catch (e) {
    if (e.name === 'NotAllowedError') return { ok: false, error: 'Cancelled' };
    return { ok: false, error: e.message };
  }

  // API expects { credential: AuthenticationResponseJSON }
  const verifyRes = await apiCall('/api/passkey/authenticate', {
    method: 'POST',
    body: { credential: cred },
  });
  if (!verifyRes.ok) return { ok: false, error: verifyRes.error };

  // Server set a session cookie; refresh session state
  const sessRes = await apiCall('/api/auth/get-session');
  if (sessRes.ok && sessRes.data?.user) {
    _p8User = { id: sessRes.data.user.id, username: sessRes.data.user.username || sessRes.data.user.name };
  } else if (verifyRes.data?.userId) {
    _p8User = { id: verifyRes.data.userId, username: 'You' };
  }
  updateAccountBtn();
  return { ok: true };
}

// Migrate anonymous device data into the signed-in account (once per device).
async function migrateAnonymousData() {
  if (!_p8User) return;
  const deviceId = getDeviceId();
  if (!deviceId) return;
  // Client-side guard: skip if already migrated this device
  const KEY = 'spellscape-migrated-' + deviceId;
  try { if (localStorage.getItem(KEY)) return; } catch (e) { return; }
  try {
    const r = await apiCall('/api/migration/device-to-account', {
      method: 'POST',
      body: { device_id: deviceId },
    });
    if (r.ok && !r.data?.already) {
      const n = r.data?.decks_moved || 0;
      if (n > 0) showToast(`Moved ${n} deck${n === 1 ? '' : 's'} from this device`);
    }
    try { localStorage.setItem(KEY, '1'); } catch (e) {}
  } catch (e) { /* non-fatal */ }
}

// Load and render the signed-in user's passkeys in the account modal.
async function loadPasskeyList() {
  const listEl = document.getElementById('accountPasskeyList');
  if (!listEl || !_p8User) return;
  listEl.innerHTML = '<p class="account-hint">Loading…</p>';
  const r = await apiCall('/api/passkey/list');
  if (!r.ok) { listEl.innerHTML = ''; return; }
  const passkeys = r.data?.passkeys ?? [];
  if (passkeys.length === 0) {
    listEl.innerHTML = '<p class="account-hint account-no-passkeys">No passkeys yet.</p>';
    return;
  }
  listEl.innerHTML = '';
  for (const pk of passkeys) {
    const item = document.createElement('div');
    item.className = 'passkey-item';
    const label = document.createElement('span');
    label.className = 'passkey-label';
    const created = new Date(pk.created_at).toLocaleDateString();
    const lastUsed = pk.last_used
      ? new Date(pk.last_used).toLocaleDateString()
      : 'never';
    label.textContent = (pk.name || (pk.device_type === 'platform' ? 'Device passkey' : 'Cross-device passkey')) +
      ` — added ${created}, used ${lastUsed}`;
    const removeBtn = document.createElement('button');
    removeBtn.className = 'btn-ghost passkey-remove-btn';
    removeBtn.textContent = 'Remove';
    removeBtn.setAttribute('aria-label', 'Remove this passkey');
    removeBtn.addEventListener('click', async () => {
      removeBtn.disabled = true;
      removeBtn.textContent = 'Removing…';
      const dr = await apiCall(`/api/passkey/${pk.id}`, { method: 'DELETE' });
      if (dr.ok) {
        item.remove();
        showToast('Passkey removed');
        if (listEl.children.length === 0) {
          listEl.innerHTML = '<p class="account-hint account-no-passkeys">No passkeys yet.</p>';
        }
      } else {
        removeBtn.disabled = false;
        removeBtn.textContent = 'Remove';
        setAccountMsg('signInMsg', dr.error || 'Could not remove passkey');
      }
    });
    item.append(label, removeBtn);
    listEl.appendChild(item);
  }
}

function initP8() {
  // Show all P8 feature elements (buttons, labels, etc.) but keep the modal
  // hidden until the user opens it; removeAttribute reveals non-modal features.
  document.querySelectorAll('.p8-feature').forEach(el => {
    if (el.tagName !== 'SCRIPT') el.removeAttribute('hidden');
  });

  const modal    = document.getElementById('accountModal');
  const closeBtn = document.getElementById('accountModalClose');
  const accountBtn = document.getElementById('accountBtn');
  if (!modal) return;

  // The modal container itself must stay hidden until opened by the user.
  // (The forEach above removed its hidden attribute; put it back.)
  modal.hidden = true;

  function closeAccountModal() { _modalStore.closeModal(); }

  function openAccountModal() {
    if (_p8User) {
      const usernameEl = document.getElementById('accountUsername');
      if (usernameEl) usernameEl.textContent = _p8User.username;
      showAccountView('accountViewSignedIn');
      loadPasskeyList();
    } else {
      showAccountView('accountViewSignIn');
    }
  }

  if (accountBtn) {
    accountBtn.addEventListener('click', () => {
      _modalStore.openModal('accountModal', openAccountModal);
    });
  }

  if (closeBtn) closeBtn.addEventListener('click', closeAccountModal);
  modal.addEventListener('click', e => { if (e.target === modal) closeAccountModal(); });
  // ESC handled globally by _modalStore

  // Switch views
  document.getElementById('accountShowRegisterBtn')?.addEventListener('click', () => {
    showAccountView('accountViewRegister');
    setAccountMsg('registerMsg', '');
  });
  document.getElementById('accountShowSignInBtn')?.addEventListener('click', () => {
    showAccountView('accountViewSignIn');
    setAccountMsg('signInMsg', '');
  });

  // Sign out
  document.getElementById('accountSignOutBtn')?.addEventListener('click', async () => {
    await signOut();
    closeAccountModal();
  });

  // Add passkey (while signed in)
  document.getElementById('accountAddPasskeyBtn')?.addEventListener('click', async () => {
    setAccountMsg('signInMsg', '');
    const r = await registerPasskey();
    if (r.ok) {
      closeAccountModal();
      showToast('Passkey added');
    } else if (r.error !== 'Cancelled') {
      setAccountMsg('signInMsg', r.error);
    }
  });

  // Passkey sign-in
  document.getElementById('accountPasskeySignInBtn')?.addEventListener('click', async () => {
    setAccountMsg('signInMsg', '');
    const r = await authenticateWithPasskey();
    if (r.ok) {
      migrateAnonymousData();
      closeAccountModal();
      showToast(`Signed in as ${_p8User?.username || 'you'}`);
    } else if (r.error !== 'Cancelled') {
      setAccountMsg('signInMsg', r.error);
    }
  });

  // Password sign-in
  // On success: show signed-in view (don't close immediately) so user can
  // add a passkey for this device. The user closes the modal when done.
  const PASSKEY_OFFERED_KEY = 'spellscape-passkey-offered';
  document.getElementById('accountPasswordSignInBtn')?.addEventListener('click', async () => {
    setAccountMsg('signInMsg', '');
    const username = document.getElementById('signInUsername')?.value.trim();
    const password = document.getElementById('signInPassword')?.value;
    if (!username) { setAccountMsg('signInMsg', 'Enter a username'); return; }
    if (!password) { setAccountMsg('signInMsg', 'Enter a password'); return; }
    const r = await signInWithPassword(username, password);
    if (r.ok) {
      migrateAnonymousData();
      // On first sign-in with password, stay in modal to offer a passkey
      const offered = (() => { try { return localStorage.getItem(PASSKEY_OFFERED_KEY); } catch (e) { return true; } })();
      if (!offered) {
        try { localStorage.setItem(PASSKEY_OFFERED_KEY, '1'); } catch (e) {}
        const usernameEl = document.getElementById('accountUsername');
        if (usernameEl) usernameEl.textContent = _p8User?.username || username;
        showAccountView('accountViewSignedIn');
        loadPasskeyList();
        setAccountMsg('signInMsg', 'Signed in. Add a passkey for faster sign-in next time.');
      } else {
        closeAccountModal();
        showToast(`Signed in as ${_p8User?.username || username}`);
      }
    } else {
      setAccountMsg('signInMsg', r.error || 'Sign-in failed');
    }
  });

  // Live username-availability check (debounced 400ms)
  {
    const regInput = document.getElementById('registerUsername');
    const availEl  = document.getElementById('usernameAvailability');
    let _availTimer = null;
    regInput?.addEventListener('input', () => {
      clearTimeout(_availTimer);
      const v = regInput.value.trim();
      if (!availEl) return;
      if (v.length < 2) {
        availEl.textContent = '';
        availEl.className = 'username-availability';
        return;
      }
      availEl.textContent = 'Checking…';
      availEl.className = 'username-availability checking';
      _availTimer = setTimeout(async () => {
        if (regInput.value.trim() !== v) return;
        try {
          const res = await netFetch(`${API_BASE}/api/auth/is-username-available`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ username: v }),
          });
          const data = await res.json();
          if (regInput.value.trim() !== v) return;
          if (data.available) {
            availEl.textContent = 'Available';
            availEl.className = 'username-availability available';
          } else {
            availEl.textContent = 'Taken';
            availEl.className = 'username-availability taken';
          }
        } catch (_) {
          if (regInput.value.trim() === v) {
            availEl.textContent = '';
            availEl.className = 'username-availability';
          }
        }
      }, 400);
    });
  }

  // Register
  document.getElementById('accountRegisterBtn')?.addEventListener('click', async () => {
    setAccountMsg('registerMsg', '');
    const username = document.getElementById('registerUsername')?.value.trim();
    const password = document.getElementById('registerPassword')?.value || '';
    if (!username) { setAccountMsg('registerMsg', 'Choose a username'); return; }
    if (username.length < 2) { setAccountMsg('registerMsg', 'Username too short'); return; }

    // Create account first
    const r = await registerAccount(username, password || undefined);
    if (!r.ok) {
      // Map duplicate username/email error to a friendly message
      const raw = r.error || '';
      const isTaken = /user already exists|duplicate|unique/i.test(raw) ||
                      /email.*taken|username.*taken/i.test(raw);
      if (isTaken) {
        const signInLink = document.getElementById('accountShowSignInBtn');
        setAccountMsg('registerMsg', 'That username is taken. Try another, or sign in.');
        if (signInLink) {
          document.getElementById('signInUsername').value = username;
          document.getElementById('registerMsg').innerHTML =
            'That username is taken. Try another, or ' +
            '<button class="account-link" id="registerToSignInBtn">sign in</button>.';
          document.getElementById('registerToSignInBtn')?.addEventListener('click', () => {
            document.getElementById('signInUsername').value = username;
            showAccountView('accountViewSignIn');
          });
        }
      } else {
        setAccountMsg('registerMsg', raw || 'Registration failed');
      }
      return;
    }

    // Offer passkey registration (non-blocking — user may cancel or platform may decline)
    setAccountMsg('registerMsg', 'Account created! Adding passkey…', true);
    const pk = await registerPasskey();
    if (!pk.ok && pk.error !== 'Cancelled') {
      setAccountMsg('registerMsg', 'Account created (passkey skipped)', true);
    }
    migrateAnonymousData();
    closeAccountModal();
    showToast(`Welcome, ${username}`);
  });

  // Wire community sort buttons
  document.querySelectorAll('.community-sort-btn').forEach(btn => {
    btn.addEventListener('click', () => setCommunitySort(btn.dataset.sort));
  });

  // Load community decks
  loadCommunityDecks();

  // Restore session on load
  maybeRestoreSession();

  // Wire quick-record button
  initQuickRecord();
}

// ── Quick record game (P8+) ───────────────────────────────────────────────────
/**
 * Shows/hides the Record button based on whether the user has a cloud deck
 * loaded and is signed in. Wires up the quick-record modal.
 */
function initQuickRecord() {
  const btn      = document.getElementById('quickRecordBtn');
  const modal    = document.getElementById('quickRecordModal');
  const closeBtn = document.getElementById('quickRecordClose');
  const cancelBtn = document.getElementById('quickRecordCancel');
  const saveBtn  = document.getElementById('quickRecordSave');
  const statusEl = document.getElementById('quickRecordStatus');
  const oppInput = document.getElementById('quickRecordOpp');
  if (!btn || !modal) return;

  let _selectedOutcome = null;

  // Show the Record button only when a cloud deck is loaded and signed in.
  function _syncVisibility() {
    btn.style.display = (_p8User && _currentCloudDeckId) ? '' : 'none';
  }
  // Poll visibility on each settings open: re-check at open time is enough.
  btn.style.display = 'none'; // hidden until a cloud deck loads

  function _openModal() {
    _selectedOutcome = null;
    oppInput.value = '';
    saveBtn.disabled = true;
    statusEl.hidden = true;
    statusEl.textContent = '';
    modal.querySelectorAll('.quick-record-outcome').forEach(b => b.classList.remove('selected'));
    _syncVisibility();
    if (!_p8User || !_currentCloudDeckId) return; // guard: nothing to record
    _modalStore.openModal('quickRecordModal');
    oppInput.focus();
  }

  function _closeModal() { _modalStore.closeModal(); }

  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    // Close the settings popover first if it is open
    const panel = document.getElementById('settingsPanel');
    if (panel && !panel.hidden) panel.hidden = true;
    _openModal();
  });

  closeBtn?.addEventListener('click', _closeModal);
  cancelBtn?.addEventListener('click', _closeModal);
  modal.addEventListener('click', (e) => { if (e.target === modal) _closeModal(); });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !modal.hidden) _closeModal();
  });

  modal.querySelectorAll('.quick-record-outcome').forEach(b => {
    b.addEventListener('click', () => {
      modal.querySelectorAll('.quick-record-outcome').forEach(x => x.classList.remove('selected'));
      b.classList.add('selected');
      _selectedOutcome = b.dataset.outcome;
      saveBtn.disabled = false;
    });
  });

  saveBtn.addEventListener('click', async () => {
    if (!_selectedOutcome || !_currentCloudDeckId) return;
    saveBtn.disabled = true;
    saveBtn.textContent = 'Saving…';
    statusEl.hidden = true;
    try {
      const r = await apiCall(`/api/decks/${_currentCloudDeckId}/results`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          outcome: _selectedOutcome,
          opponentArchetype: oppInput.value.trim() || undefined,
        }),
      });
      if (r.ok) {
        _closeModal();
        const label = _selectedOutcome.charAt(0).toUpperCase() + _selectedOutcome.slice(1);
        showToast(`${label} recorded`);
      } else {
        const err = await r.json().catch(() => ({}));
        statusEl.textContent = err.error ?? 'Failed to save.';
        statusEl.hidden = false;
        saveBtn.disabled = false;
        saveBtn.textContent = 'Save';
      }
    } catch {
      statusEl.textContent = 'Network error.';
      statusEl.hidden = false;
      saveBtn.disabled = false;
      saveBtn.textContent = 'Save';
    }
  });

  // Re-sync visibility whenever the deck or session changes.
  // The existing code already updates _currentCloudDeckId and _p8User;
  // we hook into the settings panel open event to stay current.
  const settingsBtn = document.getElementById('settingsBtn');
  if (settingsBtn) {
    settingsBtn.addEventListener('click', _syncVisibility, { capture: true });
  }
  // Also sync once after session restore completes (a short delay is fine here).
  setTimeout(_syncVisibility, 1500);
}

// ── P9: AI recommendations ────────────────────────────────────────────────────
function initP9() {
  document.querySelectorAll('.p9-feature').forEach(el => {
    if (el.tagName !== 'SCRIPT') el.removeAttribute('hidden');
  });

  const aiBtn              = document.getElementById('browserAiBtn');
  const aiModal            = document.getElementById('aiSearchModal');
  const aiClose            = document.getElementById('aiSearchClose');
  const aiInput            = document.getElementById('aiSearchInput');
  const aiSubmit           = document.getElementById('aiSearchSubmit');
  const aiStatus           = document.getElementById('aiSearchStatus');
  const aiUsageBar         = document.getElementById('aiUsageBar');
  const aiReasoning        = document.getElementById('aiReasoning');
  const aiReasoningToggle  = document.getElementById('aiReasoningToggle');
  const aiReasoningText    = document.getElementById('aiReasoningText');
  const aiReasoningChevron = document.getElementById('aiReasoningChevron');
  const aiResultsGrid      = document.getElementById('aiResultsGrid');
  const aiDisclaimer       = document.getElementById('aiDisclaimer');

  if (!aiBtn || !aiModal || !aiInput || !aiSubmit) return;

  // Per-card reasoning stored keyed by card name (lowercase) for preview access
  const _aiReasoningMap = new Map();

  // Deactivate active add-controls in AI grid when clicking outside a card
  if (aiResultsGrid) {
    aiResultsGrid.addEventListener('click', e => {
      if (e.target === aiResultsGrid) {
        if (_aiActiveAddSlot) {
          _aiActiveAddSlot.classList.remove('add-active');
          _aiActiveAddSlot = null;
        }
      }
    }, { passive: true });
  }

  let _aiTrigger = null;

  function openAiModal() {
    _aiTrigger = document.activeElement;
    _modalStore.openModal('aiSearchModal', () => {
      aiInput.focus();
      aiStatus.hidden = true;
      aiStatus.className = 'ai-search-status';
      aiStatus.textContent = '';
      loadAiUsage();
    });
  }

  function closeAiModal() {
    _modalStore.closeModal();
    if (_aiTrigger && _aiTrigger.isConnected) {
      _aiTrigger.focus();
      _aiTrigger = null;
    }
  }

  aiBtn.addEventListener('click', openAiModal);
  if (aiClose) aiClose.addEventListener('click', closeAiModal);
  aiModal.addEventListener('click', e => {
    if (e.target === aiModal) closeAiModal();
  });
  // ESC handled globally by _modalStore

  // Collapsible reasoning toggle
  if (aiReasoningToggle) {
    aiReasoningToggle.addEventListener('click', () => {
      const expanded = aiReasoningToggle.getAttribute('aria-expanded') === 'true';
      aiReasoningToggle.setAttribute('aria-expanded', String(!expanded));
      aiReasoningText.hidden = expanded;
      // Rotate chevron: pointing up = collapsed (rotated 180°), pointing up = expanded (0°)
      if (aiReasoningChevron) {
        aiReasoningChevron.style.transform = expanded ? 'rotate(180deg)' : '';
      }
    });
  }

  async function loadAiUsage() {
    const r = await apiCall('/api/ai/usage');
    if (!r.ok) return;
    const data = r.data;
    if (!data?.ai_enabled) {
      aiUsageBar.hidden = false;
      aiUsageBar.textContent = 'AI recommendations coming soon for your account.';
      return;
    }
    _updateUsageBar(data);
  }

  function _updateUsageBar(u) {
    const pct = Math.min(100, Math.round((u.cost_usd_this_month / u.monthly_limit_usd) * 100));
    aiUsageBar.hidden = false;
    aiUsageBar.textContent =
      `This month: $${u.cost_usd_this_month.toFixed(4)} of $${u.monthly_limit_usd.toFixed(2)} ` +
      `(${u.requests_this_month} request${u.requests_this_month === 1 ? '' : 's'}, ${pct}% used)`;
  }

  // Currently tapped AI result card slot showing add controls (one at a time)
  let _aiActiveAddSlot = null;

  /** Render a single AI result card slot in the grid.
   *  Uses the same browser-card-slot structure and CSS as the regular
   *  browser search results so both grids look identical. */
  function renderAiCardSlot(card) {
    const slot = document.createElement('div');
    slot.className = 'browser-card-slot';  // reuse browser card CSS
    slot.dataset.name = card.name;
    slot.setAttribute('role', 'listitem');

    const typeLine = (card.type_line || '').toLowerCase();
    const oracleText = (card.oracle_text || card.card_faces?.[0]?.oracle_text || '').toLowerCase();
    const isUnlimited = typeLine.includes('basic land') ||
      oracleText.includes('a deck can have any number');
    const maxCopies = isUnlimited ? Infinity : 4;

    const initCount = getDeckCopyCount(card.name);
    const diamonds = makeDiamonds(initCount, Math.min(maxCopies, 4));

    const img = document.createElement('img');
    img.className = 'browser-card-img';
    img.alt = card.name;
    img.setAttribute('loading', 'lazy');
    img.setAttribute('draggable', 'false');
    const url = getImageUrl(card);
    if (url) img.src = url;
    img.addEventListener('error', () => { img.style.opacity = '.35'; });

    const nameLabel = document.createElement('div');
    nameLabel.className = 'browser-card-name';
    nameLabel.textContent = card.name;

    const countBadge = document.createElement('div');
    countBadge.className = 'browser-card-count' + (initCount > 0 ? ' visible' : '');
    countBadge.textContent = `×${initCount}`;

    // ── Add controls overlay ───────────────────────────────────────────────
    const addCtrl = document.createElement('div');
    addCtrl.className = 'add-controls';

    const aiMinusBtn = document.createElement('button');
    aiMinusBtn.type = 'button';
    aiMinusBtn.className = 'add-ctrl-btn';
    aiMinusBtn.setAttribute('aria-label', 'Remove one copy');
    aiMinusBtn.innerHTML =
      '<svg width="16" height="16" viewBox="0 0 24 24" fill="none"' +
      ' stroke="currentColor" stroke-width="2.5" stroke-linecap="round"' +
      ' aria-hidden="true"><line x1="5" y1="12" x2="19" y2="12"/></svg>';

    const aiCtrlCount = document.createElement('span');
    aiCtrlCount.className = 'add-ctrl-count';
    aiCtrlCount.textContent = initCount;

    const aiPlusBtn = document.createElement('button');
    aiPlusBtn.type = 'button';
    aiPlusBtn.className = 'add-ctrl-btn';
    aiPlusBtn.setAttribute('aria-label', 'Add one copy');
    aiPlusBtn.innerHTML =
      '<svg width="16" height="16" viewBox="0 0 24 24" fill="none"' +
      ' stroke="currentColor" stroke-width="2.5" stroke-linecap="round"' +
      ' aria-hidden="true">' +
      '<line x1="12" y1="5" x2="12" y2="19"/>' +
      '<line x1="5" y1="12" x2="19" y2="12"/></svg>';

    addCtrl.append(aiMinusBtn, aiCtrlCount, aiPlusBtn);
    slot.append(diamonds, img, nameLabel, countBadge, addCtrl);

    aiPlusBtn.addEventListener('click', e => {
      e.stopPropagation();
      const atLimit = getDeckCopyCount(card.name) >= maxCopies;
      if (!atLimit) {
        deckAddCard(card.name, card, false);
        const newCount = getDeckCopyCount(card.name);
        const newDiamonds = makeDiamonds(newCount, Math.min(maxCopies, 4));
        slot.replaceChild(newDiamonds, slot.querySelector('.card-diamonds'));
        countBadge.textContent = `×${newCount}`;
        countBadge.classList.toggle('visible', newCount > 0);
        aiCtrlCount.textContent = newCount;
      } else {
        aiPlusBtn.style.color = '#ef4444';
        setTimeout(() => { aiPlusBtn.style.color = ''; }, 350);
      }
    });

    aiMinusBtn.addEventListener('click', e => {
      e.stopPropagation();
      const currentCount = getDeckCopyCount(card.name);
      if (currentCount > 0) {
        deckRemoveCard(card.name, false);
        const newCount = getDeckCopyCount(card.name);
        const newDiamonds = makeDiamonds(newCount, Math.min(maxCopies, 4));
        slot.replaceChild(newDiamonds, slot.querySelector('.card-diamonds'));
        countBadge.textContent = `×${newCount}`;
        countBadge.classList.toggle('visible', newCount > 0);
        aiCtrlCount.textContent = newCount;
      }
    });

    // ── Long-press → preview with per-card reasoning ───────────────────────
    let _bHoldTimer = null;
    let _bHoldFired = false;
    let _bHoldStartX = 0, _bHoldStartY = 0;
    const aiReason = _aiReasoningMap.get(card.name.toLowerCase()) || null;

    slot.addEventListener('pointerdown', e => {
      _bHoldStartX = e.clientX; _bHoldStartY = e.clientY;
      _bHoldFired = false;
      slot.classList.add('hold-active');
      _bHoldTimer = setTimeout(() => {
        _bHoldTimer = null;
        _bHoldFired = true;
        slot.classList.remove('hold-active');
        showPreview(url, card.name, card, aiReason);
      }, 400);
    }, { passive: true });

    slot.addEventListener('pointermove', e => {
      if (!_bHoldTimer) return;
      const dx = Math.abs(e.clientX - _bHoldStartX);
      const dy = Math.abs(e.clientY - _bHoldStartY);
      if (dx > 8 || dy > 8) {
        clearTimeout(_bHoldTimer);
        _bHoldTimer = null;
        slot.classList.remove('hold-active');
      }
    }, { passive: true });

    const _cancelBHold = () => {
      clearTimeout(_bHoldTimer);
      _bHoldTimer = null;
      slot.classList.remove('hold-active');
    };
    slot.addEventListener('pointerup', _cancelBHold, { passive: true });
    slot.addEventListener('pointercancel', _cancelBHold, { passive: true });

    slot.addEventListener('contextmenu', e => {
      e.preventDefault();
      showPreview(url, card.name, card, aiReason);
    });

    // Tap = show add controls (not direct add)
    slot.addEventListener('click', () => {
      if (_bHoldFired) { _bHoldFired = false; return; }
      if (_aiActiveAddSlot && _aiActiveAddSlot !== slot) {
        _aiActiveAddSlot.classList.remove('add-active');
      }
      _aiActiveAddSlot = slot;
      slot.classList.add('add-active');
      aiCtrlCount.textContent = getDeckCopyCount(card.name);
    });

    return slot;
  }

  async function runAiSearch() {
    const query = aiInput.value.trim();
    if (!query) { aiInput.focus(); return; }

    // Hide previous results
    aiReasoning.hidden = true;
    aiResultsGrid.hidden = true;
    aiDisclaimer.hidden = true;
    aiResultsGrid.innerHTML = '';
    _aiReasoningMap.clear();

    aiSubmit.disabled = true;
    aiStatus.hidden = false;
    aiStatus.className = 'ai-search-status';
    aiStatus.textContent = 'Thinking…';

    // Build deck context from the current decklist
    const deckText = document.getElementById('decklistInput')?.value || '';
    const dl = parseDecklist(deckText);
    const deckCards = [...(dl.commander || []), ...(dl.main || []), ...(dl.sideboard || [])]
      .map(e => ({ name: e.name, count: e.qty }))
      .slice(0, 250);

    // Detect format from decklist text (simple heuristic: check for Commander section)
    // Most Spellscape users play Standard/Arena by default
    const hasCommander = (dl.commander || []).length > 0;
    const format = hasCommander ? 'commander' : '';

    try {
      const r = await apiCall('/api/ai/search', {
        method: 'POST',
        body: {
          query,
          deck: deckCards.length > 0 ? deckCards : undefined,
          format: format || undefined,
        },
      });

      if (!r.ok) {
        aiStatus.className = 'ai-search-status error';
        aiStatus.textContent = r.error || 'AI recommendations failed. Please try again.';
        return;
      }

      const data = r.data;

      // Show reasoning panel
      if (data.reasoning && aiReasoning) {
        aiReasoningText.textContent = data.reasoning;
        aiReasoningText.hidden = false;
        aiReasoningToggle.setAttribute('aria-expanded', 'true');
        if (aiReasoningChevron) aiReasoningChevron.style.transform = '';
        aiReasoning.hidden = false;
      }

      // Store per-card reasoning
      if (Array.isArray(data.cards)) {
        for (const c of data.cards) {
          if (c.name && c.reasoning) {
            _aiReasoningMap.set(c.name.toLowerCase(), c.reasoning);
          }
        }
      }

      // Resolve card names via Scryfall /cards/collection (up to 75 per batch)
      const cardNames = (data.cards || []).map(c => c.name).filter(Boolean);
      if (cardNames.length > 0) {
        aiStatus.textContent = `Fetching ${cardNames.length} card images…`;
        try {
          const identifiers = cardNames.map(n => ({ name: n }));
          const scryfallData = await scryfallCollectionFetch(identifiers);
          const resolvedCards = scryfallData.data || [];

          if (resolvedCards.length > 0) {
            aiResultsGrid.innerHTML = '';
            // Maintain order from AI response
            const resolved = new Map(resolvedCards.map(c => [c.name.toLowerCase(), c]));
            for (const name of cardNames) {
              const card = resolved.get(name.toLowerCase());
              if (card) {
                aiResultsGrid.appendChild(renderAiCardSlot(card));
              }
            }
            aiResultsGrid.hidden = false;
            aiDisclaimer.hidden = false;
          }
        } catch (err) {
          // Non-fatal: reasoning still visible even if images fail
          console.warn('[AI] Scryfall collection fetch failed:', err);
          aiStatus.className = 'ai-search-status error';
          aiStatus.textContent = 'Could not load card images. Try again later.';
          return;
        }
      }

      // Update usage bar
      if (data.usage) {
        _updateUsageBar(data.usage);
      }

      // Clear status (reasoning panel is the signal now)
      aiStatus.hidden = true;

    } catch (err) {
      aiStatus.className = 'ai-search-status error';
      aiStatus.textContent = 'Network error. Please try again.';
    } finally {
      aiSubmit.disabled = false;
    }
  }

  aiSubmit.addEventListener('click', runAiSearch);
  aiInput.addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      runAiSearch();
    }
  });

  // ── P9: AI Chat ──────────────────────────────────────────────────────────
  initAiChat();

  // ── P9: AI deck generation ───────────────────────────────────────────────
  initAiDeckGen();

  // ── P9.1: Sideboard guide ────────────────────────────────────────────────
  initSideboardGuide();

  // ── P9.1: Upgrade path ───────────────────────────────────────────────────
  initUpgradePath();
}

// ── Safe markdown renderer (P9 AI Chat) ──────────────────────────────────────
// Supported subset: paragraphs, **bold**, *italic*, `code`, bullet and numbered
// lists, inline https:// links, line breaks. All HTML is escaped before pattern
// application — no raw HTML pass-through, no images.
function _renderMarkdown(raw) {
  if (!raw) return '';

  function esc(s) {
    return s
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  // Apply inline patterns to already-escaped text
  function inline(s) {
    return s
      .replace(/\*\*([^*\n]+?)\*\*/g, '<strong>$1</strong>')
      .replace(/\*([^*\n]+?)\*/g,     '<em>$1</em>')
      .replace(/`([^`\n]+?)`/g,       '<code>$1</code>')
      .replace(/\[([^\]]+)\]\((https:\/\/[^\s)]+)\)/g,
        '<a href="$2" rel="noopener noreferrer" target="_blank">$1</a>');
  }

  const escapedText = esc(raw).replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const blocks = escapedText.split(/\n{2,}/);

  return blocks.map(block => {
    if (!block.trim()) return '';
    const lines = block.split('\n');

    // Bullet list (all lines start with - or *)
    if (lines.every(l => /^[ \t]*[-*] /.test(l))) {
      const items = lines
        .map(l => `<li>${inline(l.replace(/^[ \t]*[-*] /, ''))}</li>`)
        .join('');
      return `<ul>${items}</ul>`;
    }

    // Numbered list
    if (lines.every(l => /^[ \t]*\d+[.)]\s/.test(l))) {
      const items = lines
        .map(l => `<li>${inline(l.replace(/^[ \t]*\d+[.)]\s/, ''))}</li>`)
        .join('');
      return `<ol>${items}</ol>`;
    }

    // Plain paragraph — single newlines become <br>
    return `<p>${lines.map(inline).join('<br>')}</p>`;
  }).join('');
}

// ── P9: AI Chat (gated; called from initP9) ───────────────────────────────────
function initAiChat() {
  const chatBtn      = document.getElementById('browserAiChatBtn');
  const chatPanel    = document.getElementById('aiChatPanel');
  const chatClose    = document.getElementById('aiChatClose');
  const chatNewBtn   = document.getElementById('aiChatNewBtn');
  const chatMessages = document.getElementById('aiChatMessages');
  const chatTyping   = document.getElementById('aiChatTyping');
  const chatUsage    = document.getElementById('aiChatUsageBar');
  const chatInput    = document.getElementById('aiChatInput');
  const chatSend     = document.getElementById('aiChatSend');

  if (!chatBtn || !chatPanel || !chatInput || !chatSend) return;

  // ── State ──────────────────────────────────────────────────────────────
  let _chatMessages  = [];          // {role, content, cards?, deckOps?}[]
  let _chatUndoStack = [];          // per-turn undo callbacks
  let _chatBusy      = false;
  let _chatDeckId    = _newChatDeckId();
  const CHAT_MAX_MSGS = 50;         // keep last 50 messages per deck

  function _newChatDeckId() {
    // Stable per-deck key: use the saved library ID when possible so the
    // chat stays attached to the deck even if the content changes slightly.
    const deckText = document.getElementById('decklistInput')?.value || '';
    if (!deckText.trim()) return 'anon-' + Math.random().toString(36).slice(2, 10);
    // Cloud deck UUID: highest priority so chats follow the user across devices.
    // Only valid when the textarea contains the exact text that was loaded from
    // the cloud deck (prevents stale IDs after the user edits the deck).
    if (_currentCloudDeckId && _currentCloudDeckText === deckText) {
      return _currentCloudDeckId;
    }
    // Try saved library ID next (stable across sessions on this device)
    try {
      const lib = getDeckLibrary();
      const saved = lib.find(d => d.text === deckText);
      if (saved?.id) return saved.id;
    } catch (e) { /* ignore */ }
    // Fall back to a content hash (deck not in library yet)
    let h = 5381;
    for (let i = 0; i < Math.min(deckText.length, 2000); i++) {
      h = ((h << 5) + h + deckText.charCodeAt(i)) >>> 0;
    }
    return 'deck-' + h.toString(16);
  }

  // ── Open / close ───────────────────────────────────────────────────────
  let _chatTrigger = null;

  function openChatPanel() {
    _chatTrigger = document.activeElement;
    // Re-key deck id on open (deck may have changed since last open)
    const freshId = _newChatDeckId();
    if (freshId !== _chatDeckId) {
      _chatDeckId = freshId;
      _chatMessages = [];
    }
    chatPanel.removeAttribute('hidden');
    // On narrow screens: replace the deck view with the full-page chat.
    // Scroll to top so the header is in view before CSS overflow:hidden locks
    // the body — if the page was scrolled before opening, the header would
    // otherwise start off screen.
    if (window.innerWidth < 600) {
      document.body.classList.add('mobile-chat-open');
      window.scrollTo(0, 0);
    }
    // Do NOT auto-focus on narrow viewports (<600px): on iOS Safari, focusing
    // the textarea immediately opens the on-screen keyboard, which scrolls the
    // document and pushes the chat header above the visible viewport before the
    // panel has settled.  On desktop (>=600px) the panel is a fixed overlay —
    // auto-focus is expected and harmless.
    if (window.innerWidth >= 600) {
      chatInput.focus();
    }
    // Show empty state immediately; _loadChatHistory will overwrite if history exists
    if (_chatMessages.length === 0) _renderEmptyState();
    _loadChatHistory();
    _loadChatUsage();
  }

  function closeChatPanel() {
    chatPanel.hidden = true;
    document.body.classList.remove('mobile-chat-open');
    _saveChatHistory();
    if (_chatTrigger && _chatTrigger.isConnected) {
      _chatTrigger.focus();
      _chatTrigger = null;
    }
  }

  chatBtn.addEventListener('click', openChatPanel);
  chatClose.addEventListener('click', closeChatPanel);
  chatPanel.addEventListener('click', e => {
    if (e.target === chatPanel) closeChatPanel();
  });

  // ── New chat ───────────────────────────────────────────────────────────
  chatNewBtn.addEventListener('click', () => {
    if (_chatMessages.length === 0) return; // nothing to clear
    // Remove any existing confirm bar before adding a new one
    chatMessages.querySelector('.chat-confirm-bar')?.remove();
    const bar = document.createElement('div');
    bar.className = 'chat-confirm-bar';
    const txt = document.createElement('span');
    txt.className = 'chat-confirm-text';
    txt.textContent = 'Clear conversation?';
    const yesBtn = document.createElement('button');
    yesBtn.type = 'button'; yesBtn.className = 'chat-confirm-yes';
    yesBtn.textContent = 'Clear';
    const noBtn = document.createElement('button');
    noBtn.type = 'button'; noBtn.className = 'chat-confirm-no';
    noBtn.textContent = 'Keep';
    bar.append(txt, yesBtn, noBtn);
    yesBtn.addEventListener('click', () => {
      bar.remove();
      _deleteChatHistory(_chatDeckId);
      _chatMessages = [];
      _chatUndoStack = [];
      // Keep the same deck ID — new chat clears history for this deck,
      // doesn't create a new deck key.
      _renderEmptyState();
    });
    noBtn.addEventListener('click', () => bar.remove());
    chatMessages.appendChild(bar);
    chatMessages.scrollTop = chatMessages.scrollHeight;
  });

  // ── Auto-grow textarea ─────────────────────────────────────────────────
  chatInput.addEventListener('input', () => {
    chatInput.style.height = 'auto';
    chatInput.style.height = Math.min(chatInput.scrollHeight, 120) + 'px';
  });

  // ── Keyboard: Enter sends, Shift+Enter newline ─────────────────────────
  chatInput.addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      _sendMessage();
    }
  });

  chatSend.addEventListener('click', _sendMessage);

  // ── Usage bar ─────────────────────────────────────────────────────────
  async function _loadChatUsage() {
    const r = await apiCall('/api/ai/usage');
    if (!r.ok) return;
    _updateChatUsageBar(r.data);
  }

  function _updateChatUsageBar(u) {
    if (!u?.monthly_limit_usd) return;
    const remaining = Math.max(0, u.monthly_limit_usd - u.cost_usd_this_month);
    chatUsage.hidden = false;
    chatUsage.textContent =
      `AI budget: $${remaining.toFixed(4)} remaining this month`;
  }

  // ── Message rendering ──────────────────────────────────────────────────
  function _appendUserBubble(text) {
    const el = document.createElement('div');
    el.className = 'chat-msg chat-msg-user';
    el.textContent = text;
    chatMessages.appendChild(el);
    chatMessages.scrollTop = chatMessages.scrollHeight;
    return el;
  }

  function _appendAssistantTurn(text, cards, deckOps, hiddenCards) {
    const wrap = document.createElement('div');
    wrap.className = 'chat-assistant-wrap';

    if (text) {
      const bubble = document.createElement('div');
      bubble.className = 'chat-msg chat-msg-assistant';
      // Render safe markdown subset; _renderMarkdown escapes all HTML
      bubble.innerHTML = _renderMarkdown(text);
      wrap.appendChild(bubble);
    }

    // Inline card widget
    if (cards?.length) {
      const row = _buildCardRow(cards);
      wrap.appendChild(row);
    }

    // Legality notice: cards the server filtered out as not legal in format
    const hiddenArr = Array.isArray(hiddenCards) ? hiddenCards : [];
    if (hiddenArr.length > 0) {
      const notice = document.createElement('div');
      notice.className = 'chat-hidden-notice';
      const fmt = _selectedFormat || 'your format';
      const names = hiddenArr
        .map(c => (typeof c === 'string' ? c : c.name))
        .filter(Boolean)
        .join(', ');
      const plural = hiddenArr.length === 1 ? 'suggestion' : 'suggestions';
      notice.textContent =
        `${hiddenArr.length} ${plural} hidden: not legal in ${fmt}` +
        (names ? ` (${names})` : '');
      wrap.appendChild(notice);
    }

    // Client-side legality guard: additionally filter visible cards by _liveCardMap
    // This is a belt-and-suspenders check for cards already cached in the browser.
    // The server-side filter is the primary gate.
    if (_selectedFormat && cards?.length) {
      const liveIllegal = [];
      for (const slot of Array.from(wrap.querySelectorAll('.chat-card-slot[data-name]'))) {
        const card = _liveCardMap.get((slot.dataset.name || '').toLowerCase());
        if (!card) continue;
        const leg = card.legalities?.[_selectedFormat];
        if (leg && leg !== 'legal' && leg !== 'restricted') {
          slot.style.display = 'none';
          liveIllegal.push(card.name);
        }
      }
      // Note: slots may not be rendered yet (async fetch); the guard runs
      // again only on already-cached cards. Server is the reliable gate.
    }

    // Deck action card
    if (deckOps?.length) {
      const actionCard = _buildActionCard(deckOps);
      wrap.appendChild(actionCard);
    }

    chatMessages.appendChild(wrap);
    chatMessages.scrollTop = chatMessages.scrollHeight;
  }

  function _buildCardRow(cards) {
    const row = document.createElement('div');
    row.className = 'chat-card-row';

    // Resolve card objects from _liveCardMap or fetch async
    const cardNames = cards.map(c => (typeof c === 'string' ? c : c.name));
    const reasoningMap = new Map();
    for (const c of cards) {
      if (c.name && c.reasoning) reasoningMap.set(c.name.toLowerCase(), c.reasoning);
    }

    // Render slots for already-known cards immediately; fetch unknown ones
    const toFetch = [];
    for (const name of cardNames) {
      const card = _liveCardMap.get(name.toLowerCase());
      if (card) {
        row.appendChild(_renderChatCardSlot(card, reasoningMap));
      } else {
        // Placeholder slot while we fetch
        const ph = document.createElement('div');
        ph.className = 'chat-card-slot';
        ph.style.cssText = 'width:100px;height:140px;background:var(--surface);border-radius:6px;';
        row.appendChild(ph);
        toFetch.push({ name, ph, reasoningMap });
      }
    }

    if (toFetch.length) {
      scryfallCollectionFetch(toFetch.map(t => ({ name: t.name }))).then(data => {
        const resolved = new Map((data.data || []).map(c => [c.name.toLowerCase(), c]));
        for (const { name, ph, reasoningMap: rm } of toFetch) {
          const card = resolved.get(name.toLowerCase());
          if (card) {
            _liveCardMap.set(name.toLowerCase(), card);
            const slot = _renderChatCardSlot(card, rm);
            ph.replaceWith(slot);
          }
        }
      }).catch(() => {});
    }

    return row;
  }

  function _renderChatCardSlot(card, reasoningMap) {
    const slot = document.createElement('div');
    slot.className = 'chat-card-slot';
    slot.dataset.name = card.name;

    // Check format legality at render time (for history re-renders after format change).
    const isIllegal = (() => {
      if (!_selectedFormat) return false;
      const leg = card.legalities?.[_selectedFormat];
      return !!(leg && leg !== 'legal' && leg !== 'restricted');
    })();
    if (isIllegal) slot.classList.add('chat-card-illegal');

    const img = document.createElement('img');
    img.alt = card.name;
    img.setAttribute('loading', 'lazy');
    img.setAttribute('draggable', 'false');
    const url = getImageUrl(card);
    if (url) img.src = url;
    img.addEventListener('error', () => { img.style.opacity = '.35'; });

    const nameLabel = document.createElement('div');
    nameLabel.className = 'chat-card-slot-name';
    nameLabel.textContent = card.name;

    const countBadge = document.createElement('div');
    const initCount = getDeckCopyCount(card.name);
    countBadge.className = 'chat-card-slot-count' + (initCount > 0 ? ' visible' : '');
    countBadge.textContent = `×${initCount}`;

    slot.append(img, nameLabel, countBadge);

    // Illegal overlay label
    if (isIllegal) {
      const illegalLabel = document.createElement('div');
      illegalLabel.className = 'chat-card-illegal-label';
      illegalLabel.textContent = `Not legal in ${_selectedFormat}`;
      slot.appendChild(illegalLabel);
    }

    // Long-press → preview
    let _holdTimer = null, _holdFired = false;
    let _hx = 0, _hy = 0;
    const aiReason = reasoningMap?.get(card.name.toLowerCase()) || null;

    slot.addEventListener('pointerdown', e => {
      _hx = e.clientX; _hy = e.clientY;
      _holdFired = false;
      slot.classList.add('hold-active');
      _holdTimer = setTimeout(() => {
        _holdTimer = null;
        _holdFired = true;
        slot.classList.remove('hold-active');
        showPreview(url, card.name, card, aiReason);
      }, 400);
    }, { passive: true });

    slot.addEventListener('pointermove', e => {
      if (!_holdTimer) return;
      if (Math.abs(e.clientX - _hx) > 8 || Math.abs(e.clientY - _hy) > 8) {
        clearTimeout(_holdTimer); _holdTimer = null;
        slot.classList.remove('hold-active');
      }
    }, { passive: true });

    const _cancelHold = () => {
      clearTimeout(_holdTimer); _holdTimer = null;
      slot.classList.remove('hold-active');
    };
    slot.addEventListener('pointerup', _cancelHold, { passive: true });
    slot.addEventListener('pointercancel', _cancelHold, { passive: true });
    slot.addEventListener('contextmenu', e => {
      e.preventDefault();
      showPreview(url, card.name, card, aiReason);
    });

    // Tap = add one copy
    const isUnlimited = (card.type_line || '').toLowerCase().includes('basic land') ||
      (card.oracle_text || card.card_faces?.[0]?.oracle_text || '').toLowerCase()
        .includes('a deck can have any number');
    const maxCopies = isUnlimited ? Infinity : 4;

    slot.addEventListener('click', () => {
      if (_holdFired) { _holdFired = false; return; }
      // Check live class — _refreshChatCardLegality may have updated it
      // after a format change, so the closure-captured isIllegal may be stale.
      if (slot.classList.contains('chat-card-illegal')) {
        slot.style.transition = 'outline .1s';
        slot.style.outline = '2px solid #ef4444';
        setTimeout(() => { slot.style.outline = ''; slot.style.transition = ''; }, 350);
        return;
      }
      const atLimit = getDeckCopyCount(card.name) >= maxCopies;
      if (!atLimit) {
        deckAddCard(card.name, card, false);
        const newCount = getDeckCopyCount(card.name);
        countBadge.textContent = `×${newCount}`;
        countBadge.classList.toggle('visible', newCount > 0);
        slot.style.transition = 'outline .1s';
        slot.style.outline = '2px solid var(--accent, #f97316)';
        setTimeout(() => { slot.style.outline = ''; slot.style.transition = ''; }, 250);
      } else {
        slot.style.transition = 'outline .1s';
        slot.style.outline = '2px solid #ef4444';
        setTimeout(() => { slot.style.outline = ''; slot.style.transition = ''; }, 350);
      }
    });

    return slot;
  }

  function _buildActionCard(deckOps) {
    const card = document.createElement('div');
    card.className = 'chat-action-card';

    const summary = deckOps.map(op => {
      const qty = op.quantity || op.count || 1;
      const name = op.name;
      if (op.op === 'add') return `Added ${qty}x ${name}`;
      if (op.op === 'remove') return `Removed ${qty}x ${name}`;
      if (op.op === 'move_to_sideboard') return `Moved ${qty}x ${name} to sideboard`;
      if (op.op === 'set_count') return `Set ${name} to ${qty}`;
      return `Changed ${name}`;
    }).join('; ');

    const textEl = document.createElement('span');
    textEl.className = 'chat-action-text';
    textEl.textContent = summary;

    const undoBtn = document.createElement('button');
    undoBtn.className = 'chat-undo-btn';
    undoBtn.textContent = 'Undo';

    // Capture inverse ops snapshot for undo
    const inverseOps = _buildInverseOps(deckOps);
    undoBtn.addEventListener('click', () => {
      _applyDeckOps(inverseOps);
      undoBtn.disabled = true;
      undoBtn.textContent = 'Undone';
    });

    card.append(textEl, undoBtn);
    return card;
  }

  // ── Deck op helpers ────────────────────────────────────────────────────
  function _applyDeckOps(deckOps) {
    for (const op of deckOps) {
      const name = op.name;
      const qty  = typeof op.quantity === 'number' ? op.quantity : 1;
      const card = _liveCardMap.get(name.toLowerCase()) || { name };

      if (op.op === 'add') {
        for (let i = 0; i < qty; i++) deckAddCard(name, card, op.to_sideboard || false);
      } else if (op.op === 'remove') {
        for (let i = 0; i < qty; i++) deckRemoveCard(name, op.from_sideboard || false);
      } else if (op.op === 'move_to_sideboard') {
        for (let i = 0; i < qty; i++) {
          deckRemoveCard(name, false);
          deckAddCard(name, card, true);
        }
      } else if (op.op === 'set_count') {
        const current = getDeckCopyCount(name);
        const target  = qty;
        const diff    = target - current;
        if (diff > 0) {
          for (let i = 0; i < diff;  i++) deckAddCard(name, card, op.to_sideboard || false);
        } else if (diff < 0) {
          for (let i = 0; i < -diff; i++) deckRemoveCard(name, op.from_sideboard || false);
        }
      }
    }
  }

  function _buildInverseOps(deckOps) {
    return deckOps.map(op => {
      const qty = typeof op.quantity === 'number' ? op.quantity : 1;
      if (op.op === 'add') {
        return { op: 'remove', name: op.name, quantity: qty, from_sideboard: op.to_sideboard || false };
      } else if (op.op === 'remove') {
        return { op: 'add', name: op.name, quantity: qty, to_sideboard: op.from_sideboard || false };
      } else if (op.op === 'move_to_sideboard') {
        return { op: 'move_to_sideboard', name: op.name, quantity: qty, from: 'sideboard', to_sideboard: false };
      } else {
        // set_count: snapshot current count as the inverse
        return { op: 'set_count', name: op.name, quantity: getDeckCopyCount(op.name) };
      }
    });
  }

  // ── Welcome / empty-state ──────────────────────────────────────────────
  const CHAT_EXAMPLES = [
    'What are my deck\'s weaknesses?',
    'Suggest sideboard cards',
    'Best cards to cut?',
    'Explain my gameplan',
  ];

  function _renderEmptyState() {
    chatMessages.innerHTML = '';
    const wrap = document.createElement('div');
    wrap.className = 'chat-empty-state';

    const welcome = document.createElement('div');
    welcome.className = 'chat-msg chat-msg-assistant chat-welcome-bubble';
    welcome.textContent =
      'Ask me anything about your deck — strategy, card choices, replacements, counters…';
    wrap.appendChild(welcome);

    const badges = document.createElement('div');
    badges.className = 'chat-example-badges';
    for (const label of CHAT_EXAMPLES) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'chat-example-badge';
      btn.textContent = label;
      btn.addEventListener('click', () => {
        chatInput.value = label;
        chatInput.dispatchEvent(new Event('input'));
        _sendMessage();
      });
      badges.appendChild(btn);
    }
    wrap.appendChild(badges);
    chatMessages.appendChild(wrap);
  }

  // ── Send message ────────────────────────────────────────────────────────
  async function _sendMessage() {
    const text = chatInput.value.trim();
    if (!text || _chatBusy) return;

    // Remove empty state if present
    const emptyState = chatMessages.querySelector('.chat-empty-state');
    if (emptyState) emptyState.remove();

    _chatBusy = true;
    chatSend.disabled = true;
    chatInput.disabled = true;
    chatInput.value = '';
    chatInput.style.height = '';

    // Render user bubble
    _appendUserBubble(text);

    // Add to messages array
    _chatMessages.push({ role: 'user', content: text });

    // Trim to last CHAT_MAX_MSGS
    if (_chatMessages.length > CHAT_MAX_MSGS) {
      _chatMessages = _chatMessages.slice(-CHAT_MAX_MSGS);
    }

    // Show thinking bubble inside the message list
    const thinkBubble = document.createElement('div');
    thinkBubble.className = 'chat-msg chat-msg-assistant chat-thinking-bubble';
    thinkBubble.setAttribute('aria-label', 'Thinking');
    thinkBubble.innerHTML =
      '<div class="ai-chat-typing-dots" aria-hidden="true">' +
      '<span></span><span></span><span></span>' +
      '</div>' +
      '<span class="chat-thinking-label">Thinking…</span>';
    chatMessages.appendChild(thinkBubble);
    chatMessages.scrollTop = chatMessages.scrollHeight;

    try {
      // Build deck context
      const deckText = document.getElementById('decklistInput')?.value || '';
      const dl = parseDecklist(deckText);
      const mainCards = (dl.main || []).map(e => ({ name: e.name, count: e.qty }));
      const sbCards   = (dl.sideboard || []).map(e => ({ name: e.name, count: e.qty }));
      const hasCommander = (dl.commander || []).length > 0;
      // Use commander format if the deck has a commander, otherwise use the
      // format the user selected (for legality filtering + AI context).
      const format = hasCommander ? 'commander' : (_selectedFormat || '');

      const r = await apiCall('/api/ai/chat', {
        method: 'POST',
        body: {
          messages:  _chatMessages,
          deck:      { main: mainCards, sideboard: sbCards },
          format:    format || undefined,
          deck_id:   _chatDeckId,
        },
      });

      thinkBubble.remove();

      if (!r.ok) {
        const errLine = document.createElement('p');
        errLine.className = 'chat-error-line';
        errLine.textContent = r.error || 'Something went wrong. Please try again.';
        chatMessages.appendChild(errLine);
        chatMessages.scrollTop = chatMessages.scrollHeight;
        // Pop the user message so retry works cleanly
        _chatMessages.pop();
        return;
      }

      const data = r.data;
      const assistantText = data.text || '';
      const cards       = Array.isArray(data.cards)        ? data.cards        : [];
      const deckOps     = Array.isArray(data.deck_ops)     ? data.deck_ops     : [];
      const hiddenCards = Array.isArray(data.hidden_cards) ? data.hidden_cards : [];

      // Apply deck ops (server already filtered out illegal-card ops)
      if (deckOps.length) _applyDeckOps(deckOps);

      // Render assistant turn
      _appendAssistantTurn(
        assistantText,
        cards,
        deckOps.length ? deckOps : null,
        hiddenCards,
      );

      // Store assistant turn in history (cards as names + reasoning only)
      const _storedCards = cards.map(c => ({
        name: typeof c === 'string' ? c : c.name,
        reasoning: c.reasoning || null,
      })).filter(c => c.name);
      _chatMessages.push({
        role: 'assistant',
        content: assistantText,
        cards: _storedCards.length ? _storedCards : undefined,
        deckOps: deckOps.length ? deckOps : undefined,
      });

      // Update usage bar
      if (data.usage) _updateChatUsageBar(data.usage);

      // Save history
      _saveChatHistory();

    } catch (err) {
      thinkBubble.remove();
      const errLine = document.createElement('p');
      errLine.className = 'chat-error-line';
      errLine.textContent = 'Network error. Please try again.';
      chatMessages.appendChild(errLine);
      chatMessages.scrollTop = chatMessages.scrollHeight;
      _chatMessages.pop();
    } finally {
      _chatBusy = false;
      chatSend.disabled = false;
      chatInput.disabled = false;
      chatInput.focus();
    }
  }

  // ── Chat history ────────────────────────────────────────────────────────
  const LS_KEY = () => `spellscape_chat_${_chatDeckId}`;

  async function _loadChatHistory() {
    // Try D1 first if signed in
    const token = _getAuthToken();
    if (token) {
      try {
        const r = await apiCall(`/api/ai/chat-history/${_chatDeckId}`);
        if (r.ok && Array.isArray(r.data?.messages) && r.data.messages.length > 0) {
          _chatMessages = r.data.messages;
          _renderHistoryMessages(r.data.messages);
          return;
        }
      } catch (e) { /* fall through to localStorage */ }
    }
    // localStorage fallback
    try {
      const raw = localStorage.getItem(LS_KEY());
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed) && parsed.length > 0) {
          _chatMessages = parsed;
          _renderHistoryMessages(parsed);
          return;
        }
      }
    } catch (e) { /* ignore */ }
    // No history found — ensure empty state is shown
    if (_chatMessages.length === 0) _renderEmptyState();
  }

  function _renderHistoryMessages(msgs) {
    chatMessages.innerHTML = '';
    for (const m of msgs) {
      if (m.role === 'user') {
        _appendUserBubble(m.content);
      } else if (m.role === 'assistant') {
        // Re-render full assistant turn including any stored card widgets.
        // Don't pass deckOps (don't re-apply them) and no hiddenCards notice.
        _appendAssistantTurn(
          m.content,
          m.cards || [],
          null,
          [],
        );
      }
    }
  }

  async function _saveChatHistory() {
    if (!_chatMessages.length) return;
    const toSave = _chatMessages.slice(-CHAT_MAX_MSGS);
    const token = _getAuthToken();
    if (token) {
      try {
        await apiCall(`/api/ai/chat-history/${_chatDeckId}`, {
          method: 'PUT',
          body: { messages: toSave },
        });
        return;
      } catch (e) { /* fall through */ }
    }
    try {
      localStorage.setItem(LS_KEY(), JSON.stringify(toSave));
    } catch (e) { /* ignore */ }
  }

  async function _deleteChatHistory(deckId) {
    const token = _getAuthToken();
    if (token) {
      try {
        await apiCall(`/api/ai/chat-history/${deckId}`, { method: 'DELETE' });
      } catch (e) { /* ignore */ }
    }
    try {
      localStorage.removeItem(`spellscape_chat_${deckId}`);
    } catch (e) { /* ignore */ }
  }

  // ── Legality refresh ────────────────────────────────────────────────────
  // Re-evaluate legality of every rendered chat card slot against the
  // CURRENT _selectedFormat. Called when the deck format changes.
  function _refreshChatCardLegality() {
    const slots = document.querySelectorAll('.chat-card-slot[data-name]');
    for (const slot of slots) {
      const name = slot.dataset.name;
      const card = _liveCardMap.get(name.toLowerCase());
      if (!card) continue;

      const isIllegal = (() => {
        if (!_selectedFormat) return false;
        const leg = card.legalities?.[_selectedFormat];
        return !!(leg && leg !== 'legal' && leg !== 'restricted');
      })();

      // Toggle class
      slot.classList.toggle('chat-card-illegal', isIllegal);

      // Update or remove the label overlay
      let label = slot.querySelector('.chat-card-illegal-label');
      if (isIllegal) {
        if (!label) {
          label = document.createElement('div');
          label.className = 'chat-card-illegal-label';
          slot.appendChild(label);
        }
        label.textContent = `Not legal in ${_selectedFormat}`;
      } else {
        label?.remove();
      }
    }
  }

  // ── Module-level hook wiring ─────────────────────────────────────────────
  // These hooks allow code outside initP9's closure to call functions defined
  // inside it (cross-closure communication pattern).

  // _refreshChatLegality: called by format-change handlers in the outer scope.
  _refreshChatLegality = () => { _refreshChatCardLegality(); };

  // _syncChatToKey: called after a deck is cloud-saved to upload the current
  // in-memory chat under the new cloud UUID (and delete any old key).
  _syncChatToKey = async (newCloudId) => {
    if (!_chatMessages.length) return;
    const toSave = _chatMessages.slice(-CHAT_MAX_MSGS);
    const token = _getAuthToken();
    if (!token) return;
    // Write under the new cloud UUID
    try {
      await apiCall(`/api/ai/chat-history/${newCloudId}`, {
        method: 'PUT',
        body: { messages: toSave },
      });
    } catch (e) { return; }
    // If the old key was a local key (not the same UUID), clean it up.
    if (_chatDeckId && _chatDeckId !== newCloudId) {
      _deleteChatHistory(_chatDeckId).catch(() => {});
    }
    // Update the working key so future saves use the cloud UUID.
    _chatDeckId = newCloudId;
  };
}

// ── P9: AI deck generation (gated; called from initP9) ───────────────────────
function initAiDeckGen() {
  // Open gen-deck modal from: "Start from a description" in new-deck modal
  const newDeckAiGenBtn = document.getElementById('newDeckAiGenBtn');
  const genDeckModal    = document.getElementById('genDeckModal');
  const genDeckClose    = document.getElementById('genDeckClose');
  const genDeckCancel   = document.getElementById('genDeckCancel');
  const genDeckSubmit   = document.getElementById('genDeckSubmit');
  const genDeckDesc     = document.getElementById('genDeckDesc');
  const genDeckFmt      = document.getElementById('genDeckFmt');
  const genDeckStatus   = document.getElementById('genDeckStatus');
  const genDeckBudget   = document.getElementById('genDeckBudget');

  if (!genDeckModal || !genDeckDesc || !genDeckSubmit) return;

  // Open — from new-deck modal "Start from a description" button
  if (newDeckAiGenBtn) {
    newDeckAiGenBtn.addEventListener('click', () => {
      // Close new-deck modal first
      _modalStore.closeModal();
      // Sync format from new-deck select if set
      const ndFmt = document.getElementById('newDeckFmtSelect');
      if (ndFmt && ndFmt.value && genDeckFmt) genDeckFmt.value = ndFmt.value;
      openGenDeckModal();
    });
  }

  function openGenDeckModal() {
    _modalStore.openModal('genDeckModal', () => {
      genDeckDesc.focus();
      genDeckStatus.hidden = true;
      genDeckStatus.textContent = '';
      genDeckStatus.className = 'gen-deck-status';
      genDeckSubmit.disabled = false;
      _loadGenDeckBudget();
    });
  }

  function closeGenDeckModal() {
    _modalStore.closeModal();
  }

  if (genDeckClose)  genDeckClose.addEventListener('click',  closeGenDeckModal);
  if (genDeckCancel) genDeckCancel.addEventListener('click', closeGenDeckModal);
  genDeckModal.addEventListener('click', e => { if (e.target === genDeckModal) closeGenDeckModal(); });

  async function _loadGenDeckBudget() {
    if (!genDeckBudget) return;
    const r = await apiCall('/api/ai/usage');
    if (!r.ok || !r.data) { genDeckBudget.hidden = true; return; }
    const u = r.data;
    if (!u.ai_enabled) { genDeckBudget.hidden = true; return; }
    const remaining = Math.max(0, u.monthly_limit_usd - u.cost_usd_this_month);
    genDeckBudget.textContent =
      `AI budget: $${remaining.toFixed(2)} remaining this month · 3 decks/day limit`;
    genDeckBudget.hidden = false;
  }

  // Strategy banner (shown after generation on the loaded deck)
  let _strategyBanner = null;

  function _showStrategyBanner(deckName, strategy) {
    if (_strategyBanner && _strategyBanner.parentNode) _strategyBanner.remove();
    _strategyBanner = document.createElement('div');
    _strategyBanner.className = 'gen-deck-strategy-banner';
    _strategyBanner.textContent = strategy;
    const dismiss = document.createElement('button');
    dismiss.className = 'gen-deck-strategy-dismiss';
    dismiss.type = 'button';
    dismiss.setAttribute('aria-label', 'Dismiss strategy');
    dismiss.textContent = 'x';
    dismiss.addEventListener('click', () => _strategyBanner.remove());
    _strategyBanner.appendChild(dismiss);
    const deckLayout = document.getElementById('deckLayout');
    if (deckLayout) deckLayout.parentNode.insertBefore(_strategyBanner, deckLayout);
  }

  async function runGenDeck() {
    const description = genDeckDesc.value.trim();
    if (!description) {
      genDeckStatus.textContent = 'Please describe the deck you want to generate.';
      genDeckStatus.className = 'gen-deck-status error';
      genDeckStatus.hidden = false;
      return;
    }
    const format = genDeckFmt ? genDeckFmt.value : '';

    genDeckSubmit.disabled = true;
    genDeckStatus.textContent = 'Generating your deck... (this takes ~15 seconds)';
    genDeckStatus.className = 'gen-deck-status';
    genDeckStatus.hidden = false;

    let r;
    try {
      r = await apiCall('/api/ai/generate-deck', {
        method: 'POST',
        body: { description, format },
      });
    } catch (err) {
      genDeckStatus.textContent = 'Network error. Try again.';
      genDeckStatus.className = 'gen-deck-status error';
      genDeckSubmit.disabled = false;
      return;
    }

    if (!r.ok) {
      const msg = r.data?.error || `Error ${r.status}`;
      genDeckStatus.textContent = msg;
      genDeckStatus.className = 'gen-deck-status error';
      genDeckSubmit.disabled = false;
      return;
    }

    const result = r.data;
    if (!result.mainboard || result.mainboard.length === 0) {
      genDeckStatus.textContent = 'AI could not generate a deck. Try rephrasing.';
      genDeckStatus.className = 'gen-deck-status error';
      genDeckSubmit.disabled = false;
      return;
    }

    // Build Arena decklist text from result
    let deckText = 'Deck\n';
    for (const card of result.mainboard) {
      deckText += `${card.count} ${card.name}\n`;
    }
    if (result.sideboard && result.sideboard.length > 0) {
      deckText += '\nSideboard\n';
      for (const card of result.sideboard) {
        deckText += `${card.count} ${card.name}\n`;
      }
    }

    // Set the deck name
    _currentDeckName = result.name || description.slice(0, 60);

    // Update usage display
    if (result.usage && genDeckBudget) {
      const remaining = Math.max(0, result.usage.monthly_limit_usd - result.usage.cost_usd_this_month);
      genDeckBudget.textContent =
        `Budget: $${remaining.toFixed(2)} remaining · cost: $${result.usage.cost_usd_this_request.toFixed(4)}`;
    }

    // Load the generated deck
    const deckInput = document.getElementById('decklistInput');
    if (deckInput) deckInput.value = deckText;

    closeGenDeckModal();

    if (result.changes && result.changes.length > 0) {
      showToast(`Generated "${_currentDeckName}". Note: ${result.changes.join('; ')}`);
    } else {
      showToast(`Generated "${_currentDeckName}"`);
    }

    await loadDeck(deckText);

    if (result.strategy) {
      _showStrategyBanner(result.name, result.strategy);
    }
  }

  genDeckSubmit.addEventListener('click', runGenDeck);
  genDeckDesc.addEventListener('keydown', e => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); runGenDeck(); }
  });
}

// ── P3: Get Image — canvas deck image generation ─────────────────────────────

/**
 * Load an Image element with crossOrigin="anonymous", resolves to the element
 * or null on error. Results are cached by URL.
 */
const _imgLoadCache = new Map();
function _loadCrossOriginImage(url) {
  if (!url) return Promise.resolve(null);
  if (_imgLoadCache.has(url)) return _imgLoadCache.get(url);
  const p = new Promise(resolve => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload  = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = url;
  });
  _imgLoadCache.set(url, p);
  return p;
}

/**
 * Draw a rounded-rect path (no fill/stroke).
 */
function _roundRectPath(ctx, x, y, w, h, r) {
  r = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.arcTo(x + w, y,     x + w, y + r,     r);
  ctx.lineTo(x + w, y + h - r);
  ctx.arcTo(x + w, y + h, x + w - r, y + h, r);
  ctx.lineTo(x + r, y + h);
  ctx.arcTo(x, y + h, x, y + h - r, r);
  ctx.lineTo(x, y + r);
  ctx.arcTo(x, y, x + r, y, r);
  ctx.closePath();
}

/**
 * Draw outlined text (dark stroke then white fill) for readability on any art.
 */
function _outlinedText(ctx, text, x, y) {
  ctx.strokeStyle = 'rgba(0,0,0,.85)';
  ctx.lineWidth   = 3;
  ctx.lineJoin    = 'round';
  ctx.strokeText(text, x, y);
  ctx.fillText(text, x, y);
}

/**
 * Draw one stacked column of cards onto ctx.
 * items = [{entry, card}]. x, y are top-left of column.
 * Returns the y position after the column (y + colHeight).
 */
async function _drawCardColumn(ctx, items, x, colTop, CARD_W, CARD_H, REV) {
  const colHeight = items.length <= 1 ? CARD_H : REV * (items.length - 1) + CARD_H;
  let y = colTop;
  for (let i = 0; i < items.length; i++) {
    const { entry, card } = items[i];
    const isLast   = i === items.length - 1;
    const visibleH = isLast ? CARD_H : REV;
    const url      = getImageUrl(card);
    const imgEl    = await _loadCrossOriginImage(url);

    ctx.save();
    const isFirst = i === 0;
    const topR    = isFirst ? 6 : 0;
    const botR    = isLast ? 6 : 0;
    ctx.beginPath();
    ctx.moveTo(x + topR, y);
    ctx.lineTo(x + CARD_W - topR, y);
    ctx.arcTo(x + CARD_W, y, x + CARD_W, y + topR, topR);
    ctx.lineTo(x + CARD_W, y + visibleH - botR);
    ctx.arcTo(x + CARD_W, y + visibleH, x + CARD_W - botR, y + visibleH, botR);
    ctx.lineTo(x + botR, y + visibleH);
    ctx.arcTo(x, y + visibleH, x, y + visibleH - botR, botR);
    ctx.lineTo(x, y + topR);
    ctx.arcTo(x, y, x + topR, y, topR);
    ctx.closePath();
    ctx.clip();

    if (imgEl) {
      ctx.drawImage(imgEl, x, y, CARD_W, CARD_H);
    } else {
      ctx.fillStyle = '#252236';
      ctx.fillRect(x, y, CARD_W, visibleH);
      ctx.textAlign    = 'center';
      ctx.textBaseline = 'middle';
      ctx.font         = `10px -apple-system, sans-serif`;
      ctx.fillStyle    = '#9896b2';
      const label = entry.name.length > 16 ? entry.name.slice(0, 15) + '…' : entry.name;
      ctx.fillText(label, x + CARD_W / 2, y + Math.min(visibleH / 2, REV / 2));
    }
    ctx.restore();

    // Quantity badge
    {
      const badgeText = `x${entry.qty}`;
      const badgeX    = x + CARD_W - 5;
      const badgeY    = y + Math.min(26, visibleH - 18);
      ctx.textAlign    = 'right';
      ctx.textBaseline = 'top';
      ctx.font         = `800 15px -apple-system, sans-serif`;
      ctx.fillStyle    = '#fff';
      _outlinedText(ctx, badgeText, badgeX, badgeY);
      ctx.textBaseline = 'alphabetic';
    }

    y += visibleH;
  }
  return colHeight;
}

/**
 * Generate a shareable PNG blob of the deck.
 * @param {Array}  mainEntries       - [{qty, name, ...}]
 * @param {Array}  sbEntries         - [{qty, name, ...}]
 * @param {Map}    cardMap           - name-lowercase → Scryfall card object
 * @param {Object} meta             - { deckName, username, cardCount }
 * @param {Object} [options]        - { includeSideboard: true }
 * @returns {Promise<Blob>}
 */
async function generateDeckImage(mainEntries, sbEntries, cardMap, meta, options) {
  const { deckName = '', username = '', cardCount = 0 } = meta || {};
  const { includeSideboard = true } = options || {};

  const activeSb = (includeSideboard && sbEntries.length > 0) ? sbEntries : [];

  // ── 1. Group main deck into mana-value columns ──────────────────
  const groups = {};
  for (const k of COLUMN_KEYS) groups[k] = [];
  for (const entry of mainEntries) {
    const card = cardMap.get(entry.name.toLowerCase());
    groups[getColumnKey(card)].push({ entry, card });
  }
  const colEntries = COLUMN_KEYS
    .map(k => [k, groups[k]])
    .filter(([, v]) => v.length > 0);
  const numCols = colEntries.length || 1;

  // ── 2. Group sideboard into stacked columns (up to 8 cards each) ─
  const SB_MAX_PER_COL = 8;
  const sbColData = [];   // each element: [{entry,card}]
  if (activeSb.length > 0) {
    let col = [];
    for (const entry of activeSb) {
      const card = cardMap.get(entry.name.toLowerCase());
      col.push({ entry, card });
      if (col.length >= SB_MAX_PER_COL) { sbColData.push(col); col = []; }
    }
    if (col.length > 0) sbColData.push(col);
  }
  const numSbCols = sbColData.length;

  // ── 3. Pre-fetch all card images (crossOrigin=anonymous) ────────
  const allImgUrls = new Set();
  for (const entry of [...mainEntries, ...activeSb]) {
    const url = getImageUrl(cardMap.get(entry.name.toLowerCase()));
    if (url) allImgUrls.add(url);
  }
  await Promise.all([...allImgUrls].map(_loadCrossOriginImage));

  // ── 4. Layout constants ─────────────────────────────────────────
  const DPR     = 2;             // 2× for crisp sharing
  const CARD_W  = 148;           // canvas card width
  const CARD_H  = Math.round(CARD_W * 680 / 488); // ≈ 206
  const REV     = Math.round(CARD_W * 48 / 130);  // ≈ 55 (title + badge strip)
  const COL_GAP = 10;
  const PAD     = 20;
  const HDR_H   = 64;
  const FTR_H   = 26;
  const SB_DIV  = 24;  // divider gap between main and sideboard sections

  const colHeight = items =>
    items.length <= 1 ? CARD_H : REV * (items.length - 1) + CARD_H;
  const maxMainH = Math.max(0, ...colEntries.map(([, v]) => colHeight(v)));
  const maxSbH   = numSbCols > 0
    ? Math.max(...sbColData.map(col => colHeight(col)))
    : 0;

  // Canvas sizing: main cols | divider | sb cols
  const mainColsW = numCols * (CARD_W + COL_GAP) - COL_GAP;
  const sbColsW   = numSbCols > 0 ? SB_DIV + numSbCols * (CARD_W + COL_GAP) - COL_GAP : 0;
  const rawW      = PAD + mainColsW + sbColsW + PAD;
  const rawH      = HDR_H + PAD + Math.max(maxMainH, maxSbH) + FTR_H;

  // Apply 8192px per-side iOS canvas limit
  const maxLogical = Math.floor(8192 / DPR);
  const scale      = Math.min(1, maxLogical / Math.max(rawW, rawH));
  const canvasW    = Math.round(rawW  * scale);
  const canvasH    = Math.round(rawH  * scale);

  // ── 5. Create off-screen canvas ─────────────────────────────────
  const canvas = document.createElement('canvas');
  canvas.width  = canvasW * DPR;
  canvas.height = canvasH * DPR;
  const ctx = canvas.getContext('2d');
  ctx.scale(DPR * scale, DPR * scale);

  // Transparent background
  ctx.clearRect(0, 0, rawW, rawH);

  // ── 6. Header background ────────────────────────────────────────
  ctx.fillStyle = 'rgba(27,24,40,.9)';
  _roundRectPath(ctx, 0, 0, rawW, HDR_H, 10);
  ctx.fill();

  // Deck title (left side)
  const titleSize = Math.min(22, Math.round(HDR_H * 0.38));
  ctx.textBaseline = 'middle';
  ctx.textAlign    = 'left';
  ctx.font         = `800 ${titleSize}px -apple-system, BlinkMacSystemFont, sans-serif`;
  ctx.fillStyle    = '#ede9f9';
  ctx.fillText(deckName || 'Untitled Deck', PAD, HDR_H * 0.38);

  ctx.font      = `${Math.round(HDR_H * 0.26)}px -apple-system, sans-serif`;
  ctx.fillStyle = '#9896b2';
  ctx.fillText(`${cardCount} Cards`, PAD, HDR_H * 0.72);

  // Spellscape wordmark (right side, accent colour)
  ctx.textAlign = 'right';
  ctx.font      = `800 ${Math.round(HDR_H * 0.38)}px -apple-system, sans-serif`;
  ctx.fillStyle = '#c084fc';
  ctx.fillText('Spellscape', rawW - PAD, HDR_H * 0.38);

  if (username) {
    ctx.font      = `${Math.round(HDR_H * 0.26)}px -apple-system, sans-serif`;
    ctx.fillStyle = '#9896b2';
    ctx.fillText(`@${username}`, rawW - PAD, HDR_H * 0.72);
  }

  // ── 7. Draw mana-value columns ──────────────────────────────────
  const colTop = HDR_H + PAD;
  let x = PAD;

  for (const [key, items] of colEntries) {
    // Column header label
    ctx.textAlign    = 'center';
    ctx.font         = `600 10px -apple-system, sans-serif`;
    ctx.fillStyle    = '#6b6a8a';
    ctx.fillText(COLUMN_LABELS[key].toUpperCase(), x + CARD_W / 2, colTop - 7);

    await _drawCardColumn(ctx, items, x, colTop, CARD_W, CARD_H, REV);
    x += CARD_W + COL_GAP;
  }

  // ── 8. Sideboard columns (to the right, separated by a divider) ──
  if (numSbCols > 0) {
    const sbContentX = PAD + mainColsW + SB_DIV;

    // Vertical divider line
    const divX = PAD + mainColsW + SB_DIV / 2;
    ctx.strokeStyle = '#3b3858';
    ctx.lineWidth   = 1;
    ctx.beginPath();
    ctx.moveTo(divX, colTop - 12);
    ctx.lineTo(divX, colTop + Math.max(maxMainH, maxSbH));
    ctx.stroke();

    // "Sideboard · N" header
    const sbQty = activeSb.reduce((s, e) => s + e.qty, 0);
    ctx.textAlign    = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.font         = `600 10px -apple-system, sans-serif`;
    ctx.fillStyle    = '#6b6a8a';
    ctx.fillText(`SIDEBOARD · ${sbQty}`, sbContentX, colTop - 7);

    let sbX = sbContentX;
    for (const col of sbColData) {
      await _drawCardColumn(ctx, col, sbX, colTop, CARD_W, CARD_H, REV);
      sbX += CARD_W + COL_GAP;
    }
  }

  // ── 9. Footer ───────────────────────────────────────────────────
  const footerY = rawH - FTR_H / 2;
  ctx.font         = `10px -apple-system, sans-serif`;
  ctx.textAlign    = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle    = 'rgba(255,255,255,.35)';
  ctx.fillText(
    'spellscape · prmichaelsen.github.io/spellscape · card data: scryfall.com',
    rawW / 2, footerY
  );

  return new Promise(resolve => canvas.toBlob(blob => resolve(blob), 'image/png'));
}

/**
 * Generate a Grid-layout PNG blob: every unique card fully visible in a grid.
 * @param {Array}  mainEntries       - [{qty, name, ...}]
 * @param {Array}  sbEntries         - [{qty, name, ...}]
 * @param {Map}    cardMap           - name-lowercase → Scryfall card object
 * @param {Object} meta             - { deckName, cardCount }
 * @param {Object} [options]        - { includeSideboard, numCols, showHeader }
 * @returns {Promise<Blob>}
 */
async function generateGridImage(mainEntries, sbEntries, cardMap, meta, options) {
  const { deckName = '', cardCount = 0 } = meta || {};
  const { includeSideboard = true, numCols: numColsOpt, showHeader = true } = options || {};

  const activeSb = (includeSideboard && sbEntries.length > 0) ? sbEntries : [];

  // ── 1. Build ordered unique-card lists ──────────────────────────
  // Order main by mana value column then name (same as deck view)
  const mainUnique = [];
  const seenMain   = new Set();
  for (const k of COLUMN_KEYS) {
    const inCol = mainEntries.filter(e => {
      const c = cardMap.get(e.name.toLowerCase());
      return getColumnKey(c) === k;
    }).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of inCol) {
      if (!seenMain.has(entry.name.toLowerCase())) {
        seenMain.add(entry.name.toLowerCase());
        mainUnique.push({ entry, card: cardMap.get(entry.name.toLowerCase()) });
      }
    }
  }

  const sbUnique = [];
  const seenSb   = new Set();
  for (const entry of activeSb) {
    const key = entry.name.toLowerCase();
    if (!seenSb.has(key)) {
      seenSb.add(key);
      sbUnique.push({ entry, card: cardMap.get(key) });
    }
  }

  // ── 2. Pre-fetch images ──────────────────────────────────────────
  const allUrls = new Set();
  for (const { card } of [...mainUnique, ...sbUnique]) {
    const url = getImageUrl(card);
    if (url) allUrls.add(url);
  }
  await Promise.all([...allUrls].map(_loadCrossOriginImage));

  // ── 3. Layout constants ──────────────────────────────────────────
  const DPR      = 2;
  const CARD_W   = 148;
  const CARD_H   = Math.round(CARD_W * 680 / 488); // ≈ 206
  const GAP      = Math.round(CARD_W * 0.02);       // 2% of card width ≈ 3px
  const PAD      = 20;
  const HDR_H    = showHeader ? 56 : 0;
  const FTR_H    = 22;
  const SEC_GAP  = 24; // gap between main grid and sideboard section

  // Auto column count: target ~4:3 landscape
  const autoNCols = Math.max(4, Math.min(12, Math.round(Math.sqrt(mainUnique.length) * 1.5)));
  const numCols   = typeof numColsOpt === 'number'
    ? Math.max(1, Math.min(12, numColsOpt))
    : autoNCols;

  const tileW     = CARD_W;
  const tileH     = CARD_H;
  const rowW      = numCols * (tileW + GAP) - GAP;
  const mainRows  = Math.ceil(mainUnique.length / numCols);
  const mainH     = mainRows * (tileH + GAP) - (mainRows > 0 ? GAP : 0);

  // Sideboard section dimensions
  const sbRows    = sbUnique.length > 0 ? Math.ceil(sbUnique.length / numCols) : 0;
  const sbSecH    = sbUnique.length > 0
    ? SEC_GAP + 20 /* label */ + sbRows * (tileH + GAP) - GAP
    : 0;

  const rawW  = PAD + rowW + PAD;
  const rawH  = (HDR_H > 0 ? HDR_H + GAP : 0)
              + PAD + mainH + sbSecH + PAD + FTR_H;

  // Apply 8192px per-side iOS canvas limit
  const maxLogical = Math.floor(8192 / DPR);
  const scale      = Math.min(1, maxLogical / Math.max(rawW, rawH));
  const canvasW    = Math.round(rawW  * scale);
  const canvasH    = Math.round(rawH  * scale);

  // ── 4. Create canvas ─────────────────────────────────────────────
  const canvas  = document.createElement('canvas');
  canvas.width  = canvasW * DPR;
  canvas.height = canvasH * DPR;
  const ctx     = canvas.getContext('2d');
  ctx.scale(DPR * scale, DPR * scale);
  ctx.clearRect(0, 0, rawW, rawH);

  // ── 5. Header ────────────────────────────────────────────────────
  if (showHeader && HDR_H > 0) {
    ctx.fillStyle = 'rgba(27,24,40,.9)';
    _roundRectPath(ctx, 0, 0, rawW, HDR_H, 10);
    ctx.fill();

    const tSize     = Math.min(20, Math.round(HDR_H * 0.38));
    const brandSize = Math.round(HDR_H * 0.38);
    const brandLabel = 'Spellscape';
    ctx.textBaseline = 'middle';

    // Measure brand first so we know how much room the deck name can use.
    // This matters at narrow widths (e.g. 1 column = 188px canvas).
    ctx.font = `800 ${brandSize}px -apple-system, BlinkMacSystemFont, sans-serif`;
    const brandW   = ctx.measureText(brandLabel).width;
    const maxNameW = rawW - PAD * 3 - brandW; // PAD-left gap brand PAD-right

    ctx.textAlign = 'left';
    ctx.font      = `800 ${tSize}px -apple-system, BlinkMacSystemFont, sans-serif`;
    ctx.fillStyle = '#ede9f9';
    let displayName = deckName || 'Untitled Deck';
    if (ctx.measureText(displayName).width > maxNameW) {
      while (displayName.length > 1 && ctx.measureText(displayName + '…').width > maxNameW) {
        displayName = displayName.slice(0, -1);
      }
      displayName += '…';
    }
    ctx.fillText(displayName, PAD, HDR_H * 0.38);

    ctx.font      = `${Math.round(HDR_H * 0.28)}px -apple-system, sans-serif`;
    ctx.fillStyle = '#9896b2';
    ctx.fillText(`${cardCount} Cards`, PAD, HDR_H * 0.72);

    ctx.textAlign = 'right';
    ctx.font      = `800 ${brandSize}px -apple-system, BlinkMacSystemFont, sans-serif`;
    ctx.fillStyle = '#c084fc';
    ctx.fillText(brandLabel, rawW - PAD, HDR_H * 0.38);
  }

  // ── 6. Draw tile helper ──────────────────────────────────────────
  async function drawTile(item, col, row, topY) {
    const tx = PAD + col * (tileW + GAP);
    const ty = topY + row * (tileH + GAP);
    const { entry, card } = item;
    const url   = getImageUrl(card);
    const imgEl = await _loadCrossOriginImage(url);

    ctx.save();
    _roundRectPath(ctx, tx, ty, tileW, tileH, 6);
    ctx.clip();
    if (imgEl) {
      ctx.drawImage(imgEl, tx, ty, tileW, tileH);
    } else {
      ctx.fillStyle = '#252236';
      ctx.fillRect(tx, ty, tileW, tileH);
      ctx.textAlign    = 'center';
      ctx.textBaseline = 'middle';
      ctx.font         = `10px -apple-system, sans-serif`;
      ctx.fillStyle    = '#9896b2';
      const label = entry.name.length > 16 ? entry.name.slice(0, 15) + '…' : entry.name;
      ctx.fillText(label, tx + tileW / 2, ty + tileH / 2);
    }
    ctx.restore();

    // Quantity badge
    const badgeText = `x${entry.qty}`;
    const badgeX    = tx + tileW - 5;
    const badgeY    = ty + 26;
    ctx.textAlign    = 'right';
    ctx.textBaseline = 'top';
    ctx.font         = `800 15px -apple-system, sans-serif`;
    ctx.fillStyle    = '#fff';
    _outlinedText(ctx, badgeText, badgeX, badgeY);
    ctx.textBaseline = 'alphabetic';
  }

  // ── 7. Draw main grid ────────────────────────────────────────────
  const mainTop = (HDR_H > 0 ? HDR_H + GAP : 0) + PAD;
  for (let i = 0; i < mainUnique.length; i++) {
    const col = i % numCols;
    const row = Math.floor(i / numCols);
    await drawTile(mainUnique[i], col, row, mainTop);
  }

  // ── 8. Draw sideboard section ────────────────────────────────────
  if (sbUnique.length > 0) {
    const sbTop = mainTop + mainH + SEC_GAP;
    // Label
    ctx.textAlign    = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.font         = `600 12px -apple-system, sans-serif`;
    ctx.fillStyle    = '#6b6a8a';
    const sbQty = activeSb.reduce((s, e) => s + e.qty, 0);
    ctx.fillText(`SIDEBOARD · ${sbQty}`, PAD, sbTop + 12);

    const sbGridTop = sbTop + 20;
    for (let i = 0; i < sbUnique.length; i++) {
      const col = i % numCols;
      const row = Math.floor(i / numCols);
      await drawTile(sbUnique[i], col, row, sbGridTop);
    }
  }

  // ── 9. Footer ────────────────────────────────────────────────────
  const footerY = rawH - FTR_H / 2;
  ctx.font         = `10px -apple-system, sans-serif`;
  ctx.textAlign    = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle    = 'rgba(255,255,255,.35)';
  ctx.fillText(
    'spellscape · prmichaelsen.github.io/spellscape · card data: scryfall.com',
    rawW / 2, footerY
  );

  return new Promise(resolve => canvas.toBlob(blob => resolve(blob), 'image/png'));
}

/**
 * Wire the Get Image button, the preview modal, and copy/save actions.
 * Called by initP3().
 */
function initGetImageModal() {
  const getImageBtn    = document.getElementById('getImageBtn');
  const modal          = document.getElementById('imgPreviewModal');
  const closeBtn       = document.getElementById('imgPreviewClose');
  const loadingEl      = document.getElementById('imgPreviewLoading');
  const previewImg     = document.getElementById('imgPreviewImg');
  const errorEl        = document.getElementById('imgPreviewError');
  const actionsEl      = document.getElementById('imgPreviewActions');
  const copyBtn        = document.getElementById('imgCopyBtn');
  const saveBtn        = document.getElementById('imgSaveBtn');

  if (!getImageBtn || !modal) return;

  let _lastBlob = null;

  function resetModal() {
    // Revoke any existing blob URL to avoid memory leaks
    if (previewImg.src.startsWith('blob:')) URL.revokeObjectURL(previewImg.src);
    loadingEl.hidden  = false;
    previewImg.hidden = true;
    previewImg.src    = '';
    errorEl.hidden    = true;
    actionsEl.hidden  = true;
    _lastBlob         = null;
  }

  function showError(msg) {
    loadingEl.hidden = true;
    errorEl.textContent = msg;
    errorEl.hidden      = false;
  }

  // ── Layout switcher: Stacked | Grid ────────────────────────────
  const stackedBtn    = document.getElementById('imgLayoutStacked');
  const gridBtn       = document.getElementById('imgLayoutGrid');
  const colCountLabel = document.getElementById('imgColCountLabel');
  const colCountInput = document.getElementById('imgGridCols');

  // Remember last layout
  let _layout = 'stacked';
  try {
    const saved = localStorage.getItem('spellscape-img-layout');
    if (saved === 'grid') _layout = 'grid';
  } catch (_) {}

  // Track what layout _lastBlob was actually rendered with (may differ from
  // _layout if the user switched before the render finished).
  let _renderedLayout = 'stacked';
  // Incrementing render token — stale async renders are discarded.
  let _renderToken = 0;
  // Debounce timer for column-count input.
  let _colDebounce = null;

  function _syncLayoutUI() {
    const isGrid = _layout === 'grid';
    if (stackedBtn) { stackedBtn.classList.toggle('active', !isGrid); stackedBtn.setAttribute('aria-pressed', String(!isGrid)); }
    if (gridBtn)    { gridBtn.classList.toggle('active', isGrid); gridBtn.setAttribute('aria-pressed', String(isGrid)); }
    if (colCountLabel) colCountLabel.hidden = !isGrid;
  }
  _syncLayoutUI();

  // "Include sideboard" toggle — persist to localStorage
  const sbToggle = document.getElementById('imgIncludeSideboard');
  if (sbToggle) {
    try {
      const saved = localStorage.getItem('spellscape-img-include-sb');
      if (saved === 'false') sbToggle.checked = false;
    } catch (_) {}
  }

  // ── Core render function ──────────────────────────────────────────
  // Renders from current state (_layout, sbToggle, colCountInput).
  // Guards against races: each call stamps a token and discards results
  // from any render that is no longer the most-recent one.
  async function regenerate() {
    if (!_lastMainEntries || !_lastCardMap) return;

    const token          = ++_renderToken;
    const capturedLayout = _layout;

    // Show spinner; disable Copy/Save so the user cannot act on a stale blob
    loadingEl.hidden  = false;
    previewImg.hidden = true;
    errorEl.hidden    = true;
    actionsEl.hidden  = true;
    if (copyBtn) copyBtn.disabled = true;
    if (saveBtn) saveBtn.disabled = true;

    const totalQty        = _lastMainEntries.reduce((s, e) => s + e.qty, 0);
    const deckName        = _lastDeckName;
    const username        = _p8User?.username || '';
    const includeSideboard = sbToggle ? sbToggle.checked : true;
    const numCols         = colCountInput
      ? parseInt(colCountInput.value, 10) || 8
      : 8;

    let blob;
    try {
      if (capturedLayout === 'grid') {
        blob = await generateGridImage(
          _lastMainEntries,
          _lastSbEntries || [],
          _lastCardMap,
          { deckName, cardCount: totalQty },
          { includeSideboard, numCols, showHeader: true }
        );
      } else {
        blob = await generateDeckImage(
          _lastMainEntries,
          _lastSbEntries || [],
          _lastCardMap,
          { deckName, username, cardCount: totalQty },
          { includeSideboard }
        );
      }
    } catch (err) {
      if (token !== _renderToken) return; // stale — a newer render supersedes this one
      showError('Image generation failed: ' + (err.message || 'Unknown error'));
      return;
    }

    if (token !== _renderToken) return; // stale

    if (!blob) { showError('Could not render image.'); return; }

    _lastBlob       = blob;
    _renderedLayout = capturedLayout; // record what the blob actually contains

    if (previewImg.src.startsWith('blob:')) URL.revokeObjectURL(previewImg.src);
    const objectUrl   = URL.createObjectURL(blob);
    previewImg.onload = () => { loadingEl.hidden = true; };
    previewImg.src    = objectUrl;
    previewImg.hidden = false;
    actionsEl.hidden  = false;
    if (copyBtn) copyBtn.disabled = false;
    if (saveBtn) saveBtn.disabled = false;
  }

  if (stackedBtn) stackedBtn.addEventListener('click', () => {
    _layout = 'stacked';
    _syncLayoutUI();
    try { localStorage.setItem('spellscape-img-layout', 'stacked'); } catch (_) {}
    regenerate();
  });
  if (gridBtn) gridBtn.addEventListener('click', () => {
    _layout = 'grid';
    _syncLayoutUI();
    try { localStorage.setItem('spellscape-img-layout', 'grid'); } catch (_) {}
    regenerate();
  });

  if (sbToggle) {
    sbToggle.addEventListener('change', () => {
      try { localStorage.setItem('spellscape-img-include-sb', sbToggle.checked); } catch (_) {}
      regenerate();
    });
  }

  // ── Column stepper: ± buttons + input/change/clamp ────────────
  const colMinusBtn = document.getElementById('imgColMinus');
  const colPlusBtn  = document.getElementById('imgColPlus');

  function _clampCols(fallback) {
    if (!colCountInput) return fallback;
    const v = parseInt(colCountInput.value, 10);
    return isNaN(v) ? fallback : Math.max(1, Math.min(12, v));
  }

  if (colCountInput) {
    // 'input' fires on every keystroke — debounce; ignore empty-while-typing
    colCountInput.addEventListener('input', () => {
      const v = parseInt(colCountInput.value, 10);
      if (isNaN(v)) return; // let the user finish typing the number
      const clamped = Math.max(1, Math.min(12, v));
      if (clamped !== v) colCountInput.value = clamped;
      clearTimeout(_colDebounce);
      _colDebounce = setTimeout(regenerate, 250);
    });
    // 'change' fires on iOS after the number keyboard closes — always regen
    colCountInput.addEventListener('change', () => {
      colCountInput.value = _clampCols(8);
      clearTimeout(_colDebounce);
      regenerate();
    });
  }

  if (colMinusBtn) {
    colMinusBtn.addEventListener('click', () => {
      if (!colCountInput) return;
      colCountInput.value = Math.max(1, _clampCols(8) - 1);
      clearTimeout(_colDebounce);
      regenerate();
    });
  }
  if (colPlusBtn) {
    colPlusBtn.addEventListener('click', () => {
      if (!colCountInput) return;
      colCountInput.value = Math.min(12, _clampCols(8) + 1);
      clearTimeout(_colDebounce);
      regenerate();
    });
  }

  async function openAndGenerate() {
    if (!_lastMainEntries || !_lastCardMap) {
      showToast('Load a deck first');
      return;
    }

    resetModal();
    _modalStore.openModal('imgPreviewModal', null);
    regenerate();
  }

  getImageBtn.addEventListener('click', openAndGenerate);

  // Close
  function closeImgModal() {
    _modalStore.closeModal();
    if (previewImg.src.startsWith('blob:')) URL.revokeObjectURL(previewImg.src);
    resetModal();
  }
  if (closeBtn) closeBtn.addEventListener('click', closeImgModal);
  modal.addEventListener('click', e => { if (e.target === modal) closeImgModal(); });

  // Copy image (ClipboardItem API — Chrome/Edge/Safari 15.4+)
  if (copyBtn) {
    copyBtn.addEventListener('click', async () => {
      if (!_lastBlob) return;
      try {
        if (navigator.clipboard?.write && typeof ClipboardItem !== 'undefined') {
          await navigator.clipboard.write([
            new ClipboardItem({ 'image/png': _lastBlob }),
          ]);
          showToast('Image copied');
        } else {
          showToast('Copy not supported on this browser — use Save instead');
        }
      } catch (err) {
        showToast('Could not copy: ' + (err.message || 'permission denied'));
      }
    });
  }

  // Save image — filename suffix uses _renderedLayout (what the blob actually
  // contains), not _layout (current button state), so -grid.png means grid.
  if (saveBtn) {
    saveBtn.addEventListener('click', async () => {
      if (!_lastBlob) return;
      const baseName = (_lastDeckName || 'deck').replace(/[^\w\s-]/g, '').trim();
      const suffix   = _renderedLayout === 'grid' ? '-grid' : '-stacked';
      const filename = baseName + suffix + '.png';
      // iOS Safari: use Web Share API with file
      if (navigator.share && navigator.canShare) {
        const file = new File([_lastBlob], filename, { type: 'image/png' });
        if (navigator.canShare({ files: [file] })) {
          try { await navigator.share({ files: [file], title: _lastDeckName || 'Deck' }); return; }
          catch (err) { /* user cancelled or share failed — fall through to download */ }
        }
      }
      // Download fallback
      const url = URL.createObjectURL(_lastBlob);
      const a   = document.createElement('a');
      a.href     = url;
      a.download = filename;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    });
  }
}

// ── Meta panel ───────────────────────────────────────────────────────────────
// Shows Standard meta decklists from spellscape-api /api/meta/decklists.
// No auth required. Visible at all phases.

let _metaOpen = false;
let _metaLoaded = false;

function metaDateLabel(fetched_at, source_url) {
  // Extract the human-readable date from source_url slug, e.g.
  // ".../traditional-standard-ranked-decklists-november-23-2026" → "Nov 23, 2026"
  if (source_url) {
    const m = source_url.match(/decklists[-–](\w+)-(\d+)-(\d{4})(?:[^0-9]|$)/);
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
  if (fetched_at) {
    return new Date(fetched_at).toLocaleDateString('en-US', { month:'short', day:'numeric', year:'numeric' });
  }
  return 'Recent';
}

// Extract the top 4 non-land card names by quantity from a deck text
function metaKeyCards(deckText) {
  const lines = deckText.split('\n');
  const cards = [];
  let inMain = false;
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    const up = line.toUpperCase();
    if (up === 'DECK' || up === 'MAIN') { inMain = true; continue; }
    if (up === 'SIDEBOARD' || up === 'COMMANDER' || up === 'COMPANION') { inMain = false; continue; }
    if (!inMain) continue;
    const m = line.match(/^(\d+)\s+(.+?)(?:\s+\([A-Za-z0-9]+\))?$/);
    if (!m) continue;
    const qty  = parseInt(m[1], 10);
    const name = m[2].trim();
    // Skip basic lands and modal lands
    const BASIC = /^(Plains|Island|Swamp|Mountain|Forest|Wastes)$/i;
    if (BASIC.test(name)) continue;
    cards.push({ qty, name });
  }
  // Sort by qty desc, pick top 4
  cards.sort((a, b) => b.qty - a.qty);
  return cards.slice(0, 4).map(c => c.name);
}

async function loadMetaDecklists() {
  const grid     = document.getElementById('metaGrid');
  const loading  = document.getElementById('metaLoading');
  const subtitle = document.getElementById('metaSubtitle');
  if (!grid) return;

  loading.hidden = false;
  grid.hidden    = true;
  grid.innerHTML = '';

  try {
    const result = await apiCall('/api/meta/decklists?limit=30');
    if (!result.ok) throw new Error(result.error || 'API error');
    const data = result.data;
    loading.hidden = true;

    if (!data.snapshot || data.decklists.length === 0) {
      loading.textContent = 'No meta decklists available yet. Check back Sunday.';
      loading.hidden = false;
      return;
    }

    const dateLabel = metaDateLabel(data.snapshot.fetched_at, data.snapshot.source_url);
    subtitle.textContent = `Standard — ${dateLabel} · ${data.total} decks`;

    data.decklists.forEach((deck, idx) => {
      const card = document.createElement('div');
      card.className = 'meta-deck-card';
      card.setAttribute('role', 'button');
      card.setAttribute('tabindex', '0');
      card.setAttribute('aria-label', `Load deck ${idx + 1} of ${data.total}`);

      const keyCards = metaKeyCards(deck.text);

      card.innerHTML = `
        <div class="meta-deck-num">Deck ${idx + 1} of ${data.total}</div>
        <div class="meta-deck-cards">
          ${keyCards.length > 0
            ? keyCards.map(n => `<div class="meta-deck-card-name">${n}</div>`).join('')
            : '<div class="meta-deck-card-name" style="color:var(--muted)">Standard deck</div>'}
        </div>
        <div class="meta-deck-action">Load deck</div>`;

      function loadMetaDeckItem() {
        // Load the deck text into the main app
        const input = document.getElementById('decklistInput');
        if (input) input.value = deck.text;
        loadDeck(deck.text);
        closeMetaPanel();
      }

      card.addEventListener('click', loadMetaDeckItem);
      card.addEventListener('keydown', e => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); loadMetaDeckItem(); }
      });

      grid.appendChild(card);
    });

    grid.hidden = false;
    _metaLoaded = true;
  } catch (err) {
    loading.textContent = 'Could not load meta decklists.';
    loading.hidden = false;
  }
}

// ── Community encounter archetype stats ───────────────────────────────────────

let _communityArchetypesLoaded = false;

async function loadCommunityArchetypes() {
  const section  = document.getElementById('metaCommunitySection');
  const loading  = document.getElementById('metaCommunityLoading');
  const listEl   = document.getElementById('metaCommunityList');
  const subtitle = document.getElementById('metaCommunitySubtitle');
  if (!section) return;

  loading.hidden = false;
  listEl.hidden  = true;
  section.hidden = false;

  try {
    const result = await apiCall('/api/stats/archetypes');
    if (!result.ok) throw new Error(result.error || 'API error');
    const data = result.data;
    loading.hidden = true;

    if (!data.archetypes || data.archetypes.length === 0) {
      loading.textContent = 'No community encounter data yet.';
      loading.hidden = false;
      return;
    }

    subtitle.textContent = `${data.total_games} recorded game${data.total_games === 1 ? '' : 's'}`;
    renderCommunityArchetypes(data.archetypes);
    listEl.hidden = false;
    _communityArchetypesLoaded = true;
  } catch (err) {
    loading.textContent = 'Could not load community stats.';
    loading.hidden = false;
  }
}

function renderCommunityArchetypes(archetypes) {
  const listEl = document.getElementById('metaCommunityList');
  if (!listEl) return;
  listEl.innerHTML = '';

  const maxGames = archetypes[0]?.games ?? 1;

  for (const a of archetypes) {
    const row = document.createElement('div');
    row.className = 'community-archetype-row';

    // Top line: name + win rate
    const name = document.createElement('span');
    name.className = 'community-arch-name';
    name.textContent = a.archetype;

    const winrate = document.createElement('span');
    winrate.className = 'community-arch-winrate';
    winrate.textContent = `${a.win_rate}%`;

    // Bottom line: bar + game count
    const barWrap = document.createElement('div');
    barWrap.className = 'community-arch-bar-wrap';

    const bar = document.createElement('div');
    bar.className = 'community-arch-bar';
    const fill = document.createElement('div');
    fill.className = 'community-arch-bar-fill';
    fill.style.width = `${Math.round((a.games / maxGames) * 100)}%`;
    bar.appendChild(fill);

    const stats = document.createElement('span');
    stats.className = 'community-arch-stats';
    stats.textContent = `${a.games}g · ${a.wins}W-${a.losses}L-${a.draws}D`;

    barWrap.append(bar, stats);
    row.append(name, winrate, barWrap);
    listEl.appendChild(row);
  }
}

function openMetaPanel() {
  const overlay = document.getElementById('metaOverlay');
  const btn     = document.getElementById('metaBtn');
  if (!overlay) return;
  overlay.hidden = false;
  _metaOpen = true;
  if (btn) btn.classList.add('active');
  _modalStore.openModal();
  if (!_metaLoaded) loadMetaDecklists();
  if (!_communityArchetypesLoaded) loadCommunityArchetypes();
}

function closeMetaPanel() {
  const overlay = document.getElementById('metaOverlay');
  const btn     = document.getElementById('metaBtn');
  if (!overlay) return;
  overlay.hidden = true;
  _metaOpen = false;
  if (btn) btn.classList.remove('active');
  _modalStore.closeModal();
}

function initMetaPanel() {
  const metaBtn   = document.getElementById('metaBtn');
  const overlay   = document.getElementById('metaOverlay');
  const closeBtn  = document.getElementById('metaCloseBtn');
  if (!metaBtn || !overlay) return;

  metaBtn.addEventListener('click', () => {
    if (_metaOpen) closeMetaPanel(); else openMetaPanel();
  });

  if (closeBtn) closeBtn.addEventListener('click', closeMetaPanel);

  // Close on backdrop tap
  overlay.addEventListener('click', e => {
    if (e.target === overlay) closeMetaPanel();
  });

  // Close on Escape
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && _metaOpen) closeMetaPanel();
  });
}

// ── New deck modal ────────────────────────────────────────────────────────────
// ── Mobile overflow more menu ─────────────────────────────────────────────────
// Surfaced at ≤480px; wraps: copy, new deck, meta, settings.
// Desktop buttons remain in the header; CSS hides them on mobile.
function initMoreMenu() {
  const moreBtn = document.getElementById('moreMenuBtn');
  if (!moreBtn) return;

  const panel = document.createElement('div');
  panel.className = 'more-menu-panel';

  function _makeItem(label, svgStr, onClick) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'more-menu-item';
    btn.innerHTML = svgStr + '<span>' + label + '</span>';
    btn.addEventListener('click', onClick);
    return btn;
  }

  panel.appendChild(_makeItem('My decks',
    '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 17 12 22 22 17"/><polyline points="2 12 12 17 22 12"/></svg>',
    () => {
      _morePopover.close();
      const btn = document.getElementById('myDecksBtn');
      if (btn) btn.click();
    }
  ));

  panel.appendChild(_makeItem('Copy deck',
    '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>',
    () => {
      const text = document.getElementById('decklistInput').value.trim();
      if (text && navigator.clipboard?.writeText) {
        navigator.clipboard.writeText(text);
      }
      _morePopover.close();
    }
  ));

  panel.appendChild(_makeItem('New deck',
    '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="12" y1="18" x2="12" y2="12"/><line x1="9" y1="15" x2="15" y2="15"/></svg>',
    () => {
      _morePopover.close();
      const btn = document.getElementById('newDeckBtn');
      if (btn) btn.click();
    }
  ));

  panel.appendChild(_makeItem('Meta decks',
    '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"/><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"/></svg>',
    () => {
      _morePopover.close();
      const btn = document.getElementById('metaBtn');
      if (btn) btn.click();
    }
  ));

  panel.appendChild(_makeItem('Draw opening hand',
    '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="16 3 21 3 21 8"/><line x1="4" y1="20" x2="21" y2="3"/><polyline points="21 16 21 21 16 21"/><line x1="15" y1="15" x2="21" y2="21"/></svg>',
    () => {
      _morePopover.close();
      const btn = document.getElementById('drawHandBtn');
      if (btn) btn.click();
    }
  ));

  panel.appendChild(_makeItem('My stats',
    '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>',
    () => {
      _morePopover.close();
      const btn = document.getElementById('myStatsBtn');
      if (btn) btn.click();
    }
  ));

  panel.appendChild(_makeItem('Draw odds',
    '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="19" y1="5" x2="5" y2="19"/><circle cx="6.5" cy="6.5" r="2.5"/><circle cx="17.5" cy="17.5" r="2.5"/></svg>',
    () => {
      _morePopover.close();
      if (window._openDrawOdds) window._openDrawOdds();
    }
  ));

  panel.appendChild(_makeItem('Price breakdown',
    '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="12" y1="1" x2="12" y2="23"/><path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"/></svg>',
    () => {
      _morePopover.close();
      if (window._openPriceBreakdown) window._openPriceBreakdown();
    }
  ));

  panel.appendChild(_makeItem('Budget optimizer',
    '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"/><line x1="7" y1="7" x2="7.01" y2="7"/></svg>',
    () => {
      _morePopover.close();
      if (window._openBudgetOptimizer) window._openBudgetOptimizer();
    }
  ));

  panel.appendChild(_makeItem('Settings',
    '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/></svg>',
    () => {
      _morePopover.close();
      const btn = document.getElementById('settingsBtn');
      if (btn) btn.click();
    }
  ));

  const _morePopover = new Popover({
    anchor: moreBtn,
    content: panel,
    preferSide: 'bottom',
    preferAlign: 'end',
    id: 'moreMenuPopoverWrap',
  });

  moreBtn.addEventListener('click', () => _morePopover.toggle());
}

function initNewDeck() {
  const btn      = document.getElementById('newDeckBtn');
  const modal    = document.getElementById('newDeckModal');
  if (!btn || !modal) return;

  const closeBtn  = document.getElementById('newDeckCloseBtn');
  const cancelBtn = document.getElementById('newDeckCancelBtn');
  const createBtn = document.getElementById('newDeckCreateBtn');
  const nameInput = document.getElementById('newDeckNameInput');
  const fmtSelect = document.getElementById('newDeckFmtSelect');
  const saveWarn  = document.getElementById('newDeckSaveWarning');

  function openNewDeckModal() {
    const deckInput = document.getElementById('decklistInput');
    const hasDeck   = deckInput && deckInput.value.trim().length > 0;
    if (saveWarn)  saveWarn.hidden = !hasDeck;
    if (nameInput) { nameInput.value = 'Untitled deck'; }
    if (fmtSelect) { fmtSelect.value = _selectedFormat; }
    _modalStore.openModal('newDeckModal', () => {
      if (nameInput) { nameInput.focus(); nameInput.select(); }
    });
  }

  function closeNewDeckModal() {
    _modalStore.closeModal();
  }

  btn.addEventListener('click', openNewDeckModal);
  if (closeBtn)  closeBtn.addEventListener('click',  closeNewDeckModal);
  if (cancelBtn) cancelBtn.addEventListener('click', closeNewDeckModal);
  modal.addEventListener('click', e => { if (e.target === modal) closeNewDeckModal(); });

  // Create
  if (createBtn) {
    createBtn.addEventListener('click', () => {
      const name = nameInput ? nameInput.value.trim() || 'Untitled deck' : 'Untitled deck';
      const fmt  = fmtSelect ? fmtSelect.value : '';

      // Save current deck to recent decks in localStorage so nothing is lost
      const deckInput = document.getElementById('decklistInput');
      const deckText  = deckInput ? deckInput.value.trim() : '';
      if (deckText) {
        try {
          const existing = JSON.parse(localStorage.getItem('spellscape-recent-decks') || '[]');
          const savedName = _currentDeckName || _lastDeckName || 'Deck';
          const entry = { id: 'save-' + Date.now(), name: savedName, text: deckText, savedAt: Date.now() };
          const updated = [entry, ...existing.filter(d => d.text !== deckText)].slice(0, 10);
          localStorage.setItem('spellscape-recent-decks', JSON.stringify(updated));
        } catch (_) { /* ignore */ }
      }

      // Set new deck state — clear open deck id so the new deck starts fresh.
      _openDeckId      = null;
      _currentDeckName = name;
      _selectedFormat  = fmt;
      try { localStorage.setItem('spellscape-format', fmt); } catch (_) {}

      // Sync the existing format select (P7 browser) if present
      const existingFmtSel = document.getElementById('formatSelect');
      if (existingFmtSel) existingFmtSel.value = fmt;

      // Clear the deck input
      if (deckInput) deckInput.value = '';

      // Reset live render state
      _lastMainEntries = null;

      // Clear stats strip — empty deck shows no stale stats from prior deck
      const statsStrip = document.getElementById('statsStrip');
      if (statsStrip) { statsStrip.innerHTML = ''; statsStrip.hidden = true; }

      // P9: clear archetype chip + cancel pending detection
      if (PHASE >= 9) {
        clearTimeout(_archetypeDebounce);
        _clearArchetype();
      }

      // Show import panel, hide deck layout and save bar
      const deckLayout  = document.getElementById('deckLayout');
      const importPanel = document.getElementById('importPanel');
      const saveDeckBar = document.getElementById('saveDeckBar');
      if (deckLayout)  deckLayout.hidden  = true;
      if (importPanel) importPanel.hidden = false;
      if (saveDeckBar) saveDeckBar.hidden = true;

      // Show deck name + "0 Cards" in header immediately
      const info = document.getElementById('deckInfo');
      if (info) {
        info.innerHTML = '';
        const nameEl = document.createElement('button');
        nameEl.className = 'deck-name deck-name-btn';
        nameEl.textContent = name;
        nameEl.setAttribute('aria-label', 'Rename deck — tap to edit');
        nameEl.setAttribute('title', 'Tap to rename');
        nameEl.addEventListener('click', () => {
          const next = prompt('Rename deck:', _currentDeckName || name);
          if (next !== null && next.trim()) {
            _currentDeckName = next.trim();
            nameEl.textContent = _currentDeckName;
          }
        });
        info.appendChild(nameEl);
        const countEl = document.createElement('span');
        countEl.className = 'deck-count';
        countEl.textContent = '0 Cards';
        info.appendChild(countEl);
      }

      // If P7 browser panel is active, show it and reset color filter
      if (PHASE >= 7) {
        const browserPanel = document.getElementById('browserPanel');
        if (browserPanel) browserPanel.hidden = false;
        // Reset color filter — empty deck has no color identity yet
        if (typeof _filterState !== 'undefined') {
          _filterState.colors = new Set();
          document.querySelectorAll('.browser-color-btn').forEach(b => b.classList.remove('active'));
        }
      }

      // Refresh recent decks panel to include the saved deck
      if (typeof renderRecentDecks === 'function') renderRecentDecks();

      closeNewDeckModal();
    });
  }
}

// ── My Decks screen ───────────────────────────────────────────────────────────
function initMyDecks() {
  const btn     = document.getElementById('myDecksBtn');
  const modal   = document.getElementById('myDecksModal');
  const closeBtn = document.getElementById('myDecksClose');
  const bodyEl  = document.getElementById('myDecksBody');
  if (!modal || !bodyEl) return;

  const COLOR_ORDER   = ['W', 'U', 'B', 'R', 'G'];
  const FMT_LABELS    = {
    '': '', standard: 'Standard', pioneer: 'Pioneer', modern: 'Modern',
    legacy: 'Legacy', vintage: 'Vintage', pauper: 'Pauper',
    commander: 'Commander', historic: 'Historic', alchemy: 'Alchemy',
    brawl: 'Brawl', timeless: 'Timeless',
  };

  function _esc(s) {
    return String(s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function renderLibrary() {
    const decks = getDeckLibrary();
    bodyEl.innerHTML = '';

    // "New deck" at the top
    const newBtn = document.createElement('button');
    newBtn.type = 'button';
    newBtn.className = 'my-decks-new-btn';
    newBtn.innerHTML =
      '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"' +
      ' viewBox="0 0 24 24" fill="none" stroke="currentColor"' +
      ' stroke-width="2" stroke-linecap="round" stroke-linejoin="round"' +
      ' aria-hidden="true">' +
      '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/>' +
      '<polyline points="14 2 14 8 20 8"/>' +
      '<line x1="12" y1="18" x2="12" y2="12"/>' +
      '<line x1="9" y1="15" x2="15" y2="15"/>' +
      '</svg><span>New deck</span>';
    newBtn.addEventListener('click', () => {
      closeMyDecks();
      const nd = document.getElementById('newDeckBtn');
      if (nd) nd.click();
    });
    bodyEl.appendChild(newBtn);

    if (decks.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'my-decks-empty';
      const p1 = document.createElement('p');
      p1.textContent = 'No saved decks yet.';
      const p2 = document.createElement('p');
      p2.textContent = 'Load a decklist to save it here, or tap New deck to start.';
      empty.appendChild(p1);
      empty.appendChild(p2);
      bodyEl.appendChild(empty);
      return;
    }

    const listEl = document.createElement('div');
    listEl.className = 'my-decks-list';

    for (const deck of decks) {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'my-decks-row';

      const ts = deck.savedAt || deck.at || 0;
      const dateStr = ts
        ? new Date(ts).toLocaleDateString(undefined, {
            month: 'short', day: 'numeric', year: 'numeric',
          })
        : '';

      // Color pips (WUBRG order, using assets/mana/ images)
      const colorsToShow = COLOR_ORDER.filter(c => (deck.colors || []).includes(c));
      let colorsHtml = '';
      if (colorsToShow.length > 0) {
        colorsHtml = '<span class="my-decks-colors">' +
          colorsToShow.map(c =>
            `<img src="assets/mana/${c}.svg" alt="${c}" width="16" height="16">`
          ).join('') +
          '</span>';
      }

      const fmtLabel = FMT_LABELS[deck.format || ''] || '';
      const fmtHtml = fmtLabel
        ? `<span class="my-decks-format-chip">${_esc(fmtLabel)}</span>`
        : '';
      const countHtml = deck.cardCount
        ? `<span class="my-decks-count">${deck.cardCount} cards</span>`
        : '';

      row.innerHTML =
        `<div class="my-decks-row-top">` +
          `<span class="my-decks-row-name">${_esc(deck.name)}</span>` +
          (dateStr ? `<span class="my-decks-row-date">${_esc(dateStr)}</span>` : '') +
        `</div>` +
        `<div class="my-decks-row-bottom">` +
          colorsHtml + fmtHtml + countHtml +
        `</div>`;

      row.addEventListener('click', () => {
        closeMyDecks();
        const deckInput = document.getElementById('decklistInput');
        if (deckInput) deckInput.value = deck.text;
        // Track the open deck by id so paste/reload replaces in-place.
        _openDeckId = deck.id;
        loadDeck(deck.text);
      });

      // ── Delete button ────────────────────────────────────────────────────
      const wrap = document.createElement('div');
      wrap.className = 'my-decks-row-wrap';

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'my-decks-delete-btn';
      delBtn.setAttribute('aria-label', `Delete ${deck.name}`);
      delBtn.innerHTML =
        '<svg width="16" height="16" viewBox="0 0 24 24" fill="none"' +
        ' stroke="currentColor" stroke-width="1.75" stroke-linecap="round"' +
        ' stroke-linejoin="round" aria-hidden="true">' +
        '<polyline points="3 6 5 6 21 6"/>' +
        '<path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/>' +
        '</svg>';
      delBtn.addEventListener('click', e => {
        e.stopPropagation();
        // Inline confirm in the row: replace row content temporarily
        if (wrap.querySelector('.my-decks-del-confirm')) return; // already open
        const confirm = document.createElement('div');
        confirm.className = 'my-decks-del-confirm';
        confirm.style.cssText =
          'display:flex;align-items:center;gap:8px;padding:8px 12px;' +
          'font-size:.82rem;color:var(--dim,rgba(255,255,255,.65));width:100%;box-sizing:border-box;';
        const confirmText = document.createElement('span');
        confirmText.style.flex = '1';
        confirmText.textContent = `Delete "${deck.name}"?`;
        const confirmYes = document.createElement('button');
        confirmYes.type = 'button';
        confirmYes.textContent = 'Delete';
        confirmYes.style.cssText =
          'background:#ef4444;color:#fff;border:none;border-radius:4px;' +
          'padding:4px 10px;cursor:pointer;font-size:.78rem;';
        const confirmNo = document.createElement('button');
        confirmNo.type = 'button';
        confirmNo.textContent = 'Cancel';
        confirmNo.style.cssText =
          'background:none;color:var(--dim,rgba(255,255,255,.65));' +
          'border:1px solid rgba(255,255,255,.2);border-radius:4px;' +
          'padding:4px 10px;cursor:pointer;font-size:.78rem;';
        confirmYes.addEventListener('click', e2 => {
          e2.stopPropagation();
          const lib = getDeckLibrary();
          const updated = lib.filter(d => d.id !== deck.id);
          try { localStorage.setItem(LIBRARY_KEY, JSON.stringify(updated)); }
          catch (err) { /* ignore */ }
          deleteDeckChatHistory(deck.id);
          renderLibrary();
        });
        confirmNo.addEventListener('click', e2 => {
          e2.stopPropagation();
          confirm.remove();
        });
        confirm.append(confirmText, confirmYes, confirmNo);
        wrap.appendChild(confirm);
      });

      wrap.append(row, delBtn);
      listEl.appendChild(wrap);
    }
    bodyEl.appendChild(listEl);
  }

  function openMyDecks() {
    renderLibrary();
    _modalStore.openModal('myDecksModal', null);
  }

  function closeMyDecks() {
    _modalStore.closeModal();
  }

  if (btn)      btn.addEventListener('click', openMyDecks);
  if (closeBtn) closeBtn.addEventListener('click', closeMyDecks);
  modal.addEventListener('click', e => { if (e.target === modal) closeMyDecks(); });
}

// ── P9.1: Sideboard guide ─────────────────────────────────────────────────────
function initSideboardGuide() {
  const triggerBtn  = document.getElementById('browserSbGuideBtn');
  const modal       = document.getElementById('sbGuideModal');
  const closeBtn    = document.getElementById('sbGuideClose');
  const cancelBtn   = document.getElementById('sbGuideCancel');
  const submitBtn   = document.getElementById('sbGuideSubmit');
  const opponentEl  = document.getElementById('sbGuideOpponentList');
  const fmtEl       = document.getElementById('sbGuideFmt');
  const statusEl    = document.getElementById('sbGuideStatus');
  const inputArea   = document.getElementById('sbGuideInputArea');
  const resultsEl   = document.getElementById('sbGuideResults');
  const bringInEl   = document.getElementById('sbGuideBringIn');
  const sitOutEl    = document.getElementById('sbGuideSitOut');
  const notesEl     = document.getElementById('sbGuideNotes');
  const resetBtn    = document.getElementById('sbGuideResetBtn');
  const footerEl    = document.getElementById('sbGuideFooter');

  if (!modal || !submitBtn || !opponentEl) return;

  // Show the trigger button only when the loaded deck has sideboard cards.
  // Called after renderSideboard updates _lastSbEntries.
  function _syncTriggerVisibility() {
    if (!triggerBtn) return;
    const hasSb = _lastSbEntries && _lastSbEntries.length > 0;
    triggerBtn.hidden = !hasSb;
  }

  // Expose so renderSideboard can call it.
  window._sbGuideSyncTrigger = _syncTriggerVisibility;

  let _trigger = null;

  function openModal() {
    _trigger = document.activeElement;
    // Pre-fill format from the deck format selector if set
    const deckFmtEl = document.getElementById('formatSelect');
    if (deckFmtEl && deckFmtEl.value && fmtEl) fmtEl.value = deckFmtEl.value;
    _resetToInput();
    _modalStore.openModal('sbGuideModal', () => {
      opponentEl.focus();
    });
  }

  function closeModal() {
    _modalStore.closeModal();
    if (_trigger && _trigger.isConnected) {
      _trigger.focus();
      _trigger = null;
    }
  }

  function _resetToInput() {
    opponentEl.value = '';
    statusEl.hidden = true;
    statusEl.className = 'gen-deck-status';
    statusEl.textContent = '';
    resultsEl.hidden = true;
    inputArea.hidden = false;
    footerEl.hidden = false;
    submitBtn.disabled = false;
    submitBtn.textContent = 'Generate guide';
  }

  function _showResults(data) {
    // Bring-in section
    bringInEl.innerHTML = '';
    if (data.bring_in && data.bring_in.length > 0) {
      const lbl = document.createElement('div');
      lbl.className = 'sb-guide-section-label';
      lbl.textContent = 'Bring In';
      bringInEl.appendChild(lbl);
      for (const item of data.bring_in) {
        const row = document.createElement('div');
        row.className = 'sb-guide-card-row';
        const name = document.createElement('div');
        name.className = 'sb-guide-card-name';
        name.textContent = item.name;
        const reason = document.createElement('div');
        reason.className = 'sb-guide-card-reason';
        reason.textContent = item.reason;
        row.append(name, reason);
        bringInEl.appendChild(row);
      }
    }

    // Sit-out section
    sitOutEl.innerHTML = '';
    if (data.sit_out && data.sit_out.length > 0) {
      const lbl = document.createElement('div');
      lbl.className = 'sb-guide-section-label';
      lbl.textContent = 'Sit Out';
      sitOutEl.appendChild(lbl);
      for (const item of data.sit_out) {
        const row = document.createElement('div');
        row.className = 'sb-guide-card-row';
        const name = document.createElement('div');
        name.className = 'sb-guide-card-name';
        name.textContent = item.name;
        const reason = document.createElement('div');
        reason.className = 'sb-guide-card-reason';
        reason.textContent = item.reason;
        row.append(name, reason);
        sitOutEl.appendChild(row);
      }
    }

    // Matchup notes
    if (data.notes) {
      notesEl.textContent = data.notes;
      notesEl.hidden = false;
    } else {
      notesEl.hidden = true;
    }

    inputArea.hidden = true;
    footerEl.hidden = true;
    resultsEl.hidden = false;
  }

  async function runGuide() {
    const opponent = opponentEl.value.trim();
    if (!opponent) {
      statusEl.textContent = 'Paste the opponent\'s decklist first.';
      statusEl.className = 'gen-deck-status error';
      statusEl.hidden = false;
      return;
    }

    // Build deck + sideboard from current state
    if (!_lastMainEntries || _lastMainEntries.length === 0) {
      statusEl.textContent = 'Load a deck first.';
      statusEl.className = 'gen-deck-status error';
      statusEl.hidden = false;
      return;
    }
    if (!_lastSbEntries || _lastSbEntries.length === 0) {
      statusEl.textContent = 'Your deck has no sideboard cards.';
      statusEl.className = 'gen-deck-status error';
      statusEl.hidden = false;
      return;
    }

    submitBtn.disabled = true;
    submitBtn.textContent = 'Thinking…';
    statusEl.textContent = 'Analyzing matchup…';
    statusEl.className = 'gen-deck-status';
    statusEl.hidden = false;

    const deck = (_lastMainEntries || []).slice(0, 80).map(e => ({
      name:  e.name,
      count: e.qty ?? e.count ?? 1,
    }));
    const sideboard = (_lastSbEntries || []).map(e => ({
      name:  e.name,
      count: e.qty ?? e.count ?? 1,
    }));

    let result = null;
    try {
      const r = await apiCall('/api/ai/sideboard', {
        method: 'POST',
        body: {
          deck,
          sideboard,
          opponent_list: opponent,
          archetype: _archetypeData?.archetype ?? '',
          format:    fmtEl ? fmtEl.value : '',
        },
      });
      if (r.ok && r.data?.bring_in) {
        result = r.data;
      } else {
        const msg = r.data?.error || 'Could not generate a sideboard guide right now.';
        statusEl.textContent = msg;
        statusEl.className = 'gen-deck-status error';
        statusEl.hidden = false;
        submitBtn.disabled = false;
        submitBtn.textContent = 'Generate guide';
        return;
      }
    } catch {
      statusEl.textContent = 'Request failed. Try again.';
      statusEl.className = 'gen-deck-status error';
      statusEl.hidden = false;
      submitBtn.disabled = false;
      submitBtn.textContent = 'Generate guide';
      return;
    }

    _showResults(result);
  }

  if (triggerBtn) triggerBtn.addEventListener('click', openModal);
  closeBtn.addEventListener('click', closeModal);
  cancelBtn.addEventListener('click', closeModal);
  modal.addEventListener('click', e => { if (e.target === modal) closeModal(); });
  submitBtn.addEventListener('click', runGuide);
  if (resetBtn) resetBtn.addEventListener('click', _resetToInput);
}

// ── P9.1: Upgrade path ───────────────────────────────────────────────────────
function initUpgradePath() {
  const triggerBtn  = document.getElementById('browserUpgradeBtn');
  const modal       = document.getElementById('upgradeModal');
  const closeBtn    = document.getElementById('upgradeClose');
  const cancelBtn   = document.getElementById('upgradeCancel');
  const submitBtn   = document.getElementById('upgradeSubmit');
  const fmtEl       = document.getElementById('upgradeFmt');
  const archetypeEl = document.getElementById('upgradeArchetype');
  const budgetEl    = document.getElementById('upgradeBudget');
  const statusEl    = document.getElementById('upgradeStatus');
  const inputArea   = document.getElementById('upgradeInputArea');
  const resultsEl   = document.getElementById('upgradeResults');
  const swapsEl     = document.getElementById('upgradeSwaps');
  const notesEl     = document.getElementById('upgradeNotes');
  const resetBtn    = document.getElementById('upgradeResetBtn');
  const footerEl    = document.getElementById('upgradeFooter');

  if (!modal || !submitBtn) return;

  // Show the trigger button whenever a deck is loaded (main deck non-empty).
  // Called from renderMainDeck after _lastMainEntries updates.
  function _syncTriggerVisibility() {
    if (!triggerBtn) return;
    const hasDeck = _lastMainEntries && _lastMainEntries.length > 0;
    triggerBtn.hidden = !hasDeck;
  }

  // Expose so renderMainDeck can call it.
  window._upgradeSyncTrigger = _syncTriggerVisibility;

  let _trigger = null;

  function openModal() {
    _trigger = document.activeElement;
    // Pre-fill format from the deck format selector if set
    const deckFmtEl = document.getElementById('formatSelect');
    if (deckFmtEl && deckFmtEl.value && fmtEl) fmtEl.value = deckFmtEl.value;
    _resetToInput();
    _modalStore.openModal('upgradeModal', () => {
      if (fmtEl) fmtEl.focus();
    });
  }

  function closeModal() {
    _modalStore.closeModal();
    if (_trigger && _trigger.isConnected) {
      _trigger.focus();
      _trigger = null;
    }
  }

  function _resetToInput() {
    if (archetypeEl) archetypeEl.value = '';
    if (budgetEl)    budgetEl.value    = '';
    statusEl.hidden = true;
    statusEl.className = 'gen-deck-status';
    statusEl.textContent = '';
    resultsEl.hidden = true;
    inputArea.hidden = false;
    footerEl.hidden = false;
    submitBtn.disabled = false;
    submitBtn.textContent = 'Get upgrades';
  }

  function _showResults(data) {
    swapsEl.innerHTML = '';

    if (data.upgrades && data.upgrades.length > 0) {
      for (const item of data.upgrades) {
        const row = document.createElement('div');
        row.className = 'upgrade-swap-row';

        const outEl = document.createElement('div');
        outEl.className = 'upgrade-swap-out';
        outEl.textContent = item.out;

        const arrowEl = document.createElement('div');
        arrowEl.className = 'upgrade-swap-arrow';
        // Lucide-style right-arrow using SVG
        arrowEl.innerHTML =
          '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14"' +
          ' viewBox="0 0 24 24" fill="none" stroke="currentColor"' +
          ' stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"' +
          ' aria-hidden="true"><line x1="5" y1="12" x2="19" y2="12"/>' +
          '<polyline points="12 5 19 12 12 19"/></svg>';

        const inEl = document.createElement('div');
        inEl.className = 'upgrade-swap-in';
        inEl.textContent = item.in;

        const metaEl = document.createElement('div');
        metaEl.className = 'upgrade-swap-meta';

        const reasonEl = document.createElement('span');
        reasonEl.textContent = item.reason;

        const priceEl = document.createElement('span');
        priceEl.className = 'upgrade-swap-price';
        if (item.price_delta_usd != null && item.price_delta_usd > 0) {
          priceEl.textContent = '+$' + item.price_delta_usd.toFixed(2);
        } else if (item.price_delta_usd != null && item.price_delta_usd < 0) {
          priceEl.textContent = '-$' + Math.abs(item.price_delta_usd).toFixed(2);
          priceEl.style.color = '#f87171'; // cheaper swap — de-emphasize
        }

        metaEl.append(reasonEl, priceEl);
        row.append(outEl, arrowEl, inEl, metaEl);
        swapsEl.appendChild(row);
      }
    } else {
      const empty = document.createElement('div');
      empty.className = 'sb-guide-notes';
      empty.textContent = 'No swaps suggested for this deck and budget.';
      swapsEl.appendChild(empty);
    }

    if (data.notes) {
      notesEl.textContent = data.notes;
      notesEl.hidden = false;
    } else {
      notesEl.hidden = true;
    }

    inputArea.hidden = true;
    footerEl.hidden = true;
    resultsEl.hidden = false;
  }

  async function runUpgrade() {
    if (!_lastMainEntries || _lastMainEntries.length === 0) {
      statusEl.textContent = 'Load a deck first.';
      statusEl.className = 'gen-deck-status error';
      statusEl.hidden = false;
      return;
    }

    submitBtn.disabled = true;
    submitBtn.textContent = 'Thinking…';
    statusEl.textContent = 'Analyzing upgrade options…';
    statusEl.className = 'gen-deck-status';
    statusEl.hidden = false;

    const deck = (_lastMainEntries || []).slice(0, 80).map(e => ({
      name:  e.name,
      count: e.qty ?? e.count ?? 1,
    }));

    const budgetRaw = budgetEl ? parseFloat(budgetEl.value) : NaN;
    const budget_usd = !isNaN(budgetRaw) && budgetRaw > 0 ? budgetRaw : undefined;

    let result = null;
    try {
      const r = await apiCall('/api/ai/upgrade', {
        method: 'POST',
        body: {
          deck,
          archetype: archetypeEl ? archetypeEl.value.trim() : '',
          format:    fmtEl ? fmtEl.value : '',
          ...(budget_usd !== undefined ? { budget_usd } : {}),
        },
      });
      if (r.ok && r.data?.upgrades) {
        result = r.data;
      } else {
        const msg = r.data?.error || 'Could not generate upgrade suggestions right now.';
        statusEl.textContent = msg;
        statusEl.className = 'gen-deck-status error';
        statusEl.hidden = false;
        submitBtn.disabled = false;
        submitBtn.textContent = 'Get upgrades';
        return;
      }
    } catch {
      statusEl.textContent = 'Request failed. Try again.';
      statusEl.className = 'gen-deck-status error';
      statusEl.hidden = false;
      submitBtn.disabled = false;
      submitBtn.textContent = 'Get upgrades';
      return;
    }

    _showResults(result);
  }

  if (triggerBtn) triggerBtn.addEventListener('click', openModal);
  if (closeBtn)   closeBtn.addEventListener('click', closeModal);
  if (cancelBtn)  cancelBtn.addEventListener('click', closeModal);
  modal.addEventListener('click', e => { if (e.target === modal) closeModal(); });
  submitBtn.addEventListener('click', runUpgrade);
  if (resetBtn) resetBtn.addEventListener('click', _resetToInput);
}

document.addEventListener('DOMContentLoaded', initApp);

// ── AI Deck Coach ─────────────────────────────────────────────────────────────
//
// Triggered from the history panel toolbar ("Coach" button).
// Sends saved deck ID + format to POST /api/ai/coach and renders
// matchup-specific advice in the coach modal.
// Gate: PHASE >= 9 and user signed in and deck is saved to cloud.

function initDeckCoach() {
  const coachModal  = document.getElementById('coachModal');
  const coachClose  = document.getElementById('coachClose');
  const coachCancel = document.getElementById('coachCancel');
  const coachSubmit = document.getElementById('coachSubmit');
  const coachStatus = document.getElementById('coachStatus');
  const coachInputArea = document.getElementById('coachInputArea');
  const coachResults   = document.getElementById('coachResults');
  const coachSummaryEl = document.getElementById('coachSummary');
  const coachMatchups  = document.getElementById('coachMatchups');
  const coachTipsEl    = document.getElementById('coachTips');
  const coachResetBtn  = document.getElementById('coachResetBtn');
  const coachFooter    = document.getElementById('coachFooter');

  if (!coachModal || !coachSubmit) return;

  let _trigger = null;
  let _coachDeckId = null;

  function openCoachModal(deckId) {
    _coachDeckId = deckId;
    _trigger = document.activeElement;
    _resetCoachToInput();
    _modalStore.openModal('coachModal', () => { coachSubmit.focus(); });
  }

  function closeCoachModal() {
    _modalStore.closeModal();
    if (_trigger && _trigger.isConnected) { _trigger.focus(); _trigger = null; }
  }

  function _resetCoachToInput() {
    coachStatus.hidden = true;
    coachStatus.className = 'gen-deck-status';
    coachStatus.textContent = '';
    coachResults.hidden = true;
    coachInputArea.hidden = false;
    if (coachFooter) coachFooter.hidden = false;
    coachSubmit.disabled = false;
    coachSubmit.textContent = 'Get coaching';
  }

  function _showCoachResults(data) {
    // Summary
    coachSummaryEl.textContent = data.summary ?? '';

    // Matchup advice
    coachMatchups.innerHTML = '';
    for (const m of (data.matchup_advice ?? [])) {
      const row = document.createElement('div');
      row.className = 'coach-matchup-row';

      const hdr = document.createElement('div');
      hdr.className = 'coach-matchup-header';

      const name = document.createElement('div');
      name.className = 'coach-matchup-name';
      name.textContent = m.opponent ?? 'Unknown';

      const badge = document.createElement('span');
      badge.className = 'coach-matchup-badge';
      const a = String(m.assessment ?? '').toLowerCase();
      if (a === 'favorable')   badge.classList.add('coach-badge-favorable');
      else if (a === 'unfavorable') badge.classList.add('coach-badge-unfavorable');
      else                     badge.classList.add('coach-badge-even');
      badge.textContent = a.charAt(0).toUpperCase() + a.slice(1) || 'Even';

      const wr = document.createElement('span');
      wr.className = 'coach-matchup-wr';
      wr.textContent = typeof m.win_rate === 'number' ? `${m.win_rate}% WR` : '';

      hdr.append(name, badge, wr);

      const tipsEl = document.createElement('div');
      tipsEl.className = 'coach-matchup-tips';
      for (const tip of (m.suggestions ?? [])) {
        const t = document.createElement('div');
        t.className = 'coach-matchup-tip';
        t.textContent = tip;
        tipsEl.appendChild(t);
      }

      row.append(hdr, tipsEl);
      coachMatchups.appendChild(row);
    }

    // General tips
    coachTipsEl.innerHTML = '';
    if (data.general_tips && data.general_tips.length > 0) {
      const title = document.createElement('div');
      title.className = 'coach-tips-title';
      title.textContent = 'General tips';
      coachTipsEl.appendChild(title);
      for (const tip of data.general_tips) {
        const t = document.createElement('div');
        t.className = 'coach-general-tip';
        t.textContent = tip;
        coachTipsEl.appendChild(t);
      }
    }

    coachInputArea.hidden = true;
    if (coachFooter) coachFooter.hidden = true;
    coachResults.hidden = false;
  }

  async function runCoach() {
    if (!_coachDeckId) {
      coachStatus.textContent = 'No saved deck — save a deck first.';
      coachStatus.className = 'gen-deck-status error';
      coachStatus.hidden = false;
      return;
    }

    const format = _deckHost.format();

    coachSubmit.disabled = true;
    coachSubmit.textContent = 'Analyzing…';
    coachStatus.textContent = 'Fetching your match history and analyzing…';
    coachStatus.className = 'gen-deck-status info';
    coachStatus.hidden = false;

    try {
      const r = await apiCall('/api/ai/coach', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ deck_id: _coachDeckId, format }),
      });
      const data = await r.json();

      if (!r.ok) {
        const msg = data?.error ?? `Error ${r.status}`;
        coachStatus.textContent = msg;
        coachStatus.className = 'gen-deck-status error';
        coachStatus.hidden = false;
        coachSubmit.disabled = false;
        coachSubmit.textContent = 'Get coaching';
        return;
      }

      _showCoachResults(data);
    } catch (err) {
      coachStatus.textContent = 'Network error — try again.';
      coachStatus.className = 'gen-deck-status error';
      coachStatus.hidden = false;
      coachSubmit.disabled = false;
      coachSubmit.textContent = 'Get coaching';
    }
  }

  if (coachClose)  coachClose.addEventListener('click', closeCoachModal);
  if (coachCancel) coachCancel.addEventListener('click', closeCoachModal);
  coachModal.addEventListener('click', e => { if (e.target === coachModal) closeCoachModal(); });
  coachSubmit.addEventListener('click', runCoach);
  if (coachResetBtn) coachResetBtn.addEventListener('click', _resetCoachToInput);

  // Wire up keyboard Escape
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && !coachModal.hidden) closeCoachModal();
  });

  // Expose open function for the history panel button
  window._openDeckCoach = openCoachModal;
}

// Initialize coach on DOMContentLoaded (after initP9 runs the allowed check)
document.addEventListener('DOMContentLoaded', () => {
  if (PHASE >= 9) initDeckCoach();
});

// ── P9: Opening Hand Simulator ───────────────────────────────────────────────

/**
 * Draw a random opening hand from the deck entries.
 * Returns an array of card names (may contain duplicates for multi-copies).
 * Uses Fisher-Yates shuffle for a fair draw.
 */
function drawOpeningHand(entries, handSize) {
  const deck = [];
  for (const entry of entries) {
    for (let i = 0; i < entry.qty; i++) deck.push(entry.name);
  }
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck.slice(0, Math.min(handSize, deck.length));
}

function renderHandSim(hand, mulliganCount) {
  const grid = document.getElementById('handSimCards');
  if (!grid) return;
  grid.innerHTML = '';

  if (hand.length === 0) {
    const empty = document.createElement('p');
    empty.style.color = 'var(--muted)';
    empty.style.textAlign = 'center';
    empty.textContent = 'No deck loaded. Paste a decklist first.';
    grid.appendChild(empty);
    return;
  }

  for (const name of hand) {
    const card = _liveCardMap?.get(name.toLowerCase());
    const wrap = document.createElement('div');
    wrap.className = 'hand-card-wrap';

    const img = document.createElement('img');
    img.className = 'hand-card';
    img.alt = name;
    if (card?.image_uris?.small) {
      img.src = card.image_uris.small;
    } else if (card?.card_faces?.[0]?.image_uris?.small) {
      img.src = card.card_faces[0].image_uris.small;
    }

    const label = document.createElement('div');
    label.className = 'hand-card-name';
    label.textContent = name;

    wrap.append(img, label);
    grid.appendChild(wrap);
  }

  const countEl = document.getElementById('handSimCount');
  if (countEl) {
    const totalDeck = (_lastMainEntries || []).reduce((s, e) => s + e.qty, 0);
    const remaining = Math.max(0, totalDeck - hand.length);
    countEl.textContent = `${remaining} card${remaining !== 1 ? 's' : ''} remaining in library`;
  }
}

function initHandSim() {
  const btn   = document.getElementById('drawHandBtn');
  const modal = document.getElementById('handSimModal');
  if (!btn || !modal) return;

  let _mulliganCount = 0;

  function openHandSim() {
    _mulliganCount = 0;
    drawAndRender(7);
    modal.hidden = false;
  }

  function closeHandSim() {
    modal.hidden = true;
  }

  function doMulligan() {
    _mulliganCount++;
    const size = Math.max(0, 7 - _mulliganCount);
    drawAndRender(size);
  }

  function drawAndRender(size) {
    const entries = _lastMainEntries || [];
    const hand = drawOpeningHand(entries, size);
    renderHandSim(hand, _mulliganCount);

    const title = document.getElementById('handSimTitle');
    if (title) {
      title.textContent = _mulliganCount === 0
        ? 'Opening Hand'
        : `Mulligan ${_mulliganCount} · ${hand.length} card${hand.length !== 1 ? 's' : ''}`;
    }
    const mulliBtn = document.getElementById('handMulliganBtn');
    if (mulliBtn) {
      mulliBtn.disabled = size <= 0;
    }
  }

  btn.addEventListener('click', openHandSim);
  document.getElementById('handSimClose')?.addEventListener('click', closeHandSim);
  document.getElementById('handKeepBtn')?.addEventListener('click', closeHandSim);
  document.getElementById('handMulliganBtn')?.addEventListener('click', doMulligan);
  document.getElementById('handNewGameBtn')?.addEventListener('click', openHandSim);

  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && !modal.hidden) closeHandSim();
  });
}

document.addEventListener('DOMContentLoaded', () => {
  if (PHASE >= 9) initHandSim();
});

// ── P9: Personal Stats — W/L/D across all decks ───────────────────────────────

function initMyStats() {
  const btn     = document.getElementById('myStatsBtn');
  const modal   = document.getElementById('myStatsModal');
  const closeEl = document.getElementById('myStatsClose');
  if (!btn || !modal) return;

  let _loaded = false;

  function openMyStats() {
    modal.hidden = false;
    if (!_loaded) {
      _loaded = true;
      loadMyStats();
    }
  }

  function closeMyStats() {
    modal.hidden = true;
  }

  btn.addEventListener('click', openMyStats);
  if (closeEl) closeEl.addEventListener('click', closeMyStats);
  modal.addEventListener('click', e => {
    if (e.target === modal) closeMyStats();
  });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && !modal.hidden) closeMyStats();
  });

  // Allow external reload (e.g. after recording a game)
  window._reloadMyStats = () => { _loaded = false; };
}

async function loadMyStats() {
  const loadingEl = document.getElementById('myStatsLoading');
  const contentEl = document.getElementById('myStatsContent');
  const emptyEl   = document.getElementById('myStatsEmpty');

  if (loadingEl) loadingEl.hidden = false;
  if (contentEl) contentEl.hidden = true;
  if (emptyEl)   emptyEl.hidden   = true;

  if (!_p8User) {
    if (loadingEl) loadingEl.hidden = true;
    if (emptyEl) {
      emptyEl.textContent = 'Sign in to see your personal stats.';
      emptyEl.hidden = false;
    }
    return;
  }

  const r = await apiCall('/api/stats/personal');
  if (loadingEl) loadingEl.hidden = true;

  if (!r.ok) {
    if (emptyEl) {
      emptyEl.textContent = r.data?.error || 'Could not load stats right now.';
      emptyEl.hidden = false;
    }
    return;
  }

  const data = r.data;
  if (!data || data.games === 0) {
    if (emptyEl) {
      emptyEl.textContent =
        'No games recorded yet. Record your first match from the deck history panel.';
      emptyEl.hidden = false;
    }
    return;
  }

  renderMyStats(data);
  if (contentEl) contentEl.hidden = false;
}

function renderMyStats(data) {
  // ── Overview chips ──────────────────────────────────────────────────────────
  const overviewEl = document.getElementById('myStatsOverview');
  if (overviewEl) {
    overviewEl.innerHTML = '';
    const chips = [
      { label: 'Games',  value: data.games,    cls: '' },
      { label: 'Wins',   value: data.wins,     cls: 'my-stats-chip--win' },
      { label: 'Losses', value: data.losses,   cls: 'my-stats-chip--loss' },
      { label: 'Draws',  value: data.draws,    cls: 'my-stats-chip--draw' },
      { label: 'Win %',  value: data.win_rate + '%', cls: '' },
    ];
    for (const c of chips) {
      const chip = document.createElement('div');
      chip.className = 'my-stats-chip' + (c.cls ? ' ' + c.cls : '');
      chip.innerHTML =
        `<span class="my-stats-chip-value">${c.value}</span>` +
        `<span class="my-stats-chip-label">${c.label}</span>`;
      overviewEl.appendChild(chip);
    }
  }

  // ── Per-deck rows ──────────────────────────────────────────────────────────
  const deckListEl = document.getElementById('myStatsDeckList');
  if (deckListEl) {
    deckListEl.innerHTML = '';
    if (data.decks && data.decks.length > 0) {
      for (const d of data.decks) {
        const row = document.createElement('div');
        row.className = 'my-stats-deck-row';
        const nameSpan = document.createElement('span');
        nameSpan.className = 'my-stats-deck-name';
        nameSpan.textContent = d.deck_name;
        const wldSpan = document.createElement('span');
        wldSpan.className = 'my-stats-deck-wld';
        wldSpan.textContent = `${d.wins}W ${d.losses}L ${d.draws}D`;
        const wrSpan = document.createElement('span');
        wrSpan.className = 'my-stats-deck-wr';
        wrSpan.textContent = `${d.win_rate}%`;
        row.appendChild(nameSpan);
        row.appendChild(wldSpan);
        row.appendChild(wrSpan);
        deckListEl.appendChild(row);
      }
    } else {
      deckListEl.textContent = 'No deck data.';
    }
    const deckSection = document.getElementById('myStatsDeckSection');
    if (deckSection) deckSection.hidden = !data.decks?.length;
  }

  // ── Recent games ──────────────────────────────────────────────────────────
  const recentListEl = document.getElementById('myStatsRecentList');
  if (recentListEl) {
    recentListEl.innerHTML = '';
    if (data.recent && data.recent.length > 0) {
      for (const g of data.recent) {
        const row = document.createElement('div');
        row.className = 'my-stats-recent-row';
        const badge = document.createElement('span');
        badge.className = `my-stats-outcome-badge my-stats-outcome-badge--${g.outcome}`;
        badge.textContent = g.outcome.charAt(0).toUpperCase() + g.outcome.slice(1);
        const deckSpan = document.createElement('span');
        deckSpan.className = 'my-stats-recent-deck';
        deckSpan.textContent = g.deck_name;
        const oppSpan = document.createElement('span');
        oppSpan.className = 'my-stats-recent-opp';
        oppSpan.textContent = g.opponent_archetype || '';
        row.appendChild(badge);
        row.appendChild(deckSpan);
        row.appendChild(oppSpan);
        recentListEl.appendChild(row);
      }
    } else {
      recentListEl.textContent = 'No recent games.';
    }
    const recentSection = document.getElementById('myStatsRecentSection');
    if (recentSection) recentSection.hidden = !data.recent?.length;
  }
}

document.addEventListener('DOMContentLoaded', () => {
  if (PHASE >= 9) initMyStats();
});

// ── P9: Draw Odds — hypergeometric land probability analysis ──────────────────

// Exact hypergeometric PMF: P(drawing exactly k lands in hand of size n)
// N = deck size, K = land count, n = hand size, k = target land count
function _hypergeomPMF(N, K, n, k) {
  function logFact(x) {
    if (x <= 1) return 0;
    let s = 0;
    for (let i = 2; i <= x; i++) s += Math.log(i);
    return s;
  }
  function logBinom(a, b) {
    if (b < 0 || b > a) return -Infinity;
    if (b === 0 || b === a) return 0;
    return logFact(a) - logFact(b) - logFact(a - b);
  }
  if (k < 0 || k > Math.min(K, n) || (n - k) > (N - K)) return 0;
  return Math.exp(logBinom(K, k) + logBinom(N - K, n - k) - logBinom(N, n));
}

function _calcDrawOdds(entries) {
  if (!entries || entries.length === 0) return null;
  const totalCards = entries.reduce((s, e) => s + e.qty, 0);
  if (totalCards === 0) return null;
  let landCards = 0;
  let totalCmc  = 0;
  let nonLand   = 0;
  for (const e of entries) {
    const card = _liveCardMap?.get(e.name.toLowerCase());
    if (isLand(card)) {
      landCards += e.qty;
    } else {
      totalCmc += (card?.cmc ?? 0) * e.qty;
      nonLand  += e.qty;
    }
  }
  const avgCmc = nonLand > 0 ? totalCmc / nonLand : 0;

  // Opening hand distribution (7 cards)
  const handSize = 7;
  const dist = [];
  for (let k = 0; k <= handSize; k++) {
    dist.push({ k, p: _hypergeomPMF(totalCards, landCards, handSize, k) });
  }

  // Keepable range: 2–5 lands in opening 7
  const pKeepable = dist.slice(2, 6).reduce((s, d) => s + d.p, 0);

  // Expected lands by turn (7 cards at turn 1, +1 per turn on the draw)
  const turns = [1, 2, 3, 4, 5].map(t => ({
    t,
    expected: (handSize + t) * (landCards / totalCards),
  }));

  // Heuristic: typical land count for the deck size
  const typicalTarget = totalCards >= 90
    ? Math.round(totalCards * 0.38)   // Commander / 100-card
    : Math.round(totalCards * 0.40);  // 60-card standard

  return { totalCards, landCards, avgCmc, dist, pKeepable, turns, typicalTarget };
}

function initDrawOdds() {
  const modal   = document.getElementById('drawOddsModal');
  const closeEl = document.getElementById('drawOddsClose');
  if (!modal) return;

  function openDrawOdds() {
    modal.hidden = false;
    renderDrawOdds();
  }
  function closeDrawOdds() {
    modal.hidden = true;
  }

  if (closeEl) closeEl.addEventListener('click', closeDrawOdds);
  modal.addEventListener('click', e => {
    if (e.target === modal) closeDrawOdds();
  });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && !modal.hidden) closeDrawOdds();
  });

  // Exposed for more-menu handler
  window._openDrawOdds = openDrawOdds;
}

function renderDrawOdds() {
  const emptyEl   = document.getElementById('drawOddsEmpty');
  const contentEl = document.getElementById('drawOddsContent');
  const summaryEl = document.getElementById('drawOddsSummary');
  const tableEl   = document.getElementById('drawOddsTable');
  const keepEl    = document.getElementById('drawOddsKeepable');
  const turnsEl   = document.getElementById('drawOddsTurns');
  const tipEl     = document.getElementById('drawOddsTip');

  const data = _calcDrawOdds(_lastMainEntries);
  if (!data) {
    if (emptyEl)   emptyEl.hidden   = false;
    if (contentEl) contentEl.hidden = true;
    return;
  }
  if (emptyEl)   emptyEl.hidden   = true;
  if (contentEl) contentEl.hidden = false;

  // Summary line
  if (summaryEl) {
    const pct = (data.landCards / data.totalCards * 100).toFixed(0);
    summaryEl.textContent =
      `${data.landCards} lands in ${data.totalCards} cards (${pct}%)`;
  }

  // Distribution bar chart
  if (tableEl) {
    tableEl.innerHTML = '';
    const maxP = Math.max(...data.dist.map(d => d.p), 0.001);
    for (const { k, p } of data.dist) {
      if (p < 0.001 && k > data.landCards) continue;
      const isKeep = k >= 2 && k <= 5;

      const row  = document.createElement('div');
      row.className = 'draw-odds-row' + (isKeep ? ' draw-odds-row--keep' : '');

      const lbl  = document.createElement('span');
      lbl.className   = 'draw-odds-label';
      lbl.textContent = `${k} land${k !== 1 ? 's' : ''}`;

      const wrap = document.createElement('div');
      wrap.className  = 'draw-odds-bar-wrap';
      const fill = document.createElement('div');
      fill.className  = 'draw-odds-bar-fill' + (isKeep ? ' draw-odds-bar-fill--keep' : '');
      fill.style.width = `${(p / maxP * 100).toFixed(1)}%`;
      wrap.appendChild(fill);

      const pctEl = document.createElement('span');
      pctEl.className   = 'draw-odds-pct';
      pctEl.textContent = `${(p * 100).toFixed(1)}%`;

      row.append(lbl, wrap, pctEl);
      tableEl.appendChild(row);
    }
  }

  // Keepable range summary
  if (keepEl) {
    keepEl.textContent =
      `Keepable range (2–5 lands): ${(data.pKeepable * 100).toFixed(1)}%`;
  }

  // Expected by turn
  if (turnsEl) {
    turnsEl.innerHTML = '';
    for (const { t, expected } of data.turns) {
      const row = document.createElement('div');
      row.className = 'draw-odds-turn-row';
      const lbl = document.createElement('span');
      lbl.className   = 'draw-odds-turn-label';
      lbl.textContent = `Turn ${t}`;
      const val = document.createElement('span');
      val.className   = 'draw-odds-turn-val';
      val.textContent = `${expected.toFixed(1)} expected`;
      row.append(lbl, val);
      turnsEl.appendChild(row);
    }
  }

  // Tip: land count vs typical target
  if (tipEl) {
    const delta = data.landCards - data.typicalTarget;
    if (Math.abs(delta) >= 2) {
      const adj = delta > 0
        ? `${Math.abs(delta)} more than`
        : `${Math.abs(delta)} fewer than`;
      tipEl.textContent =
        `Tip: ${data.landCards} lands is ${adj} the typical ` +
        `${data.typicalTarget} for a ${data.totalCards}-card deck.`;
      tipEl.hidden = false;
    } else {
      tipEl.hidden = true;
    }
  }
}

document.addEventListener('DOMContentLoaded', () => {
  if (PHASE >= 9) initDrawOdds();
});

// ── Price Breakdown modal ─────────────────────────────────────────────────────

function _calcPriceBreakdown(entries) {
  const rows = [];
  let totalPriced = 0;
  let unpricedCount = 0;

  for (const e of entries) {
    const card  = _liveCardMap?.get(e.name.toLowerCase());
    const price = parseFloat(card?.prices?.usd ?? '');
    if (isNaN(price)) {
      unpricedCount++;
      rows.push({ name: e.name, qty: e.qty, priceEach: null, lineTotal: 0, card });
    } else {
      const lineTotal = price * e.qty;
      totalPriced += lineTotal;
      rows.push({ name: e.name, qty: e.qty, priceEach: price, lineTotal, card });
    }
  }

  // priced rows desc by line total; unpriced at bottom
  rows.sort((a, b) => {
    if (a.priceEach === null && b.priceEach === null) return 0;
    if (a.priceEach === null) return 1;
    if (b.priceEach === null) return -1;
    return b.lineTotal - a.lineTotal;
  });

  return { rows, totalPriced, unpricedCount };
}

function initPriceBreakdown() {
  const modal    = document.getElementById('priceBreakdownModal');
  if (!modal) return;

  const closeBtn  = document.getElementById('priceBdClose');
  const emptyEl   = document.getElementById('priceBdEmpty');
  const contentEl = document.getElementById('priceBdContent');
  const summaryEl = document.getElementById('priceBdSummary');
  const listEl    = document.getElementById('priceBdList');

  function closePriceBreakdown() {
    modal.hidden = true;
    modal.removeEventListener('click', onBackdrop);
  }

  function onBackdrop(e) { if (e.target === modal) closePriceBreakdown(); }

  closeBtn.addEventListener('click', closePriceBreakdown);

  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && !modal.hidden) closePriceBreakdown();
  });

  function openPriceBreakdown() {
    if (!_lastMainEntries || _lastMainEntries.length === 0) {
      emptyEl.hidden   = false;
      contentEl.hidden = true;
    } else {
      const { rows, totalPriced, unpricedCount } = _calcPriceBreakdown(_lastMainEntries);
      emptyEl.hidden   = true;
      contentEl.hidden = false;

      const pricedCount = rows.filter(r => r.priceEach !== null).length;
      summaryEl.textContent =
        '$' + totalPriced.toFixed(2) + ' total' +
        (unpricedCount > 0
          ? ' · ' + unpricedCount + ' card' + (unpricedCount > 1 ? 's' : '') + ' unpriced'
          : '');

      listEl.innerHTML = '';

      rows.forEach((r, i) => {
        const row = document.createElement('div');
        row.className = 'price-bd-row' +
          (r.priceEach === null ? ' price-bd-row--unpriced' : '') +
          (i < 3 && r.priceEach !== null ? ' price-bd-row--top' : '');
        if (r.priceEach !== null) {
          row.tabIndex = 0;
          row.setAttribute('role', 'button');
          row.setAttribute('aria-label',
            r.qty + 'x ' + r.name + ' — $' + r.lineTotal.toFixed(2) + ' — tap to preview');
        }

        const name = document.createElement('span');
        name.className   = 'price-bd-name';
        name.textContent = r.name;

        const qty = document.createElement('span');
        qty.className   = 'price-bd-qty';
        qty.textContent = r.qty + '×';

        const total = document.createElement('span');
        total.className   = 'price-bd-line-total';
        total.textContent = r.priceEach !== null ? '$' + r.lineTotal.toFixed(2) : '—';

        row.append(name, qty, total);

        if (r.priceEach !== null && r.card) {
          const card = r.card;
          const url  = card.image_uris?.normal || card.image_uris?.large ||
                       card.card_faces?.[0]?.image_uris?.normal || '';
          const handler = () => { closePriceBreakdown(); if (url) showPreview(url, card.name, card); };
          row.addEventListener('click', handler);
          row.addEventListener('keydown', e => {
            if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); handler(); }
          });
        }

        listEl.appendChild(row);
      });

      if (rows.length > 0) {
        const hr = document.createElement('hr');
        hr.className = 'price-bd-divider';
        listEl.appendChild(hr);

        const totalRow = document.createElement('div');
        totalRow.className  = 'price-bd-total-row';
        totalRow.innerHTML  = '<span>Total</span><span>$' + totalPriced.toFixed(2) + '</span>';
        listEl.appendChild(totalRow);

        if (pricedCount > 0) {
          const hint = document.createElement('p');
          hint.className   = 'price-bd-hint';
          hint.textContent = 'Tap a card to preview and find cheaper reprints';
          listEl.appendChild(hint);
        }
      }
    }

    modal.hidden = false;
    modal.addEventListener('click', onBackdrop);
    closeBtn.focus();
  }

  // Exposed for more-menu handler
  window._openPriceBreakdown = openPriceBreakdown;
}

document.addEventListener('DOMContentLoaded', () => {
  if (PHASE >= 9) initPriceBreakdown();
});

// ── Budget Optimizer modal ────────────────────────────────────────────────────

// ── Scryfall waits: timeout + Retry (every network wait can end) ─────────────
// Used by Rulings, Other Printings and the Budget Optimizer. window.
// _SCRYFALL_TIMEOUT_MS overrides the 10s default (tests set it small).
function _scryfallTimeoutMs() {
  return window._SCRYFALL_TIMEOUT_MS || 10000;
}

// GET `url` as JSON. Rejects on timeout, network failure or non-2xx.
async function _fetchScryfallJson(url) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), _scryfallTimeoutMs());
  try {
    const r = await fetch(url, { signal: ctrl.signal });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return await r.json();
  } finally {
    clearTimeout(timer);
  }
}

// Load-on-demand button inside `body`. Click loads `url`; on success
// onLoaded(data[]) paints the result. On timeout/failure the body shows
// "Could not load <noun>." and a Retry button. isStale() true = the user
// left, so nothing is painted.
function _mountScryfallLoader({ body, btnClass, errClass, label, noun, url,
                                onLoaded, isStale }) {
  function mount(failed) {
    body.innerHTML = '';
    if (failed) {
      const err = document.createElement('div');
      err.className = errClass;
      err.textContent = 'Could not load ' + noun + '.';
      body.appendChild(err);
    }
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = btnClass;
    btn.textContent = failed ? 'Retry' : label;
    body.appendChild(btn);

    btn.addEventListener('click', async (e) => {
      e.stopPropagation(); // don't dismiss the preview overlay
      if (isStale()) return;
      btn.disabled = true;
      btn.textContent = 'Loading…';
      try {
        const j = await _fetchScryfallJson(url);
        if (isStale()) return;
        onLoaded(j.data || []);
      } catch {
        if (isStale()) return;
        mount(true);
      }
    });
  }
  mount(false);
}

// Fetch printings for a card (uses shared _printingsCache). Throws on
// timeout or failure so the caller can offer Retry.
async function _fetchPrintingsForOptimizer(cardName) {
  if (_printingsCache.has(cardName)) {
    return _printingsCache.get(cardName);
  }
  const q = encodeURIComponent('!"' + cardName + '"');
  const j = await _fetchScryfallJson(
    'https://api.scryfall.com/cards/search?q=' + q +
    '&unique=prints&order=usd&format=json'
  );
  const prints = j.data || [];
  _printingsCache.set(cardName, prints);
  return prints;
}

function initBudgetOptimizer() {
  const modal    = document.getElementById('budgetOptimizerModal');
  if (!modal) return;

  const closeBtn  = document.getElementById('budgetOptClose');
  const findBtn   = document.getElementById('budgetOptFindBtn');
  const inputEl   = document.getElementById('budgetOptInput');
  const statusEl  = document.getElementById('budgetOptStatus');
  const resultsEl = document.getElementById('budgetOptResults');
  const emptyEl   = document.getElementById('budgetOptEmpty');

  let _abortAnalysis = false;
  let _runId = 0;   // bumped on every search/open/close: stale loops exit

  function closeBudgetOptimizer() {
    _abortAnalysis = true;
    _runId++;
    modal.hidden = true;
    modal.removeEventListener('click', onBackdrop);
  }

  function onBackdrop(e) { if (e.target === modal) closeBudgetOptimizer(); }

  if (closeBtn) closeBtn.addEventListener('click', closeBudgetOptimizer);
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && !modal.hidden) closeBudgetOptimizer();
  });

  if (findBtn) findBtn.addEventListener('click', async () => {
    const rawBudget = inputEl ? parseFloat(inputEl.value) : NaN;

    if (isNaN(rawBudget) || rawBudget <= 0) {
      if (statusEl) { statusEl.textContent = 'Enter a positive budget amount.'; statusEl.hidden = false; }
      return;
    }

    if (!_lastMainEntries || _lastMainEntries.length === 0) {
      if (emptyEl) { emptyEl.hidden = false; emptyEl.textContent = 'No deck loaded. Paste a decklist first.'; }
      if (resultsEl) { resultsEl.hidden = true; }
      if (statusEl) { statusEl.hidden = true; }
      return;
    }

    findBtn.disabled = true;
    _abortAnalysis = false;
    const runId = ++_runId;
    if (emptyEl)   { emptyEl.hidden = true; }
    if (resultsEl) { resultsEl.innerHTML = ''; resultsEl.hidden = true; }
    if (statusEl)  { statusEl.textContent = 'Checking reprints…'; statusEl.hidden = false; }

    const { rows, totalPriced } = _calcPriceBreakdown(_lastMainEntries);
    const pricedRows = rows.filter(r => r.priceEach !== null && r.priceEach > 0);

    const swaps = [];
    let analyzed = 0;

    for (const row of pricedRows) {
      if (_abortAnalysis || runId !== _runId) break;
      analyzed++;
      if (statusEl) {
        statusEl.textContent = 'Checking reprints… ' + analyzed + ' / ' + pricedRows.length;
      }

      const wasCached = _printingsCache.has(row.name);
      let prints;
      try {
        prints = await _fetchPrintingsForOptimizer(row.name);
      } catch {
        if (_abortAnalysis || runId !== _runId) return;
        findBtn.disabled = false;
        if (statusEl) {
          statusEl.textContent = 'Could not load printings for ' + row.name + '. ';
          const retry = document.createElement('button');
          retry.type = 'button';
          retry.className = 'budget-opt-retry-btn';
          retry.textContent = 'Retry';
          retry.addEventListener('click', () => findBtn.click());
          statusEl.appendChild(retry);
          statusEl.hidden = false;
        }
        return;
      }
      if (_abortAnalysis || runId !== _runId) break;

      // Find cheapest Arena-legal printing with a valid USD price
      const cheapest = prints.find(p => {
        const usd = parseFloat(p.prices?.usd ?? '');
        return !isNaN(usd) && usd > 0;
      });

      if (!cheapest) continue;
      const cheapestPrice = parseFloat(cheapest.prices.usd);
      const savings = (row.priceEach - cheapestPrice) * row.qty;
      if (savings > 0.01) {
        swaps.push({
          name:         row.name,
          qty:          row.qty,
          currentPrice: row.priceEach,
          cheapestPrice,
          setName:      cheapest.set_name || '',
          year:         cheapest.released_at ? cheapest.released_at.slice(0, 4) : '',
          savings,
        });
      }

      if (!wasCached) {
        // polite delay between fresh Scryfall fetches
        await new Promise(res => setTimeout(res, 80));
      }
    }

    if (_abortAnalysis || runId !== _runId) return;
    findBtn.disabled = false;
    if (statusEl) { statusEl.hidden = true; }

    // Sort swaps by savings descending
    swaps.sort((a, b) => b.savings - a.savings);

    const totalSavings = swaps.reduce((s, r) => s + r.savings, 0);
    const optimizedTotal = totalPriced - totalSavings;

    if (swaps.length === 0) {
      if (emptyEl) {
        emptyEl.hidden = false;
        emptyEl.textContent = totalPriced <= rawBudget
          ? 'Your deck is already under $' + rawBudget.toFixed(2) +
            ' ($' + totalPriced.toFixed(2) + ' total).'
          : 'No cheaper reprints found. Current price: $' + totalPriced.toFixed(2) + '.';
      }
      return;
    }

    if (emptyEl) { emptyEl.hidden = true; }

    const summaryDiv = document.createElement('div');
    summaryDiv.className = 'budget-opt-summary';
    if (optimizedTotal <= rawBudget) {
      summaryDiv.textContent =
        'You can reach your $' + rawBudget.toFixed(2) + ' budget by swapping ' +
        swaps.length + ' card' + (swaps.length > 1 ? 's' : '') +
        '. Save $' + totalSavings.toFixed(2) + ' → $' + optimizedTotal.toFixed(2) + ' total.';
    } else {
      summaryDiv.textContent =
        'Swapping ' + swaps.length + ' card' + (swaps.length > 1 ? 's' : '') +
        ' saves $' + totalSavings.toFixed(2) + '. New total: $' + optimizedTotal.toFixed(2) +
        ' (target: $' + rawBudget.toFixed(2) + ').';
    }
    resultsEl.appendChild(summaryDiv);

    const listEl = document.createElement('div');
    listEl.className = 'budget-opt-list';

    swaps.forEach(swap => {
      const swapRow = document.createElement('div');
      swapRow.className = 'budget-opt-swap-row';

      const nameEl = document.createElement('span');
      nameEl.className   = 'budget-opt-name';
      nameEl.textContent = swap.qty > 1 ? swap.qty + '× ' + swap.name : swap.name;

      const detailEl = document.createElement('span');
      detailEl.className = 'budget-opt-detail';
      const setLabel = swap.year ? swap.setName + ' (' + swap.year + ')' : swap.setName;
      detailEl.textContent = '$' + swap.currentPrice.toFixed(2) +
        ' → ' + setLabel + ' $' + swap.cheapestPrice.toFixed(2);

      const saveEl = document.createElement('span');
      saveEl.className   = 'budget-opt-save';
      saveEl.textContent = '−$' + swap.savings.toFixed(2);

      swapRow.append(nameEl, detailEl, saveEl);
      listEl.appendChild(swapRow);
    });

    resultsEl.appendChild(listEl);

    const hintEl = document.createElement('p');
    hintEl.className   = 'budget-opt-hint';
    hintEl.textContent = 'All are reprints of the same card — functionally identical for Arena play.';
    resultsEl.appendChild(hintEl);

    resultsEl.hidden = false;
  });

  function openBudgetOptimizer() {
    _abortAnalysis = false;
    _runId++;
    if (inputEl)   { inputEl.value = ''; }
    if (statusEl)  { statusEl.hidden = true; }
    if (resultsEl) { resultsEl.innerHTML = ''; resultsEl.hidden = true; }
    if (emptyEl)   { emptyEl.hidden = true; }
    if (findBtn)   { findBtn.disabled = false; }
    modal.hidden = false;
    modal.addEventListener('click', onBackdrop);
    if (inputEl) inputEl.focus();
  }

  window._openBudgetOptimizer = openBudgetOptimizer;
}

document.addEventListener('DOMContentLoaded', () => {
  if (PHASE >= 9) initBudgetOptimizer();
});

// ── Deck Version History — Phase 1 ───────────────────────────────────────────

(function initDeckHistory() {
  // State
  let _historyDeckId = null;
  let _historyBranch = 'main';
  let _historyPage   = 1;
  let _expandedCId   = null;

  // ── Helpers ───────────────────────────────────────────────────────────────

  function fmtDate(epochSecs) {
    const d = new Date(epochSecs * 1000);
    return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  }

  function getDiffSummary(decklistA, decklistB) {
    // Client-side diff for the commit dialog preview
    const parse = text => {
      const counts = new Map();
      let inMain = false;
      for (const raw of text.split('\n')) {
        const t = raw.trim();
        if (!t) continue;
        const up = t.toUpperCase();
        if (up === 'DECK' || up === 'MAIN') { inMain = true; continue; }
        if (up === 'SIDEBOARD' || up === 'COMMANDER') { inMain = false; continue; }
        if (!inMain) continue;
        const m = t.match(/^(\d+)\s+(.+?)(?:\s+\([A-Za-z0-9]+\))?(?:\s+\d+)?$/);
        if (!m) continue;
        counts.set(m[2].trim(), (counts.get(m[2].trim()) ?? 0) + parseInt(m[1], 10));
      }
      return counts;
    };
    const a = parse(decklistA || ''), b = parse(decklistB || '');
    const parts = [];
    const all = new Set([...a.keys(), ...b.keys()]);
    for (const name of all) {
      const qa = a.get(name) ?? 0, qb = b.get(name) ?? 0;
      if (qa === qb) continue;
      if (qa === 0) parts.push(`+${qb} ${name}`);
      else if (qb === 0) parts.push(`-${qa} ${name}`);
      else parts.push(`${name} ${qa}→${qb}`);
    }
    return parts.slice(0, 6).join(', ') + (parts.length > 6 ? `, +${parts.length - 6} more` : '');
  }

  function renderDiff(diff) {
    const lines = [];
    for (const e of (diff.added   ?? [])) lines.push(`<span class="history-commit-diff-added">+${e.count} ${e.name}</span>`);
    for (const e of (diff.removed ?? [])) lines.push(`<span class="history-commit-diff-removed">-${e.count} ${e.name}</span>`);
    for (const e of (diff.changed ?? [])) lines.push(`<span class="history-commit-diff-changed">${e.name} ${e.from}→${e.to}</span>`);
    if (!lines.length) return '<span style="color:var(--muted)">No mainboard changes</span>';
    return lines.join('<br>');
  }

  // ── Open history panel ───────────────────────────────────────────────────

  async function openHistoryPanel(deckId) {
    if (!deckId) {
      alert('Load a cloud deck first to view its history.');
      return;
    }
    _historyDeckId = deckId;
    _historyBranch = 'main';
    _historyPage   = 1;
    _expandedCId   = null;
    // Reset matchups state
    _matchupsVisible = false;
    const statsBtn = document.getElementById('historyStatsBtn');
    if (statsBtn) statsBtn.classList.remove('active');
    const matchupsRow = document.getElementById('historyMatchupsRow');
    if (matchupsRow) { matchupsRow.hidden = true; matchupsRow.innerHTML = ''; }
    // Reset performance state
    _performanceVisible = false;
    const perfBtn = document.getElementById('historyPerfBtn');
    if (perfBtn) perfBtn.classList.remove('active');
    const perfRow = document.getElementById('historyPerfRow');
    if (perfRow) { perfRow.hidden = true; perfRow.innerHTML = ''; }
    // Reset log state
    _logVisible = false;
    const logBtn = document.getElementById('historyLogBtn');
    if (logBtn) logBtn.classList.remove('active');
    const logRow = document.getElementById('historyLogRow');
    if (logRow) { logRow.hidden = true; logRow.innerHTML = ''; }
    // Expose deckId for graph button (Phase 2)
    const panelEl = document.getElementById('historyPanel');
    if (panelEl) panelEl.dataset.deckId = deckId;
    _modalStore.openModal('historyPanel', null);
    await loadHistoryPage(true);
    // Also load branch list to get active branch
    await refreshBranchRow();
  }

  async function refreshBranchRow() {
    try {
      const data = await apiCall(`/api/decks/${_historyDeckId}/branches`).then(r => r.json());
      const active = data.activeBranch ?? 'main';
      _historyBranch = active;
      const btn = document.getElementById('historyBranchBtn');
      if (btn) btn.textContent = active;
    } catch { /* non-fatal */ }
  }

  async function loadHistoryPage(reset) {
    const listEl = document.getElementById('historyCommitList');
    if (!listEl) return;
    if (reset) { listEl.innerHTML = '<div style="padding:16px;color:var(--muted)">Loading…</div>'; }
    try {
      const r    = await apiCall(`/api/decks/${_historyDeckId}/commits?branch=${encodeURIComponent(_historyBranch)}&page=${_historyPage}&pageSize=20`);
      if (!r.ok) throw new Error(r.error);
      const data = await r.json();
      const commits = data.commits ?? [];
      if (reset) listEl.innerHTML = '';
      for (const c of commits) {
        listEl.appendChild(buildCommitRow(c));
      }
      if (!commits.length && reset) {
        listEl.innerHTML = '<div style="padding:16px;color:var(--muted)">No commits yet.</div>';
      }
      const loadMoreEl = document.getElementById('historyLoadMore');
      if (loadMoreEl) loadMoreEl.hidden = commits.length < 20;
    } catch (e) {
      if (reset) listEl.innerHTML = `<div style="padding:16px;color:#ef4444">Failed to load history.</div>`;
    }
  }

  function buildCommitRow(c) {
    const row = document.createElement('div');
    row.className = 'history-commit-row';
    row.dataset.cid = c.id;

    const top = document.createElement('div');
    top.className = 'history-commit-top';

    const hashEl = document.createElement('span');
    hashEl.className = 'history-commit-hash';
    hashEl.textContent = c.shortHash;

    const msgEl = document.createElement('span');
    msgEl.className = 'history-commit-msg-text';
    msgEl.textContent = c.message;

    const dateEl = document.createElement('span');
    dateEl.className = 'history-commit-date';
    dateEl.textContent = fmtDate(c.createdAt);

    top.append(hashEl, msgEl, dateEl);
    row.appendChild(top);

    const detail = document.createElement('div');
    detail.className = 'history-commit-detail';
    detail.hidden = true;
    row.appendChild(detail);

    row.addEventListener('click', async () => {
      if (_expandedCId === c.id) {
        _expandedCId = null;
        detail.hidden = true;
        row.classList.remove('expanded');
        return;
      }
      _expandedCId = c.id;
      row.classList.add('expanded');
      detail.hidden = false;
      detail.innerHTML = '<span style="color:var(--muted)">Loading…</span>';
      try {
        const [diffRes, resultsRes] = await Promise.all([
          apiCall(`/api/decks/${_historyDeckId}/commits/${c.id}/diff`),
          apiCall(`/api/decks/${_historyDeckId}/commits/${c.id}/results`),
        ]);
        if (!diffRes.ok) throw new Error(diffRes.error);
        const diff    = await diffRes.json();
        const resData = resultsRes.ok ? await resultsRes.json() : null;

        detail.innerHTML = renderDiff(diff);

        // Win/loss tally (Phase 2)
        if (resData && (resData.wins || resData.losses || resData.draws)) {
          const tally = document.createElement('div');
          tally.className = 'history-commit-wl-tally';
          tally.dataset.cid = c.id;
          tally.innerHTML = _renderWinRateBadge(resData.wins, resData.losses, resData.draws);
          detail.appendChild(tally);
        } else {
          const tally = document.createElement('div');
          tally.className = 'history-commit-wl-tally';
          tally.dataset.cid = c.id;
          detail.appendChild(tally);
        }

        const btnRow = document.createElement('div');
        btnRow.className = 'history-commit-btn-row';

        // Checkout
        const checkoutBtn = document.createElement('button');
        checkoutBtn.className = 'btn-ghost';
        checkoutBtn.textContent = 'Checkout';
        checkoutBtn.addEventListener('click', async (ev) => {
          ev.stopPropagation();
          checkoutBtn.disabled = true;
          checkoutBtn.textContent = 'Checking out…';
          try {
            const cr = await apiCall(`/api/decks/${_historyDeckId}/checkout`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ commitId: c.id }),
            });
            if (cr.ok) {
              const cd = await cr.json();
              const text = cd.decklist ?? '';
              _modalStore.closeModal();
              if (text) _deckHost.apply(text);
            } else {
              const err = await cr.json().catch(() => ({}));
              checkoutBtn.disabled = false;
              checkoutBtn.textContent = err.error === 'already at this commit' ? 'Already here' : 'Checkout';
            }
          } catch { checkoutBtn.disabled = false; checkoutBtn.textContent = 'Checkout'; }
        });

        // Record game (Phase 2)
        const recordBtn = document.createElement('button');
        recordBtn.className = 'btn-ghost';
        recordBtn.id = `recordGameBtn-${c.id}`;
        recordBtn.textContent = 'Record game';
        recordBtn.addEventListener('click', (ev) => {
          ev.stopPropagation();
          _openRecordGameForm(_historyDeckId, c.id, detail);
        });

        btnRow.append(checkoutBtn, recordBtn);
        detail.appendChild(btnRow);
      } catch {
        detail.innerHTML = '<span style="color:#ef4444">Failed to load.</span>';
      }
    });

    return row;
  }

  // ── Commit dialog ────────────────────────────────────────────────────────

  async function openCommitDialog() {
    if (!_deckHost.deckId()) {
      alert('Load a cloud deck first to commit it.');
      return;
    }
    const msgInput  = document.getElementById('commitMessageInput');
    const statusEl  = document.getElementById('commitStatus');
    const diffSumEl = document.getElementById('commitDiffSummary');
    if (msgInput)  msgInput.value = '';
    if (statusEl)  { statusEl.hidden = true; statusEl.textContent = ''; }
    if (diffSumEl) diffSumEl.textContent = '';

    // Show a quick diff summary in the dialog
    try {
      const r = await apiCall(`/api/decks/${_deckHost.deckId()}/commits?branch=main&page=1&pageSize=1`);
      const data = await r.json();
      const head = data.commits?.[0];
      if (head) {
        const curText = _deckHost.text();
        const summary = getDiffSummary(head.decklist ?? '', curText);
        if (diffSumEl) diffSumEl.textContent = summary || 'No changes vs HEAD';
      }
    } catch { /* non-fatal */ }

    _modalStore.openModal('commitDeckDialog', () => {
      document.getElementById('commitMessageInput')?.focus();
    });
  }

  async function runCommit() {
    if (!_deckHost.deckId()) return;
    const msgInput  = document.getElementById('commitMessageInput');
    const statusEl  = document.getElementById('commitStatus');
    const confirmBtn = document.getElementById('commitConfirmBtn');
    const message   = msgInput?.value.trim() ?? '';
    const decklist  = _deckHost.text();
    if (confirmBtn) { confirmBtn.disabled = true; confirmBtn.textContent = 'Committing…'; }
    if (statusEl)   { statusEl.hidden = true; }
    try {
      const r = await apiCall(`/api/decks/${_deckHost.deckId()}/commits`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: message || undefined, decklist }),
      });
      if (r.ok) {
        _modalStore.closeModal();
      } else {
        const err = await r.json().catch(() => ({}));
        if (statusEl) {
          statusEl.textContent = err.error === 'nothing changed' ? 'Nothing changed.' : (err.error ?? 'Failed');
          statusEl.hidden = false;
        }
      }
    } catch {
      if (statusEl) { statusEl.textContent = 'Network error.'; statusEl.hidden = false; }
    } finally {
      if (confirmBtn) { confirmBtn.disabled = false; confirmBtn.textContent = 'Commit'; }
    }
  }

  async function runAiDraft() {
    if (!_deckHost.deckId()) return;
    const btn     = document.getElementById('commitAiDraftBtn');
    const msgInput = document.getElementById('commitMessageInput');
    if (btn) { btn.disabled = true; btn.textContent = 'Drafting…'; }
    try {
      const decklist = _deckHost.text();
      const r = await apiCall(`/api/decks/${_deckHost.deckId()}/commits/draft-message`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ decklist }),
      });
      const data = await r.json();
      if (msgInput && data.message) msgInput.value = data.message;
    } catch { /* non-fatal */ }
    finally {
      if (btn) { btn.disabled = false; btn.textContent = 'AI draft'; }
    }
  }

  // ── Branch sheet ─────────────────────────────────────────────────────────

  async function openBranchSheet() {
    if (!_historyDeckId) return;
    _modalStore.openModal('branchSheet', null);
    await loadBranchSheet();
  }

  async function loadBranchSheet() {
    const listEl = document.getElementById('branchList');
    if (!listEl || !_historyDeckId) return;
    listEl.innerHTML = '<div style="padding:16px;color:var(--muted)">Loading…</div>';
    try {
      const r    = await apiCall(`/api/decks/${_historyDeckId}/branches`);
      if (!r.ok) throw new Error(r.error);
      const data = await r.json();
      listEl.innerHTML = '';
      for (const br of (data.branches ?? [])) {
        const row = document.createElement('div');
        row.className = 'history-branch-sheet-row';

        const dot = document.createElement('span');
        dot.className = 'history-branch-active-dot';
        dot.hidden = !br.isActive;

        const nameEl = document.createElement('span');
        nameEl.className = 'history-branch-sheet-name';
        nameEl.textContent = br.name;

        const actLabel = document.createElement('span');
        actLabel.className = 'history-branch-active-label';
        actLabel.textContent = br.isActive ? 'active' : '';

        row.append(dot, nameEl, actLabel);

        if (!br.isActive) {
          // Switch to this branch on click
          row.addEventListener('click', async () => {
            try {
              // Switch by updating active_branch on the deck (via PUT /api/decks/:id)
              const sr = await apiCall(`/api/decks/${_historyDeckId}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ active_branch: br.name }),
              });
              if (sr.ok) {
                const sd = await sr.json();
                // Load the branch HEAD decklist into the editor
                const text = sd.decklist ?? sd.text ?? '';
                if (text) _deckHost.apply(text);
              }
              _historyBranch = br.name;
              _historyPage   = 1;
              _modalStore.closeModal();
              // Re-open history with new branch
              _modalStore.openModal('historyPanel', null);
              await loadHistoryPage(true);
              await refreshBranchRow();
            } catch { /* non-fatal */ }
          });

          // Delete button (not shown for active branch)
          const delBtn = document.createElement('button');
          delBtn.className = 'history-branch-del-btn';
          delBtn.setAttribute('aria-label', 'Delete branch ' + br.name);
          delBtn.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>';
          delBtn.addEventListener('click', async (ev) => {
            ev.stopPropagation();
            try {
              const r = await apiCall(`/api/decks/${_historyDeckId}/branches/${encodeURIComponent(br.name)}`, { method: 'DELETE' });
              if (r.ok) await loadBranchSheet();
            } catch { /* non-fatal */ }
          });
          row.appendChild(delBtn);
        }
        listEl.appendChild(row);
      }
    } catch {
      listEl.innerHTML = '<div style="padding:16px;color:#ef4444">Failed to load branches.</div>';
    }
  }

  // ── New branch dialog ────────────────────────────────────────────────────

  function openNewBranchDialog() {
    const input  = document.getElementById('newBranchNameInput');
    const status = document.getElementById('newBranchStatus');
    if (input)  input.value = '';
    if (status) { status.hidden = true; status.textContent = ''; }
    _modalStore.openModal('newBranchDialog', () => input?.focus());
  }

  async function runCreateBranch() {
    if (!_historyDeckId) return;
    const input   = document.getElementById('newBranchNameInput');
    const statusEl = document.getElementById('newBranchStatus');
    const btn     = document.getElementById('newBranchConfirmBtn');
    const name    = input?.value.trim() ?? '';
    if (!name) return;
    if (btn) { btn.disabled = true; btn.textContent = 'Creating…'; }
    try {
      const r = await apiCall(`/api/decks/${_historyDeckId}/branches`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name }),
      });
      if (r.ok) {
        _modalStore.closeModal();
      } else {
        const err = await r.json().catch(() => ({}));
        if (statusEl) { statusEl.textContent = err.error ?? 'Failed'; statusEl.hidden = false; }
      }
    } catch {
      if (statusEl) { statusEl.textContent = 'Network error.'; statusEl.hidden = false; }
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = 'Create'; }
    }
  }

  // ── Wire up after DOMContentLoaded ───────────────────────────────────────

  // Commit button in toolbar
  const commitBtn = document.getElementById('deckCommitBtn');
  if (commitBtn) commitBtn.addEventListener('click', openCommitDialog);

  // History button in toolbar
  const historyBtn = document.getElementById('deckHistoryBtn');
  if (historyBtn) historyBtn.addEventListener('click', () => openHistoryPanel(_deckHost.deckId()));

  // Commit dialog buttons
  const commitConfirm = document.getElementById('commitConfirmBtn');
  const commitCancel  = document.getElementById('commitCancelBtn');
  const commitClose   = document.getElementById('commitDeckClose');
  const aiDraftBtn    = document.getElementById('commitAiDraftBtn');
  const commitDialog  = document.getElementById('commitDeckDialog');
  if (commitConfirm) commitConfirm.addEventListener('click', runCommit);
  if (commitCancel)  commitCancel.addEventListener('click', () => _modalStore.closeModal());
  if (commitClose)   commitClose.addEventListener('click', () => _modalStore.closeModal());
  if (aiDraftBtn)    aiDraftBtn.addEventListener('click', runAiDraft);
  if (commitDialog)  commitDialog.addEventListener('click', e => { if (e.target === commitDialog) _modalStore.closeModal(); });

  // History panel buttons
  const historyClose   = document.getElementById('historyPanelClose');
  const historyPanel   = document.getElementById('historyPanel');
  const branchBtn      = document.getElementById('historyBranchBtn');
  const newBranchBtn   = document.getElementById('historyNewBranchBtn');
  const loadMoreBtn    = document.getElementById('historyLoadMoreBtn');
  if (historyClose)   historyClose.addEventListener('click', () => _modalStore.closeModal());
  if (historyPanel)   historyPanel.addEventListener('click', e => { if (e.target === historyPanel) _modalStore.closeModal(); });
  if (branchBtn)      branchBtn.addEventListener('click', (e) => { e.stopPropagation(); openBranchSheet(); });
  if (newBranchBtn)   newBranchBtn.addEventListener('click', (e) => { e.stopPropagation(); openNewBranchDialog(); });
  if (loadMoreBtn)    loadMoreBtn.addEventListener('click', async () => { _historyPage++; await loadHistoryPage(false); });

  // Branch sheet buttons
  const branchClose = document.getElementById('branchSheetClose');
  const branchSheet = document.getElementById('branchSheet');
  if (branchClose) branchClose.addEventListener('click', () => _modalStore.closeModal());
  if (branchSheet) branchSheet.addEventListener('click', e => { if (e.target === branchSheet) _modalStore.closeModal(); });

  // New branch dialog buttons
  const newBranchCancel  = document.getElementById('newBranchCancelBtn');
  const newBranchConfirm = document.getElementById('newBranchConfirmBtn');
  const newBranchClose   = document.getElementById('newBranchClose');
  const newBranchDialog  = document.getElementById('newBranchDialog');
  if (newBranchCancel)  newBranchCancel.addEventListener('click',  () => _modalStore.closeModal());
  if (newBranchConfirm) newBranchConfirm.addEventListener('click', runCreateBranch);
  if (newBranchClose)   newBranchClose.addEventListener('click',   () => _modalStore.closeModal());
  if (newBranchDialog)  newBranchDialog.addEventListener('click',  e => { if (e.target === newBranchDialog) _modalStore.closeModal(); });

  // Expose openHistoryPanel so cloud deck rows can call it
  window._openDeckHistory = openHistoryPanel;
  window._openDeckCommit  = openCommitDialog;
})();

// ── Deck Version History — Phase 2 ───────────────────────────────────────────
// Win-rate display, record-game form, commit graph, versioned share links.

/** Render a compact W/L/D badge string. */
function _renderWinRateBadge(wins, losses, draws) {
  if (!wins && !losses && !draws) return '';
  const total = wins + losses + draws;
  const pct   = total ? Math.round((wins / total) * 100) : 0;
  const parts = [];
  if (wins)   parts.push(`<span class="wl-win">${wins}W</span>`);
  if (losses) parts.push(`<span class="wl-loss">${losses}L</span>`);
  if (draws)  parts.push(`<span class="wl-draw">${draws}D</span>`);
  return `<span class="wl-badge">${parts.join(' ')} <span class="wl-pct">${pct}%</span></span>`;
}

/** Open an inline record-game form inside a commit detail element. */
function _openRecordGameForm(deckId, commitId, detailEl) {
  // Remove any existing form
  const existing = detailEl.querySelector('.record-game-form');
  if (existing) { existing.remove(); return; }

  const form = document.createElement('div');
  form.className = 'record-game-form';
  form.setAttribute('role', 'group');
  form.setAttribute('aria-label', 'Record a game');

  form.innerHTML =
    '<div class="record-game-title">Record a game</div>' +
    '<div class="record-game-outcomes">' +
    '  <button class="record-outcome-btn" data-outcome="win">Win</button>' +
    '  <button class="record-outcome-btn" data-outcome="loss">Loss</button>' +
    '  <button class="record-outcome-btn" data-outcome="draw">Draw</button>' +
    '</div>' +
    '<input class="record-game-opp" id="recordOppInput-' + commitId + '"' +
    '  type="text" placeholder="Opponent archetype (optional)"' +
    '  style="font-size:16px" maxlength="100" />' +
    '<div class="record-game-actions">' +
    '  <button class="btn-ghost record-game-cancel">Cancel</button>' +
    '  <button class="btn-primary record-game-save" disabled>Save</button>' +
    '</div>' +
    '<div class="record-game-status" hidden></div>';

  let selectedOutcome = null;

  const outcomeBtns = form.querySelectorAll('.record-outcome-btn');
  outcomeBtns.forEach(btn => {
    btn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      outcomeBtns.forEach(b => b.classList.remove('selected'));
      btn.classList.add('selected');
      selectedOutcome = btn.dataset.outcome;
      form.querySelector('.record-game-save').disabled = false;
    });
  });

  form.querySelector('.record-game-cancel').addEventListener('click', (ev) => {
    ev.stopPropagation();
    form.remove();
  });

  form.querySelector('.record-game-save').addEventListener('click', async (ev) => {
    ev.stopPropagation();
    if (!selectedOutcome) return;
    const saveBtn   = form.querySelector('.record-game-save');
    const statusEl  = form.querySelector('.record-game-status');
    const oppInput  = form.querySelector('.record-game-opp');
    saveBtn.disabled = true;
    saveBtn.textContent = 'Saving…';
    try {
      const r = await apiCall(`/api/decks/${deckId}/results`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          commitId: commitId,
          outcome:  selectedOutcome,
          opponentArchetype: oppInput.value.trim() || undefined,
        }),
      });
      if (r.ok) {
        const data = await r.json();
        // Refresh tally
        const tallyEl = detailEl.querySelector(`.history-commit-wl-tally[data-cid="${commitId}"]`);
        if (tallyEl) {
          tallyEl.innerHTML = _renderWinRateBadge(data.wins, data.losses, data.draws);
        }
        form.remove();
      } else {
        const err = await r.json().catch(() => ({}));
        statusEl.textContent = err.error ?? 'Failed to save.';
        statusEl.hidden = false;
        saveBtn.disabled = false;
        saveBtn.textContent = 'Save';
      }
    } catch {
      statusEl.textContent = 'Network error.';
      statusEl.hidden = false;
      saveBtn.disabled = false;
      saveBtn.textContent = 'Save';
    }
  });

  detailEl.appendChild(form);
  form.querySelector('.record-game-opp')?.focus();
}

// ── Commit graph ──────────────────────────────────────────────────────────────

/** Build a commit graph SVG for the history panel.
 *  Accepts an array of commits (all branches) sorted newest-first per branch.
 *  Returns an SVG element showing branches as vertical lanes with circles. */
function _buildCommitGraphSvg(commits, branches) {
  const LANE_W = 36, ROW_H = 32, R = 6, PAD_L = 18, PAD_T = 16;

  // Assign lanes to branches (main first, then alphabetical)
  const branchNames = ['main', ...branches.filter(b => b !== 'main').sort()];
  const laneOf = {};
  branchNames.forEach((b, i) => { laneOf[b] = i; });
  const lanes = branchNames.length;

  // Build rows: one per commit, ordered by created_at desc across all branches
  const sorted = [...commits].sort((a, b) => b.createdAt - a.createdAt);
  const rowOf  = {}; sorted.forEach((c, i) => { rowOf[c.id] = i; });

  const W = PAD_L * 2 + lanes * LANE_W;
  const H = PAD_T * 2 + sorted.length * ROW_H;

  const svgNS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(svgNS, 'svg');
  svg.setAttribute('width', W);
  svg.setAttribute('height', H);
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.setAttribute('aria-label', 'Commit graph');
  svg.classList.add('commit-graph-svg');
  svg.id = 'commitGraph';

  const cx = lane => PAD_L + lane * LANE_W + LANE_W / 2;
  const cy = row  => PAD_T + row  * ROW_H + ROW_H / 2;

  // Draw parent→child edges
  for (const c of sorted) {
    if (!c.parentId) continue;
    const parentRow = rowOf[c.parentId];
    if (parentRow === undefined) continue;
    const lane = laneOf[c.branchName] ?? 0;
    const pCommit = sorted.find(x => x.id === c.parentId);
    const pLane   = pCommit ? (laneOf[pCommit.branchName] ?? 0) : lane;

    const line = document.createElementNS(svgNS, 'line');
    line.setAttribute('x1', cx(lane));
    line.setAttribute('y1', cy(rowOf[c.id]));
    line.setAttribute('x2', cx(pLane));
    line.setAttribute('y2', cy(parentRow));
    line.setAttribute('stroke', 'var(--border)');
    line.setAttribute('stroke-width', '2');
    svg.appendChild(line);
  }

  // Draw commit circles + tooltips
  const COLORS = ['#6366f1','#22c55e','#f59e0b','#ec4899','#06b6d4','#8b5cf6'];
  for (const c of sorted) {
    const lane = laneOf[c.branchName] ?? 0;
    const row  = rowOf[c.id];
    const color = COLORS[lane % COLORS.length];

    const circle = document.createElementNS(svgNS, 'circle');
    circle.setAttribute('cx', cx(lane));
    circle.setAttribute('cy', cy(row));
    circle.setAttribute('r', R);
    circle.setAttribute('fill', color);
    circle.setAttribute('stroke', 'var(--bg)');
    circle.setAttribute('stroke-width', '2');

    const title = document.createElementNS(svgNS, 'title');
    title.textContent = `${c.shortHash} ${c.branchName}: ${c.message}`;
    circle.appendChild(title);
    svg.appendChild(circle);
  }

  return svg;
}

/** Open or toggle the graph panel. */
async function _openCommitGraph(deckId) {
  const existing = document.getElementById('commitGraphPanel');
  if (existing) { existing.remove(); return; }

  const historyContent = document.getElementById('historyCommitList')?.parentElement;
  if (!historyContent) return;

  const panel = document.createElement('div');
  panel.id = 'commitGraphPanel';
  panel.className = 'commit-graph-panel';
  panel.innerHTML = '<div style="padding:12px;color:var(--muted)">Loading graph…</div>';
  historyContent.insertBefore(panel, historyContent.firstChild);

  try {
    // Fetch all branches, then commits per branch
    const brData   = await apiCall(`/api/decks/${deckId}/branches`).then(r => r.json());
    const branches = (brData.branches ?? []).map(b => b.name);
    if (branches.length === 0) { panel.innerHTML = '<div style="padding:12px;color:var(--muted)">No history.</div>'; return; }

    // Fetch commits for each branch (page 1, 20 each)
    const perBranch = await Promise.all(
      branches.map(b =>
        apiCall(`/api/decks/${deckId}/commits?branch=${encodeURIComponent(b)}&page=1&pageSize=20`)
          .then(r => r.json()).then(d => (d.commits ?? []))
      )
    );
    const allCommits = [];
    const seen = new Set();
    for (const list of perBranch) {
      for (const c of list) {
        if (!seen.has(c.id)) { seen.add(c.id); allCommits.push(c); }
      }
    }

    panel.innerHTML = '';

    // Mobile: branch list with commit counts
    const mobile = document.createElement('div');
    mobile.className = 'commit-graph-mobile';
    for (let i = 0; i < branches.length; i++) {
      const count = perBranch[i].length;
      const row = document.createElement('div');
      row.className = 'commit-graph-branch-row';
      row.innerHTML = `<span class="commit-graph-dot" style="background:${['#6366f1','#22c55e','#f59e0b','#ec4899','#06b6d4','#8b5cf6'][i % 6]}"></span>` +
        `<span class="commit-graph-branch-name">${branches[i]}</span>` +
        `<span class="commit-graph-commit-count">${count} commit${count === 1 ? '' : 's'}</span>`;
      mobile.appendChild(row);
    }
    panel.appendChild(mobile);

    // Desktop: SVG dag
    if (allCommits.length > 0) {
      const svgEl = _buildCommitGraphSvg(allCommits, branches);
      svgEl.classList.add('commit-graph-desktop');
      panel.appendChild(svgEl);
    }
  } catch {
    panel.innerHTML = '<div style="padding:12px;color:#ef4444">Failed to load graph.</div>';
  }
}

// Wire up graph button (added in HTML as #historyGraphBtn)
document.addEventListener('DOMContentLoaded', () => {
  const graphBtn = document.getElementById('historyGraphBtn');
  if (graphBtn) {
    graphBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const deckId = document.getElementById('historyPanel')?.dataset.deckId ?? null;
      if (deckId) _openCommitGraph(deckId);
    });
  }
});

// ── Matchup stats (Phase 2) ──────────────────────────────────────────────────

let _matchupsVisible = false;

/** Render matchup chart from /api/decks/:id/matchups response. */
function _renderMatchupsSection(data) {
  const row = document.getElementById('historyMatchupsRow');
  if (!row) return;

  if (!data || (!data.matchups?.length && !data.totals?.wins && !data.totals?.losses)) {
    row.innerHTML =
      '<div class="history-matchups-title">Matchups</div>' +
      '<div class="history-matchups-empty">No games recorded yet.</div>';
    return;
  }

  const { matchups, totals } = data;
  const totalGames = totals.wins + totals.losses + totals.draws;

  let html = '<div class="history-matchups-title">Matchups</div>';

  // Overall totals row
  html += '<div class="history-matchups-totals">' +
    '<span style="color:var(--muted);font-size:.8125rem">Overall:</span> ' +
    _renderWinRateBadge(totals.wins, totals.losses, totals.draws) +
    `<span style="color:var(--muted);font-size:.75rem">${totalGames} game${totalGames !== 1 ? 's' : ''}</span>` +
    '</div>';

  // Per-opponent stacked bar chart
  const named   = matchups.filter(m => m.opponent);
  const unnamed = matchups.find(m => !m.opponent);
  const all     = [...named, ...(unnamed && unnamed.total ? [unnamed] : [])];

  if (all.length) {
    html += '<div class="matchup-chart">';
    for (const m of all) {
      html += _renderMatchupChartRow(m);
    }
    html += '</div>';
  }

  row.innerHTML = html;
}

/** Render one stacked-bar row for a matchup entry. */
function _renderMatchupChartRow(m) {
  const total   = m.total || 0;
  const pct     = total ? Math.round((m.wins  / total) * 100) : 0;
  const winPct  = total ? (m.wins   / total) * 100 : 0;
  const lossPct = total ? (m.losses / total) * 100 : 0;
  const drawPct = total ? (m.draws  / total) * 100 : 0;
  const isUnknown = !m.opponent;
  const label   = isUnknown
    ? 'Unknown'
    : _escHtml(m.opponent);

  return (
    `<div class="matchup-chart-row">` +
      `<div class="matchup-chart-label${isUnknown ? ' unknown' : ''}">${label}</div>` +
      `<div class="matchup-chart-bar-wrap">` +
        `<div class="matchup-chart-bar-win"  style="width:${winPct.toFixed(1)}%"></div>` +
        `<div class="matchup-chart-bar-loss" style="width:${lossPct.toFixed(1)}%"></div>` +
        `<div class="matchup-chart-bar-draw" style="width:${drawPct.toFixed(1)}%"></div>` +
      `</div>` +
      `<div class="matchup-chart-stat">${pct}%` +
        `<span style="font-size:.7rem"> ${total}g</span>` +
      `</div>` +
    `</div>`
  );
}

/** Escape HTML special chars for inline rendering. */
function _escHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** Load matchups from API and render into the stats row. */
async function _loadAndShowMatchups(deckId) {
  const row = document.getElementById('historyMatchupsRow');
  if (!row) return;
  row.innerHTML = '<div style="padding:8px 0;color:var(--muted);font-size:.875rem">Loading…</div>';
  row.hidden = false;
  try {
    const r = await apiCall(`/api/decks/${deckId}/matchups`);
    if (r.ok) {
      const data = await r.json();
      _renderMatchupsSection(data);
    } else {
      row.innerHTML = '<div style="color:#ef4444;font-size:.875rem">Failed to load stats.</div>';
    }
  } catch {
    row.innerHTML = '<div style="color:#ef4444;font-size:.875rem">Failed to load stats.</div>';
  }
}

// Wire up Stats button
document.addEventListener('DOMContentLoaded', () => {
  const statsBtn = document.getElementById('historyStatsBtn');
  if (statsBtn) {
    statsBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const deckId = document.getElementById('historyPanel')?.dataset.deckId ?? null;
      if (!deckId) return;
      const row = document.getElementById('historyMatchupsRow');
      if (!row) return;
      _matchupsVisible = !_matchupsVisible;
      statsBtn.classList.toggle('active', _matchupsVisible);
      if (_matchupsVisible) {
        _loadAndShowMatchups(deckId);
      } else {
        row.hidden = true;
      }
    });
  }
});

// ── Performance by version (Phase 2+) ────────────────────────────────────────

let _performanceVisible = false;

/** Render performance chart from /api/decks/:id/performance response. */
function _renderPerformanceSection(data) {
  const row = document.getElementById('historyPerfRow');
  if (!row) return;

  if (!data?.commits?.length) {
    row.innerHTML =
      '<div class="history-matchups-title">Performance by version</div>' +
      '<div class="history-matchups-empty">No commits yet.</div>';
    return;
  }

  let html = '<div class="history-matchups-title">Performance by version</div>';
  html += '<div class="perf-chart">';
  for (const c of data.commits) {
    html += _renderPerfChartRow(c);
  }
  html += '</div>';
  row.innerHTML = html;
}

/** Render one performance row for a commit entry. */
function _renderPerfChartRow(c) {
  const total   = c.total || 0;
  const pct     = total ? Math.round((c.wins / total) * 100) : null;
  const winPct  = total ? (c.wins   / total) * 100 : 0;
  const lossPct = total ? (c.losses / total) * 100 : 0;
  const drawPct = total ? (c.draws  / total) * 100 : 0;
  // Truncate commit message to 22 chars
  const msg = c.message.length > 22
    ? _escHtml(c.message.slice(0, 21)) + '…'
    : _escHtml(c.message);
  const stat = pct === null
    ? '<span style="color:var(--muted);font-size:.7rem">no data</span>'
    : `${pct}%<span style="font-size:.7rem"> ${total}g</span>`;

  return (
    `<div class="perf-chart-row">` +
      `<div class="perf-chart-label">${msg}</div>` +
      `<div class="matchup-chart-bar-wrap">` +
        (total
          ? `<div class="matchup-chart-bar-win"  style="width:${winPct.toFixed(1)}%"></div>` +
            `<div class="matchup-chart-bar-loss" style="width:${lossPct.toFixed(1)}%"></div>` +
            `<div class="matchup-chart-bar-draw" style="width:${drawPct.toFixed(1)}%"></div>`
          : `<div class="perf-chart-bar-empty"></div>`) +
      `</div>` +
      `<div class="matchup-chart-stat">${stat}</div>` +
    `</div>`
  );
}

/** Load performance from API and render into the perf row. */
async function _loadAndShowPerformance(deckId) {
  const row = document.getElementById('historyPerfRow');
  if (!row) return;
  row.innerHTML = '<div style="padding:8px 0;color:var(--muted);font-size:.875rem">Loading…</div>';
  row.hidden = false;
  try {
    const r = await apiCall(`/api/decks/${deckId}/performance`);
    if (r.ok) {
      const data = await r.json();
      _renderPerformanceSection(data);
    } else {
      row.innerHTML = '<div style="color:#ef4444;font-size:.875rem">Failed to load performance.</div>';
    }
  } catch {
    row.innerHTML = '<div style="color:#ef4444;font-size:.875rem">Failed to load performance.</div>';
  }
}

// Wire up Performance button
document.addEventListener('DOMContentLoaded', () => {
  const perfBtn = document.getElementById('historyPerfBtn');
  if (perfBtn) {
    perfBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const deckId = document.getElementById('historyPanel')?.dataset.deckId ?? null;
      if (!deckId) return;
      const row = document.getElementById('historyPerfRow');
      if (!row) return;
      _performanceVisible = !_performanceVisible;
      perfBtn.classList.toggle('active', _performanceVisible);
      if (_performanceVisible) {
        _loadAndShowPerformance(deckId);
      } else {
        row.hidden = true;
      }
    });
  }
});

// ── Match log (recent games across all commits) ───────────────────────────────

let _logVisible = false;

/** Format a Unix epoch (seconds) to a relative time string. */
function _relTime(ts) {
  const delta = Math.floor(Date.now() / 1000) - ts;
  if (delta < 60)        return 'just now';
  if (delta < 3600)      return `${Math.floor(delta / 60)}m ago`;
  if (delta < 86400)     return `${Math.floor(delta / 3600)}h ago`;
  if (delta < 86400 * 7) return `${Math.floor(delta / 86400)}d ago`;
  const d = new Date(ts * 1000);
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

/** Render match log from /api/decks/:id/results response. */
function _renderLogSection(data) {
  const row = document.getElementById('historyLogRow');
  if (!row) return;

  if (!data?.results?.length) {
    row.innerHTML =
      '<div class="history-matchups-title">Match log</div>' +
      '<div class="history-matchups-empty">No games recorded yet.</div>';
    return;
  }

  let html = '<div class="history-matchups-title">Match log</div>';
  html += '<div class="match-log">';
  for (const r of data.results) {
    html += _renderLogEntry(r);
  }
  html += '</div>';
  row.innerHTML = html;
}

/** Render one match log entry row. */
function _renderLogEntry(r) {
  const outcomeClass = r.outcome === 'win'  ? 'log-win'
                     : r.outcome === 'loss' ? 'log-loss'
                     :                        'log-draw';
  const outcomeLabel = r.outcome.charAt(0).toUpperCase() + r.outcome.slice(1);
  const opponent = r.opponentArchetype
    ? _escHtml(r.opponentArchetype)
    : '<span class="log-unknown">Unknown</span>';
  const msg = r.commitMessage.length > 18
    ? _escHtml(r.commitMessage.slice(0, 17)) + '…'
    : _escHtml(r.commitMessage);
  const ago = _relTime(r.createdAt);

  return (
    `<div class="log-entry">` +
      `<span class="log-outcome ${outcomeClass}">${outcomeLabel}</span>` +
      `<span class="log-opponent">${opponent}</span>` +
      `<span class="log-meta">${_escHtml(ago)} · ${msg}</span>` +
    `</div>`
  );
}

/** Load match log from API and render into the log row. */
async function _loadAndShowLog(deckId) {
  const row = document.getElementById('historyLogRow');
  if (!row) return;
  row.innerHTML = '<div style="padding:8px 0;color:var(--muted);font-size:.875rem">Loading…</div>';
  row.hidden = false;
  try {
    const r = await apiCall(`/api/decks/${deckId}/results`);
    if (r.ok) {
      const data = await r.json();
      _renderLogSection(data);
    } else {
      row.innerHTML = '<div style="color:#ef4444;font-size:.875rem">Failed to load log.</div>';
    }
  } catch {
    row.innerHTML = '<div style="color:#ef4444;font-size:.875rem">Failed to load log.</div>';
  }
}

// Wire up Log button
document.addEventListener('DOMContentLoaded', () => {
  const logBtn = document.getElementById('historyLogBtn');
  if (logBtn) {
    logBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const deckId = document.getElementById('historyPanel')?.dataset.deckId ?? null;
      if (!deckId) return;
      const row = document.getElementById('historyLogRow');
      if (!row) return;
      _logVisible = !_logVisible;
      logBtn.classList.toggle('active', _logVisible);
      if (_logVisible) {
        _loadAndShowLog(deckId);
      } else {
        row.hidden = true;
      }
    });
  }
});

// Wire up Coach button
document.addEventListener('DOMContentLoaded', () => {
  const coachBtn = document.getElementById('historyCoachBtn');
  if (coachBtn) {
    coachBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const deckId = document.getElementById('historyPanel')?.dataset.deckId ?? null;
      if (!deckId) return;
      if (typeof window._openDeckCoach === 'function') {
        window._openDeckCoach(deckId);
      }
    });
  }
});
