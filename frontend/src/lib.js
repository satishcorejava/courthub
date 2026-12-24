// Shared helpers for the React app.
import { KINDS } from './menuKinds.js';

export class ApiError extends Error {
  constructor(message, status, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/** Calls the Express gateway. The session cookie is sent automatically; it is HttpOnly, so scripts never see it. */
// Set by the "Confirm it's you" dialog: resolves once two-factor is confirmed again, rejects if cancelled.
let reauth = null;
export const setReauth = fn => { reauth = fn; };

const sending = new Map(); // changes on their way: a double tap gets the first tap's answer instead of doing it twice

export function api(path, options = {}) {
  const { method = 'GET', body } = options;
  if (method === 'GET') return request(path, options);
  const key = `${method} ${path} ${JSON.stringify(body ?? {})}`;
  if (!sending.has(key)) sending.set(key, request(path, options).finally(() => sending.delete(key)));
  return sending.get(key);
}

async function request(path, { method = 'GET', body, retried = false } = {}) {
  const opts = { method, credentials: 'same-origin', headers: {} };
  if (method !== 'GET') {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(body ?? {});
  }
  const res = await fetch('/api' + path, opts).catch(() => { throw new ApiError("Can't connect. Check your internet connection and try again.", 0, 'OFFLINE'); });
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const err = new ApiError(data?.error || `Request failed (${res.status})`, res.status, data?.code);
    // A sensitive change needs "it's you" confirmed in the last 15 minutes: ask, then try once more.
    if (data?.code === 'REAUTH_REQUIRED' && reauth && !retried) {
      const ok = await reauth().then(() => true, () => false);
      if (ok) return request(path, { method, body, retried: true });
    }
    // Any page can hear that the session is over (the console goes back to its sign-in).
    if (data?.code === 'UNAUTHENTICATED') window.dispatchEvent(new CustomEvent('courthub:signed-out', { detail: err.message }));
    throw err;
  }
  return data;
}

// ---------- Passkeys (WebAuthn): the server sends and expects binary values as base64url ----------

const fromB64u = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
const toB64u = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

export const passkeysSupported = () => typeof window !== 'undefined' && !!window.PublicKeyCredential && !!navigator.credentials;

/** A readable reason when the browser's passkey prompt fails or is cancelled. */
export function passkeyError(e) {
  if (e?.name === 'NotAllowedError') return 'The passkey request was cancelled or timed out.';
  if (e?.name === 'InvalidStateError') return 'This device already has a passkey for your account.';
  if (e?.name === 'SecurityError') return 'Passkeys only work on the main CourtHub address, not on this one. Use an authenticator app here.';
  return e?.message || 'The passkey did not work.';
}

/** Makes a passkey from the server's creation options; returns the reply to send back. */
export async function createPasskey(o) {
  const cred = await navigator.credentials.create({ publicKey: {
    ...o,
    challenge: fromB64u(o.challenge),
    user: { ...o.user, id: fromB64u(o.user.id) },
    excludeCredentials: (o.excludeCredentials || []).map(c => ({ ...c, id: fromB64u(c.id) })),
  } });
  return {
    id: cred.id, type: cred.type,
    response: {
      clientDataJSON: toB64u(cred.response.clientDataJSON),
      attestationObject: toB64u(cred.response.attestationObject),
      transports: cred.response.getTransports ? cred.response.getTransports() : [],
    },
  };
}

/** Signs the server's challenge with a passkey; returns the reply to send back. */
export async function signWithPasskey(o) {
  const cred = await navigator.credentials.get({ publicKey: {
    ...o,
    challenge: fromB64u(o.challenge),
    allowCredentials: (o.allowCredentials || []).map(c => ({ ...c, id: fromB64u(c.id) })),
  } });
  return {
    id: cred.id, type: cred.type,
    response: {
      clientDataJSON: toB64u(cred.response.clientDataJSON),
      authenticatorData: toB64u(cred.response.authenticatorData),
      signature: toB64u(cred.response.signature),
      userHandle: cred.response.userHandle ? toB64u(cred.response.userHandle) : '',
    },
  };
}

export const money = (cents, currency = 'INR') =>
  new Intl.NumberFormat('en-IN', { style: 'currency', currency, maximumFractionDigits: cents % 100 ? 2 : 0 }).format(cents / 100);

export function ago(iso) {
  const m = Math.round((Date.now() - new Date(iso)) / 60e3);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  if (m < 48 * 60) return `${Math.round(m / 60)} h ago`;
  return new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
}

/** Work in progress (a half-made bill, a round being taken): survives a reload or a trip to another screen, not a closed tab. */
export const draft = {
  get(k, d) {
    try { return JSON.parse(sessionStorage.getItem(k)) ?? d; } catch { return d; }
  },
  set(k, v) {
    try { if (v && Object.keys(v).length) sessionStorage.setItem(k, JSON.stringify(v)); else sessionStorage.removeItem(k); } catch { /* storage unavailable */ }
  },
};

export const store = {
  get(k, d) {
    try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; }
  },
  set(k, v) {
    try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* storage unavailable */ }
  },
};

