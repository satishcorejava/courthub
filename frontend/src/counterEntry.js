// Counter keypad: "105" adds one of item 105; "3 × 105" adds three. Kept separate so it can be tested.

export const MAX_QTY = 20;

/** The entry after pressing a key: a digit, '*' (quantity), 'back' or 'clear'. */
export function pressKey(entry, key) {
  if (key === 'clear') return '';
  if (key === 'back') return entry.slice(0, -1);
  if (key === '*') return /^\d+$/.test(entry) ? entry + '*' : entry; // only once, after a quantity
  if (/^\d$/.test(key)) {
    const [, code = entry] = entry.split('*');
    if (entry.includes('*') ? code.length >= 5 : entry.length >= 5) return entry; // numbers go up to 99999
    if (key === '0' && (entry === '' || entry.endsWith('*'))) return entry; // no leading zeros
    return entry + key;
  }
  return entry;
}

/** What an entry means: { qty, code } (code as a string, '' while still typing the quantity). */
export function parseEntry(entry) {
  if (entry.includes('*')) {
    const [q, code] = entry.split('*');
    return { qty: Math.min(Math.max(parseInt(q, 10) || 1, 1), MAX_QTY), code, qtyTyped: true };
  }
  return { qty: 1, code: entry, qtyTyped: false };
}

/** Turns a key from the physical keyboard into a keypad key ('pay' for F9, 'search' for /), or null to leave it alone. */
export function keyFromKeyboard(e) {
  if (e.key === 'F9') return 'pay';
  if (e.ctrlKey || e.metaKey || e.altKey) return null;
  if (e.key === '/') return 'search';
  if (/^\d$/.test(e.key)) return e.key;
  if (e.key === '*' || e.key === 'x' || e.key === 'X') return '*';
  if (e.key === 'Backspace') return 'back';
  if (e.key === 'Escape' || e.key === 'Delete') return 'clear';
  if (e.key === 'Enter') return 'enter';
  return null;
}
