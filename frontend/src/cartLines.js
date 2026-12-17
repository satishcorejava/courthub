/**
 * Sizes and add-ons in carts. A cart is { [key]: qty } where key is the item id, plus "~" and the chosen option ids for an
 * item with options, so the same item with different options is a separate line.
 */
export const cartKey = (itemId, choiceIds = []) => (choiceIds.length ? `${itemId}~${[...choiceIds].sort().join(',')}` : itemId);

export function parseKey(key) {
  const [itemId, rest] = String(key).split('~');
  return { itemId, choiceIds: rest ? rest.split(',') : [] };
}

/** A cart line with its item, chosen options, label and unit price; ok is false if the options no longer exist. */
export function resolveLine(key, qty, byId) {
  const { itemId, choiceIds } = parseKey(key);
  const item = byId instanceof Map ? byId.get(itemId) : byId[itemId];
  if (!item) return null;
  const all = (item.options || []).flatMap(g => g.choices);
  const ok = choiceIds.every(id => all.some(c => c.id === id));
  const picked = all.filter(c => choiceIds.includes(c.id)); // menu order: Size before Extras, as on the bill
  return {
    key, item, qty, choiceIds, ok,
    options: picked.map(c => c.name).join(' · '),
    unitPriceCents: item.priceCents + picked.reduce((a, c) => a + c.priceCents, 0),
  };
}

/** What the server needs for a line. */
export const orderLine = l => ({ itemId: l.item.id, qty: l.qty, ...(l.choiceIds.length ? { options: l.choiceIds } : {}) });

export const hasOptions = item => (item.options || []).length > 0;