export function terms(businessType) {
  return businessType === 'restaurant'
    ? { stall: 'station', stalls: 'stations', Stall: 'Kitchen station', Stalls: 'Kitchen stations', StallStaff: 'Kitchen staff', place: 'restaurant', Place: 'Restaurant' }
    : { stall: 'stall', stalls: 'stalls', Stall: 'Stall', Stalls: 'Stalls', StallStaff: 'Stall staff', place: 'food court', Place: 'Food court' };
}

export function roleLabel(role, businessType) {
  if (role === 'court_admin') return businessType === 'restaurant' ? 'Owner / manager' : 'Food court admin';
  if (role === 'stall_staff') return terms(businessType).StallStaff;
  if (role === 'cashier') return 'Cashier';
  if (role === 'waiter') return 'Waiter';
  return 'Platform admin';
}

export const STATUS_PILL = { new: 'info', preparing: 'warn', ready: 'ok', collected: '', awaiting_payment: 'warn', expired: 'bad' };
export const STATUS_LABEL = { awaiting_payment: 'payment pending', expired: 'not paid' };

/** A stable hue (0-359) from any string, for colourful but consistent menu tiles. */
export const hueOf = s => [...String(s)].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);

/* ---------- Branding: a business's colour, logo and name ---------- */
const DEFAULT_ICON = "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'><text y='.9em' font-size='90'>🍽️</text></svg>";

