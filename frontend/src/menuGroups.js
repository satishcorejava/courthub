/**
 * Menu categories on every menu screen. The server sends items already in menu order (category order, then the
 * owner's order inside it); this groups them, keeping that order. Items whose category is unknown go last, under "More".
 */
export function groupByCategory(items, categories = []) {
  const groups = new Map();
  const byId = new Map(items.map(i => [i.id, i]));
  for (const c of categories) {
    // An automatic section (Popular) lists items by id; they also stay in their own sections.
    groups.set(c.id, { ...c, items: c.itemIds ? c.itemIds.map(id => byId.get(id)).filter(Boolean) : [] });
  }
  const more = { id: 'more', name: 'More', emoji: '', translations: {}, items: [] };
  for (const i of items) {
    const g = groups.get(i.categoryId);
    (g && !g.itemIds ? g : more).items.push(i);
  }
  return [...groups.values(), more].filter(g => g.items.length > 0);
}

/** Whether a dish fits what a customer typed: every word must be in its name (either language), description or stall. */
export function matchesMenu(item, query, lang, stallName = '') {
  const words = String(query || '').toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const tr = item.translations?.[lang] || {};
  const text = [item.name, item.description, tr.name, tr.description, stallName].filter(Boolean).join(' ').toLowerCase();
  return words.every(w => text.includes(w));
}

/** A category's name in the guest's language, falling back to English. */
export function categoryName(c, lang, t) {
  if (c.auto && t) return t('popular');
  return (lang && lang !== 'en' && c.translations?.[lang]?.name) || c.name;
}

/** Moves one id in a list by `by` places (−1 up, +1 down) or to `to`; returns the new list. */
export function moved(ids, id, by, to) {
  const from = ids.indexOf(id);
  if (from < 0) return ids;
  const target = to != null ? to : Math.max(0, Math.min(ids.length - 1, from + by));
  if (target === from) return ids;
  const out = ids.filter(x => x !== id);
  out.splice(target, 0, id);
  return out;
}

/** Where a category can be offered, in the owner's words. */
export const CATEGORY_CHANNELS = [
  ['online', 'Ordering page'], ['kiosk', 'Self-order kiosk'], ['table', 'Tables (QR and Floor)'], ['counter', 'Counter'],
];

const DAY = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

/** "07:00" → "7 am", "19:30" → "7:30 pm". */
export function clock(hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  const ap = h < 12 ? 'am' : 'pm';
  const h12 = h % 12 || 12;
  return `${h12}${m ? `:${String(m).padStart(2, '0')}` : ''} ${ap}`;
}

/** A category's hours in a few words: "Mon–Fri · 7–11 am", or '' for all day. */
export function hoursText(hours) {
  if (!hours?.days?.length) return '';
  const d = hours.days;
  const same = list => list.length === d.length && list.every(x => d.includes(x));
  const days = d.length === 7 ? 'Daily' : same([1, 2, 3, 4, 5]) ? 'Mon–Fri' : same([6, 7]) ? 'Sat–Sun' : d.map(x => DAY[x - 1]).join(', ');
  const times = (hours.times || []).map(w => {
    const a = clock(w.from), b = clock(w.to);
    return a.slice(-2) === b.slice(-2) ? `${a.slice(0, -3)}–${b}` : `${a}–${b}`;
  });
  return `${days} · ${times.join(', ')}`;
}
