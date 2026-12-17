// Phonetic typing: English letters → Telugu, Tamil, Hindi or Kannada script ("idly" → ఇడ్లీ).
// Runs entirely in the browser; nothing is sent anywhere.
//
// How a word is converted:
//  1. A dish word the business has already translated, or one from the built-in list, is used as is.
//  2. Otherwise it is spelled out sound by sound. All four scripts share the same layout inside their
//     Unicode blocks, so one set of letter positions works for each, with a few per-language rules.
import { DISH_ALIASES, DISH_WORDS } from './dishwords.js';

const BASE = { hi: 0x900, ta: 0xb80, te: 0xc00, kn: 0xc80 };
export const PHONETIC_LANGS = Object.keys(BASE);

// Positions inside each script's Unicode block.
const CONS = {
  k: 0x15, kh: 0x16, g: 0x17, gh: 0x18, ng: 0x19, ch: 0x1a, chh: 0x1b, j: 0x1c, jh: 0x1d, ny: 0x1e,
  T: 0x1f, Th: 0x20, D: 0x21, Dh: 0x22, N: 0x23, t: 0x24, th: 0x25, d: 0x26, dh: 0x27, n: 0x28, nn: 0x29,
  p: 0x2a, ph: 0x2b, b: 0x2c, bh: 0x2d, m: 0x2e, y: 0x2f, r: 0x30, l: 0x32, L: 0x33, zh: 0x34, v: 0x35,
  sh: 0x36, S: 0x37, s: 0x38, h: 0x39,
};
const VOWEL = { a: 0x05, aa: 0x06, i: 0x07, ii: 0x08, u: 0x09, uu: 0x0a, e: 0x0e, E: 0x0f, ai: 0x10, o: 0x12, O: 0x13, au: 0x14 };
const SIGN = { aa: 0x3e, i: 0x3f, ii: 0x40, u: 0x41, uu: 0x42, e: 0x46, E: 0x47, ai: 0x48, o: 0x4a, O: 0x4b, au: 0x4c };
const VIRAMA = 0x4d, ANUSVARA = 0x02, NUKTA = 0x3c, AYTHAM = 0x03;

// Tamil has fewer letters: voiced and breathy sounds are written with the plain letter.
const TAMIL = { kh: 'k', g: 'k', gh: 'k', chh: 'ch', jh: 'j', Th: 'T', D: 'T', Dh: 'T', th: 't', d: 't', dh: 't', ph: 'p', b: 'p', bh: 'p', sh: 'S' };

const LATIN_CONS = ['chh', 'ch', 'kh', 'gh', 'jh', 'th', 'dh', 'ph', 'bh', 'sh', 'zh', 'ck', 'k', 'g', 'c', 'j', 't', 'd', 'p', 'b',
  'm', 'n', 'y', 'r', 'l', 'v', 'w', 's', 'h', 'f', 'z', 'q', 'x'];
const LATIN_VOWELS = [['aa', 'aa'], ['ii', 'ii'], ['ee', 'ii'], ['uu', 'uu'], ['oo', 'uu'], ['ai', 'ai'], ['au', 'au'], ['ou', 'au'],
  ['a', 'a'], ['i', 'i'], ['e', 'e'], ['u', 'u'], ['o', 'o']];
const isVowelLetter = c => c !== undefined && 'aeiou'.includes(c);

/** Default choices per language; suggestions flip them one at a time. */
function defaults(lang) {
  return {
    dentalD: false, dentalT: false, // English-style d/t sound retroflex (డ, ట), as in idly, tikka
    longFinalA: false, shortO: false, longE: false,
    longFinalI: lang === 'te' || lang === 'hi', // ఇడ్లీ, बिरयानी, but ಇಡ್ಲಿ, இட்லி
    breathyTh: lang === 'hi', // th/dh: త / ದ in the south (kothu, pappu), थ / ध in Hindi (thali)
    sh: lang === 'te' || lang === 'ta' ? 'S' : 'sh', // షేక్ / ஷேக், but शेक / ಶೇಕ್
  };
}

/** Splits a lowercase word into consonant and vowel sounds. */
function parse(w) {
  const out = [];
  for (let i = 0; i < w.length;) {
    const c = w[i];
    // y after a consonant and not before a vowel is a vowel: idly, crispy.
    if (c === 'y' && i > 0 && !isVowelLetter(w[i + 1])) { out.push({ v: 'i', y: true }); i++; continue; }
    const v = LATIN_VOWELS.find(([l]) => w.startsWith(l, i));
    if (v) { out.push({ v: v[1] }); i += v[0].length; continue; }
    const k = LATIN_CONS.find(l => w.startsWith(l, i));
    if (!k) { i++; continue; }
    if (k === 'x') out.push({ c: 'k' }, { c: 's' });
    else out.push({ c: k });
    i += k.length;
  }
  return out;
}

function consonantKey(c, next, o) {
  switch (c) {
    case 'ck': case 'q': return 'k';
    case 'c': return next?.v && /^(e|i|ii)$/.test(next.v) ? 's' : 'k'; // cinema / cola
    case 't': return o.dentalT ? 't' : 'T';
    case 'd': return o.dentalD ? 'd' : 'D';
    case 'th': return o.breathyTh ? 'th' : 't';
    case 'dh': return o.breathyTh ? 'dh' : 'd';
    case 'w': return 'v';
    case 'sh': return o.sh;
    default: return c; // includes the special f and z
  }
}

