import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { api, applyBrand } from './lib.js';

const AppContext = createContext(null);

/**
 * App-wide state: which site we are on (the platform, or one business's own web address), who is signed in,
 * the brand shown in the header, and toasts.
 */
export function AppProvider({ children }) {
  const [site, setSite] = useState(null);
  const [me, setMe] = useState(undefined); // undefined = still loading, null = signed out
  const [pageBrand, setPageBrand] = useState(null);
  const [toasts, setToasts] = useState([]);

  const refreshMe = useCallback(async () => {
    // Signed out comes back as { user: null }; treat it (and any failure) as no session.
    const m = await api('/auth/me').then(r => (r?.user ? r : null)).catch(() => null);
    setMe(m);
    return m;
  }, []);

  useEffect(() => {
    api('/site').catch(() => ({ mode: 'platform' })).then(setSite);
    refreshMe();
  }, [refreshMe]);

  const brand = pageBrand || (site?.mode === 'tenant' ? site.brand : null);
  useEffect(() => applyBrand(brand), [brand]);

  const toast = useCallback((message, bad = false) => {
    const id = Math.random();
    setToasts(t => [...t, { id, message, bad }]);
    setTimeout(() => setToasts(t => t.filter(x => x.id !== id)), 3200);
  }, []);

  const signOut = useCallback(async () => {
    await api('/auth/logout', { method: 'POST' });
    setMe(null);
  }, []);

  return (
    <AppContext.Provider value={{ site, me, refreshMe, signOut, brand, setPageBrand, toast }}>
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

/** Subscribes to a live-update stream while the component is mounted. */
export function useLive(url, handlers) {
  const ref = useRef(handlers);
  ref.current = handlers;
  useEffect(() => {
    if (!url) return undefined;
    const es = new EventSource(url);
    const names = Object.keys(ref.current);
    const listeners = names.map(name => {
      const fn = e => ref.current[name]?.(JSON.parse(e.data));
      es.addEventListener(name, fn);
      return [name, fn];
    });
    return () => {
      listeners.forEach(([n, fn]) => es.removeEventListener(n, fn));
      es.close();
    };
  }, [url]);
}
