import { useRef, useState } from 'react';
import { suggestions, transliterate } from '../translit.js';

const SEPARATOR = /[\s.,;:!?()\-/&+]/;
const latinWordBefore = (text, pos) => {
  const m = text.slice(0, pos).match(/[A-Za-z]+$/);
  return m ? { start: pos - m[0].length, word: m[0] } : null;
};

/**
 * A text box that turns English letters into the chosen script as you type: "idly" + space → "ఇడ్లీ ".
 * - Space, Enter or punctuation converts the word just typed (Enter converts instead of submitting).
 * - Choices for the word being typed appear underneath; click one to use it.
 * - Backspace straight after a conversion brings the English letters back, and that word then stays in English
 *   (for names like KFC).
 * - With `enabled` off it is a plain text box.
 */
export default function PhoneticInput({ lang, enabled, learned, value, onChange, ...inputProps }) {
  const ref = useRef(null);
  const undo = useRef(null); // { text, pos, at }: the text before the last conversion
  const kept = useRef(null); // { start, word }: a word the owner switched back to English with Backspace
  const [caret, setCaret] = useState(null); // null while the box is not focused

  const put = (text, pos) => {
    onChange(text);
    requestAnimationFrame(() => { ref.current?.setSelectionRange(pos, pos); setCaret(pos); });
  };

  /** Replaces the English word ending at `pos` with `out` (or the best conversion), then adds `sep`. */
  const convertAt = (text, pos, out, sep = '') => {
    const w = latinWordBefore(text, pos);
    if (!w) return false;
    const converted = out ?? transliterate(w.word, lang, learned);
    const next = text.slice(0, w.start) + converted + sep + text.slice(pos);
    const at = w.start + converted.length + sep.length;
    undo.current = { text, pos, at };
    put(next, at);
    return true;
  };

  const isKept = (text, pos) => {
    const w = latinWordBefore(text, pos);
    return !!(w && kept.current && w.start === kept.current.start && w.word === kept.current.word);
  };

  const handleChange = e => {
    const text = e.target.value;
    const pos = e.target.selectionStart ?? text.length;
    const added = text.length - value.length;
    if (enabled && added === 1 && pos > 0 && SEPARATOR.test(text[pos - 1])) {
      const before = text.slice(0, pos - 1) + text.slice(pos);
      if (isKept(before, pos - 1)) kept.current = null; // leave it in English, as chosen
      else if (convertAt(before, pos - 1, null, text[pos - 1])) return;
    }
    undo.current = null;
    if (enabled && added > 1) {
      // Pasted or autocompleted text: convert each finished word in it ("idly vada " → "ఇడ్లీ వడ "),
      // leaving the last word in English letters if it has no space after it yet.
      const from = Math.max(0, pos - added);
      let out = text, shift = 0;
      for (const m of text.slice(0, pos).matchAll(/[A-Za-z]+(?=[\s.,;:!?()\-/&+])/g)) {
        if (m.index + m[0].length <= from) continue; // typed before this change
        const conv = transliterate(m[0], lang, learned);
        out = out.slice(0, m.index + shift) + conv + out.slice(m.index + shift + m[0].length);
        shift += conv.length - m[0].length;
      }
      if (shift || out !== text) return put(out, pos + shift);
    }
    onChange(text);
    setCaret(pos);
  };

  const handleKeyDown = e => {
    if (!enabled) return;
    const el = e.currentTarget;
    const collapsed = el.selectionStart === el.selectionEnd;
    if (e.key === 'Backspace' && collapsed && undo.current && el.selectionStart === undo.current.at) {
      e.preventDefault();
      const { text, pos } = undo.current;
      undo.current = null;
      kept.current = latinWordBefore(text, pos);
      put(text, pos);
    } else if (e.key === 'Enter' && collapsed && latinWordBefore(el.value, el.selectionStart)) {
      e.preventDefault();
      convertAt(el.value, el.selectionStart);
    }
  };

  const pending = enabled && caret !== null ? latinWordBefore(value, caret) : null;
  const choices = pending ? suggestions(pending.word, lang, learned) : [];

  return (
    <span className="phonetic">
      <input ref={ref} lang={lang} value={value} {...inputProps}
        onChange={handleChange} onKeyDown={handleKeyDown}
        onSelect={e => setCaret(e.currentTarget.selectionStart)}
        onFocus={e => setCaret(e.currentTarget.selectionStart)}
        onBlur={e => {
          const el = e.currentTarget;
          setCaret(null);
          // Leaving the box converts a word still in English letters, so Save never stores half-typed text.
          const end = el.selectionStart ?? el.value.length;
          if (enabled && latinWordBefore(el.value, end) && !isKept(el.value, end)) {
            const w = latinWordBefore(el.value, end);
            onChange(el.value.slice(0, w.start) + transliterate(w.word, lang, learned) + el.value.slice(w.start + w.word.length));
          }
        }} />
      {choices.length > 0 && (
        <span className="phonetic-choices" role="listbox" aria-label={`Ways to write ${pending.word}`}>
          {choices.map((c, i) => (
            <button type="button" key={c} lang={lang} className={i === 0 ? 'on' : ''} role="option" aria-selected={i === 0}
              onMouseDown={e => e.preventDefault()} // keep the cursor in the box
              onClick={() => convertAt(value, caret, c, ' ')}>{c}</button>
          ))}
          <span className="small muted">Space uses the first</span>
        </span>
      )}
    </span>
  );
}
