// Phonetic typing for the menu Translate window: English letters → Telugu, Tamil, Hindi, Kannada.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { learnWords, suggestions, transliterate, transliterateText } from '../src/translit.js';
import { DISH_ALIASES, DISH_WORDS } from '../src/dishwords.js';

test('the examples owners will type first', () => {
  assert.equal(transliterate('idly', 'te'), 'ఇడ్లీ');
  assert.equal(transliterate('Idly', 'te'), 'ఇడ్లీ', 'capital letters make no difference');
  assert.equal(transliterate('idly', 'ta'), 'இட்லி');
  assert.equal(transliterate('idly', 'hi'), 'इडली');
  assert.equal(transliterate('idly', 'kn'), 'ಇಡ್ಲಿ');
  assert.equal(transliterateText('Chicken Biryani', 'te'), 'చికెన్ బిర్యానీ');
  assert.equal(transliterateText('Veg Momos (8)', 'te'), 'వెజ్ మోమోస్ (8)', 'numbers and brackets are kept');
});

test('words not in the list are spelled out sound by sound', () => {
  assert.equal(transliterate('pesarattu', 'te'), 'పెసరట్టు');
  assert.equal(transliterate('punugulu', 'te'), 'పునుగులు');
  assert.equal(transliterate('gongura', 'te'), 'గోంగుర', 'n before a consonant becomes ం');
  assert.equal(transliterate('mirchi', 'te'), 'మిర్చీ');
  assert.equal(transliterate('kozhukattai', 'ta'), 'கோழுகட்டை');
  assert.equal(transliterate('thayir', 'ta'), 'தயிர்');
  assert.equal(transliterate('paneer', 'hi'), 'पनीर', 'no virama at the end of a Hindi word');
  assert.equal(transliterate('pizzaz', 'hi'), 'पिज़्ज़ज़', 'z gets a nukta in Hindi');
  assert.equal(transliterate('fry', 'ta'), 'ஃப்ரி', 'f is written ஃப in Tamil');
});

test('choices: known spelling first, then variations, no repeats', () => {
  const c = suggestions('vada', 'te');
  assert.equal(c[0], 'వడ');
  assert.ok(c.includes('వద') && c.includes('వడా'));
  assert.equal(new Set(c).size, c.length);
  assert.ok(suggestions('kothu', 'te').includes('కోథు'), 'breathy th offered');
  assert.deepEqual(suggestions('12', 'te'), []);
  assert.deepEqual(suggestions('idly', 'fr'), []);
});

test('the business\'s own earlier translations win over the built-in list', () => {
  const items = [
    { name: 'Masala Dosa', translations: { te: { name: 'మసాలా దోసె' } } },
    { name: 'Special Thali (Large)', translations: { te: { name: 'స్పెషల్ థాలీ' } } }, // word counts differ: ignored
  ];
  const learned = learnWords(items, 'te');
  assert.deepEqual(learned, { masala: 'మసాలా', dosa: 'దోసె' });
  assert.equal(transliterate('dosa', 'te', learned), 'దోసె');
  assert.equal(suggestions('dosa', 'te', learned)[0], 'దోసె');
});

test('every built-in word has all four scripts, and aliases point at real words', () => {
  const script = { te: /^[ఀ-౿‌]+$/, ta: /^[஀-௿]+$/, hi: /^[ऀ-ॿ]+$/, kn: /^[ಀ-೿‌]+$/ };
  for (const [w, v] of Object.entries(DISH_WORDS)) {
    for (const l of Object.keys(script)) assert.match(v[l], script[l], `${w} in ${l}`);
  }
  for (const [a, w] of Object.entries(DISH_ALIASES)) assert.ok(DISH_WORDS[w], `${a} → ${w}`);
});
