import { useCallback, useEffect, useMemo, useState } from 'react';
import { useParams } from 'react-router';
import { useApp, useLive, usePageBrand } from '../app-context.jsx';
import { useCartCheck } from '../hooks.js';
import { FormError } from '../ui.jsx';
import { api, itemText, MENU_LANGS, money, store, razorpayCheckout } from '../lib.js';
import { billLabels, errorText, optionLabels, translator } from '../i18n.js';
import { cartKey, OptionPicker, orderLine, resolveLine } from '../options.jsx';
import { BillRows, cartBill } from '../bill.jsx';
import StoreMenu, { CartLines } from '../components/StoreMenu.jsx';
import { InstallButton } from '../components/InstallApp.jsx';
import { LangSelect, OrderPanel, OrderStatus, StoreHero, StoreProblem, StoreSkeleton } from '../components/StoreParts.jsx';

const METHOD_KEY = { upi: 'methodUpi', card: 'methodCard', cash: 'methodCash' };

/** Customer ordering page: /c/:slug (or the home page on a business's own web address). */
export default function Customer({ slug: siteSlug }) {
  const slug = useParams().slug || siteSlug;
  const { toast } = useApp();
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [refused, setRefused] = useState(''); // why the last checkout did not go through
  const [sheet, setSheet] = useState(false); // phones: the order sheet is open
  // Menu language: the customer's last choice, else their phone/browser language (te-IN, ta, hi, kn...).
  const [langPick, setLangPick] = useState(() => store.get('ch.lang', null)
    || (navigator.languages || []).map(l => l.slice(0, 2).toLowerCase()).find(l => MENU_LANGS[l]) || 'en');
  const [cart, setCart] = useState(() => store.get(`ch.cart.${slug}`, {}));
  const [picking, setPicking] = useState(null); // item whose size and add-ons are being chosen
  const [tracked, setTracked] = useState(() => store.get(`ch.orders.${slug}`, []));
  const [trackedViews, setTrackedViews] = useState([]);
  const [form, setForm] = useState({ customerName: store.get('ch.name', ''), paymentMethod: 'upi', notifyChannel: 'none', customerPhone: store.get('ch.phone', '') });
  const [busy, setBusy] = useState(false);
  const [modal, setModal] = useState(null); // { kind: 'pay' | 'placed', order, payment, token }

  const loadMenu = useCallback(() => api(`/public/courts/${encodeURIComponent(slug)}`)
    .then(d => { setData(d); setError(null); }, setError), [slug]);
  useEffect(() => { loadMenu(); }, [loadMenu]);
  // Sections with serving hours (Breakfast 7–11 am) come and go: look again every few minutes.
  useEffect(() => { const id = setInterval(() => { if (!document.hidden) loadMenu(); }, 300000); return () => clearInterval(id); }, [loadMenu]);

  const refreshTracked = useCallback(async (list = tracked) => {
    const views = await Promise.all(list.map(t => api(`/public/orders/${t.id}?token=${t.token}`).then(r => r.order,
      e => ([403, 404].includes(e.status) ? null : 'unknown')))); // no connection says nothing about the order: keep it
    const kept = list.filter((t, i) => views[i] === 'unknown' || (views[i] && views[i].status !== 'collected'));
    const live = views.filter(v => v && v !== 'unknown' && v.status !== 'collected');
    setTrackedViews(old => list.map((t, i) => (views[i] === 'unknown' ? old.find(v => v.id === t.id) : views[i]))
      .filter(v => v && v.status !== 'collected'));
    setTracked(kept);
    store.set(`ch.orders.${slug}`, kept);
    return live;
  }, [slug, tracked]);
  useEffect(() => { refreshTracked(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => store.set(`ch.cart.${slug}`, cart), [slug, cart]);

  useLive(data ? `/api/public/courts/${encodeURIComponent(slug)}/events` : null, {
    order: async ev => {
      if (!tracked.some(t => t.id === ev.id)) return;
      const before = trackedViews.find(v => v.id === ev.id)?.status;
      await refreshTracked();
      if (ev.status === 'ready' && before !== 'ready') toast(translator(store.get('ch.lang', 'en'))('readyToast', { n: ev.number }));
    },
    menu: loadMenu,
    resync: () => { loadMenu(); refreshTracked(); },
  });

  const c = data?.court;
  usePageBrand(c && { slug: c.slug, name: c.name, logo: c.logo, color: c.color, whiteLabel: c.whiteLabel });

  const itemById = useMemo(() => new Map((data?.items || []).map(i => [i.id, i])), [data]);
  const [gone, seen] = useCartCheck(!!data, cart, itemById, setCart, resolveLine);
  const lines = Object.entries(cart).map(([k, qty]) => resolveLine(k, qty, itemById)).filter(l => l && l.ok);
  const inCart = id => lines.reduce((a, l) => a + (l.item.id === id ? l.qty : 0), 0);
  const bill = cartBill(c, lines, { parcel: true }); // pickup orders are packed
  const count = lines.reduce((a, l) => a + l.qty, 0);

  useEffect(() => { if (!count) setSheet(false); }, [count]);

  if (!data && error) return <StoreProblem message={errorText(translator(langPick), error)} retry={loadMenu} t={translator(langPick)} />;
  if (!data) return <StoreSkeleton />;

  const isRestaurant = c.businessType === 'restaurant';
  const methods = c.paymentMethods || ['cash'];
  const method = methods.includes(form.paymentMethod) ? form.paymentMethod : methods[0];
  const notifyChannels = c.notifyChannels || [];
  const offeredLangs = ['en', ...(c.menuLanguages || [])];
  const lang = offeredLangs.includes(langPick) ? langPick : 'en';
  const chooseLang = l => { setLangPick(l); store.set('ch.lang', l); };
  const t = translator(lang);

  const add = id => setCart(x => ({ ...x, [id]: Math.min((x[id] || 0) + 1, 20) }));
  const dec = id => setCart(x => {
    const n = { ...x, [id]: (x[id] || 0) - 1 };
    if (n[id] <= 0) delete n[id];
    return n;
  });

  const showPlaced = order => setModal({ kind: 'placed', order });

  const confirmPay = async (order, token, payload) => {
    const r = await api(`/public/orders/${order.id}/pay/confirm`, { method: 'POST', body: { token, ...payload } });
    await refreshTracked();
    showPlaced(r.order);
  };

  /** Razorpay opens its own window; the development stand-in shows our "Test payment" window. */
  const startPay = async (order, payment, token) => {
    if (payment.provider !== 'razorpay') return setModal({ kind: 'pay', order, payment, token });
    try {
      const r = await razorpayCheckout({
        key: payment.keyId, order_id: payment.providerOrderId, amount: payment.amountCents, currency: payment.currency,
        name: payment.name, description: payment.description, prefill: payment.prefill, theme: payment.color ? { color: payment.color } : undefined,
      });
      if (!r) return toast(t('payIncomplete'), true);
      await confirmPay(order, token, r);
    } catch (err) {
      toast(errorText(t, err), true);
      refreshTracked();
    }
  };

  const checkout = async e => {
    e.preventDefault();
    setBusy(true);
    setRefused('');
    seen();
    store.set('ch.name', form.customerName);
    const notify = notifyChannels.includes(form.notifyChannel) ? form.notifyChannel : 'none';
    if (notify !== 'none') store.set('ch.phone', form.customerPhone);
    try {
      const res = await api(`/public/courts/${encodeURIComponent(slug)}/orders`, {
        method: 'POST',
        body: { customerName: form.customerName, paymentMethod: method, notifyChannel: notify,
          customerPhone: notify === 'none' ? '' : form.customerPhone, items: lines.map(orderLine) },
      });
      setCart({});
      const list = [...tracked, { id: res.order.id, token: res.trackToken }];
      setTracked(list);
      store.set(`ch.orders.${slug}`, list);
      await refreshTracked(list);
      if (res.payment) await startPay(res.order, res.payment, res.trackToken);
      else if (res.paymentError) toast(t('payIncomplete'), true);
      else showPlaced(res.order);
    } catch (err) {
      if (err.code === 'ITEM_UNAVAILABLE') loadMenu();
      setRefused(errorText(t, err));
    } finally {
      setBusy(false);
    }
  };

  const payNow = async order => {
    if (busy) return;
    setBusy(true);
    const tr = tracked.find(x => x.id === order.id);
    try {
      const r = await api(`/public/orders/${order.id}/pay`, { method: 'POST', body: { token: tr.token } });
      await startPay(order, r.payment, tr.token);
    } catch (err) {
      toast(errorText(t, err), true);
    } finally {
      setBusy(false);
    }
  };

  const paused = c.acceptingOrders === false;
  const taxNote = bill.totalCents !== bill.subtotalCents - (bill.discountCents || 0)
    && t(bill.packagingCents || bill.serviceChargeCents ? 'inclTaxCharges' : 'inclTax');

  return (
    <div className="store" lang={lang}>
      <StoreHero name={c.name} logo={c.logo} coverUrl={c.coverUrl} location={c.location} tagline={c.tagline || (isRestaurant ? '' : t('taglineCourt'))}>
        {offeredLangs.length > 1 && <LangSelect langs={offeredLangs} lang={lang} onChange={chooseLang} label={t('language')} />}
      </StoreHero>
      <div className="layout">
        <div className="st-main">
          {paused && (
            <div className="banner warn"><span><b>{t('pausedTitle')}</b> <span className="muted">{t('pausedHint')}</span></span></div>
          )}
          <OrderStatus orders={trackedViews} currency={c.currency} t={t} onPay={payNow} />
          <StoreMenu data={data} lang={lang} t={t} paused={paused} cart={{ qtyOf: inCart, onAdd: add, onDec: dec, onPick: setPicking }} />
        </div>

        <OrderPanel open={sheet} onClose={() => setSheet(false)} label={t('yourOrder')} closeLabel={t('backToMenu')}>
          {gone && <div className="banner warn" role="alert"><span>{t('cartGone')}</span></div>}
          {lines.length === 0 ? <p className="muted st-none">{isRestaurant ? t('emptyRestaurant') : t('emptyCourt')}</p> : (
            <>
              <CartLines lines={lines} data={data} lang={lang} t={t} onAdd={add} onDec={dec} />
              <div className="st-bill">
                <BillRows b={bill} labels={billLabels(t)} row={(l, v, k) => (
                  <div className={k === 'k-total' ? 'cart-total' : 'row between small muted'}><span>{l}</span><span>{money(v, c.currency)}</span></div>)} />
              </div>
              <form className="form" onSubmit={checkout}>
                <label>{t('pickupName')}<input value={form.customerName} maxLength={60} required autoComplete="given-name" onChange={e => setForm({ ...form, customerName: e.target.value })} /></label>
                <fieldset className="st-pay"><legend>{t('payment')}</legend>
                  {methods.map(m => (
                    <label key={m} className={method === m ? 'on' : ''}>
                      <input type="radio" name="st-method" value={m} checked={method === m} onChange={() => setForm({ ...form, paymentMethod: m })} />{t(METHOD_KEY[m])}</label>
                  ))}
                </fieldset>
                {notifyChannels.length > 0 && (
                  <label>{t('notifyLabel')}
                    <select value={notifyChannels.includes(form.notifyChannel) ? form.notifyChannel : 'none'} onChange={e => setForm({ ...form, notifyChannel: e.target.value })}>
                      <option value="none">{t('notifyNone')}</option>
                      {notifyChannels.includes('whatsapp') && <option value="whatsapp">{t('notifyWhatsapp')}</option>}
                      {notifyChannels.includes('sms') && <option value="sms">{t('notifySms')}</option>}
                    </select>
                  </label>
                )}
                {notifyChannels.includes(form.notifyChannel) && (
                  <label>{t('mobile')}
                    <input type="tel" inputMode="tel" autoComplete="tel" required maxLength={24} placeholder={`${c.phoneCountryCode || '+91'} 98765 43210`}
                      value={form.customerPhone} onChange={e => setForm({ ...form, customerPhone: e.target.value })} />
                    <span className="small muted">{t('mobileHint')}</span>
                  </label>
                )}
                <FormError>{refused}</FormError>
                <div className="st-go">
                  <button className="primary lg" type="submit" disabled={busy || paused}>
                    {paused ? t('pausedTitle') : busy ? t('placing') : method === 'cash' ? t('placeCash', { amount: money(bill.totalCents, c.currency) }) : t('payAmount', { amount: money(bill.totalCents, c.currency) })}
                  </button>
                </div>
              </form>
            </>
          )}
        </OrderPanel>
      </div>
      <p className="store-foot small muted">
        {!c.whiteLabel && <span>Powered by CourtHub</span>}
        <InstallButton t={t} className="sm" />
        <a href="/login">{t('staffSignIn')}</a>
      </p>

      {count > 0 && !sheet && (
        <button className="cart-bar" onClick={() => setSheet(true)} aria-haspopup="dialog">
          <span>{count === 1 ? t('oneItem') : t('itemsCount', { n: count })}</span><span className="cart-bar-total">{t('viewOrder', { amount: money(bill.totalCents, c.currency) })}
            {taxNote && <small>{taxNote}</small>}</span>
        </button>
      )}

      {modal && (
        <div className="modal" onClick={e => e.target === e.currentTarget && setModal(null)}>
          {modal.kind === 'pay' ? (
            <div className="card">
              <h2>Test payment</h2>
              <p><b>{money(modal.payment.amountCents, modal.payment.currency)}</b> for order #{modal.order.number}</p>
              <p className="small muted">Simulated payment for development: no real money moves. Once the business connects
                Razorpay, customers pay by UPI or card in Razorpay's own window instead.</p>
              <div className="row">
                <button className="primary" onClick={() => confirmPay(modal.order, modal.token, { mockResult: 'success' }).catch(err => toast(errorText(t, err), true))}>Pay (test)</button>
                <button onClick={() => confirmPay(modal.order, modal.token, { mockResult: 'failed' }).catch(err => toast(errorText(t, err), true))}>Simulate failure</button>
                <button onClick={() => setModal(null)}>Cancel</button>
              </div>
            </div>
          ) : (
            <div className="card st-placed">
              <h2>{t('placedTitle', { n: modal.order.number })}</h2>
              <p className="muted">
                {modal.order.paymentStatus === 'paid' ? t('paidAmount', { amount: money(modal.order.totalCents, c.currency) })
                  : t('payAtCounterAmount', { amount: money(modal.order.totalCents, c.currency) })}
                {' '}{isRestaurant ? t('sentKitchen') : modal.order.tickets.length > 1 ? t('sentStalls', { n: modal.order.tickets.length }) : t('sentStall')}
                {' '}{t('weShow')}
              </p>
              <button className="primary lg" onClick={() => setModal(null)}>{t('ok')}</button>
            </div>
          )}
        </div>
      )}
      {picking && <OptionPicker item={picking} cur={c.currency} labels={optionLabels(t)} name={itemText(picking, lang).name}
        onClose={() => setPicking(null)}
        onAdd={(ids, n) => { const k = cartKey(picking.id, ids); setCart(x => ({ ...x, [k]: Math.min((x[k] || 0) + n, 20) })); setPicking(null); }} />}
    </div>
  );
}

