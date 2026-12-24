// CourtHub as an installed app: which app a page belongs to, the browser's offer to install it, and new versions.
import { useSyncExternalStore } from 'react';

/** The app a page can be installed as: { app, slug }, or null for pages nobody should install (one table's QR, one booking). */
export function appOf(path, { site, me } = {}) {
  const [area, slug] = path.split('/').filter(Boolean);
  const own = site?.mode === 'tenant' ? site.brand?.slug : null;
  if (area === 'console') return { app: 'console', slug: null };
  // Only once we know whose staff app it is, so its name and icon don't change after signing in.
  if (area === 'staff') return me?.tenant?.slug ? { app: 'staff', slug: me.tenant.slug } : null;
  if ((area === 'c' || area === 'book') && slug) return { app: 'store', slug };
  if (!area && own) return { app: 'store', slug: own };
  if ((area === 'kiosk' || area === 'board') && (slug || own)) return { app: area, slug: slug || own };
  return null;
}

const store = () => {
  const listeners = new Set();
  let value = null;
  return {
    get: () => value,
    set(v) { value = v; listeners.forEach(f => f()); },
    subscribe(f) { listeners.add(f); return () => listeners.delete(f); },
  };
};
const offer = store(); // the browser's "install" event, while there is one
const update = store(); // true once a newer version has been downloaded
const use = s => useSyncExternalStore(s.subscribe, s.get);

const link = (rel, href) => {
  let el = document.head.querySelector(`link[rel="${rel}"]`);
  if (!href) { el?.remove(); return; }
  if (!el) { el = document.createElement('link'); el.rel = rel; document.head.append(el); }
  if (el.getAttribute('href') !== href) el.setAttribute('href', href);
};
const meta = (name, content) => {
  let el = document.head.querySelector(`meta[name="${name}"]`);
  if (!el) { el = document.createElement('meta'); el.name = name; document.head.append(el); }
  el.content = content;
};

const current = store(); // the address of this page's manifest
/** Tells the browser which app this page is (see appOf). */
export function setApp(app, brand) {
  const href = !app ? '' : app.slug ? `/pwa/${app.app}/${encodeURIComponent(app.slug)}.webmanifest` : `/pwa/${app.app}.webmanifest`;
  if (href !== (current.get() || '')) { current.set(href); offer.set(null); } // an offer to install the previous page's app is no longer right
  link('manifest', href);
  link('apple-touch-icon', app && `/pwa/icon/${app.slug ? encodeURIComponent(app.slug) : '-'}/apple-180.png`);
  const name = brand?.name || 'CourtHub';
  meta('apple-mobile-web-app-title', app?.app === 'console' ? 'CourtHub Console' : app?.app === 'staff' ? `${name} Staff` : name);
}

export const installed = () => matchMedia('(display-mode: standalone), (display-mode: fullscreen)').matches || navigator.standalone === true;
/** iPhones and iPads never offer: people add the app from the Share menu. (iPads say they are Macs, but have touch.) */
export const isApple = (ua, touch) => /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && touch > 1);

/** How this page can be installed here: 'prompt' (the browser asks), 'share' (iPhone, iPad), or null. */
export function useInstall() {
  const event = use(offer), app = use(current);
  const how = installed() ? null : event ? 'prompt' : app && isApple(navigator.userAgent, navigator.maxTouchPoints) ? 'share' : null;
  const install = async () => {
    offer.set(null); // the browser lets an offer be used once
    await event?.prompt().catch(() => {}); // the browser changed its mind: nothing to do
  };
  return [how, install];
}

/** Whether a newer version is ready; it starts with the next page load. */
export const useUpdate = () => use(update);

export function startPwa() {
  window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); offer.set(e); });
  window.addEventListener('appinstalled', () => offer.set(null));
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return;
  const sw = navigator.serviceWorker;
  let had = !!sw.controller;
  sw.addEventListener('controllerchange', () => {
    if (had) { update.set(true); return; }
    had = true;
    sw.controller?.postMessage({ type: 'keep', urls: performance.getEntriesByType('resource').map(r => r.name) });
  });
  const register = () => sw.register('/sw.js', { updateViaCache: 'none' }).then(reg => {
    // Kitchen screens and counters stay open for days, so they look for a new version themselves.
    const check = () => { if (navigator.onLine) reg.update().catch(() => {}); };
    setInterval(check, 60 * 60e3);
    let last = Date.now();
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && Date.now() - last > 10 * 60e3) { last = Date.now(); check(); }
    });
  }).catch(e => console.warn('Working without offline support:', e.message));
  if (document.readyState === 'complete') register(); else window.addEventListener('load', register);
}
