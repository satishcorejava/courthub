import { useEffect, useState } from 'react';
import { useApp } from '../../app-context.jsx';
import { useAction, useData } from '../../hooks.js';
import { api, MENU_LANGS, money, store, terms } from '../../lib.js';
import { useNavigate } from 'react-router';
import TaxSettings from './TaxSettings.jsx';
import { has, Upsell } from '../../features.jsx';
import { TwoFactorSettings } from '../../twofactor.jsx';
import { ask, FormError, Wait } from '../../ui.jsx';

/** account: the signed-in person's own account card, shown in the left column. */
export default function Settings({ account = null }) {
  const { me, refreshMe, toast, signOut } = useApp();
  const navigate = useNavigate();
  const [kioskPrint, setKioskPrint] = useState(() => store.get('ch.kiosk.print', false));
  const T = terms(me.tenant.businessType);
  const [d, reloadSettings, error] = useData('/admin/settings');
  const act = useAction();
  const [form, setForm] = useState(null);
  const [upi, setUpi] = useState(null);
  const [problem, setProblem] = useState({}); // { [form]: why it was refused }
  useEffect(() => {
    if (d) setForm(f => f || { name: d.tenant.name, location: d.tenant.location, currency: d.tenant.currency });
  }, [d]);
  if (!d || !form) return <Wait error={error} retry={reloadSettings} />;

  /** Runs a form's save and shows a refusal next to its button. */
  const saving = (key, fn) => act(async e => {
    e.preventDefault();
    setProblem(p => ({ ...p, [key]: '' }));
    try { await fn(); } catch (x) { if (x.message !== 'cancelled') setProblem(p => ({ ...p, [key]: x.message })); }
  });
  const save = saving('place', async () => {
    await api('/admin/settings', { method: 'PATCH', body: { name: form.name, location: form.location, currency: form.currency } });
    await refreshMe();
    toast('Settings saved');
  });
  const langs = me.tenant.menuLanguages || [];
  const toggleLang = act(async (code, on) => {
    const next = on ? [...langs, code] : langs.filter(l => l !== code);
    await api('/admin/settings', { method: 'PATCH', body: { menuLanguages: next } });
    await refreshMe();
    toast(on ? `${MENU_LANGS[code].name} added to your menu` : `${MENU_LANGS[code].name} removed from your menu`);
  });
  const saveUpi = saving('upi', async () => {
    await api('/admin/settings', { method: 'PATCH', body: { upiId: upi ?? d.tenant.upiId ?? '' } });
    await refreshMe();
    toast('UPI ID saved');
  });
  const kioskUrl = `${location.origin}/kiosk/${d.tenant.slug}`;
  const orderUrl = `${location.origin}/c/${d.tenant.slug}`, boardUrl = `${location.origin}/board/${d.tenant.slug}`;

  return (
    <div className="two settings-cols">
      <div className="grid">
      <form className="card form" onSubmit={save}>
        <h3>{T.Place} settings</h3>
        <label>Name<input required maxLength={80} value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} /></label>
        <label>Location<input maxLength={120} value={form.location} onChange={e => setForm({ ...form, location: e.target.value })} /></label>
        <label>Currency (ISO code)<input maxLength={3} pattern="[A-Za-z]{3}" value={form.currency} onChange={e => setForm({ ...form, currency: e.target.value })} /></label>
        <FormError>{problem.place}</FormError>
        <button className="primary">Save</button>
      </form>
        <form className="card form" onSubmit={saveUpi}><h3>Counter billing</h3>
          <p className="small muted">Your UPI ID: the Counter shows a QR code for the exact bill, paid straight into your own account.
            Leave empty to use your printed UPI QR instead.</p>
          <label>UPI ID<input maxLength={100} placeholder="yourshop@okaxis" value={upi ?? d.tenant.upiId ?? ''} onChange={e => setUpi(e.target.value)} /></label>
          <FormError>{problem.upi}</FormError>
          <button className="primary">Save UPI ID</button>
        </form>
        <div className="card"><h3>Links</h3>
          <p className="small muted">Customer ordering page: print it as a QR code on tables and at the entrance:</p><code className="link">{orderUrl}</code>
          {d.tenant.customDomain && <><p className="small muted">Your own web address (once its DNS points here):</p><code className="link">https://{d.tenant.customDomain}</code></>}
          <p className="small muted">Pickup board: open on the TV near the counter:</p><code className="link">{boardUrl}</code>
        </div>
        <div className="card"><h3>Subscription</h3>
          <p><b>{d.plan.name}</b> · {money(d.plan.priceCents, d.plan.currency)}/month</p>
          <p className="small muted">{d.stallCount} of {d.plan.maxStalls >= 999 ? 'unlimited' : d.plan.maxStalls} {T.stalls} used.</p>
        </div>
        {account}
        <TwoFactorSettings />
      </div>
      <div className="grid">
        <TaxSettings tenant={d.tenant} onSaved={async () => { reloadSettings(); await refreshMe(); }} />
        <div className="card form"><h3>Self-order kiosk</h3>
          {has(me, 'kiosk') ? <>
          <p className="small muted">A touch screen where customers order for themselves and get a token number. They pay at the
            counter; the order reaches the kitchen only once the cashier takes the money (it shows on the Counter under
            "Unpaid orders"). Unpaid kiosk orders are dropped after 30 minutes.</p>
          <code className="link">{kioskUrl}</code>
          <label className="check"><input type="checkbox" checked={kioskPrint}
            onChange={e => { setKioskPrint(e.target.checked); store.set('ch.kiosk.print', e.target.checked); }} />
            Print a token slip (on this device, if it has a receipt printer)</label>
          <div className="row">
            <button type="button" className="primary" onClick={async () => {
              if (!await ask('Sign out and turn this screen into the self-order kiosk? Customers will not be able to reach your admin pages from it.', 'Start kiosk', { danger: false })) return;
              document.documentElement.requestFullscreen?.().catch(() => {});
              if (await signOut()) navigate(`/kiosk/${d.tenant.slug}`);
            }}>Sign out &amp; start kiosk here</button>
            <a className="btn" href={kioskUrl} target="_blank" rel="noreferrer">Preview</a>
          </div>
          <p className="small muted">Sign out of CourtHub on that device first. To leave the kiosk, hold the logo in the top corner for 3 seconds. On a dedicated tablet or PC,
            also use the device's own kiosk/app-pinning mode so customers can't switch apps.</p>
        </> : <Upsell feature="kiosk" compact />}
        </div>
        <div className="card form"><h3>Menu languages</h3>
          <p className="small muted">Customers can read your menu in these languages as well as English. Add the translations on the Menu tab;
            anything not translated shows in English. Kitchens and receipts always use English.</p>
          {has(me, 'menu_languages') ? Object.entries(MENU_LANGS).filter(([c]) => c !== 'en').map(([code, l]) => (
            <label key={code} className="check">
              <input type="checkbox" checked={langs.includes(code)} onChange={e => toggleLang(code, e.target.checked)} />
              {l.name} <span lang={code}>({l.native})</span>
            </label>
          )) : <Upsell feature="menu_languages" compact />}
        </div>
      </div>
    </div>
  );
}
