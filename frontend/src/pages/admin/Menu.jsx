import { useMemo, useState } from 'react';
import { Link } from 'react-router';
import { useApp } from '../../app-context.jsx';
import { useAction, useData, useSubmit } from '../../hooks.js';
import { api, dishEmoji, hueOf, MENU_LANGS, resizePhoto, store, terms } from '../../lib.js';
import PhoneticInput from '../../components/PhoneticInput.jsx';
import { learnWords, transliterateText } from '../../translit.js';
import OptionsEditor, { optionsSummary } from './OptionsEditor.jsx';
import MenuCategories from './MenuCategories.jsx';
import { suggestCategory } from '../../menuKinds.js';
import { has, Upsell } from '../../features.jsx';
import Icon from '../../components/Icon.jsx';
import { ask, FormError, Wait } from '../../ui.jsx';

const toCents = v => Math.round(parseFloat(v) * 100);

/** The Menu tab: items (per kitchen station) and categories (how the menu is grouped for guests and staff). */
export default function Menu() {
  const [tab, setTab] = useState(() => store.get('ch.mtab', 'items'));
  const go = t => { setTab(t); store.set('ch.mtab', t); };
  return (
    <>
      <div className="seg two-tabs mb" role="group" aria-label="Menu">
        <button aria-pressed={tab === 'items'} className={tab === 'items' ? 'on' : ''} onClick={() => go('items')}>Items</button>
        <button aria-pressed={tab === 'cats'} className={tab === 'cats' ? 'on' : ''} onClick={() => go('cats')}>Categories</button>
      </div>
      {tab === 'cats' ? <MenuCategories /> : <MenuItems />}
    </>
  );
}

