'use strict';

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
  currentLayout = layout;
  const area = document.getElementById('columnsArea');
  if (area) area.classList.toggle('layout-grid', layout === 'grid');
  document.querySelectorAll('.settings-opt').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.layout === layout);
  });
  try { localStorage.setItem(LAYOUT_KEY, layout); } catch (e) { /* ignore */ }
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

// ── Preview ──────────────────────────────────────────────────────────────────
let previewOpen = false;

function showPreview(url, name) {
  if (!url) return;
  const overlay = document.getElementById('previewOverlay');
  const img     = document.getElementById('previewImg');
  img.src = url;
  img.alt = name || '';
  overlay.hidden = false;
  previewOpen = true;
}
function hidePreview() {
  document.getElementById('previewOverlay').hidden = true;
  previewOpen = false;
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
  wrapper.addEventListener('click', () => showPreview(url, entry.name));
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
  wrapper.addEventListener('click', () => showPreview(url, entry.name));
  return wrapper;
}

// ── Render main deck ─────────────────────────────────────────────────────────
const COLUMN_KEYS   = ['1', '2', '3', '4', '5', '6+', 'land'];
const COLUMN_LABELS = { '1':'1', '2':'2', '3':'3', '4':'4', '5':'5', '6+':'6+', 'land':'Lands' };

function renderMainDeck(mainEntries, cardMap) {
  const groups = {};
  for (const k of COLUMN_KEYS) groups[k] = [];

  for (const entry of mainEntries) {
    const card = cardMap.get(entry.name.toLowerCase());
    const key  = getColumnKey(card);
    groups[key].push({ entry, card });
  }

  const area = document.getElementById('columnsArea');
  area.innerHTML = '';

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

    deckLayout.hidden = false;
    importPanel.classList.add('import-hidden');
    editBtn.hidden = false;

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

  // Preview overlay — tap/click anywhere to dismiss
  previewOverlay.addEventListener('click', hidePreview);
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
}

document.addEventListener('DOMContentLoaded', initApp);
