// Parts every screen shares: loading and failed states, the "are you sure" dialog, password fields, form errors,
// the connection notice, and what to show when a screen crashes.
import { Component, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import Icon from './components/Icon.jsx';

/** Shown while something loads. Give it the error and a retry and it becomes the failed state, so no screen loads forever. */
export function Wait({ error, retry, label = 'Loading…' }) {
  if (error) return <Problem error={error} retry={retry} />;
  return <div className="wait" role="status"><span className="spin" aria-hidden="true" /><span>{label}</span></div>;
}

export function Problem({ error, retry }) {
  const [busy, setBusy] = useState(false);
  const again = async () => { setBusy(true); try { await retry(); } finally { setBusy(false); } };
  return (
    <div className="card empty" role="alert">
      <h2>This didn't load</h2>
      <p>{typeof error === 'string' ? error : error.message}</p>
      {retry && <button onClick={again} disabled={busy}>{busy ? 'Trying…' : 'Try again'}</button>}
    </div>
  );
}

/** The card for signing in and everything around it: CourtHub's or the business's mark, a title, and the form. */
export function AuthCard({ title, sub, onSubmit, children, foot }) {
  const Tag = onSubmit ? 'form' : 'div';
  return (
    <div className="auth-page">
      <Tag className="card form auth" onSubmit={onSubmit}>
        <div><h1>{title}</h1>{sub && <p className="muted">{sub}</p>}</div>
        {children}
      </Tag>
      {foot && <p className="auth-foot">{foot}</p>}
    </div>
  );
}

/** Why a form was refused, next to its button; read out at once. */
export const FormError = ({ children }) => (children ? <p className="form-err" role="alert">{children}</p> : null);

/** A password box with Show / Hide. Takes the same props as an input. */
export function PasswordInput(props) {
  const [show, setShow] = useState(false);
  return (
    <span className="pw"><input {...props} type={show ? 'text' : 'password'} />
      <button type="button" className="link-btn" aria-pressed={show} aria-label={show ? 'Hide password' : 'Show password'} onClick={() => setShow(!show)}>{show ? 'Hide' : 'Show'}</button></span>
  );
}

// ---------- "Are you sure?" ----------
let openAsk = null;
/**
 * Asks before something that is hard to undo: `if (!await ask('Delete it?', 'Delete')) return;`
 * The button says what will happen. options: { danger = true, cancel = 'Cancel', input: starting text (then resolves to the text, or null) }
 */
export const ask = (message, yes, options = {}) => new Promise(resolve => {
  if (openAsk) openAsk({ message, yes, danger: true, cancel: 'Cancel', ...options, resolve });
  else resolve(options.input === undefined ? false : null);
});

export function AskHost() {
  const [q, setQ] = useState(null);
  const [text, setText] = useState('');
  const cur = useRef(null);
  useEffect(() => {
    openAsk = next => {
      cur.current?.resolve(cur.current.input === undefined ? false : null); // only one question at a time
      cur.current = next;
      setText(next.input ?? '');
      setQ(next);
    };
    return () => { openAsk = null; };
  }, []);
  if (!q) return null;
  const typed = q.input !== undefined;
  const done = value => { cur.current = null; setQ(null); q.resolve(value); };
  const no = () => done(typed ? null : false);
  const i = q.message.indexOf('?') + 1; // the question is the heading; the rest explains it
  const [title, more] = i > 0 && i < 110 ? [q.message.slice(0, i), q.message.slice(i).trim()] : [q.title || 'Are you sure?', q.message];
  return (
    <div className="modal ask" onClick={e => e.target === e.currentTarget && no()}>
      <form className="card" role="alertdialog" aria-labelledby="ask-h" aria-describedby={more ? 'ask-p' : undefined}
        onSubmit={e => { e.preventDefault(); done(typed ? text : true); }}>
        <h2 id="ask-h">{title}</h2>
        {more && <p id="ask-p">{more}</p>}
        {typed && <input aria-labelledby="ask-h" autoFocus maxLength={80} value={text} onChange={e => setText(e.target.value)} />}
        <div className="ask-btns">
          <button type="button" autoFocus={!typed} onClick={no}>{q.cancel}</button>
          <button type="submit" className={q.danger && !typed ? 'primary destroy' : 'primary'}>{q.yes}</button>
        </div>
      </form>
    </div>
  );
}

// ---------- Connection ----------
const down = new Set(); // live streams that are trying to reconnect
const listeners = new Set();
export const setStreamDown = (id, isDown) => {
  if (isDown === down.has(id)) return;
  if (isDown) down.add(id); else down.delete(id);
  listeners.forEach(fn => fn());
};
const subscribe = fn => { listeners.add(fn); return () => listeners.delete(fn); };

/** Says when live updates have stopped, so nobody trusts an old kitchen screen or pickup board. */
export function ConnectionBar() {
  const lost = useSyncExternalStore(subscribe, () => down.size > 0);
  const [show, setShow] = useState(false);
  useEffect(() => { // a blip of a second or two is not worth a warning
    if (!lost) { setShow(false); return undefined; }
    const t = setTimeout(() => setShow(true), 2500);
    return () => clearTimeout(t);
  }, [lost]);
  return <div role="status">{show && <div className="conn"><Icon name="offline" /> Not connected. This screen may be out of date; trying again…</div>}</div>;
}

// ---------- When a screen crashes ----------
export class ErrorBoundary extends Component {
  state = { error: null };

  static getDerivedStateFromError(error) { return { error }; }

  componentDidCatch(error) {
    // After an update an open tab asks for files that no longer exist: load the new version, once.
    if (/dynamically imported module|module script|preload/i.test(error?.message || '')) {
      const last = Number(sessionStorage.getItem('ch.reloaded') || 0);
      if (Date.now() - last > 60000) { sessionStorage.setItem('ch.reloaded', String(Date.now())); location.reload(); }
    }
  }

  componentDidUpdate(prev) { if (this.state.error && prev.at !== this.props.at) this.setState({ error: null }); }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="card empty" role="alert"><h2>Something went wrong on this screen</h2>
        <p>Nothing you saved is lost. Reload to carry on.</p>
        <button className="primary" onClick={() => location.reload()}>Reload</button></div>
    );
  }
}
