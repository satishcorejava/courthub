import { useEffect, useState } from 'react';
import { useApp } from '../../app-context.jsx';
import { useAction, useData, useSubmit } from '../../hooks.js';
import { accentShades, api, resizePhoto } from '../../lib.js';
import { StoreHero } from '../../components/StoreParts.jsx';
import { Upsell } from '../../features.jsx';
import { FormError, Wait } from '../../ui.jsx';

const TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml'];

export default function Branding() {
  const { me, refreshMe, toast } = useApp();
  const [d, reload, error] = useData('/admin/settings');
  const act = useAction();
  const [st, setSt] = useState(null);
  useEffect(() => {
    if (d) setSt(s => s || { color: d.tenant.brandColor || '#ea580c', logo: d.tenant.logo, tagline: d.tenant.tagline, domain: d.tenant.customDomain, cover: d.tenant.coverUrl || '' });
  }, [d]);
  const [save, saveError, saving] = useSubmit(async () => {
    const body = { brandColor: st.color, logo: st.logo, tagline: st.tagline };
    if (d.plan.whiteLabel) body.customDomain = st.domain;
    await api('/admin/branding', { method: 'PATCH', body });
    await refreshMe();
    toast('Branding saved');
  });
  if (!d || !st) return <Wait error={error} retry={reload} />;
  const whiteLabel = d.plan.whiteLabel;
  const shades = accentShades(st.color); // the readable version of the colour customers will see

  const pickLogo = act(async file => {
    if (!file) return;
    if (!TYPES.includes(file.type)) throw new Error('Choose a PNG, JPG, WebP or SVG image');
    if (file.size > 150 * 1024) throw new Error('That image is over 150 KB. Try a smaller one.');
    const logo = await new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(r.result);
      r.onerror = () => reject(new Error('Could not read that file'));
      r.readAsDataURL(file);
    });
    setSt(s => ({ ...s, logo }));
  });
  // The cover photo is saved as soon as it is chosen or removed (it is too large to keep in the form).
  const pickCover = act(async file => {
    if (!file) return;
    const image = await resizePhoto(file, { width: 1200, height: 400 });
    const r = await api('/admin/branding/cover', { method: 'PUT', body: { image } });
    setSt(s => ({ ...s, cover: r.coverUrl }));
    toast('Cover photo saved');
  });
  const removeCover = act(async () => {
    await api('/admin/branding/cover', { method: 'DELETE' });
    setSt(s => ({ ...s, cover: '' }));
    toast('Cover photo removed');
  });

  return (
    <div className="two">
      <form className="card form" onSubmit={save}>
        <h3>Your brand</h3>
        <p className="small muted">Shown on your ordering page, pickup board, kitchen screens and admin.</p>
        <div className="row">
          {st.logo ? <img className="logo-preview" src={st.logo} alt="Logo preview" /> : null}
          <div className="grid" style={{ gap: 6 }}>
            <label className="btn sm">Upload logo<input type="file" accept={TYPES.join(',')} className="sr-only" onChange={e => pickLogo(e.target.files[0])} /></label>
            <button type="button" className="sm" onClick={() => setSt({ ...st, logo: '' })}>Remove logo</button>
            <span className="small muted">PNG, JPG, WebP or SVG, up to 150 KB. Square works best.</span>
          </div>
        </div>
        <div className="grid" style={{ gap: 6 }}>
          <span className="label-text">Cover photo</span>
          {st.cover ? <img className="cover-preview" src={st.cover} alt="Cover photo preview" /> : null}
          <div className="row">
            <label className="btn sm">{st.cover ? 'Change cover photo' : 'Upload cover photo'}
              <input type="file" accept="image/png,image/jpeg,image/webp" className="sr-only" onChange={e => { pickCover(e.target.files[0]); e.target.value = ''; }} /></label>
            {st.cover && <button type="button" className="sm" onClick={removeCover}>Remove cover photo</button>}
          </div>
          <span className="small muted">Shown across the top of your ordering page. Use a wide photo and keep the main subject in the middle: phones trim the sides.</span>
        </div>
        <label>Brand colour
          <div className="row"><input type="color" value={st.color} onChange={e => setSt({ ...st, color: e.target.value })} /><code className="link">{st.color}</code></div>
        </label>
        <label>Tagline<input maxLength={100} placeholder="e.g. Smash burgers, made fresh" value={st.tagline} onChange={e => setSt({ ...st, tagline: e.target.value })} /></label>
        {whiteLabel ? (
          <label>Your own web address
            <input placeholder="order.yourbrand.com" autoComplete="off" value={st.domain} onChange={e => setSt({ ...st, domain: e.target.value })} />
          </label>
        ) : <div><span className="label-text">Your own web address</span><Upsell feature="white_label" compact /></div>}
        {whiteLabel && <div className="small muted">At your domain provider, add a <b>CNAME</b> record for this address pointing to <code className="link">{location.host}</code>.</div>}
        <FormError>{saveError}</FormError>
        <button className="primary" disabled={saving}>{saving ? 'Saving…' : 'Save branding'}</button>
      </form>
      <div><h3>Preview</h3>
        <div className="card" style={{ '--accent': shades.fill, '--accent-ink': shades.ink }}>
          <StoreHero as="h3" name={me.tenant.name} tagline={st.tagline} location={me.tenant.location} logo={st.logo} coverUrl={st.cover} />
          <div className="card item mt"><div className="item-body"><h3>Sample item</h3>
            <div className="item-foot"><span className="price">₹199</span>
              <button type="button" className="primary add-btn" style={{ background: shades.fill, borderColor: shades.fill, color: shades.ink }}>Add</button></div></div></div>
          <p className="small muted mt">{whiteLabel ? 'No CourtHub branding is shown to your customers.' : 'Powered by CourtHub'}</p>
        </div>
      </div>
    </div>
  );
}
