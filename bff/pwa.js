// What a phone or computer needs to install CourtHub as an app: a manifest (name, start page, colours) and icons.
//
//   /pwa/store/<slug>.webmanifest    the business's ordering page, under its own name and logo
//   /pwa/staff/<slug>.webmanifest    the staff app of that business
//   /pwa/kiosk|board/<slug>…         the self-order kiosk and the pickup board, full screen
//   /pwa/console.webmanifest         the platform console
//   /pwa/icon/<slug>/<kind>.png      icons drawn from the logo, or from the brand colour when there is none
//
// Everything here comes from what the business already shows the public.
import crypto from 'node:crypto';
import express from 'express';
import sharp from 'sharp';

const DEFAULT_COLOR = '#c94c0a';
const LOGO = /^data:image\/(?:png|jpeg|webp|svg\+xml);base64,([A-Za-z0-9+/]+={0,2})$/;
const SLUG = '[a-z0-9-]{1,60}';
const OWN = '-'; // CourtHub itself, in icon addresses

/** kind → size, how much of the square the logo may fill, and whether the plate has round corners. */
const ICONS = {
  192: [192, 0.74, true], 512: [512, 0.74, true],
  'maskable-192': [192, 0.56, false], 'maskable-512': [512, 0.56, false], // phones cut these to a circle or squircle
  'apple-180': [180, 0.72, false],
};

/** A small cache that forgets the oldest entry when it is full. */
export function lru(max) {
  const m = new Map();
  return {
    get(k) { const v = m.get(k); if (v !== undefined) { m.delete(k); m.set(k, v); } return v; },
    set(k, v) { m.delete(k); m.set(k, v); if (m.size > max) m.delete(m.keys().next().value); },
    delete: k => m.delete(k),
  };
}

