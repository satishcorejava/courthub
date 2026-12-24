import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from './lib.js';
import { useApp } from './app-context.jsx';
import { setStreamDown } from './ui.jsx';

/** The server could not be reached or is restarting, so what is on screen may be old. */
export const unreachable = e => !e.status || e.status >= 500;

let screens = 0;
/** Tells the connection notice whether this screen's last refresh got through; clears itself when the screen closes. */
export function useStale() {
  const id = useRef(null);
  id.current ??= `s${++screens}`;
  useEffect(() => () => setStreamDown(id.current, false), []);
  return useCallback(stale => setStreamDown(id.current, stale), []);
}

/**
 * Loads an API path; returns [data, reload, error]. Pass null to skip loading. A new path starts empty, so one
 * station's dishes never show under another's name. When a refresh fails because the server can't be reached, the
 * screen keeps what it has, the connection notice says it may be old, and it tries again by itself.
 */
export function useData(path) {
  const [state, setState] = useState({ path, data: null, error: null });
  const latest = useRef(0);
  const retry = useRef();
  const stale = useStale();
  const has = useRef(false);
  const mine = state.path === path;
  has.current = mine && state.data !== null;
  const reload = useCallback(async () => {
    if (!path) return null;
    const n = ++latest.current;
    clearTimeout(retry.current);
    try {
      const data = await api(path);
      if (n !== latest.current) return data; // a newer request has been made since
      setState({ path, data, error: null });
      stale(false);
      return data;
    } catch (error) {
      if (n !== latest.current) return null;
      setState(s => ({ path, data: s.path === path ? s.data : null, error }));
      if (has.current && unreachable(error)) {
        stale(true);
        retry.current = setTimeout(reload, 5000);
      }
      return null;
    }
  }, [path, stale]);
  useEffect(() => {
    reload();
    return () => { latest.current++; clearTimeout(retry.current); stale(false); };
  }, [reload, stale]);
  const setData = useCallback(d => setState(s => ({ path, error: null, data: typeof d === 'function' ? d(s.path === path ? s.data : null) : d })), [path]);
  return [mine ? state.data : null, reload, mine ? state.error : null, setData];
}

/**
 * Drops cart lines whose item or option has left the menu, and says so: a total must never change without a word.
 * Returns [gone, dismiss].
 */
export function useCartCheck(ready, cart, byId, setCart, resolve) {
  const [gone, setGone] = useState(false);
  useEffect(() => {
    if (!ready) return;
    const bad = Object.entries(cart).filter(([k, q]) => !resolve(k, q, byId)?.ok).map(([k]) => k);
    if (!bad.length) return;
    setCart(c => Object.fromEntries(Object.entries(c).filter(([k]) => !bad.includes(k))));
    setGone(true);
  }, [ready, cart, byId, setCart, resolve]);
  return [gone, () => setGone(false)];
}

/** Keeps the screen on while this is showing (boards, kitchens, kiosks). */
export function useWakeLock() {
  useEffect(() => {
    let lock = null, live = true;
    const awake = async () => {
      try {
        if (document.visibilityState !== 'visible' || !navigator.wakeLock) return;
        const l = await navigator.wakeLock.request('screen');
        if (live) lock = l; else l.release();
      } catch { /* not supported, or the battery is low */ }
    };
    awake();
    document.addEventListener('visibilitychange', awake);
    return () => { live = false; document.removeEventListener('visibilitychange', awake); lock?.release().catch(() => {}); };
  }, []);
}

/**
 * A form's submit: [submit, error, busy]. A refusal is shown by the form itself (<FormError>), next to its button, and stays
 * until the next try, instead of in a message that disappears.
 */
export function useSubmit(fn) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async e => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError('');
    try { await fn(e); } catch (x) { if (x.message !== 'cancelled') setError(x.message); } finally { setBusy(false); }
  };
  return [submit, error, busy];
}

/** The button or form behind the event being handled. */
const pressed = () => {
  const e = window.event;
  if (e?.type === 'submit') return e.submitter || e.target;
  return e?.type === 'click' ? e.target?.closest?.('button') : null;
};

/**
 * Wraps an action so errors appear as a toast; returns a function that runs it. The button that started it shows it is
 * busy, and ignores further taps until it is done.
 */
export function useAction() {
  const { toast } = useApp();
  return useCallback(fn => async (...args) => {
    const button = pressed();
    if (button?.getAttribute('aria-busy') === 'true') { args[0]?.preventDefault?.(); return undefined; }
    let result;
    try {
      const running = fn(...args);
      if (button && running?.then) button.setAttribute('aria-busy', 'true');
      result = await running;
    } catch (e) {
      if (e.message !== 'cancelled') toast(e.message, true);
    } finally {
      button?.removeAttribute('aria-busy');
    }
    return result;
  }, [toast]);
}

/**
 * Which of these sections is being read: the last one whose top has scrolled past `offset` px from the top of the window
 * (for menu category chips that follow the scroll). Returns its id, or the first id.
 */
export function useScrollSpy(ids, offset = 140) {
  const [active, setActive] = useState(ids[0] || null);
  const held = useRef(0); // a tapped section stays active until this time (while the page scrolls to it)
  const key = ids.join('|');
  useEffect(() => {
    const onScroll = () => {
      if (Date.now() < held.current) return;
      let cur = ids[0] || null;
      for (const id of ids) {
        const el = document.getElementById(id);
        if (el && el.getBoundingClientRect().top - offset <= 0) cur = id;
      }
      // At the very bottom the last sections can never reach the top: the last one on screen is the one being read.
      const atBottom = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4;
      if (atBottom && window.scrollY > 0) {
        const last = [...ids].reverse().find(id => document.getElementById(id)?.getBoundingClientRect().top < window.innerHeight);
        if (last) cur = last;
      }
      setActive(cur);
    };
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, offset]);
  const pick = useCallback(id => { held.current = Date.now() + 900; setActive(id); }, []);
  return [active, pick];
}
