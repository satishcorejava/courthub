import { ask } from './ui.jsx';
/**
 * Every pop-up in the app (an element with class "modal" holding a card) behaves as an accessible dialog, without each
 * component repeating it:
 *  - announced as a dialog (role, aria-modal), named by its first heading;
 *  - keyboard focus moves into it (its first field, else the dialog itself) and Tab stays inside it;
 *  - Escape closes it the same way a click outside does, unless the pop-up handled Escape itself;
 *  - when it closes, focus returns to what was focused before it opened.
 */
const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function installDialogA11y() {
  const stack = []; // open pop-ups, the top one last: { modal, box, opener }
  let ids = 0;
  // Recently focused elements, newest last: a pop-up often focuses its own field before we see it open.
  const recent = [];
  const remember = el => { if (el && el !== document.body) { recent.push(el); if (recent.length > 12) recent.shift(); } };
  document.addEventListener('focusin', e => remember(e.target), true);
  // Safari does not focus a button when it is clicked, so also remember the control that was clicked or tapped.
  window.addEventListener('click', e => remember(e.target instanceof Element ? e.target.closest(FOCUSABLE) : null), true);

  const focusables = box => [...box.querySelectorAll(FOCUSABLE)].filter(e => e.getClientRects().length > 0);

  const setup = modal => {
    if (modal.__dlg || !modal.isConnected) return;
    const box = modal.querySelector(':scope > [role="dialog"], :scope > [role="alertdialog"]')
      || [...modal.children].find(c => c.classList.contains('card')) || modal.firstElementChild;
    if (!box) return;
    modal.__dlg = true;
    if (!box.getAttribute('role')) box.setAttribute('role', 'dialog');
    box.setAttribute('aria-modal', 'true');
    if (!box.hasAttribute('aria-label') && !box.hasAttribute('aria-labelledby')) {
      const h = box.querySelector('h1, h2, h3, h4');
      if (h) {
        if (!h.id) h.id = `dlg-title-${++ids}`;
        box.setAttribute('aria-labelledby', h.id);
      }
    }
    const opener = [...recent, document.activeElement].reverse().find(el => el && el.isConnected && !modal.contains(el) && el !== document.body);
    const entry = { modal, box, opener };
    stack.push(entry);
    requestAnimationFrame(() => {
      if (!box.isConnected || box.contains(document.activeElement)) return; // the pop-up focused something itself
      const field = box.querySelector('input:not([type="hidden"]):not([disabled]):not(.sr-only), select:not([disabled]), textarea:not([disabled])');
      if (field && field.getClientRects().length) field.focus();
      else {
        if (!box.hasAttribute('tabindex')) box.setAttribute('tabindex', '-1');
        box.focus({ preventScroll: true });
      }
    });
  };

  const sweep = () => {
    document.querySelectorAll('.modal').forEach(setup);
    for (let i = stack.length - 1; i >= 0; i--) {
      const e = stack[i];
      if (e.modal.isConnected) continue;
      stack.splice(i, 1);
      // Closed: give focus back to whatever opened it, if it is still on the page and nothing else took focus.
      const lost = !document.activeElement || document.activeElement === document.body;
      if (lost && e.opener?.isConnected && typeof e.opener.focus === 'function') e.opener.focus({ preventScroll: true });
    }
  };
  new MutationObserver(sweep).observe(document.body, { childList: true, subtree: true });

  // Work typed into a pop-up is not thrown away by a stray tap outside it or Escape: ask first. A pop-up is "edited" once
  // something in its form changed, or when it says so itself (data-unsaved="true").
  const edited = m => !m.matches('.ask, .kept') && (m.__edited?.isConnected || m.dataset.unsaved === 'true');
  const onEdit = e => { const form = e.target.closest?.('form'), m = form?.closest('.modal'); if (m && e.isTrusted) m.__edited = form; };
  document.addEventListener('input', onEdit, true);
  document.addEventListener('change', onEdit, true);
  document.addEventListener('submit', e => { const m = e.target.closest('.modal'); if (m) m.__edited = null; }, true); // sent: no longer a draft
  const mayClose = async m => {
    if (!await ask('Discard what you entered? It has not been saved.', 'Discard', { cancel: 'Keep editing' })) return;
    m.__edited = null;
    m.dataset.unsaved = 'false';
    m.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    setTimeout(() => closeButton(m)?.click(), 30);
  };
  const closeButton = m => (m.isConnected ? [...m.querySelectorAll('button')].find(b => b.getAttribute('aria-label') === 'Close'
    || /^(Close|Cancel|Back)$/.test(b.textContent.trim())) : null);
  window.addEventListener('click', e => {
    if (!(e.target instanceof Element) || !e.target.matches('.modal') || !edited(e.target)) return;
    e.stopImmediatePropagation();
    e.preventDefault();
    mayClose(e.target);
  }, true);
  window.addEventListener('keydown', e => {
    const top = stack[stack.length - 1];
    if (e.key !== 'Escape' || !top?.modal.isConnected || !edited(top.modal)) return;
    e.stopImmediatePropagation();
    e.preventDefault();
    mayClose(top.modal);
  }, true);

  window.addEventListener('keydown', ev => {
    const top = stack[stack.length - 1];
    if (!top || !top.modal.isConnected) return;
    if (ev.key === 'Tab') {
      const f = focusables(top.box);
      if (!f.length) { ev.preventDefault(); return; }
      const first = f[0], last = f[f.length - 1], at = document.activeElement;
      if (!top.box.contains(at)) { ev.preventDefault(); first.focus(); }
      else if (ev.shiftKey && (at === first || at === top.box)) { ev.preventDefault(); last.focus(); }
      else if (!ev.shiftKey && at === last) { ev.preventDefault(); first.focus(); }
      return;
    }
    if (ev.key !== 'Escape') return;
    // Let the pop-up's own Escape handling run first; act only if it is still open afterwards.
    setTimeout(() => {
      if (ev.defaultPrevented || !top.modal.isConnected || stack[stack.length - 1] !== top) return;
      top.modal.dispatchEvent(new MouseEvent('click', { bubbles: true })); // same as clicking outside it
      setTimeout(() => {
        if (!top.modal.isConnected) return;
        const close = [...top.box.querySelectorAll('button')].find(b => b.getAttribute('aria-label') === 'Close'
          || /^(✕|×|Close|Cancel|Back)$/.test(b.textContent.trim()));
        close?.click();
      }, 30);
    }, 0);
  });
}