const colorOf = b => (/^#[0-9a-f]{6}$/i.test(b?.color || '') ? b.color : DEFAULT_COLOR);
const isLight = hex => {
  const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
  return 0.299 * r + 0.587 * g + 0.114 * b > 165;
};

const plate = (size, fill, round) => Buffer.from(
  `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"><rect width="${size}" height="${size}" rx="${round ? size * 0.22 : 0}" fill="${fill}"/></svg>`);
/** A fork and knife, as shapes rather than text, so it looks the same on a server that has no fonts. */
const cutlery = (size, share, color) => {
  const s = (size * share) / 24, at = (size - 24 * s) / 2;
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"><g transform="translate(${at} ${at}) scale(${s})" fill="none" stroke="${color}" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M5 2.5v5.5a3 3 0 0 0 6 0V2.5M8 2.5v19"/><path d="M18 21.5V2.5c-2.6 1.4-3.8 4.6-3.8 8.2 0 2 1.3 3 3.8 3"/></g></svg>`);
};

async function logoPicture(logo, box) {
  const data = LOGO.exec(logo || '')?.[1];
  if (!data) return null;
  const input = Buffer.from(data, 'base64');
  const limits = { limitInputPixels: 40e6, failOn: 'error' };
  const { format, width, height } = await sharp(input, limits).metadata();
  // Vector logos are drawn at the size needed instead of being enlarged.
  const density = format === 'svg' ? Math.min(2400, Math.max(1, (72 * box) / Math.max(width, height))) : undefined;
  return sharp(input, { ...limits, density }).rotate().resize(box, box, { fit: 'inside' }).timeout({ seconds: 5 }).png().toBuffer();
}

export async function drawIcon(brand, kind) {
  const [size, share, round] = ICONS[kind];
  const color = colorOf(brand);
  const logo = await logoPicture(brand?.logo, Math.round(size * share)).catch(() => null); // a damaged logo: use the plain icon
  return sharp(plate(size, logo ? '#ffffff' : color, round))
    .composite([{ input: logo || cutlery(size, share * 0.86, isLight(color) ? '#1a1a1a' : '#ffffff'), gravity: 'centre' }])
    .png().toBuffer();
}

/** Changes when the logo or colour does, so a new icon gets a new address. */
const versionOf = b => crypto.createHash('sha256').update(`${colorOf(b)}|${b?.logo || ''}`).digest('hex').slice(0, 10);

export function manifest(app, brand, ownAddress = false) {
  const slug = brand?.slug || OWN, v = versionOf(brand);
  const icon = kind => `/pwa/icon/${slug}/${kind}.png?v=${v}`;
  const base = {
    lang: 'en', dir: 'ltr', display: 'standalone', background_color: '#ffffff', theme_color: colorOf(brand),
    icons: [192, 512].flatMap(n => [
      { src: icon(n), sizes: `${n}x${n}`, type: 'image/png', purpose: 'any' },
      { src: icon(`maskable-${n}`), sizes: `${n}x${n}`, type: 'image/png', purpose: 'maskable' }]),
  };
  const shortcut = (name, url) => ({ name, url, icons: [{ src: icon(192), sizes: '192x192', type: 'image/png' }] });
  switch (app) {
    case 'store': {
      const home = ownAddress ? '/' : `/c/${slug}`;
      return { ...base, id: `/c/${slug}`, name: brand.name, short_name: brand.name, description: brand.tagline || `Order from ${brand.name}`,
        start_url: home, scope: home, categories: ['food'] };
    }
    case 'staff':
      return { ...base, id: '/staff', name: `${brand.name} Staff`, short_name: `${brand.name} Staff`, description: 'Counter, kitchen, floor and orders',
        start_url: '/staff', scope: '/', categories: ['business', 'food'],
        shortcuts: [shortcut('Counter', '/staff/counter'), shortcut('Kitchen', '/staff/kitchen'), shortcut('Floor', '/staff/floor'), shortcut('Orders', '/staff/orders')] };
    case 'kiosk':
      return { ...base, id: `/kiosk/${slug}`, name: `${brand.name} Kiosk`, short_name: 'Kiosk', start_url: `/kiosk/${slug}`, scope: `/kiosk/${slug}`, display: 'fullscreen' };
    case 'board':
      return { ...base, id: `/board/${slug}`, name: `${brand.name} Pickup board`, short_name: 'Pickup board', start_url: `/board/${slug}`, scope: `/board/${slug}`,
        display: 'fullscreen', background_color: '#0b0b0f', theme_color: '#0b0b0f' };
    default:
      return { ...base, id: '/console', name: 'CourtHub Console', short_name: 'Console', description: 'Run the CourtHub platform', start_url: '/console', scope: '/console', categories: ['business'] };
  }
}

/** `lookup(path, req)` asks the backend and resolves to { status, data }. */
export function pwaRoutes(lookup) {
  const router = express.Router();
  const brands = lru(500), icons = lru(300);

  const ask = async (key, path, req, pick) => {
    const hit = brands.get(key);
    if (hit && hit.until > Date.now()) return hit.value;
    const value = lookup(path, req).then(({ status, data }) => {
      if (status >= 500) throw Object.assign(new Error('The service is unavailable'), { status: 503 });
      return status === 200 ? pick(data) : null;
    });
    brands.set(key, { value, until: Date.now() + 5 * 60e3 });
    value.catch(() => brands.delete(key));
    return value;
  };
  const brandOf = (slug, req) => ask(`b:${slug}`, `/api/public/courts/${slug}`, req,
    d => (d?.court ? { slug: d.court.slug, name: d.court.name, tagline: d.court.tagline, color: d.court.color, logo: d.court.logo } : null));
  /** On a business's own web address its ordering page is the home page. */
  const isOwnAddress = async (slug, req) => (await ask(`h:${req.hostname}`, '/api/site', req, d => d?.brand?.slug || '')) === slug;

  const send = (res, body) => res.set('Cache-Control', 'public, max-age=300').type('application/manifest+json').send(JSON.stringify(body));
  const missing = res => res.status(404).set('Cache-Control', 'no-store').json({ error: 'Not found' });

  router.get('/console.webmanifest', (req, res) => send(res, manifest('console', null)));
  router.get(new RegExp(`^/(store|staff|kiosk|board)/(${SLUG})\\.webmanifest$`), async (req, res) => {
    const [app, slug] = [req.params[0], req.params[1]];
    const brand = await brandOf(slug, req);
    if (!brand) return missing(res);
    send(res, manifest(app, brand, app === 'store' && await isOwnAddress(slug, req)));
  });
  router.get(new RegExp(`^/icon/(-|${SLUG})/([a-z0-9-]+)\\.png$`), async (req, res) => {
    const [slug, kind] = [req.params[0], req.params[1]];
    if (!Object.hasOwn(ICONS, kind)) return missing(res);
    const brand = slug === OWN ? null : await brandOf(slug, req);
    if (slug !== OWN && !brand) return missing(res);
    const v = versionOf(brand), key = `${v}/${kind}`;
    let png = icons.get(key);
    if (!png) { png = drawIcon(brand, kind); icons.set(key, png); png.catch(() => icons.delete(key)); }
    const body = await png;
    res.set('Cache-Control', req.query.v === v ? 'public, max-age=31536000, immutable' : 'public, max-age=300').type('png').send(body);
  });
  router.use((req, res) => missing(res));
  // eslint-disable-next-line no-unused-vars
  router.use((err, req, res, next) => res.status(err.status || 503).set('Cache-Control', 'no-store').json({ error: 'The service is starting or unavailable. Please try again shortly.' }));
  return router;
}
