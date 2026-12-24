import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { api, applyBrand } from './lib.js';
import { setStreamDown } from './ui.jsx';

const AppContext = createContext(null);

/**
 * App-wide state: which site we are on (the platform, or one business's own web address), who is signed in,
 * the brand shown in the header, and toasts.
 */
export function AppProvider({ children }) {
  const [site, setSite] = useState(null);
  const [me, setMe] = useState(undefined); // undefined = still loading, null = signed out, false = could not find out
  const [startError, setStartError] = useState(null);
  const [pageBrand, setPageBrand] = useState(null);
  const [toasts, setToasts] = useState([]);

  const refreshMe = useCallback(async () => {
    // Signed out comes back as { user: null }. A failed request (no connection, server restarting) proves nothing, so
    // someone who is signed in stays signed in.
    try {
      const r = await api('/auth/me');
      const m = r?.user ? r : null;
      setMe(m);
      return m;
    } catch (e) {
      if (e.status && e.status < 500) { setMe(m => m ?? null); return null; } // e.g. the business is suspended
      setMe(m => (m === undefined ? false : m)); // could not ask: nobody is signed out, the app offers to try again
      return null;
    }
  }, []);

  // Which site this is decides everything else, so a failure is shown (with a retry), never guessed at.
  const start = useCallback(async () => {
    await Promise.all([api('/site').then(s => { setSite(s); setStartError(null); }, setStartError), refreshMe()]);
  }, [refreshMe]);
  useEffect(() => { start(); }, [start]);
  // Opened without a connection: try again by itself as soon as there is one.
  const stuck = !!startError || me === false;
  useEffect(() => {
    if (!stuck) return undefined;
    window.addEventListener('online', start);
    return () => window.removeEventListener('online', start);
  }, [stuck, start]);

  const brand = pageBrand || (site?.mode === 'tenant' ? site.brand : null);
  useEffect(() => applyBrand(brand), [brand]);

  const toast = useCallback((message, bad = false) => {
    const id = Math.random();
    setToasts(t => [...t, { id, message, bad }]);
    setTimeout(() => setToasts(t => t.filter(x => x.id !== id)), bad ? 7000 : 3500);
  }, []);

  // The session ended (timed out, or signed out elsewhere): every page that needs one goes back to its sign-in.
  useEffect(() => {
    const onOut = () => setMe(m => (m ? null : m));
    window.addEventListener('courthub:signed-out', onOut);
    return () => window.removeEventListener('courthub:signed-out', onOut);
  }, []);

  const signOut = useCallback(async () => {
    try {
      await api('/auth/logout', { method: 'POST' });
      try { sessionStorage.clear(); } catch { /* storage unavailable */ }
      setMe(null);
      return true;
    } catch (e) {
      toast(`You are still signed in. ${e.message}`, true);
      return false;
    }
  }, [toast]);

  return (
    <AppContext.Provider value={{ site, start, startError, me: me || (me === false ? undefined : me), meFailed: me === false, refreshMe, signOut, brand, setPageBrand, toast }}>
      {children}
      {/* Always on the page, so screen readers announce each new message (errors at once). */}
      <div className="toast-stack">
      <div className="toasts" aria-live="polite">
        {toasts.filter(t => !t.bad).map(t => <div key={t.id} className="toast">{t.message}</div>)}
      </div>
      <div className="toasts" role="alert">
        {toasts.filter(t => t.bad).map(t => <div key={t.id} className="toast bad">{t.message}</div>)}
      </div>
      </div>
    </AppContext.Provider>
  );
}

export const useApp = () => useContext(AppContext);

/** Shows a business's brand in the header while a page is open. */
export function usePageBrand(brand) {
  const { setPageBrand } = useApp();
  const key = brand ? JSON.stringify(brand) : '';
  useEffect(() => {
    setPageBrand(brand || null);
    return () => setPageBrand(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, setPageBrand]);
}

let streams = 0;
/**
 * Subscribes to a live-update stream while the component is mounted. If the stream drops it keeps trying (the browser
 * itself gives up when the server answers with an error, e.g. during a restart), and once it is back it calls
 * `resync` to catch up on what was missed.
 */
export function useLive(url, handlers) {
  const ref = useRef(handlers);
  ref.current = handlers;
  useEffect(() => {
    if (!url) return undefined;
    const id = ++streams;
    let es, timer, tries = 0, dropped = false;
    const open = () => {
      es = new EventSource(url);
      for (const name of Object.keys(ref.current)) {
        if (name !== 'resync') es.addEventListener(name, e => ref.current[name]?.(JSON.parse(e.data)));
      }
      es.onopen = () => {
        tries = 0;
        setStreamDown(id, false);
        if (dropped) { dropped = false; ref.current.resync?.(); }
      };
      es.onerror = () => {
        dropped = true;
        setStreamDown(id, true);
        if (es.readyState !== EventSource.CLOSED) return; // the browser is already retrying
        clearTimeout(timer);
        timer = setTimeout(open, Math.min(15000, 1000 * 2 ** tries++));
      };
    };
    open();
    return () => { clearTimeout(timer); es.close(); setStreamDown(id, false); };
  }, [url]);
}
