/**
 * Card utilities shared between desktop and mobile shells.
 *
 * @module cards
 */

'use strict';

// ── Card image URL ────────────────────────────────────────────────────────────
export function getImageUrl(card) {
  if (!card) return null;
  if (card.image_uris?.normal)                       return card.image_uris.normal;
  if (card.card_faces?.[0]?.image_uris?.normal)      return card.card_faces[0].image_uris.normal;
  return null;
}

/** All mana-value column keys in display order. */
export const COLUMN_KEYS = ['1', '2', '3', '4', '5', '6+', 'land'];

export function isLand(card) {
  return card ? (card.type_line || '').includes('Land') : false;
}

export function getColumnKey(card) {
  if (!card)         return '1';
  if (isLand(card))  return 'land';
  const cmc = Math.floor(card.cmc ?? 0);
  if (cmc <= 1)  return '1';
  if (cmc >= 6)  return '6+';
  return String(cmc);
}

export function getColumnLabel(key) {
  if (key === 'land') return 'Lands';
  if (key === '6+')   return '6+';
  return key;
}

// ── Mana color CSS values ────────────────────────────────────────────────────
const MANA_COLOR_BG   = {
  W: '#f5f0de', U: '#3b82f6', B: '#2a1f38', R: '#ef4444', G: '#22c55e',
};
const MANA_COLOR_TEXT = {
  W: 'rgba(0,0,0,.8)', U: '#fff', B: '#c8b8d0', R: '#fff', G: 'rgba(0,0,0,.8)',
};
const MANA_LABEL = { T: 'T', Q: 'Q', E: 'E', S: 'S', P: 'P' };

/**
 * Render mana cost text "{W}{U}{1}" into colored span elements
 * appended to `container`.
 */
export function renderManaText(text, container) {
  const parts = text.split(/(\{[^}]+\})/g);
  for (const part of parts) {
    if (!part) continue;
    if (/^\{[^}]+\}$/.test(part)) {
      const raw   = part.slice(1, -1);
      const upper = raw.toUpperCase();
      const span  = document.createElement('span');
      span.className = 'mana-sym';
      span.setAttribute('aria-label', raw);
      span.setAttribute('title', '{' + raw + '}');

      const single = upper.length === 1 ? upper : null;
      if (single && MANA_COLOR_BG[single]) {
        span.style.background   = MANA_COLOR_BG[single];
        span.style.color        = MANA_COLOR_TEXT[single];
        span.style.borderColor  = 'rgba(255,255,255,.18)';
      }

      const shortLabel = MANA_LABEL[upper] || (raw.length > 2 ? raw.slice(0, 2) : raw);
      span.textContent = shortLabel;
      container.appendChild(span);
    } else {
      container.appendChild(document.createTextNode(part));
    }
  }
}

/**
 * Returns an <img> element backed by an SVG in assets/mana/.
 * sym: 'W' | 'U' | 'B' | 'R' | 'G' | 'C' | 'M' | 'Land' | '0'-'8' | 'T'
 * size: 'sm' | 'md' (default) | 'lg'
 */
export function manaSymbol(sym, size) {
  const upper = String(sym).toUpperCase();
  const filename = {
    W:'W', U:'U', B:'B', R:'R', G:'G',
    C:'C', M:'M', LAND:'Land',
    '0':'0','1':'1','2':'2','3':'3','4':'4',
    '5':'5','6':'6','7':'7','8':'8','T':'T',
  }[upper === '7+' ? '7+' : upper] || null;

  const img = document.createElement('img');
  img.src = filename ? `assets/mana/${filename}.svg` : `assets/mana/${upper}.svg`;
  const names = {
    W:'White', U:'Blue', B:'Black', R:'Red', G:'Green',
    C:'Colorless', M:'Multicolor', LAND:'Land',
  };
  img.alt = names[upper] || upper;
  img.setAttribute('aria-label', names[upper] || upper);
  img.className = size === 'sm' ? 'mana-sym-img-sm'
                : size === 'lg' ? 'mana-sym-img-lg'
                : 'mana-sym-img';
  img.setAttribute('draggable', 'false');
  return img;
}

/**
 * Compute deck stats from a list of card entries + cardMap.
 * Returns { avgMv, landCount, landAdvice, colors, colorCounts,
 *           typeCounts, curve, formatsLegal, estimatedPrice }
 */
export function computeStats(mainEntries, cardMap) {
  let totalMv = 0, totalCards = 0, landCount = 0;
  const colorCounts = { W:0, U:0, B:0, R:0, G:0 };
  const typeCounts  = { Creature:0, Instant:0, Sorcery:0,
                        Enchantment:0, Artifact:0, Planeswalker:0, Land:0 };
  const curve       = { '1':0, '2':0, '3':0, '4':0, '5':0, '6+':0 };
  let estimatedPrice = 0;

  for (const entry of mainEntries) {
    const card = cardMap.get(entry.name.toLowerCase());
    if (!card) continue;
    const q = entry.qty;

    if (isLand(card)) {
      landCount += q;
      typeCounts.Land += q;
    } else {
      const cmc = card.cmc ?? 0;
      totalMv    += cmc * q;
      totalCards += q;
      const ck = cmc <= 1 ? '1' : cmc <= 5 ? String(Math.floor(cmc)) : '6+';
      curve[ck] = (curve[ck] || 0) + q;
    }

    // Type counts (non-exclusive)
    const tl = card.type_line || '';
    if (tl.includes('Creature'))      typeCounts.Creature     += q;
    if (tl.includes('Instant'))       typeCounts.Instant      += q;
    if (tl.includes('Sorcery'))       typeCounts.Sorcery      += q;
    if (tl.includes('Enchantment'))   typeCounts.Enchantment  += q;
    if (tl.includes('Artifact'))      typeCounts.Artifact     += q;
    if (tl.includes('Planeswalker'))  typeCounts.Planeswalker += q;

    // Color counts
    for (const c of (card.colors || [])) {
      if (colorCounts[c] !== undefined) colorCounts[c] += q;
    }

    // Price
    const price = parseFloat(card.prices?.usd || card.prices?.usd_foil || 0);
    estimatedPrice += price * q;
  }

  const avgMv = totalCards > 0 ? (totalMv / totalCards).toFixed(2) : '0.00';

  // Land advice heuristic
  let landAdvice = '';
  const deckSize = mainEntries.reduce((s, e) => s + e.qty, 0);
  if (deckSize > 0) {
    const pct  = (landCount / deckSize) * 100;
    if (pct < 32)      landAdvice = 'May want more lands';
    else if (pct > 42) landAdvice = 'May want fewer lands';
    else               landAdvice = 'Land count looks good';
  }

  return {
    avgMv, landCount, landAdvice, colorCounts, typeCounts,
    curve, estimatedPrice: estimatedPrice.toFixed(2),
  };
}

/**
 * Returns a hex color string for a card entry based on its first color.
 * Used for display accents.
 */
export function cardAccentColor(card) {
  if (!card) return '#3b3858';
  const colors = card.colors || [];
  const map = { W:'#c8b06c', U:'#3b82f6', B:'#7c3aed', R:'#ef4444', G:'#22c55e' };
  if (colors.length === 1) return map[colors[0]] || '#3b3858';
  if (colors.length  > 1) return '#9b5de5'; // multicolor
  return '#6b7280'; // colorless/land
}

/** True if a card entry name matches a given card name (case-insensitive). */
export function cardNameMatch(entryName, cardName) {
  if (!entryName || !cardName) return false;
  const a = entryName.toLowerCase();
  const b = cardName.toLowerCase();
  return a === b || a === b.split(' // ')[0];
}
