import { useEffect, useState } from 'react';
import { useApp } from '../../app-context.jsx';
import { api, money } from '../../lib.js';
import { BillRows, computeBill } from '../../bill.jsx';

export const GST_RATES = [0, 5, 12, 18, 28];

/** Owner: how bills are taxed. GST (GSTIN, CGST + SGST), prices with or without tax, service charge, round-off. */
export default function TaxSettings({ tenant, onSaved }) {
  const { toast } = useApp();
  const init = () => ({
    taxMode: tenant.taxMode || 'simple', gstin: tenant.gstin || '', legalName: tenant.legalName || '',
    rate: tenant.taxRateBp / 100, pricesIncludeTax: !!tenant.pricesIncludeTax, sc: (tenant.serviceChargeBp || 0) / 100, roundOff: !!tenant.roundOff,
  });
  const [f, setF] = useState(init);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { setF(init()); }, [tenant]); // eslint-disable-line react-hooks/exhaustive-deps
  const set = k => e => setF(x => ({ ...x, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value }));
  const gst = f.taxMode === 'gst';
  const cur = tenant.currency;

  // An example bill with these settings: ₹250 of food and ₹100 of a drink at 18%.
  const example = computeBill({ taxMode: f.taxMode, taxRateBp: Math.round(parseFloat(f.rate || 0) * 100), pricesIncludeTax: f.pricesIncludeTax,
    serviceChargeBp: Math.round(parseFloat(f.sc || 0) * 100), roundOff: f.roundOff },
  [{ amountCents: 25000, rateBp: Math.round(parseFloat(f.rate || 0) * 100) }, { amountCents: 9900, rateBp: 1800 }], { serviceCharge: true });

  const save = async e => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api('/admin/settings', { method: 'PATCH', body: {
        taxMode: f.taxMode, gstin: f.gstin.trim(), legalName: f.legalName, taxRateBp: Math.round(parseFloat(f.rate) * 100),
        pricesIncludeTax: f.pricesIncludeTax, serviceChargeBp: Math.round(parseFloat(f.sc || 0) * 100), roundOff: f.roundOff,
      } });
      toast('Tax and bill settings saved');
      onSaved?.();
    } catch (err) { setError(err.message); } finally { setBusy(false); }
  };

  return (
    <form className="card form" onSubmit={save}>
      <h3>Tax and bills</h3>
      <div className="seg" role="radiogroup" aria-label="Kind of tax">
        <button type="button" role="radio" aria-checked={!gst} className={!gst ? 'on' : ''} onClick={() => setF(x => ({ ...x, taxMode: 'simple' }))}>Simple tax</button>
        <button type="button" role="radio" aria-checked={gst} className={gst ? 'on' : ''} onClick={() => setF(x => ({ ...x, taxMode: 'gst' }))}>GST (India)</button>
      </div>
      {gst && <>
        <p className="small muted">Bills say "Tax invoice", show your GSTIN and registered name, and split tax into CGST and SGST.</p>
        <label>GSTIN<input required maxLength={15} value={f.gstin} onChange={e => setF(x => ({ ...x, gstin: e.target.value.toUpperCase() }))}
          placeholder="e.g. 29ABCDE1234F1Z5" style={{ textTransform: 'uppercase', fontFamily: 'monospace' }} /></label>
        <label>Registered business name<input maxLength={120} value={f.legalName} onChange={set('legalName')} placeholder="As on your GST registration" /></label>
      </>}
      <label>{gst ? 'Usual GST rate' : 'Tax rate'} (%)
        {gst ? (
          <select value={f.rate} onChange={set('rate')}>
            {[...new Set([...GST_RATES, Number(f.rate)])].sort((a, b) => a - b).map(r => <option key={r} value={r}>{r}%</option>)}
          </select>
        ) : <input type="number" min="0" max="50" step="0.01" value={f.rate} onChange={set('rate')} />}
      </label>
      <p className="small muted">Items use this rate unless you set their own on the Menu (e.g. 18% for packaged drinks).
        {gst && ' Restaurant food is usually 5%.'}</p>
      <label className="check"><input type="checkbox" checked={f.pricesIncludeTax} onChange={set('pricesIncludeTax')} />
        Menu prices include tax (the guest pays the menu price; the bill shows the tax inside it)</label>
      <label>Service charge on table bills (%)<input type="number" min="0" max="20" step="0.5" value={f.sc} onChange={set('sc')} /></label>
      <p className="small muted">Only on table bills, worked out on the food after any discount, and taxed at the usual rate. Leave at 0 for none.
        Packaging charges are set per item on the Menu and added to parcels and pickup orders.</p>
      <label className="check"><input type="checkbox" checked={f.roundOff} onChange={set('roundOff')} />
        Round bills to the nearest rupee</label>

      <div className="tax-example">
        <span className="small muted">Example bill: {money(25000, cur)} of food at the usual rate and a {money(9900, cur)} drink at 18%, at a table</span>
        <BillRows b={example} row={(l, c, k) => <div className={`row between small ${k === 'k-total' ? 'total' : k === 'k-incl' ? 'muted' : ''}`}>
          <span>{l}</span><span>{money(c, cur)}</span></div>} />
      </div>
      {error && <div className="banner warn" role="alert"><span>{error}</span></div>}
      <button className="primary" disabled={busy}>Save tax settings</button>
    </form>
  );
}
