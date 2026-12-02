/**
 * MTG Arena decklist parser.
 * Parses text in Arena export format into structured deck data.
 *
 * @module parser
 */

'use strict';

/**
 * Parse an MTG Arena decklist string.
 *
 * @param {string} text
 * @returns {{ name: string, main: Entry[], sideboard: Entry[],
 *             commander: Entry[], companion: Entry[] }}
 */
export function parseDecklist(text) {
  const result = {
    name: '',
    main: [],
    sideboard: [],
    commander: [],
    companion: [],
  };
  let section = 'main';

  for (const rawLine of text.split('\n')) {
    const line  = rawLine.trim();
    if (!line) continue;

    const upper = line.toUpperCase();
    if (upper === 'DECK')      { section = 'main';      continue; }
    if (upper === 'SIDEBOARD') { section = 'sideboard'; continue; }
    if (upper === 'COMMANDER') { section = 'commander'; continue; }
    if (upper === 'COMPANION') { section = 'companion'; continue; }
    if (upper === 'ABOUT')     { continue; }
    if (/^name\s+/i.test(line)) {
      result.name = line.replace(/^name\s+/i, '').trim();
      continue;
    }

    // "4 Lightning Strike" or "4 Lightning Strike (FDN) 196"
    const m = line.match(
      /^(\d+)\s+(.+?)(?:\s+\(([A-Za-z0-9_]+)\)\s+([0-9]+[a-z]?))?(?:\s+\*[^*]+\*)?$/
    );
    if (!m) continue;

    const qty             = parseInt(m[1], 10);
    const name            = m[2].trim();
    const setCode         = m[3] || null;
    const collectorNumber = m[4] || null;

    if (qty < 1 || !name) continue;

    const entry = { qty, name, setCode, collectorNumber };
    if      (section === 'main')      result.main.push(entry);
    else if (section === 'sideboard') result.sideboard.push(entry);
    else if (section === 'commander') result.commander.push(entry);
    else if (section === 'companion') result.companion.push(entry);
  }

  return result;
}

/**
 * Serialise a deck back to MTG Arena format.
 *
 * @param {{ name: string, main: Entry[], sideboard: Entry[] }} deck
 * @returns {string}
 */
export function serializeDecklist(deck) {
  const lines = [];
  if (deck.name) lines.push(`Name ${deck.name}`);
  lines.push('Deck');
  for (const e of deck.main || []) {
    lines.push(`${e.qty} ${e.name}`);
  }
  if (deck.sideboard && deck.sideboard.length > 0) {
    lines.push('');
    lines.push('Sideboard');
    for (const e of deck.sideboard) {
      lines.push(`${e.qty} ${e.name}`);
    }
  }
  return lines.join('\n');
}

/** Merge duplicate card entries (same name) by summing qty. */
export function mergeEntries(entries) {
  const map = new Map();
  for (const e of entries) {
    const key = e.name.toLowerCase();
    if (map.has(key)) {
      map.get(key).qty += e.qty;
    } else {
      map.set(key, { ...e });
    }
  }
  return [...map.values()];
}
