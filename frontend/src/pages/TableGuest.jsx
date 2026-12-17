import { useCallback, useEffect, useMemo, useState } from 'react';
import { useParams } from 'react-router';
import { usePageBrand } from '../app-context.jsx';
import { billLabels, errorText, optionLabels, translator } from '../i18n.js';
import { cartKey, hasOptions, OptionPicker, orderLine, resolveLine } from '../options.jsx';
import { BillRows } from '../bill.jsx';
import { api, dishEmoji, hueOf, itemText, MENU_LANGS, money, store } from '../lib.js';
import { categoryName, groupByCategory } from '../menuGroups.js';
import CategoryChips, { SectionHead } from '../components/CategoryChips.jsx';

/**
 * A guest scanned the QR sticker on their table: menu in their language, order straight to this table, see the
 * table's bill, call the waiter or ask for the bill. Payment is taken by the staff.
 */
export default function TableGuest() {
  const { token } = useParams();
  const [info, setInfo] = useState(null);
  const [court, setCourt] = useState(null);
  const [error, setError] = useState(null);
  const [langPick, setLangPick] = useState(() => store.get('ch.lang', null)
    || (navigator.languages || []).map(l => l.slice(0, 2).toLowerCase()).find(l => MENU_LANGS[l]) || 'en');
  const [cart, setCart] = useState(() => store.get(`ch.tcart.${token}`, {}));
  const [picking, setPicking] = useState(null); // item whose size and add-ons are being chosen
  const [filter, setFilter] = useState('all');
  const [view, setView] = useState('menu'); // menu | cart | bill
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const d = await api(`/public/tables/${encodeURIComponent(token)}`);
      setInfo(d);
      setError(null);
      return d;
    } catch (e) {
      setError(e);
      return null;
    }
  }, [token]);
  useEffect(() => {
    // The table's menu (channel "table"); sections with serving hours come and go, so look again every few minutes.
    let slug = null;
    const menu = () => slug && api(`/public/courts/${encodeURIComponent(slug)}?channel=table`).then(setCourt).catch(setError);
    load().then(d => { slug = d?.slug; menu(); });
    const i = setInterval(() => { if (!document.hidden) menu(); }, 300000);
    return () => clearInterval(i);
  }, [load]);
  // Keep the bill and the call status fresh while the page is open.
  useEffect(() => {
    const i = setInterval(() => { if (!document.hidden) load(); }, 10000);
    return () => clearInterval(i);
  }, [load]);
  useEffect(() => store.set(`ch.tcart.${token}`, cart), [token, cart]);
  const biz = court?.court; // the business; court also holds stalls and items
  usePageBrand(biz && { slug: biz.slug, name: biz.name, logo: biz.logo, color: biz.color, whiteLabel: biz.whiteLabel });

  const offered = ['en', ...(biz?.menuLanguages || [])];
  const lang = offered.includes(langPick) ? langPick : 'en';
  const t = translator(lang);
  const items = court?.items || [];
  const byId = useMemo(() => Object.fromEntries(items.map(i => [i.id, i])), [items]);
  const lines = Object.entries(cart).map(([k, qty]) => resolveLine(k, qty, byId)).filter(l => l && l.ok && l.qty > 0);
  const cartCount = lines.reduce((n, l) => n + l.qty, 0);
  const cartTotal = lines.reduce((s, l) => s + l.qty * l.unitPriceCents, 0);
  const inCart = id => lines.reduce((a, l) => a + (l.item.id === id ? l.qty : 0), 0);

  if (error && !info) return <div className="card empty">{errorText(t, error)}</div>;
  if (!info || !court) return <div className="empty">Loading…</div>;

  const cur = biz.currency;
  const stallOpen = Object.fromEntries(court.stalls.map(s => [s.id, s.isOpen]));
  const shown = items.filter(i => filter === 'all' || i.stallId === filter);
  const groups = groupByCategory(shown, court.categories);
  const secId = g => `tmenu-${g.id}`;
  const perStall = court.court?.businessType !== 'restaurant';
  const bumpKey = (k, n) => setCart(c => ({ ...c, [k]: Math.max(0, Math.min(20, (c[k] || 0) + n)) }));
  const bump = (item, n) => (hasOptions(item) && n > 0 ? setPicking(item) : bumpKey(item.id, n));
  const flash = msg => { setNotice(msg); setTimeout(() => setNotice(''), 6000); };

  const send = async () => {
    setBusy(true);
    try {
      const r = await api(`/public/tables/${encodeURIComponent(token)}/order`, { method: 'POST',
        body: { items: lines.map(orderLine) } });
      setCart({});
      setView('bill');
      flash(r.confirm ? t('tSentConfirm') : t('tSent'));
      await load();
    } catch (e) {
      flash(errorText(t, e));
    } finally { setBusy(false); }
  };
  const call = async kind => {
    try {
      await api(`/public/tables/${encodeURIComponent(token)}/call`, { method: 'POST', body: { kind } });
      flash(kind === 'bill' ? t('tBillComing') : t('tWaiterComing'));
      await load();
    } catch (e) { flash(errorText(t, e)); }
  };

  const bill = info.bill;
  const roundStatus = l => (l.held ? t('tToConfirm') : l.status === 'collected' ? t('tServed') : t(`status_${l.status}`));
  const rounds = [];
  for (const l of bill?.lines || []) {
    let r = rounds.find(x => x.round === l.round);
    if (!r) rounds.push(r = { round: l.round, lines: [] });
    r.lines.push(l);
  }

  return (
    <div className="tguest" lang={lang}>
      <div className="tg-head">
        <div className="court-head">{biz.logo && <img src={biz.logo} alt="" />}
          <div><h2 style={{ margin: 0 }}>{biz.name}</h2>
            <p className="tagline">{t('tTable', { label: info.table.label })}{info.table.area && ` · ${info.table.area}`}</p></div>
        </div>
        {offered.length > 1 && (
          <div className="lang-switch" role="group" aria-label={t('language')}>
            {offered.map(l => (
              <button key={l} lang={l} className={`tab sm ${lang === l ? 'on' : ''}`} aria-pressed={lang === l}
                onClick={() => { setLangPick(l); store.set('ch.lang', l); }}>{MENU_LANGS[l].native}</button>
            ))}
          </div>
        )}
        <div className="tg-calls">
          <button onClick={() => call('waiter')} className={info.callKind === 'waiter' ? 'on' : ''}>🙋 {t('tCallWaiter')}</button>
          <button onClick={() => call('bill')} disabled={!bill} className={info.callKind === 'bill' ? 'on' : ''}>🧾 {t('tAskBill')}</button>
        </div>
      </div>

      {notice && <div className="banner info" role="status"><span>{notice}</span></div>}
      {info.acceptingOrders === false && <div className="banner warn"><span><b>{t('pausedTitle')}</b></span></div>}

      <div className="tg-tabs" role="tablist">
        <button role="tab" aria-selected={view === 'menu'} className={view === 'menu' ? 'on' : ''} onClick={() => setView('menu')}>{t('fullMenu')}</button>
        <button role="tab" aria-selected={view === 'bill'} className={view === 'bill' ? 'on' : ''} onClick={() => setView('bill')}>
          {t('tYourBill')}{bill ? ` · ${money(bill.totalCents, cur)}` : ''}</button>
      </div>

      {view === 'menu' && (
        <>
          {!perStall && groups.length > 1 && <CategoryChips groups={groups} secId={secId} lang={lang} t={t} />}
          {perStall && court.stalls.length > 1 && (
            <div className="chips menu-chips">
              <button aria-pressed={filter === 'all'} className={`tab sm ${filter === 'all' ? 'on' : ''}`} onClick={() => setFilter('all')}>{t('fullMenu')}</button>
              {court.stalls.map(s => <button aria-pressed={filter === s.id} key={s.id} className={`tab sm ${filter === s.id ? 'on' : ''}`} onClick={() => setFilter(s.id)}>{s.emoji} {s.name}</button>)}
            </div>
          )}
          {shown.length === 0 && <p className="muted">{t('noItems')}</p>}
          {groups.map(g => (
          <section key={g.id} id={secId(g)} className="menu-sec" aria-labelledby={`${secId(g)}-h`}>
            {(groups.length > 1 || g.id !== 'more') && (
              <SectionHead g={g} id={`${secId(g)}-h`} lang={lang} t={t} />
            )}
          <div className="tg-items">
            {g.items.map(i => {
              const tx = itemText(i, lang);
              const can = i.isAvailable && stallOpen[i.stallId];
              return (
                <div key={i.id} className={`tg-item ${can ? '' : 'off'}`}>
                  <div className="tg-pic" style={{ '--h': hueOf(i.stallId) }}>
                    {i.imageUrl ? <img src={i.imageUrl} alt="" loading="lazy" /> : <span aria-hidden="true">{dishEmoji(i.name)}</span>}
                  </div>
                  <div className="tg-text">
                    <b><i className={`veg-dot ${i.isVeg ? 'veg' : 'nonveg'}`} aria-label={i.isVeg ? t('veg') : t('nonVeg')} /> {tx.name}</b>
                    {tx.description && <span className="small muted">{tx.description}</span>}
                    <span className="tg-price">{money(i.priceCents, cur)}</span>
                  </div>
                  {!can ? <span className="small muted">{i.isAvailable ? t('stallClosed') : t('soldOut')}</span>
                    : hasOptions(i) ? <button className="primary sm" onClick={() => setPicking(i)}>{t('add')}{inCart(i.id) ? ` · ${inCart(i.id)}` : ''}</button>
                    : cart[i.id] ? (
                      <div className="stepper">
                        <button onClick={() => bump(i, -1)} aria-label={t('removeOne', { name: tx.name })}>−</button>
                        <b>{cart[i.id]}</b>
                        <button onClick={() => bump(i, 1)} aria-label={t('addOne', { name: tx.name })}>+</button>
                      </div>
                    ) : <button className="primary sm" onClick={() => bump(i, 1)}>{t('add')}</button>}
                </div>
              );
            })}
          </div>
          </section>
          ))}
        </>
      )}

      {view === 'bill' && (
        <div className="card tg-bill">
          <h3>{t('tYourBill')}</h3>
          {!bill || rounds.length === 0 ? <p className="muted">{t('tNothingYet')}</p> : (
            <>
              {rounds.map(r => (
                <div key={r.round} className="round">
                  <b className="small">{t('tRound', { n: r.round })}</b>
                  {r.lines.map((l, i) => (
                    <div key={i} className="bl"><span>{l.qty} × {l.name}{l.options && <em className="bl-opts">{l.options}</em>} <span className={`pill ${l.held ? 'warn' : ''}`}>{roundStatus(l)}</span></span>
                      <span className="num">{money(l.qty * l.unitPriceCents, cur)}</span></div>
                  ))}
                </div>
              ))}
              <div className="bill-totals">
                <BillRows b={bill} labels={billLabels(t)} row={(l, v, k) => <div className={`row between ${k === 'k-total' ? 'total' : k === 'k-incl' ? 'small muted' : ''}`}>
                  <span>{l}</span><span>{money(v, cur)}</span></div>} />
              </div>
              <p className="small muted">{t('tPayStaff')}</p>
            </>
          )}
        </div>
      )}

      {cartCount > 0 && (
        <div className="tg-cartbar">
          <div className="tg-cartlines">
            {lines.map(l => <span key={l.key}>{l.qty} × {itemText(l.item, lang).name}{l.options && ` (${l.options})`}
              {l.choiceIds.length > 0 && <button className="link-btn" onClick={() => bumpKey(l.key, -1)} aria-label={t('removeOne', { name: itemText(l.item, lang).name })}>−1</button>}</span>)}
          </div>
          <button className="primary" disabled={busy || info.acceptingOrders === false} onClick={send}>
            {t('tSend')} · {money(cartTotal, cur)}</button>
        </div>
      )}
      {picking && <OptionPicker item={picking} cur={cur} labels={optionLabels(t)} name={itemText(picking, lang).name}
        onClose={() => setPicking(null)} onAdd={(ids, n) => { bumpKey(cartKey(picking.id, ids), n); setPicking(null); }} />}
    </div>
  );
}