function MenuItems() {
  const { me, toast } = useApp();
  const T = terms(me.tenant.businessType);
  const [stalls, reloadStalls, stallsError] = useData('/admin/stalls');
  const [sid, setSid] = useState(() => store.get('ch.mstall', null));
  const current = stalls?.stalls.find(s => s.id === sid) || stalls?.stalls[0];
  const [d, reload, itemsError] = useData(current ? `/admin/items?stallId=${current.id}` : null);
  const [catD, reloadCats] = useData('/admin/categories');
  // The categories this station's items can go in (a food court's stalls each have their own).
  const cats = (catD?.categories || []).filter(c => !catD.perStall || c.stallId === current?.id);
  const defCat = cats.find(c => c.name === current?.name) || cats[0]; // where a new item goes unless chosen
  const act = useAction();
  const [form, setForm] = useState({ name: '', description: '', price: '', isVeg: true });
  const [translating, setTranslating] = useState(null); // the item whose translations are open
  const [editing, setEditing] = useState(null); // the item whose edit form is open
  const [find, setFind] = useState('');
  const [opting, setOpting] = useState(null); // the item whose sizes and add-ons are open
  const langs = me.tenant.menuLanguages || [];
  // A category suggested from the dish's name ("Gulab jamun" → Desserts); the owner confirms it with one tap.
  const hint = suggestCategory(form.name, cats);
  const showHint = hint && (hint.existing ? hint.existing.id !== (form.categoryId || defCat?.id) : true) && form.hintFor !== form.name;

  const want = find.trim().toLowerCase();
  const found = (d?.items || []).filter(i => !want || i.name.toLowerCase().includes(want) || String(i.code ?? '').startsWith(want));

  const [add, refused, adding] = useSubmit(async () => {
    await api('/admin/items', { method: 'POST', body: { stallId: current.id, categoryId: form.categoryId || defCat?.id, name: form.name, description: form.description, priceCents: toCents(form.price), isVeg: form.isVeg,
      code: form.code ? Number(form.code) : undefined } });
    setForm({ name: '', description: '', price: '', isVeg: true, code: '', categoryId: form.categoryId });
    toast('Item added');
    reload();
    reloadCats();
  });
  if (!stalls) return <Wait error={stallsError} retry={reloadStalls} />;
  if (!stalls.stalls.length) return <div className="card empty"><h2>Add a {T.stall} first</h2><p>Every item belongs to one.</p><Link className="btn primary" to="/staff/stalls">Add a {T.stall}</Link></div>;

  const patch = act(async (item, body, msg) => {
    await api(`/admin/items/${item.id}`, { method: 'PATCH', body });
    if (msg) toast(msg);
    reload();
    return true;
  });
  const useHint = act(async () => {
    let id = hint.existing?.id;
    if (!id) {
      const r = await api('/admin/categories', { method: 'POST', body: { name: hint.kind.name, emoji: hint.kind.emoji, stallId: catD?.perStall ? current.id : undefined } });
      id = r.id;
      toast(`Category “${hint.kind.name}” added`);
      await reloadCats();
    }
    setForm(f => ({ ...f, categoryId: id }));
  });
  const setPhoto = act(async (item, file) => {
    if (!file) return;
    const image = await resizePhoto(file);
    await api(`/admin/items/${item.id}/image`, { method: 'PUT', body: { image } });
    toast('Photo saved');
    reload();
  });
  const removePhoto = act(async item => {
    if (!await ask(`Remove the photo of ${item.name}?`, 'Remove photo')) return;
    await api(`/admin/items/${item.id}/image`, { method: 'DELETE' });
    toast('Photo removed');
    reload();
  });
  const remove = act(async item => {
    if (!await ask(`Delete ${item.name} from the menu?`, 'Delete')) return;
    await api(`/admin/items/${item.id}`, { method: 'DELETE' });
    reload();
  });

  return (
    <div className="card">
      <div className="mi-head">
        {stalls.stalls.length > 1 && (
          <select aria-label={T.Stall} value={current.id} onChange={e => { setSid(e.target.value); store.set('ch.mstall', e.target.value); setFind(''); }}>
            {stalls.stalls.map(s => <option key={s.id} value={s.id}>{s.emoji} {s.name}</option>)}
          </select>
        )}
        {d?.items.length > 6 && <input type="search" aria-label="Find an item" placeholder="Find an item" value={find} onChange={e => setFind(e.target.value)} />}
        {d && <span className="small muted">{d.items.length} item{d.items.length === 1 ? '' : 's'}</span>}
      </div>
      <div className="mi-list">
        {!d && <Wait error={itemsError} retry={reload} />}
        {d?.items.length === 0 && <p className="muted">No items yet. Add the first one below.</p>}
        {d?.items.length > 0 && found.length === 0 && <p className="muted">No item matches “{find}”.</p>}
        {found.map(i => (
          <article key={i.id} className={`mi ${i.isAvailable ? '' : 'out'}`} aria-label={i.name}>
            <label className="thumb" style={{ '--h': hueOf(i.stallId) }} title={i.imageUrl ? 'Change photo' : 'Add a photo'}>
              {i.imageUrl ? <img src={i.imageUrl} alt="" /> : <span aria-hidden="true">{dishEmoji(i.name, current.emoji)}</span>}
              <input type="file" accept="image/jpeg,image/png,image/webp" className="sr-only" aria-label={`Photo of ${i.name}`}
                onChange={e => { setPhoto(i, e.target.files[0]); e.target.value = ''; }} />
            </label>
            <div className="mi-main">
              <h3>
                <button type="button" className="mi-veg" onClick={() => patch(i, { isVeg: !i.isVeg })} aria-label={`${i.name} is ${i.isVeg ? 'vegetarian' : 'non-vegetarian'}. Change`}
                  title={i.isVeg ? 'Vegetarian (tap to change)' : 'Non-vegetarian (tap to change)'}><span className={`veg-mark ${i.isVeg ? '' : 'nonveg'}`} /></button>
                <button type="button" className="link-btn" title="Edit this item" onClick={() => setEditing(i)}>{i.name}</button></h3>
              {i.description && <p className="small muted">{i.description}</p>}
              {i.options?.length > 0 && <p className="small opt-sum">{optionsSummary(i.options, me.tenant.currency)}</p>}
              {langs.some(l => i.translations?.[l]?.name) && (
                <p className="small muted mi-langs">{langs.map(l => i.translations?.[l]?.name && <span key={l} lang={l} title={MENU_LANGS[l].name}>{i.translations[l].name}</span>)}</p>
              )}
            </div>
            <label className="switch">
              <input type="checkbox" role="switch" checked={i.isAvailable} aria-label={`${i.name} available`}
                onChange={e => patch(i, { isAvailable: e.target.checked }, e.target.checked ? 'Back on the menu' : 'Marked sold out')} />
              <span>{i.isAvailable ? 'On menu' : 'Sold out'}</span>
            </label>
            <div className="mi-fields">
              <label>Price ({me.tenant.currency})
                <input key={`${i.id}-${i.priceCents}`} type="number" inputMode="decimal" min="0" step="0.01" defaultValue={i.priceCents / 100} aria-label={`Price of ${i.name}`}
                  onBlur={e => { const c = toCents(e.target.value); if (Number.isFinite(c) && c >= 0 && c !== i.priceCents) patch(i, { priceCents: c }, 'Price updated'); }} /></label>
              <label title="Item number for the counter keypad">Number
                <input key={`${i.id}-${i.code}`} type="number" inputMode="numeric" min="1" max="99999" step="1" defaultValue={i.code ?? ''} aria-label={`Item number of ${i.name}`}
                  onBlur={e => { const n = Number(e.target.value); if (e.target.value && Number.isInteger(n) && n !== i.code) patch(i, { code: n }, `${i.name} is now number ${n}`).then(ok => { if (!ok) e.target.value = i.code ?? ''; }); }} /></label>
              <label className="mi-cat">Category
                <select aria-label={`Category of ${i.name}`} value={i.categoryId || ''}
                  onChange={e => patch(i, { categoryId: e.target.value }, `${i.name} moved to “${cats.find(c => c.id === e.target.value)?.name}”`).then(reloadCats)}>
                  {!i.categoryId && <option value="">—</option>}
                  {cats.map(c => <option key={c.id} value={c.id}>{c.emoji} {c.name}</option>)}
                </select></label>
              {(i.taxRateBp != null || i.packagingCents > 0) && (
                <span className="small muted mi-tax">{i.taxRateBp != null && `${me.tenant.taxMode === 'gst' ? 'GST' : 'Tax'} ${i.taxRateBp / 100}%`}
                  {i.taxRateBp != null && i.packagingCents > 0 && ' · '}{i.packagingCents > 0 && `+${(i.packagingCents / 100).toFixed(2)} packing`}</span>
              )}
            </div>
            <div className="mi-acts">
              <button className="sm" onClick={() => setEditing(i)}>Edit</button>
              <button className="sm" onClick={() => setOpting(i)} title="Sizes and add-ons">{!has(me, 'item_options') && !i.options?.length && <Icon name="lock" />}{i.options?.length ? `Options ${i.options.length}` : 'Options'}</button>
              {langs.length > 0 && (
                <button className="sm" onClick={() => setTranslating(i)}>Translate {langs.filter(l => i.translations?.[l]?.name).length}/{langs.length}</button>
              )}
              {i.imageUrl && <button type="button" className="sm" onClick={() => removePhoto(i)}>Remove photo</button>}
              <button className="sm danger" onClick={() => remove(i)}>Delete</button>
            </div>
          </article>
        ))}
      </div>
      <h3 className="mt">Add an item</h3>
      <form className="inline-form add-form" onSubmit={add}>
        <label className="wide">Name<input required maxLength={80} value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} /></label>
        <label className="wide">Description<input maxLength={200} value={form.description} onChange={e => setForm({ ...form, description: e.target.value })} /></label>
        <label className="f-m">Price ({me.tenant.currency})<input type="number" inputMode="decimal" min="0" step="0.01" required value={form.price} onChange={e => setForm({ ...form, price: e.target.value })} /></label>
        <label className="f-m" title={`Item number for the counter keypad. Leave empty for the next free number of this ${T.stall}.`}>Number<input type="number" inputMode="numeric" min="1" max="99999" placeholder="Automatic"
          value={form.code ?? ''} onChange={e => setForm({ ...form, code: e.target.value })} /></label>
        {cats.length > 0 && (
          <label className="f-l">Category<select value={form.categoryId || defCat?.id || ''} onChange={e => setForm({ ...form, categoryId: e.target.value })}>
            {cats.map(c => <option key={c.id} value={c.id}>{c.emoji} {c.name}</option>)}
          </select></label>
        )}
        <label className="check"><input type="checkbox" checked={form.isVeg} onChange={e => setForm({ ...form, isVeg: e.target.checked })} /> Vegetarian</label>
        <button className="primary" disabled={adding}>{adding ? 'Adding…' : 'Add item'}</button>
        <FormError>{refused}</FormError>
      </form>
      {showHint && (
        <div className="cat-hint" role="status">
          <span aria-hidden="true">{hint.kind.emoji}</span>
          {hint.existing
            ? <span>Looks like it belongs in <b>{hint.existing.name}</b>.</span>
            : <span>Looks like it belongs in <b>{hint.kind.name}</b>, a category you don't have yet.</span>}
          <button type="button" className="sm primary" onClick={useHint}>{hint.existing ? `Put it in ${hint.existing.name}` : `Create “${hint.kind.name}”`}</button>
          <button type="button" className="sm ghost" onClick={() => setForm(f => ({ ...f, hintFor: f.name }))}>No thanks</button>
        </div>
      )}
      {langs.length === 0 && (
        <p className="small muted mt">Want your menu in Telugu, Tamil, Hindi or Kannada? Choose the languages under Settings → Menu languages.</p>
      )}
      {editing && (
        <EditItem item={editing} currency={me.tenant.currency} onClose={() => setEditing(null)}
          onSave={async body => {
            if (!Object.keys(body).length) { setEditing(null); return; }
            if (await patch(editing, body, `${body.name || editing.name} saved`)) setEditing(null);
          }} />
      )}
      {opting && !has(me, 'item_options') && (
        <div className="modal" onClick={e => e.target === e.currentTarget && setOpting(null)}>
          <div className="card upsell-modal" role="dialog" aria-modal="true" aria-label="Sizes and add-ons">
            <Upsell feature="item_options" />
            <button className="mt" onClick={() => setOpting(null)}>Close</button>
          </div>
        </div>
      )}
      {opting && has(me, 'item_options') && (
        <OptionsEditor item={opting} currency={me.tenant.currency} onClose={() => setOpting(null)}
          onSave={act(async groups => {
            await api(`/admin/items/${opting.id}/options`, { method: 'PUT', body: { groups } });
            toast(groups.length ? `${opting.name}: options saved` : `${opting.name}: options removed`);
            setOpting(null);
            reload();
          })} />
      )}
      {translating && (
        <Translations item={translating} langs={langs} items={d?.items} onClose={() => setTranslating(null)}
          onSave={async translations => { if (await patch(translating, { translations }, 'Translations saved')) setTranslating(null); }} />
      )}
    </div>
  );
}

