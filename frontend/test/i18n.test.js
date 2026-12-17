// Checks the customer-page translations: every phrase in all five languages, same placeholders, no stray English.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { STRINGS, UI_LANGS, translator, errorText } from '../src/i18n.js';

const placeholders = s => (s.match(/\{\w+\}/g) || []).sort().join(',');
const SCRIPT = { te: /[ఀ-౿]/, ta: /[஀-௿]/, hi: /[ऀ-ॿ]/, kn: /[ಀ-೿]/ };
// Phrases that are the same in every language (brand or payment names).
const SAME_EVERYWHERE = new Set(['methodUpi']);

test('every phrase exists in all five languages with matching placeholders', () => {
  for (const [key, entry] of Object.entries(STRINGS)) {
    for (const lang of UI_LANGS) {
      assert.ok(lang in entry, `${key} is missing ${lang}`);
      if (key.startsWith('err_') && lang === 'en') continue; // English uses the server's own message
      assert.ok(entry[lang], `${key} is empty in ${lang}`);
      assert.equal(placeholders(entry[lang]), placeholders(entry.en || entry.te), `${key} placeholders differ in ${lang}`);
    }
  }
});

test('translations are written in their own script', () => {
  for (const [key, entry] of Object.entries(STRINGS)) {
    if (SAME_EVERYWHERE.has(key)) continue;
    for (const lang of ['te', 'ta', 'hi', 'kn']) {
      assert.match(entry[lang], SCRIPT[lang], `${key} in ${lang} has no ${lang} letters`);
    }
  }
});

test('translator fills placeholders and falls back to English', () => {
  assert.equal(translator('te')('payAmount', { amount: '₹156' }), '₹156 చెల్లించండి');
  assert.equal(translator('fr')('total'), 'Total');
  assert.equal(translator('kn')('no-such-key'), 'no-such-key');
});

test('server errors: translated by code, else the server message', () => {
  const t = translator('hi');
  assert.equal(errorText(t, { code: 'PAYMENT_FAILED', message: 'The payment was not completed.' }), 'भुगतान पूरा नहीं हुआ। आप फिर से कोशिश कर सकते हैं।');
  assert.equal(errorText(t, { code: 'SOMETHING_ELSE', message: 'Server text' }), 'Server text');
  assert.equal(errorText(translator('en'), { code: 'ITEM_UNAVAILABLE', message: 'Masala Dosa is sold out' }), 'Masala Dosa is sold out');
});
