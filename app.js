'use strict';

// ── Phase detection ──────────────────────────────────────────────────────────
// ?p=N enables all features from P0 through PN.
// No parameter → P0 (public default). One constant to raise the default later.
const DEFAULT_PHASE = 0;
const PHASE = (() => {
  try {
    const raw = new URLSearchParams(location.search).get('p');
    const n = raw !== null ? parseInt(raw, 10) : DEFAULT_PHASE;
    return isNaN(n) ? DEFAULT_PHASE : Math.max(0, Math.min(n, 6));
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
  document.querySelectorAll('.settings-opt').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.layout === layout);
  });
  try { localStorage.setItem(LAYOUT_KEY, layout); } catch (e) { /* ignore */ }

  // P3: switching to/from list view requires a full re-render
  if (PHASE >= 3 && _lastMainEntries && (layout === 'list' || prev === 'list')) {
    renderMainDeck(_lastMainEntries, _lastCardMap);
  }
}

// ── Scryfall ─────────────────────────────────────────────────────────────────
const SCRYFALL_COLLECTION = 'https://api.scryfall.com/cards/collection';

async function scryfallCollectionFetch(identifiers) {
  const res = await fetch(SCRYFALL_COLLECTION, {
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

  const identifiers = unique.map(e =>
    e.setCode && e.collectorNumber
      ? { set: e.setCode.toLowerCase(), collector_number: e.collectorNumber }
      : { name: e.name }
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

// ── Preview ──────────────────────────────────────────────────────────────────
let previewOpen = false;
let _previewTrigger = null; // element that opened the preview (for focus return)

function showPreview(url, name, card) {
  if (!url) return;
  // P5: remember which element triggered the preview so we can return focus
  if (PHASE >= 5) _previewTrigger = document.activeElement;

  const overlay = document.getElementById('previewOverlay');
  const img     = document.getElementById('previewImg');
  img.src = url;
  img.alt = name || '';

  // P3: render oracle / type / mana cost
  const details = document.getElementById('previewDetails');
  if (details) {
    if (PHASE >= 3 && card) {
      renderPreviewDetails(card, details);
      details.hidden = false;
    } else {
      details.hidden = true;
    }
  }

  overlay.hidden = false;
  previewOpen = true;

  // P5: move focus into the overlay so keyboard users can read and Tab/Escape
  if (PHASE >= 5) {
    img.setAttribute('tabindex', '0');
    img.focus();
  }
}

function hidePreview() {
  document.getElementById('previewOverlay').hidden = true;
  const details = document.getElementById('previewDetails');
  if (details) { details.innerHTML = ''; details.hidden = true; }
  previewOpen = false;

  // P5: return focus to the element that opened the preview
  if (PHASE >= 5 && _previewTrigger && _previewTrigger.isConnected) {
    _previewTrigger.focus();
    _previewTrigger = null;
  }
}

// P3: build card detail panel
function renderPreviewDetails(card, panel) {
  panel.innerHTML = '';
  const face = card.card_faces?.[0] || card;

  if (face.mana_cost) {
    const el = document.createElement('div');
    el.className = 'pd-mana';
    if (PHASE >= 5) renderManaText(face.mana_cost, el);
    else el.textContent = face.mana_cost;
    panel.appendChild(el);
  }
  const typeLine = face.type_line || card.type_line;
  if (typeLine) {
    const el = document.createElement('div');
    el.className = 'pd-type';
    el.textContent = typeLine;
    panel.appendChild(el);
  }
  if (face.oracle_text) {
    const el = document.createElement('div');
    el.className = 'pd-oracle';
    if (PHASE >= 5) renderManaText(face.oracle_text, el);
    else el.textContent = face.oracle_text;
    panel.appendChild(el);
  }
  if (face.flavor_text) {
    const el = document.createElement('div');
    el.className = 'pd-flavor';
    el.textContent = face.flavor_text;
    panel.appendChild(el);
  }
  const power = face.power ?? card.power;
  const tough = face.toughness ?? card.toughness;
  const loyal = face.loyalty ?? card.loyalty;
  if (power !== undefined && tough !== undefined) {
    const el = document.createElement('div');
    el.className = 'pd-stat';
    el.textContent = `${power}/${tough}`;
    panel.appendChild(el);
  } else if (loyal !== undefined) {
    const el = document.createElement('div');
    el.className = 'pd-stat';
    el.textContent = `◆ ${loyal}`;
    panel.appendChild(el);
  }
}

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
  wrapper.addEventListener('click', () => showPreview(url, entry.name, card));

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

// P3: state kept so applyLayout can re-render on list toggle
let _lastMainEntries = null;
let _lastCardMap     = null;

function renderMainDeck(mainEntries, cardMap) {
  _lastMainEntries = mainEntries;
  _lastCardMap     = cardMap;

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
  const info = document.getElementById('deckInfo');
  const totalQty = decklist.main.reduce((s, e) => s + e.qty, 0);
  info.innerHTML = '';

  if (decklist.name) {
    const nameEl = document.createElement('span');
    nameEl.className = 'deck-name';
    nameEl.textContent = decklist.name;
    info.appendChild(nameEl);
  }

  const countEl = document.createElement('span');
  countEl.className = 'deck-count';
  countEl.textContent = `${totalQty} Cards`;
  info.appendChild(countEl);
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
    pip.style.setProperty('--pip-color', meta.hex);
    pip.textContent = key;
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

// P1: Average CMC
function makeAvgCmcBlock(mainEntries, cardMap) {
  let totalCmc = 0, spellCount = 0;
  for (const entry of mainEntries) {
    const card = cardMap.get(entry.name.toLowerCase());
    if (!card || isLand(card)) continue;
    totalCmc  += (card.cmc ?? 0) * entry.qty;
    spellCount += entry.qty;
  }
  const avg = spellCount > 0 ? (totalCmc / spellCount).toFixed(2) : '—';
  const block = makeBlock('Avg CMC');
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
    `Recommended ${lo}–${hi} lands for avg CMC ${avg.toFixed(1)} (non-lands)`);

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

    if (notFound.length > 0) {
      notFoundBar.textContent = `Not found on Scryfall: ${notFound.join(', ')}`;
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

    deckLayout.hidden = false;
    importPanel.classList.add('import-hidden');
    editBtn.hidden = false;
    if (PHASE >= 2) {
      const copyBtn = document.getElementById('copyBtn');
      if (copyBtn) copyBtn.hidden = false;
      saveRecentDeck(text, decklist);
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

// ── Init ─────────────────────────────────────────────────────────────────────
function initApp() {
  const input         = document.getElementById('decklistInput');
  const loadBtn       = document.getElementById('loadBtn');
  const previewOverlay = document.getElementById('previewOverlay');
  const editBtn       = document.getElementById('editBtn');
  const importPanel   = document.getElementById('importPanel');
  const sbToggle      = document.getElementById('sideboardToggle');
  const sbAside       = document.getElementById('sideboardAside');

  // Seed textarea from URL hash or sample deck
  const fromHash = decodeHash();
  const initial  = fromHash || SAMPLE_DECK;
  input.value    = initial;

  // Load immediately on page open
  loadDeck(initial);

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

  // Preview overlay — backdrop tap to dismiss (inner content stops propagation)
  previewOverlay.addEventListener('click', e => {
    if (e.target === previewOverlay) hidePreview();
  });
  const previewInner = document.getElementById('previewInner');
  if (previewInner) previewInner.addEventListener('click', e => e.stopPropagation());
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

  // ── Settings panel ──────────────────────────────────────────
  const settingsBtn   = document.getElementById('settingsBtn');
  const settingsPanel = document.getElementById('settingsPanel');

  settingsBtn.addEventListener('click', e => {
    e.stopPropagation();
    const opening = settingsPanel.hidden;
    settingsPanel.hidden = !opening;
    settingsBtn.classList.toggle('active', opening);
  });

  document.querySelectorAll('.settings-opt').forEach(btn => {
    btn.addEventListener('click', e => {
      e.stopPropagation();
      applyLayout(btn.dataset.layout);
      settingsPanel.hidden = true;
      settingsBtn.classList.remove('active');
    });
  });

  // Close panel when clicking outside
  document.addEventListener('click', () => {
    if (!settingsPanel.hidden) {
      settingsPanel.hidden = true;
      settingsBtn.classList.remove('active');
    }
  });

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
  // Register service worker for offline support
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => { /* non-fatal */ });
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

// ── P3: Export, print, and oracle-text preview init ──────────────────────────
function initP3() {
  // Export deck as .txt download
  const exportBtn = document.getElementById('exportBtn');
  if (exportBtn) {
    exportBtn.addEventListener('click', () => {
      const text = document.getElementById('decklistInput').value.trim();
      if (!text) return;
      const blob = new Blob([text], { type: 'text/plain' });
      const url  = URL.createObjectURL(blob);
      const a    = document.createElement('a');
      a.href     = url;
      a.download = 'deck.txt';
      a.click();
      URL.revokeObjectURL(url);
    });
  }

  // Print
  const printBtn = document.getElementById('printBtn');
  if (printBtn) {
    printBtn.addEventListener('click', () => window.print());
  }

  // Show List option in settings
  document.querySelectorAll('.p3-feature').forEach(el => {
    el.style.removeProperty('display');
  });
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
      searchModal.hidden = false;
      searchInput.focus();
    });
  }

  // Close
  function closeSearch() {
    searchModal.hidden = true;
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

  // Escape key closes search modal (before preview escape handler fires)
  searchInput.addEventListener('keydown', e => {
    if (e.key === 'Escape') { e.stopPropagation(); closeSearch(); }
  });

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
      const res = await fetch(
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
      const res = await fetch(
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
      dlg.showModal();
    });
  }
  // On non-github.io origins the link opens a new tab (default href behavior).

  document.getElementById('bmcClose').addEventListener('click', () => dlg.close());
  dlg.addEventListener('click', e => { if (e.target === dlg) dlg.close(); });
  // Escape is handled natively by <dialog>.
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
  const res = await fetch(`${API_BASE}/devices`, {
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
  await fetch(`${API_BASE}/collection/${deviceId}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ cards }),
  });
}

// Pull cloud collection and merge into local (additive merge)
async function pullCollectionFromCloud(deviceId) {
  const res = await fetch(`${API_BASE}/collection/${deviceId}`);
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
    const res = await fetch(`${API_BASE}/decks/${id}`);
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
        document.getElementById('decklistInput').value = cached;
        loadDeck(cached);
        return;
      }
      // Fall back to fetching full deck from Worker
      try {
        const id  = await ensureDevice();
        const res = await fetch(`${API_BASE}/decks/${id}/${deck.id}`);
        if (!res.ok) return;
        const data = await res.json();
        if (data.text) {
          _cloudDecksText[deck.id] = data.text;
          document.getElementById('decklistInput').value = data.text;
          loadDeck(data.text);
        }
      } catch (e) { /* non-fatal */ }
    });

    // Store text if we have it in memory
    const inMemory = _cloudDecksText[deck.id];
    if (inMemory) btn.dataset.text = inMemory;

    const delBtn = document.createElement('button');
    delBtn.className = 'cloud-deck-del';
    delBtn.setAttribute('aria-label', 'Delete ' + deck.name);
    delBtn.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>';
    delBtn.addEventListener('click', async () => {
      const id = getDeviceId();
      if (!id) return;
      try {
        await fetch(`${API_BASE}/decks/${id}/${deck.id}`, { method: 'DELETE' });
        _cloudDecks = _cloudDecks.filter(d => d.id !== deck.id);
        delete _cloudDecksText[deck.id];
        renderCloudDecks();
      } catch (e) { /* non-fatal */ }
    });

    row.append(btn, delBtn);
    listEl.appendChild(row);
  }
  container.hidden = false;
}

// Cache of deck text by deck_id (populated on save)
const _cloudDecksText = {};

async function saveCurrentDeckToCloud() {
  const textarea = document.getElementById('decklistInput');
  const text = textarea?.value?.trim();
  if (!text) return;

  const decklist = parseDecklist(text);
  const name = decklist.name ||
    (decklist.main[0] ? `${decklist.main[0].qty}× ${decklist.main[0].name} …` : 'Untitled');

  try {
    const id = await ensureDevice();
    const res = await fetch(`${API_BASE}/decks/${id}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, text }),
    });
    if (!res.ok) throw new Error('Save failed');
    const data = await res.json();
    _cloudDecksText[data.id] = text;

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

// ── P6: Device pairing modal ──────────────────────────────────────────────────
function initPairModal() {
  const modal    = document.getElementById('pairModal');
  const pairBtn  = document.getElementById('pairDevicesBtn');
  const closeBtn = document.getElementById('pairClose');
  const showTab  = document.getElementById('pairTabShow');
  const enterTab = document.getElementById('pairTabEnter');
  const codeDisp = document.getElementById('pairCodeDisplay');
  const codeInput = document.getElementById('pairCodeInput');
  const joinBtn  = document.getElementById('pairJoinBtn');
  const pairMsg  = document.getElementById('pairMsg');

  if (!modal || !pairBtn) return;

  async function openPairModal() {
    pairMsg.textContent = '';
    codeInput.value = '';
    modal.hidden = false;
    // Activate "Show my code" tab by default
    activateShowTab();
  }

  async function activateShowTab() {
    showTab.classList.add('active');
    enterTab.classList.remove('active');
    document.getElementById('pairShowPanel').hidden = false;
    document.getElementById('pairEnterPanel').hidden = true;
    codeDisp.textContent = 'Generating…';
    try {
      const id = await ensureDevice();
      const res = await fetch(`${API_BASE}/link/create/${id}`, { method: 'POST' });
      if (!res.ok) throw new Error('Failed');
      const data = await res.json();
      codeDisp.textContent = data.code;
      // Auto-refresh before expiry
      const expiresIn = data.expires_at - Date.now();
      if (expiresIn > 0) {
        setTimeout(() => {
          if (!modal.hidden) activateShowTab();
        }, expiresIn - 5000);
      }
    } catch (e) {
      codeDisp.textContent = 'Error — try again';
    }
  }

  function activateEnterTab() {
    enterTab.classList.add('active');
    showTab.classList.remove('active');
    document.getElementById('pairEnterPanel').hidden = false;
    document.getElementById('pairShowPanel').hidden = true;
    pairMsg.textContent = '';
  }

  function closePairModal() {
    modal.hidden = true;
  }

  pairBtn.addEventListener('click', e => {
    e.stopPropagation();
    openPairModal();
    // Close settings panel
    const sp = document.getElementById('settingsPanel');
    if (sp) sp.hidden = true;
    document.getElementById('settingsBtn')?.classList.remove('active');
  });
  if (closeBtn) closeBtn.addEventListener('click', closePairModal);
  modal.addEventListener('click', e => { if (e.target === modal) closePairModal(); });

  if (showTab) showTab.addEventListener('click', activateShowTab);
  if (enterTab) enterTab.addEventListener('click', activateEnterTab);

  if (joinBtn) {
    joinBtn.addEventListener('click', async () => {
      const code = codeInput.value.trim().toUpperCase();
      if (code.length !== 6) {
        pairMsg.textContent = 'Enter a 6-character code.';
        return;
      }
      pairMsg.textContent = 'Linking…';
      try {
        const id = await ensureDevice();
        const res = await fetch(`${API_BASE}/link/join/${id}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ code }),
        });
        if (!res.ok) {
          const err = await res.json().catch(() => ({}));
          pairMsg.textContent = err.error || 'Invalid or expired code.';
          return;
        }
        pairMsg.textContent = 'Linked! Your collection is now shared.';
        // Pull merged collection
        await pullCollectionFromCloud(id);
        await loadCloudDecks();
        // Re-render badges
        document.querySelectorAll('.collect-badge').forEach(cb => {
          const wrapper = cb.closest('.card-entry');
          const nameLabel = wrapper?.querySelector('.card-name-label');
          if (!nameLabel) return;
          const owned = getCollectionStatus(nameLabel.textContent);
          cb.classList.toggle('owned', owned);
          cb.innerHTML = owned
            ? '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>'
            : '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="5" y1="12" x2="19" y2="12"/></svg>';
        });
      } catch (e) {
        pairMsg.textContent = 'Error — check your connection.';
      }
    });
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

  // Pair devices modal
  initPairModal();
}

document.addEventListener('DOMContentLoaded', initApp);