function render(tokens, lang, o) {
  const at = off => String.fromCharCode(BASE[lang] + off);
  const keys = tokens.map((t, i) => (t.c ? consonantKey(t.c, tokens[i + 1], o) : null));
  let s = '';
  tokens.forEach((t, i) => {
    const prev = tokens[i - 1], next = tokens[i + 1], last = i === tokens.length - 1;
    if (t.v) {
      let v = t.v;
      if (last && prev?.c && v === 'a' && o.longFinalA) v = 'aa';
      if (last && prev?.c && v === 'i') v = o.longFinalI ? 'ii' : 'i';
      if (v === 'e' && (o.longE || lang === 'hi')) v = 'E';
      if (v === 'o') v = o.shortO && lang !== 'hi' ? 'o' : 'O';
      if (prev?.c) { if (v !== 'a') s += at(SIGN[v]); } else s += at(VOWEL[v]);
      return;
    }
    let k = keys[i];
    const nextKey = keys[i + 1];
    // n or m before another consonant: ం / ं / ಂ (manchurian, mango), Tamil uses the matching nasal letter.
    if ((k === 'n' || k === 'm') && nextKey && i > 0 && !['y', 'r', 'l', 'v', 'h', 'n', 'm'].includes(nextKey)) {
      if (lang !== 'ta') { s += at(ANUSVARA); return; }
      if (k === 'n') {
        const nk = TAMIL[nextKey] || nextKey;
        k = { k: 'ng', ch: 'ny', j: 'ny', T: 'N', t: 'n' }[nk] || 'nn';
      }
      s += at(CONS[k]) + at(VIRAMA);
      return;
    }
    if (k === 'f') {
      if (lang === 'hi') s += at(CONS.ph) + at(NUKTA);
      else if (lang === 'ta') s += at(AYTHAM) + at(CONS.p);
      else s += at(CONS.ph);
    } else if (k === 'z') {
      s += at(CONS.j) + (lang === 'hi' ? at(NUKTA) : '');
    } else {
      if (lang === 'ta') {
        k = TAMIL[k] || k;
        if (k === 'n') k = i === 0 || nextKey === 't' ? 'n' : 'nn'; // ந at the start, ன elsewhere
      }
      if (k === 'zh' && lang !== 'ta') k = 'L';
      s += at(CONS[k]);
    }
    // A consonant with no vowel after it gets a virama, except at the end of a Hindi word (पनीर, not पनीर्).
    if (!next || next.c) { if (next || lang !== 'hi') s += at(VIRAMA); }
  });
  return s;
}

function spell(word, lang, o = defaults(lang)) {
  return render(parse(word.toLowerCase()), lang, o);
}

/** Word list lookup: the business's own earlier translations first, then the built-in list. */
function lookup(word, lang, learned) {
  const w = word.toLowerCase();
  return learned?.[w] || DISH_WORDS[w]?.[lang] || DISH_WORDS[DISH_ALIASES[w]]?.[lang] || null;
}

/** The best conversion of one English-letter word. */
export function transliterate(word, lang, learned) {
  if (!BASE[lang] || !/[a-z]/i.test(word)) return word;
  return lookup(word, lang, learned) || spell(word, lang);
}

/** Up to `max` choices for one word: known spelling first, then the sound-by-sound spelling and its variations. */
export function suggestions(word, lang, learned, max = 5) {
  if (!BASE[lang] || !/^[a-z]+$/i.test(word)) return [];
  const w = word.toLowerCase();
  const base = defaults(lang);
  const flips = [{}];
  if (/d(?!h)/.test(w)) flips.push({ dentalD: true });
  if (/t(?!h)/.test(w)) flips.push({ dentalT: true });
  if (/[^aeiou]a$/.test(w)) flips.push({ longFinalA: true });
  if (/(^|[^o])o($|[^o])/.test(w) && lang !== 'hi') flips.push({ shortO: true });
  if (/(^|[^e])e($|[^e])/.test(w) && lang !== 'hi') flips.push({ longE: true });
  if (/[^aeiou][iy]$/.test(w)) flips.push({ longFinalI: !base.longFinalI });
  if (/[td]h/.test(w) && lang !== 'ta') flips.push({ breathyTh: !base.breathyTh });
  if (/sh/.test(w) && lang !== 'ta') flips.push({ sh: base.sh === 'S' ? 'sh' : 'S' });
  const out = [lookup(w, lang, learned), ...flips.map(f => spell(w, lang, { ...base, ...f }))].filter(Boolean);
  return [...new Set(out)].slice(0, max);
}

/** Converts every English-letter word in a text, leaving numbers, spaces and punctuation alone. */
export function transliterateText(text, lang, learned) {
  return String(text || '').replace(/[A-Za-z]+/g, w => transliterate(w, lang, learned));
}

/**
 * Word pairs from the business's existing translations ("Masala Dosa" → "మసాలా దోశ" teaches masala and dosa),
 * so the words an owner corrected once come out the same way next time.
 */
export function learnWords(items, lang) {
  const learned = {};
  for (const item of items || []) {
    const tr = item.translations?.[lang]?.name;
    if (!tr) continue;
    const en = item.name.split(/\s+/).filter(Boolean);
    const local = tr.split(/\s+/).filter(Boolean);
    if (en.length !== local.length) continue;
    en.forEach((w, i) => { if (/^[a-z]+$/i.test(w) && !/[a-z]/i.test(local[i])) learned[w.toLowerCase()] = local[i]; });
  }
  return learned;
}
