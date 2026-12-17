/**
 * Kinds of menu section, recognised from dish names, so the app can suggest a category when an item is added
 * ("Gulab jamun" → Desserts, "Masala dosa" → Tiffins) and offer ready-made categories. No AI service: just keywords,
 * checked in order (the more specific kinds first, so "Paneer tikka" is a starter, not a curry).
 *   dish: matches item names; cat: matches the names owners give such categories.
 */
export const KINDS = [
  { key: 'desserts', name: 'Desserts', emoji: '🍨',
    dish: /gulab|jamun|rasgul+a|ras ?malai|kheer|payasam|halwa|jalebi|lad+o+|laddu|barfi|mysore pak|kulfi|ice ?cream|sundae|brownie|cake|pastry|pudding|dessert|falooda|rabri|shrikhand|fruit salad|\bsweets\b/i,
    cat: /dessert|sweet|mithai/i },
  { key: 'beverages', name: 'Beverages', emoji: '🥤',
    dish: /\btea\b|chai|coffee|cappuccino|latte|espresso|juice|shake|smoothie|\blassi\b|butter ?milk|chaas|soda|mojito|cola|lemonade|nimbu|\bwater\b|mocktail|milk\b/i,
    cat: /beverage|drink|juice|shake|cool|coffee|\btea\b|chai/i },
  { key: 'tiffins', name: 'Tiffins', emoji: '🫓',
    dish: /dosa|dosai|idli|idly|vada|wada|uttapam|upma|pongal|pesarattu|appam|idiyappam|poori|puri bhaji|bonda|bajji|ragi/i,
    cat: /tiffin|breakfast|south indian|dosa/i },
  { key: 'soups', name: 'Soups', emoji: '🍲', dish: /soup|shorba|rasam\b/i, cat: /soup/i },
  { key: 'salads', name: 'Salads', emoji: '🥗', dish: /salad|raita/i, cat: /salad/i },
  { key: 'chinese', name: 'Indo-Chinese', emoji: '🥡',
    dish: /noodle|hakka|chow ?mein|manchurian|schezwan|szechuan|chop ?suey|chilli (paneer|chicken|gobi|fish)|fried rice|momo|dim ?sum/i,
    cat: /chinese|oriental|asian|wok|noodle/i },
  { key: 'starters', name: 'Starters', emoji: '🍢',
    dish: /tikka|kebab|kabab|\b65\b|pakod?a|pakora|samosa|cutlet|lollipop|wings|nachos|fries|fingers|tandoori (chicken|paneer|gobi|fish|prawn|mushroom)|seekh|bruschetta|starter|appetizer|chaat|pani ?puri|bhel|spring roll/i,
    cat: /starter|appetizer|appetiser|snack|small plate|chaat/i },
  { key: 'breads', name: 'Breads', emoji: '🫓', dish: /naan|roti|kulcha|paratha|parotta|chapati|chapathi|phulka|bhatura/i, cat: /bread|roti|naan/i },
  { key: 'rice', name: 'Biryani & rice', emoji: '🍛', dish: /biryani|biriyani|pulao|pulav|\brice\b|khichdi|bisi bele/i, cat: /biryani|rice/i },
  { key: 'burgers', name: 'Burgers', emoji: '🍔', dish: /burger/i, cat: /burger/i },
  { key: 'pizza', name: 'Pizza', emoji: '🍕', dish: /pizza|margherita|farmhouse|pepperoni|calzone/i, cat: /pizza/i },
  { key: 'rolls', name: 'Rolls & wraps', emoji: '🌯', dish: /roll|wrap|kathi|shawarma|frankie|burrito/i, cat: /roll|wrap|shawarma/i },
  { key: 'sandwiches', name: 'Sandwiches', emoji: '🥪', dish: /sandwich|sub\b|panini|toast/i, cat: /sandwich|sub/i },
  { key: 'mains', name: 'Main course', emoji: '🍛',
    dish: /curry|masala|makhani|butter chicken|korma|kadai|kadhai|dal\b|daal|chole|rajma|paneer|thali|meals|gravy|kofta|vindaloo|saag|palak|aloo/i,
    cat: /main|curry|curries|gravy|entr[eé]e|thali|meals/i },
];

