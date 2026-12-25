/**
 * Spellscape API layer.
 * Wraps Scryfall and the spellscape-api Cloudflare Worker.
 *
 * @module api
 */

'use strict';

// ── Backend base URL ─────────────────────────────────────────────────────────
export const API_BASE = 'https://spellscape-api.michaelsenpatrick.workers.dev';

// ── Bearer token (iOS ITP / cross-site cookie fallback) ──────────────────────
// Stored by app.js (window.authToken) so both layouts share one sign-in.
function _getToken()   { return window.authToken.get(); }
function _saveToken(t) { window.authToken.save(t); }
function _clearToken() { window.authToken.clear(); }

// ── Scryfall ─────────────────────────────────────────────────────────────────
const SCRYFALL_COLLECTION = 'https://api.scryfall.com/cards/collection';
const SCRYFALL_SEARCH     = 'https://api.scryfall.com/cards/search';

/**
 * Fetch a batch of cards from Scryfall's /cards/collection endpoint.
 * Respects Scryfall rate guidance: 50-100ms between batch calls.
 *
 * @param {Array<{name?:string, set?:string, collector_number?:string}>} identifiers
 * @returns {Promise<{cardMap: Map<string,object>, notFound: string[]}>}
 */
export async function fetchAllCards(entries) {
  const seen   = new Set();
  const unique = [];
  for (const e of entries) {
    const key = e.name.toLowerCase();
    if (!seen.has(key)) { seen.add(key); unique.push(e); }
  }

  const identifiers = unique.map(e =>
    e.setCode && e.collectorNumber
      ? { set: e.setCode.toLowerCase(), collector_number: e.collectorNumber }
      : { name: e.name.includes(' // ') ? e.name.split(' // ')[0].trim() : e.name }
  );

  const cardMap  = new Map();
  const notFound = [];

  for (let i = 0; i < identifiers.length; i += 75) {
    const batch = identifiers.slice(i, i + 75);
    const res   = await window.netFetch(SCRYFALL_COLLECTION, {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify({ identifiers: batch }),
    });
    if (!res.ok) throw new Error(`Scryfall ${res.status}`);
    const data = await res.json();
    if (data.data) {
      for (const card of data.data) {
        cardMap.set(card.name.toLowerCase(), card);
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
    if (i + 75 < identifiers.length) {
      await new Promise(r => setTimeout(r, 120));
    }
  }

  return { cardMap, notFound };
}

/**
 * Search Scryfall for cards matching a query string.
 *
 * @param {string} query  - Scryfall query syntax
 * @param {string|null} pageUrl - next-page URL from prior result, or null
 * @returns {Promise<{cards: object[], total: number, nextUrl: string|null}>}
 */
export async function searchScryfall(query, pageUrl) {
  const url = pageUrl || `${SCRYFALL_SEARCH}?q=${encodeURIComponent(query)}&order=edhrec&unique=cards`;
  const res = await window.netFetch(url);
  if (!res.ok) {
    if (res.status === 404) return { cards: [], total: 0, nextUrl: null };
    throw new Error(`Scryfall search ${res.status}`);
  }
  const data = await res.json();
  return {
    cards:   data.data  || [],
    total:   data.total_cards || 0,
    nextUrl: data.has_more ? data.next_page : null,
  };
}

// ── Backend API helpers ───────────────────────────────────────────────────────

/**
 * Call the spellscape-api Worker with session credentials.
 * Attaches Authorization: Bearer from localStorage when present (iOS ITP
 * workaround: cross-site cookies may be blocked by Safari ITP).
 * Automatically captures the session token from response headers and body.
 */
export async function apiCall(path, opts = {}) {
  const token = _getToken();
  const res = await window.netFetch(API_BASE + path, {
    credentials: 'include',
    ...opts,
    // After ...opts, so a caller's headers add to the token, not replace it.
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { 'Authorization': `Bearer ${token}` } : {}),
      ...(opts.headers || {}),
    },
    body: opts.body ? (typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body))
                    : undefined,
  });

  // Capture token from better-auth sign-in/register response header.
  const headerToken = res.headers.get('set-auth-token');
  if (headerToken) _saveToken(headerToken);

  const ct = res.headers.get('content-type') || '';
  if (ct.includes('application/json')) {
    const data = await res.json();
    // Capture token from custom passkey-authenticate response body.
    if (data?.token) _saveToken(data.token);
    if (!res.ok && !data.error) {
      // better-auth uses 'message' (not 'error') for error responses.
      data.error = data.message || `HTTP ${res.status}`;
    }
    return data;
  }
  if (!res.ok) return { error: `HTTP ${res.status}` };
  return {};
}

/** Get current session. Returns user object or null if not authenticated. */
export async function getSession() {
  try {
    // better-auth exposes /api/auth/get-session (not /api/auth/session).
    // Returns null (JSON) when no session, { session, user } when signed in.
    const r = await apiCall('/api/auth/get-session');
    return r?.user?.username ? r.user : null;
  } catch {
    return null;
  }
}

/** Sign out. Clears the local bearer token and calls the API. */
export async function signOut() {
  _clearToken();
  // better-auth /api/auth/sign-out requires a JSON-parseable body — send {}
  // so the server doesn't reject with "Invalid JSON in request body".
  return apiCall('/api/auth/sign-out', { method: 'POST', body: '{}' });
}