/** Edit every field of one item; only the fields that changed are sent. */
function EditItem({ item, currency, onClose, onSave }) {
  const [f, setF] = useState({
    code: item.code ?? '', name: item.name, description: item.description || '',
    price: String(item.priceCents / 100), isVeg: item.isVeg, isAvailable: item.isAvailable,
    rate: item.taxRateBp == null ? '' : String(item.taxRateBp / 100), packaging: item.packagingCents ? String(item.packagingCents / 100) : '',
  });
  const { me } = useApp();
  const usual = me.tenant.taxRateBp / 100;
  const packagingCents = f.packaging === '' ? 0 : toCents(f.packaging);
  const packagingBad = !Number.isFinite(packagingCents) || packagingCents < 0 || packagingCents > 100000;
  const set = (k, v) => setF(cur => ({ ...cur, [k]: v }));
  const [saving, setSaving] = useState(false);
  const priceCents = toCents(f.price);
  const codeNum = Number(f.code);
  const codeBad = f.code !== '' && !(Number.isInteger(codeNum) && codeNum >= 1 && codeNum <= 99999);
  const priceBad = !Number.isFinite(priceCents) || priceCents < 0;
  const submit = async e => {
    e.preventDefault();
    if (codeBad || priceBad || packagingBad || !f.name.trim()) return;
    const body = {};
    if (f.code !== '' && codeNum !== item.code) body.code = codeNum;
    if (f.name.trim() !== item.name) body.name = f.name.trim();
    if (f.description.trim() !== (item.description || '')) body.description = f.description.trim();
    if (priceCents !== item.priceCents) body.priceCents = priceCents;
    if (f.isVeg !== item.isVeg) body.isVeg = f.isVeg;
    if (f.isAvailable !== item.isAvailable) body.isAvailable = f.isAvailable;
    const rateBp = f.rate === '' ? null : Math.round(parseFloat(f.rate) * 100);
    if (rateBp !== (item.taxRateBp ?? null)) body.taxRateBp = rateBp ?? '';
    if (packagingCents !== (item.packagingCents || 0)) body.packagingCents = packagingCents;
    setSaving(true);
    try { await onSave(body); } finally { setSaving(false); }
  };
  return (
    <div className="modal" onClick={e => e.target === e.currentTarget && onClose()} onKeyDown={e => e.key === 'Escape' && onClose()}>
      <form className="card form" style={{ maxWidth: 480, width: '100%' }} onSubmit={submit}>
        <h3>Edit “{item.name}”</h3>
        <div className="row" style={{ gap: 12, alignItems: 'flex-start' }}>
          <label style={{ flex: '0 0 120px' }}>No.
            <input type="number" min="1" max="99999" step="1" value={f.code} placeholder="none"
              aria-invalid={codeBad} onChange={e => set('code', e.target.value)} />
          </label>
          <label style={{ flex: 1 }}>Name
            <input required maxLength={80} value={f.name} autoFocus onChange={e => set('name', e.target.value)} />
          </label>
        </div>
        {codeBad && <p className="small bad-text">The number must be a whole number from 1 to 99999.</p>}
        <label>Description
          <textarea maxLength={200} rows={2} value={f.description} onChange={e => set('description', e.target.value)} />
        </label>
        <label>Price ({currency})
          <input type="number" min="0" step="0.01" required value={f.price} aria-invalid={priceBad} onChange={e => set('price', e.target.value)} />
        </label>
        <div className="row" style={{ gap: 12, alignItems: 'flex-start' }}>
          <label style={{ flex: 1 }}>{me.tenant.taxMode === 'gst' ? 'GST rate' : 'Tax rate'}
            <select value={f.rate} onChange={e => set('rate', e.target.value)}>
              <option value="">Usual rate ({usual}%)</option>
              {[...new Set([0, 5, 12, 18, 28, ...(f.rate === '' ? [] : [Number(f.rate)])])].sort((a, b) => a - b)
                .map(r => <option key={r} value={String(r)}>{r}%</option>)}
            </select>
          </label>
          <label style={{ flex: 1 }}>Packaging ({currency})
            <input type="number" min="0" max="1000" step="0.01" value={f.packaging} placeholder="none" aria-invalid={packagingBad}
              onChange={e => set('packaging', e.target.value)} />
          </label>
        </div>
        <p className="small muted" style={{ marginTop: -6 }}>Packaging is added per item to parcels and pickup orders.</p>
        <div className="row" style={{ gap: 18 }}>
          <label className="check"><input type="checkbox" checked={f.isVeg} onChange={e => set('isVeg', e.target.checked)} /> Vegetarian</label>
          <label className="check"><input type="checkbox" checked={f.isAvailable} onChange={e => set('isAvailable', e.target.checked)} /> Available (not sold out)</label>
        </div>
        {item.translations && Object.keys(item.translations).length > 0 && f.name.trim() !== item.name && (
          <p className="small muted">Renamed? Check its translations too (Translate button).</p>
        )}
        <div className="row">
          <button className="primary" disabled={saving || codeBad || priceBad || packagingBad}>{saving ? 'Saving…' : 'Save changes'}</button>
          <button type="button" onClick={onClose}>Cancel</button>
        </div>
      </form>
    </div>
  );
}

