import { useCallback, useEffect, useMemo, useState } from 'react';
import { useParams } from 'react-router';
import { useApp, usePageBrand } from '../app-context.jsx';
import { unreachable, useCartCheck, useStale } from '../hooks.js';
import { FormError } from '../ui.jsx';
import { billLabels, errorText, optionLabels, translator } from '../i18n.js';
import { cartKey, OptionPicker, orderLine, resolveLine } from '../options.jsx';
import { BillRows, cartBill } from '../bill.jsx';
import { api, itemText, MENU_LANGS, money, store } from '../lib.js';
import Icon from '../components/Icon.jsx';
import StoreMenu, { CartLines } from '../components/StoreMenu.jsx';
import { LangSelect, OrderPanel, StoreHero, StoreProblem, StoreSkeleton } from '../components/StoreParts.jsx';

/**
 * A guest scanned the QR sticker on their table: menu in their language, order straight to this table, see the
 * table's bill, call the waiter or ask for the bill. Payment is taken by the staff. Looks like the ordering page
 * (Customer.jsx) and shares its parts.
 */
export default function TableGuest() {
  const { token } = useParams();
  const { toast } = useApp();
  const [info, setInfo] = useState(null);
  const [court, setCourt] = useState(null);
  const [error, setError] = useState(null);
  const [langPick, setLangPick] = useState(() => store.get('ch.lang', null)
    || (navigator.languages || []).map(l => l.slice(0, 2).toLowerCase()).find(l => MENU_LANGS[l]) || 'en');
  const [cart, setCart] = useState(() => store.get(`ch.tcart.${token}`, {}));
  const [picking, setPicking] = useState(null); // item whose size and add-ons are being chosen
  const [view, setView] = useState('menu'); // menu | bill
  const [sheet, setSheet] = useState(false); // phones: the order sheet is open
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState('');
  const stale = useStale();
  const at = `/public/tables/${encodeURIComponent(token)}`;

  const load = useCallback(async () => {
    try {
      const d = await api(at);
      setInfo(d);
      setError(null);
      stale(false);
      return d;
    } catch (e) {
      setError(e);
      if (unreachable(e)) stale(true);
      return null;
    }
  }, [at, stale]);
  const slug = info?.slug;
  // The table's menu (channel "table").
  const loadMenu = useCallback(() => slug && api(`/public/courts/${encodeURIComponent(slug)}?channel=table`).then(setCourt).catch(setError), [slug]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    loadMenu();
    // Sections with serving hours come and go, so look again every few minutes.
    const i = setInterval(() => { if (!document.hidden) loadMenu(); }, 300000);
    return () => clearInterval(i);
  }, [loadMenu]);
  // Keep the bill and the call status fresh while the page is open.
  useEffect(() => {
    const i = setInterval(() => { if (!document.hidden) load(); }, 10000);
    return () => clearInterval(i);
  }, [load]);
  useEffect(() => store.set(`ch.tcart.${token}`, cart), [token, cart]);
  const biz = court?.court; // the business; court also holds stalls and items
  usePageBrand(biz && { slug: biz.slug, name: biz.name, logo: biz.logo, color: biz.color, whiteLabel: biz.whiteLabel });

  const byId = useMemo(() => Object.fromEntries((court?.items || []).map(i => [i.id, i])), [court]);
  const [gone, seen] = useCartCheck(!!court, cart, byId, setCart, resolveLine);
  const lines = Object.entries(cart).map(([k, qty]) => resolveLine(k, qty, byId)).filter(l => l && l.ok && l.qty > 0);
  const count = lines.reduce((n, l) => n + l.qty, 0);
  useEffect(() => { if (!count) setSheet(false); }, [count]);

  const offered = ['en', ...(biz?.menuLanguages || [])];
  const lang = offered.includes(langPick) ? langPick : 'en';
  const t = translator(lang);
  if (error && (!info || !court)) return <StoreProblem message={errorText(translator(langPick), error)} retry={() => { setError(null); load(); loadMenu(); }} t={translator(langPick)} />;
  if (!info || !court) return <StoreSkeleton />;

  const cur = biz.currency;
  const paused = info.acceptingOrders === false;
  const bump = (k, n) => setCart(c => {
    const next = { ...c, [k]: Math.min(20, (c[k] || 0) + n) };
    if (next[k] <= 0) delete next[k];
    return next;
  });
  const add = k => bump(k, 1);
  const dec = k => bump(k, -1);
  const mine = cartBill(biz, lines, { serviceCharge: true }); // what this order adds, worked out as a dine-in bill
  const taxNote = mine.totalCents !== mine.subtotalCents && t(mine.serviceChargeCents ? 'inclTaxCharges' : 'inclTax');
  const show = v => { setView(v); window.scrollTo(0, 0); };

  const send = async () => {
    setBusy(true);
    setRefused('');
    seen();
    try {
      const r = await api(`${at}/order`, { method: 'POST', body: { items: lines.map(orderLine) } });
      setCart({});
      setSheet(false);
      show('bill');
      toast(r.confirm ? t('tSentConfirm') : t('tSent'));
      await load();
    } catch (e) {
      if (e.code === 'ITEM_UNAVAILABLE') loadMenu();
      setRefused(errorText(t, e));
    } finally { setBusy(false); }
  };
  const call = async kind => {
    try {
      await api(`${at}/call`, { method: 'POST', body: { kind } });
      await load();
    } catch (e) { toast(errorText(t, e), true); }
  };

  const bill = info.bill;
  const stateOf = l => (l.held ? t('tToConfirm') : l.status === 'collected' ? t('tServed') : t(`status_${l.status}`));
  const pill = l => <span className={`pill ${l.held ? 'warn' : ['ready', 'collected'].includes(l.status) ? 'ok' : ''}`}>{stateOf(l)}</span>;
  const priced = bill?.lines.some(l => !l.held); // the totals leave out rounds the staff have not confirmed yet
  const rounds = [];
  for (const l of bill?.lines || []) {
    let r = rounds.find(x => x.round === l.round);
    if (!r) rounds.push(r = { round: l.round, lines: [] });
    r.lines.push(l);
  }
  const called = info.callKind === 'waiter' ? t('tWaiterComing') : info.callKind === 'bill' ? t('tBillComing') : '';

  return (
    <div className="store" lang={lang}>
      <StoreHero name={biz.name} logo={biz.logo} coverUrl={biz.coverUrl}
        tagline={<b className="st-tno">{t('tTable', { label: info.table.label })}{info.table.area && ` · ${info.table.area}`}</b>}>
        {offered.length > 1 && <LangSelect langs={offered} lang={lang} onChange={l => { setLangPick(l); store.set('ch.lang', l); }} label={t('language')} />}
      </StoreHero>
      <div className="layout">
        <div className="st-main">
          <div className="st-calls">
            <button onClick={() => call('waiter')} className={info.callKind === 'waiter' ? 'on' : ''}><Icon name="bell" />{t('tCallWaiter')}</button>
            <button onClick={() => call('bill')} disabled={!bill} className={info.callKind === 'bill' ? 'on' : ''}><Icon name="orders" />{t('tAskBill')}</button>
          </div>
          <p className="st-called" role="status">{called}</p>
          {paused && <div className="banner warn"><span><b>{t('pausedTitle')}</b></span></div>}

          <div className="st-views" role="group" aria-label={t('tTable', { label: info.table.label })}>
            <button aria-pressed={view === 'menu'} className={view === 'menu' ? 'on' : ''} onClick={() => show('menu')}>{t('fullMenu')}</button>
            <button aria-pressed={view === 'bill'} className={view === 'bill' ? 'on' : ''} onClick={() => show('bill')}>
              <span>{t('tYourBill')}{priced && <> · <b>{money(bill.totalCents, cur)}</b></>}</span></button>
          </div>

          {/* Kept while the bill shows, so a search or a picked stall is still there on the way back. */}
          <div hidden={view !== 'menu'}>
            <StoreMenu data={court} lang={lang} t={t} paused={paused}
              cart={{ qtyOf: id => lines.reduce((a, l) => a + (l.item.id === id ? l.qty : 0), 0), onAdd: add, onDec: dec, onPick: setPicking }} />
          </div>

          {view === 'bill' && (!bill || rounds.length === 0 ? <div className="empty">{t('tNothingYet')}</div> : (
            <div className="st-tbill">
              {rounds.map(r => {
                const same = r.lines.every(l => stateOf(l) === stateOf(r.lines[0]));
                return (
                  <section key={r.round}>
                    <h2>{t('tRound', { n: r.round })} {same && pill(r.lines[0])}</h2>
                    {r.lines.map((l, i) => (
                      <div key={i} className="st-bline"><span>{l.qty} × {l.name}{l.options && <em className="bl-opts">{l.options}</em>}</span>
                        {!same && pill(l)}<b>{money(l.qty * l.unitPriceCents, cur)}</b></div>
                    ))}
                  </section>
                );
              })}
              {priced && <div className="st-bill">
                <BillRows b={bill} labels={billLabels(t)} row={(l, v, k) => (
                  <div className={k === 'k-total' ? 'cart-total' : 'row between small muted'}><span>{l}</span><span>{money(v, cur)}</span></div>)} />
              </div>}
              <p className="small muted">{t('tPayStaff')}</p>
            </div>
          ))}
        </div>

        <OrderPanel open={sheet} onClose={() => setSheet(false)} label={t('yourOrder')} closeLabel={t('backToMenu')}>
          {gone && <div className="banner warn" role="alert"><span>{t('cartGone')}</span></div>}
          {lines.length === 0 ? <p className="muted st-none">{t(biz.businessType === 'restaurant' ? 'emptyRestaurant' : 'emptyCourt')}</p> : (
            <>
              <CartLines lines={lines} data={court} lang={lang} t={t} onAdd={add} onDec={dec} />
              <div className="st-bill">
                <BillRows b={mine} labels={billLabels(t)} row={(l, v, k) => (
                  <div className={k === 'k-total' ? 'cart-total' : 'row between small muted'}><span>{l}</span><span>{money(v, cur)}</span></div>)} />
              </div>
              <p className="small muted">{t('tPayStaff')}</p>
              <FormError>{refused}</FormError>
              <div className="st-go">
                <button className="primary lg" disabled={busy || paused} onClick={send}>{busy ? t('placing') : <>{t('tSend')} · {money(mine.totalCents, cur)}</>}</button>
              </div>
            </>
          )}
        </OrderPanel>
      </div>

      {count > 0 && !sheet && (
        <button className="cart-bar" onClick={() => setSheet(true)} aria-haspopup="dialog">
          <span>{count === 1 ? t('oneItem') : t('itemsCount', { n: count })}</span><span className="cart-bar-total">{t('viewOrder', { amount: money(mine.totalCents, cur) })}
            {taxNote && <small>{taxNote}</small>}</span>
        </button>
      )}
      {picking && <OptionPicker item={picking} cur={cur} labels={optionLabels(t)} name={itemText(picking, lang).name}
        onClose={() => setPicking(null)} onAdd={(ids, n) => { bump(cartKey(picking.id, ids), n); setPicking(null); }} />}
    </div>
  );
}