/** Sign in with username + password. */
export async function signInWithPassword(username, password) {
  // better-auth username-plugin endpoint: /api/auth/sign-in/username
  return apiCall('/api/auth/sign-in/username', {
    method: 'POST',
    body:   { username, password },
  });
}

/**
 * Register a new account (username + optional password).
 * Uses a synthetic .invalid email so no real email is required.
 */
export async function registerAccount(username, password) {
  const syntheticEmail = `${
    username.toLowerCase().replace(/[^a-z0-9._-]/g, '')
  }@users.spellscape.invalid`;
  const finalPassword = password || (
    Array.from(
      crypto.getRandomValues(new Uint8Array(18)),
      b => b.toString(36).padStart(2, '0'),
    ).join('').slice(0, 24)
  );
  return apiCall('/api/auth/sign-up/email', {
    method: 'POST',
    body:   { email: syntheticEmail, password: finalPassword, name: username, username },
  });
}

// ── Cloud decks ──────────────────────────────────────────────────────────────

/** Load all cloud decks for current user. */
export async function loadCloudDecks() {
  const r = await apiCall('/api/decks');
  return r.decks || [];
}

/** Save a deck to the cloud. */
export async function saveCloudDeck({ text, ...deck }) {
  return apiCall('/api/decks', {
    method: 'POST',
    body:   { decklist: text, ...deck },
  });
}

/** Update an existing cloud deck. */
export async function updateCloudDeck(id, deck) {
  return apiCall(`/api/decks/${id}`, {
    method: 'PUT',
    body:   deck,
  });
}

/** Delete a cloud deck. */
export async function deleteCloudDeck(id) {
  return apiCall(`/api/decks/${id}`, { method: 'DELETE' });
}

// ── Community decks ──────────────────────────────────────────────────────────

/** Public decks, newest or most liked first. `query` filters by name or author. */
export async function loadCommunityDecks(sort = 'recent', query = '') {
  const r = await apiCall(`/api/shared/recent${sort === 'popular' ? '?sort=likes' : ''}`);
  if (r.error) throw new Error(r.error);
  const q = query.trim().toLowerCase();
  return (r.decks || [])
    .map(d => ({ ...d, author: d.username }))
    .filter(d => !q || `${d.name} ${d.author}`.toLowerCase().includes(q));
}

const sharedPath = (username, slug) =>
  `/api/shared/${encodeURIComponent(username)}/${encodeURIComponent(slug)}`;

/** Load a single shared deck: { deck: { name, text, ... } }. */
export async function loadSharedDeck(username, slug) {
  return apiCall(sharedPath(username, slug));
}

/** Like/unlike a public deck. Returns { liked, like_count }. */
export async function toggleLike(username, slug) {
  return apiCall(`${sharedPath(username, slug)}/like`, {
    method: 'POST',
    body:   { device_id: await window.ensureDevice() },
  });
}

// ── Meta data ────────────────────────────────────────────────────────────────

/** Load Standard meta archetypes (clustered decklists) from magic.gg proxy. */
export async function loadMetaDecks() {
  const r = await apiCall('/api/meta/archetypes');
  // Returns { snapshot, archetypes, total_decklists }
  if (!r || !r.archetypes) return { snapshot: null, archetypes: [], total_decklists: 0 };
  return r;
}

// ── Passkeys ─────────────────────────────────────────────────────────────────

export async function listPasskeys() {
  const r = await apiCall('/api/passkey/list');
  if (r.error) throw new Error(r.error);
  return r.passkeys || [];
}

export async function deletePasskey(id) {
  return apiCall(`/api/passkey/${id}`, { method: 'DELETE' });
}

export async function getPasskeyRegisterOptions() {
  return apiCall('/api/passkey/register-options', { method: 'POST' });
}

export async function verifyPasskeyRegister(credential) {
  return apiCall('/api/passkey/register', {
    method: 'POST',
    body:   { credential },
  });
}

export async function getPasskeyAuthOptions(username) {
  return apiCall('/api/passkey/auth-options', {
    method: 'POST',
    body:   username ? { username } : {},
  });
}

export async function verifyPasskeyAuth(credential, token) {
  return apiCall('/api/passkey/authenticate', {
    method: 'POST',
    body:   { credential, token },
  });
}

// ── AI ───────────────────────────────────────────────────────────────────────

/** AI card search. Returns { cards, reasoning, usage } */
export async function aiCardSearch(query, deckContext) {
  return apiCall('/api/ai/search', {
    method: 'POST',
    body:   { query, deck_context: deckContext },
  });
}

/** AI chat message. Returns { message, usage } */
export async function aiChatSend(messages, deckText, format) {
  return apiCall('/api/ai/chat', {
    method: 'POST',
    body:   { messages, deck: deckText, format },
  });
}

/** AI deck generation. Returns { name, mainboard, sideboard, usage, ... } */
export async function aiGenerateDeck(description, format) {
  return apiCall('/api/ai/generate-deck', {
    method: 'POST',
    body:   { description, format },
  });
}

/** AI usage for current billing period. */
export async function getAiUsage() {
  return apiCall('/api/ai/usage');
}