/** Name and description of one item in each of the business's menu languages. Empty fields show English to customers. */
function Translations({ item, langs, items, onClose, onSave }) {
  // Type in English letters ("idly") and get the script (ఇడ్లీ); remembered on this device.
  const [phonetic, setPhonetic] = useState(() => store.get('ch.phonetic', true));
  const togglePhonetic = on => { setPhonetic(on); store.set('ch.phonetic', on); };
  // Words this business already translated ("Masala Dosa" → "మసాలా దోశ") come out the same way next time.
  const learned = useMemo(() => Object.fromEntries(langs.map(l => [l, learnWords(items, l)])), [items, langs]);
  const [t, setT] = useState(() => Object.fromEntries(langs.map(l => [l, {
    name: item.translations?.[l]?.name || '', description: item.translations?.[l]?.description || '' }])));
  const set = (l, field, value) => setT(cur => ({ ...cur, [l]: { ...cur[l], [field]: value } }));
  const submit = e => {
    e.preventDefault();
    // Keep translations for languages that are switched off for now, so turning one back on restores them.
    onSave({ ...(item.translations || {}), ...t });
  };
  return (
    <div className="modal" onClick={e => e.target === e.currentTarget && onClose()}>
      <form className="card form" style={{ maxWidth: 560, maxHeight: '90vh', overflow: 'auto' }} onSubmit={submit}>
        <h3>Translate “{item.name}”</h3>
        <p className="small muted">English: {item.name}{item.description && ` · ${item.description}`}</p>
        <label className="check"><input type="checkbox" checked={phonetic} onChange={e => togglePhonetic(e.target.checked)} />
          Type in English letters: <span lang="te">idly → ఇడ్లీ</span>, then press space</label>
        {langs.map(l => (
          <fieldset key={l} lang={l} className="lang-box">
            <legend className="small"><b>{MENU_LANGS[l].name}</b> · {MENU_LANGS[l].native}</legend>
            <label>
              <span className="row between">Name
                {!t[l].name && (
                  <button type="button" className="sm" onClick={() => set(l, 'name', transliterateText(item.name, l, learned[l]))}>
                    Write “{item.name}” in {MENU_LANGS[l].native}
                  </button>
                )}
              </span>
              <PhoneticInput lang={l} enabled={phonetic} learned={learned[l]} maxLength={80} value={t[l].name}
                onChange={v => set(l, 'name', v)} placeholder={phonetic ? 'e.g. chicken biryani' : item.name} />
            </label>
            <label>Description
              <PhoneticInput lang={l} enabled={phonetic} learned={learned[l]} maxLength={200} value={t[l].description}
                onChange={v => set(l, 'description', v)} placeholder={item.description} />
            </label>
          </fieldset>
        ))}
        <p className="small muted">Leave a field empty to show the English text.</p>
        <div className="row"><button className="primary">Save translations</button><button type="button" onClick={onClose}>Cancel</button></div>
      </form>
    </div>
  );
}