/**
 * The category to suggest for a new item: the first kind its name matches, and the owner's own category of that kind
 * if there is one (for a food court, among `categories` already narrowed to the stall). Null when nothing matches.
 * Returns { kind, existing } — existing is null when the owner has no such category yet (the app can offer to make it).
 */
export function suggestCategory(itemName, categories = []) {
  const name = (itemName || '').trim();
  if (name.length < 3) return null;
  const kind = KINDS.find(k => k.dish.test(name));
  if (!kind) return null;
  const existing = categories.find(c => kind.cat.test(c.name)) || null;
  return { kind, existing };
}

/**
 * Ready-made categories: a section and its common items, for the owner to price (typical Indian prices are offered as
 * a hint, in rupees) or remove before adding.
 */
export const TEMPLATES = [
  { key: 'tiffins', name: 'South Indian tiffins', emoji: '🫓', items: [
    ['Idli (2 pcs)', 40], ['Medu Vada', 45], ['Plain Dosa', 60], ['Masala Dosa', 80], ['Onion Uttapam', 85], ['Ven Pongal', 70], ['Upma', 50], ['Poori Bhaji', 70]] },
  { key: 'beverages', name: 'Beverages', emoji: '🥤', items: [
    ['Filter Coffee', 30], ['Masala Chai', 25], ['Fresh Lime Soda', 50], ['Sweet Lassi', 60], ['Buttermilk', 30], ['Cold Coffee', 90], ['Mango Shake', 100], ['Mineral Water', 20]] },
  { key: 'desserts', name: 'Desserts', emoji: '🍨', items: [
    ['Gulab Jamun', 60], ['Rasmalai', 80], ['Gajar Halwa', 90], ['Kulfi', 70], ['Vanilla Ice Cream', 60], ['Chocolate Brownie', 110], ['Fruit Salad', 80]] },
  { key: 'starters', name: 'Starters', emoji: '🍢', items: [
    ['Paneer Tikka', 220], ['Veg Spring Roll', 160], ['Gobi 65', 160], ['French Fries', 120], ['Chicken 65', 220, false], ['Chicken Tikka', 260, false], ['Fish Fingers', 280, false]] },
  { key: 'chinese', name: 'Indo-Chinese', emoji: '🥡', items: [
    ['Veg Hakka Noodles', 160], ['Veg Fried Rice', 150], ['Gobi Manchurian', 170], ['Chilli Paneer', 210], ['Veg Momos', 120], ['Chicken Fried Rice', 190, false], ['Chilli Chicken', 230, false]] },
  { key: 'mains', name: 'Main course', emoji: '🍛', items: [
    ['Dal Tadka', 180], ['Dal Makhani', 220], ['Paneer Butter Masala', 260], ['Kadai Paneer', 250], ['Chole Masala', 190], ['Butter Chicken', 300, false], ['Chicken Curry', 280, false]] },
  { key: 'breads', name: 'Breads', emoji: '🫓', items: [
    ['Tandoori Roti', 30], ['Butter Naan', 50], ['Garlic Naan', 70], ['Laccha Paratha', 60], ['Kulcha', 60]] },
  { key: 'rice', name: 'Biryani & rice', emoji: '🍛', items: [
    ['Veg Biryani', 200], ['Jeera Rice', 140], ['Curd Rice', 120], ['Steamed Rice', 90], ['Chicken Biryani', 260, false], ['Mutton Biryani', 320, false]] },
].map(t => ({ ...t, items: t.items.map(([name, typical, isVeg = true]) => ({ name, typical, isVeg })) }));