/* Accessible shades of a brand colour (WCAG AA, 4.5:1): the same hue, darkened or lightened only as much as needed. */
const hexRgb = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
const lum = h => {
  const [r, g, b] = hexRgb(h).map(c => c / 255).map(c => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
export const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
const mix = (h, t, k) => '#' + hexRgb(h).map((c, i) => Math.round(c + (hexRgb(t)[i] - c) * k).toString(16).padStart(2, '0')).join('');
const towards = (h, t, against, target) => {
  for (let k = 0; k <= 1; k += 0.02) { const c = mix(h, t, k); if (contrast(c, against) >= target) return c; }
  return t;
};

/**
 * From any brand colour: the fill for buttons and the ink on it (white, or dark on light brands such as yellow), and the
 * colour for links and accent text on light and on dark backgrounds, which must also read on the accent's own tint
 * (--accent-soft: selected menu entries, tags).
 */
export function accentShades(hex) {
  let fill = hex, ink = '#ffffff';
  if (contrast(hex, '#ffffff') < 4.6) {
    if (lum(hex) > 0.3 && contrast(hex, '#1a1a1a') >= 4.6) ink = '#1a1a1a';
    else fill = towards(hex, '#000000', '#ffffff', 4.6);
  }
  return { fill, ink, fgLight: towards(hex, '#000000', mix('#f6f6f7', fill, 0.11), 4.6), fgDark: towards(hex, '#ffffff', mix('#15151a', fill, 0.2), 4.6) };
}

const DEFAULT_ACCENT = '#ea580c';

export function applyBrand(brand) {
  const root = document.documentElement.style;
  const a = accentShades(brand?.color && /^#[0-9a-f]{6}$/i.test(brand.color) ? brand.color : DEFAULT_ACCENT);
  root.setProperty('--accent', a.fill);
  root.setProperty('--accent-ink', a.ink);
  root.setProperty('--accent-fg-l', a.fgLight);
  root.setProperty('--accent-fg-d', a.fgDark);
  const icon = document.querySelector('link[rel="icon"]');
  if (icon) icon.href = brand?.logo || DEFAULT_ICON;
}

let audio = null;
/** The page's one sound player. Browsers keep it silent until the person has tapped the page once. */
function sound() {
  if (!audio && typeof AudioContext !== 'undefined') audio = new AudioContext();
  return audio;
}
export const soundBlocked = () => { const a = sound(); return !!a && a.state !== 'running'; };
/** Call from a tap. Resolves to whether sound now works. */
export async function allowSound() {
  try { await sound()?.resume(); } catch { /* still blocked */ }
  return !soundBlocked();
}

export function beep() {
  try {
    const ctx = sound();
    if (!ctx || ctx.state !== 'running') return;
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.frequency.value = 880;
    g.gain.setValueAtTime(0.2, ctx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.4);
    o.connect(g).connect(ctx.destination);
    o.start();
    o.stop(ctx.currentTime + 0.4);
  } catch { /* audio not allowed yet */ }
}

/* ---------- Razorpay Checkout ---------- */
let razorpayScript;
function loadRazorpay() {
  razorpayScript ??= new Promise((resolve, reject) => {
    const el = document.createElement('script');
    el.src = 'https://checkout.razorpay.com/v1/checkout.js';
    el.onload = () => resolve(window.Razorpay);
    el.onerror = () => { razorpayScript = undefined; reject(new Error('Could not load Razorpay. Check your connection and try again.')); };
    document.head.appendChild(el);
  });
  return razorpayScript;
}

/**
 * Opens Razorpay Checkout. Resolves with Razorpay's signed response (checked by the server), or null if the
 * customer closed the window. `options` are Razorpay's own (key, order_id or subscription_id, ...).
 */
export async function razorpayCheckout(options) {
  const Razorpay = await loadRazorpay();
  return new Promise((resolve, reject) => {
    const rzp = new Razorpay({ ...options, handler: resolve, modal: { ondismiss: () => resolve(null) } });
    rzp.on('payment.failed', r => reject(new Error(r?.error?.description || 'The payment failed. You can try again.')));
    rzp.open();
  });
}

/* ---------- Menu languages ---------- */
/** Languages a menu can be shown in. English is always available; the others are chosen per business. */
export const MENU_LANGS = {
  en: { name: 'English', native: 'English' },
  te: { name: 'Telugu', native: 'తెలుగు' },
  ta: { name: 'Tamil', native: 'தமிழ்' },
  hi: { name: 'Hindi', native: 'हिन्दी' },
  kn: { name: 'Kannada', native: 'ಕನ್ನಡ' },
};

/** An item's name and description in a language, falling back to English for anything not translated. */
export function itemText(item, lang) {
  const t = (lang && lang !== 'en' && item.translations?.[lang]) || {};
  return { name: t.name || item.name, description: t.description || item.description, translated: !!t.name };
}

/* ---------- Item pictures ---------- */
const DISH_ICONS = [
  [/burger/i, '🍔'], [/fries|chips/i, '🍟'], [/pizza|margherita|farmhouse|pepperoni/i, '🍕'],
  [/mango/i, '🥭'], [/lime|lemon/i, '🍋'], [/coffee|cappuccino|latte|espresso/i, '☕'], [/\btea\b|chai/i, '🍵'],
  [/shake|smoothie|lassi|soda|juice|mojito|cola/i, '🥤'], [/noodle|hakka|chowmein|ramen/i, '🍜'], [/momo|dumpling|samosa/i, '🥟'],
  [/biryani|pulao|fried rice|\brice\b/i, '🍛'], [/thali|curry|masala|paneer|\bdal\b|chole|sambar|meals/i, '🍛'],
  [/dosa|idli|vada|uttapam|parotta|paratha|roti|naan|chapati|puri/i, '🫓'], [/roll|wrap|kathi|shawarma|frankie/i, '🌯'],
  [/chicken|wings|tandoori|kebab/i, '🍗'], [/sandwich|toast/i, '🥪'], [/ice ?cream|sundae|kulfi/i, '🍨'],
  [/cake|brownie|pastry|dessert/i, '🍰'], [/salad/i, '🥗'], [/egg|omelet/i, '🍳'], [/prawn|shrimp/i, '🍤'], [/fish/i, '🐟'], [/soup/i, '🍲'],
];
/** An icon for a dish from its name ("Chicken Biryani" → 🍛), else the stall's emoji. */
export const dishEmoji = (name, fallback = '🍽️') => DISH_ICONS.find(([re]) => re.test(name || ''))?.[1]
  || KINDS.find(k => k.dish.test(name || ''))?.emoji || fallback || '🍽️'; // then the kind of dish (Rasmalai → 🍨)

/** Shrinks a chosen photo to 640×480 (or the given size), centre-cropped JPEG, as a data: URL small enough to upload. */
export async function resizePhoto(file, { width = 640, height = 480 } = {}) {
  if (!file?.type?.startsWith('image/')) throw new Error('Choose a photo (JPEG, PNG or WebP)');
  const bitmap = await createImageBitmap(file).catch(() => { throw new Error('That photo could not be opened'); });
  const W = width, H = height;
  const scale = Math.max(W / bitmap.width, H / bitmap.height);
  const sw = W / scale, sh = H / scale;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, W, H);
  ctx.drawImage(bitmap, (bitmap.width - sw) / 2, (bitmap.height - sh) / 2, sw, sh, 0, 0, W, H);
  for (const q of [0.85, 0.75, 0.6]) {
    const url = canvas.toDataURL('image/jpeg', q);
    if (url.length < 500_000) return url;
  }
  throw new Error('That photo is too detailed to upload; try another one');
}
