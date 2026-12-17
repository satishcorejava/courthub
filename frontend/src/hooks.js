import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from './lib.js';
import { useApp } from './app-context.jsx';

/** Loads an API path; returns [data, reload, error]. Pass null to skip loading. */
export function useData(path) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const reload = useCallback(async () => {
    if (!path) return null;
    try {
      const d = await api(path);
      setData(d);
      setError(null);
      return d;
    } catch (e) {
      setError(e);
      return null;
    }
  }, [path]);
  useEffect(() => { reload(); }, [reload]);
  return [data, reload, error, setData];
}

/** Wraps an action so errors appear as a toast; returns a function that runs it. */
export function useAction() {
  const { toast } = useApp();
  return useCallback(fn => async (...args) => {
    try {
      return await fn(...args);
    } catch (e) {
      toast(e.message, true);
      return undefined;
    }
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
