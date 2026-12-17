import { api, esc, money, debounce, toast, empty } from './lib.js';

const PLANS_FOR = { restaurant: ['solo', 'enterprise'], food_court: ['basic', 'pro', 'enterprise'] };
const DEFAULT_PLAN = { restaurant: 'solo', food_court: 'pro' };
const slugify = s => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);

/** Self-service sign-up: /#/signup (or /#/signup/restaurant, /#/signup/food-court). */
export async function signupView(el, ctx, preset) {
  if (ctx.site.mode === 'tenant') { el.innerHTML = empty('Page not found.'); return; }
  if (ctx.me) { el.innerHTML = empty('You are already signed in. <a href="#/staff">Go to your dashboard</a>'); return; }
  let info;
  try {
    info = await api('/signup/plans');
  } catch (err) {
    el.innerHTML = empty(esc(err.message));
    return;
  }
  if (!ctx.alive()) return;

  const type0 = preset === 'food-court' ? 'food_court' : 'restaurant';
  const f = { businessType: type0, planId: DEFAULT_PLAN[type0], name: '', slug: '', location: '', ownerName: '', email: '', password: '' };
  let slugTouched = false, slugStatus = '';

  function draw() {
    const plans = info.plans.filter(p => PLANS_FOR[f.businessType].includes(p.id));
    if (!plans.some(p => p.id === f.planId)) f.planId = DEFAULT_PLAN[f.businessType];
    const isR = f.businessType === 'restaurant';
    el.innerHTML = `
      <section class="hero"><h1>Start your free ${info.trialDays}-day trial</h1>
        <p class="muted">Set up online ordering, kitchen screens and a pickup board in a few minutes. No card needed to start.</p></section>
      <form class="grid" data-f="signup" style="max-width:820px" novalidate>
        <div class="card form"><h3>1. Your business</h3>
          <div class="two">
            ${[['restaurant', '🍔 Fast-food restaurant', 'One brand, your own logo and web address. Kitchen stations like Grill and Drinks.'],
               ['food_court', '🏬 Food court', 'Many stalls, one cart and one payment for customers. Each stall gets its own kitchen screen.']]
              .map(([v, t, d]) => `<label class="choice"><input type="radio" name="businessType" value="${v}" data-a="type" ${f.businessType === v ? 'checked' : ''}>
                <b>${t}</b><div class="small muted">${d}</div></label>`).join('')}
          </div>
          <label>${isR ? 'Restaurant' : 'Food court'} name<input name="name" value="${esc(f.name)}" required maxlength="80" autocomplete="organization"></label>
          <label>Web address<input name="slug" value="${esc(f.slug)}" required maxlength="40" autocomplete="off" pattern="[a-z0-9]+(-[a-z0-9]+)*">
            <span class="small" id="slug-status">${slugStatus}</span></label>
          <label>Location (optional)<input name="location" value="${esc(f.location)}" maxlength="120" placeholder="e.g. MG Road, Bengaluru"></label>
        </div>
        <div class="card form"><h3>2. Choose a plan</h3>
          <div class="grid g-kpi">${plans.map(p => `<label class="choice"><input type="radio" name="planId" value="${p.id}" data-a="plan" ${f.planId === p.id ? 'checked' : ''}>
            <b>${esc(p.name)}</b> · ${money(p.priceCents, p.currency)}/month
            <ul class="small">${p.features.map(x => `<li>${esc(x)}</li>`).join('')}</ul></label>`).join('')}</div>
          <p class="small muted">Free for ${info.trialDays} days. You can change plan any time.</p>
        </div>
        <div class="card form"><h3>3. Your account</h3>
          <label>Your name<input name="ownerName" value="${esc(f.ownerName)}" required maxlength="80" autocomplete="name"></label>
          <label>Email<input name="email" type="email" value="${esc(f.email)}" required autocomplete="email"></label>
          <label>Password (at least 8 characters)<input name="password" type="password" minlength="8" required autocomplete="new-password"></label>
          <div class="sr-trap" aria-hidden="true"><label>Website<input name="website" tabindex="-1" autocomplete="off"></label></div>
          <button class="primary" type="submit">Create my ${isR ? 'restaurant' : 'food court'}</button>
          <p class="small muted">Already have an account? <a href="#/login">Sign in</a></p>
        </div>
      </form>`;
    const pw = el.querySelector('input[name="password"]');
    if (pw) pw.value = f.password;
  }

  const checkSlug = debounce(async () => {
    const s = f.slug;
    if (s.length < 3) { setSlugStatus(''); return; }
    const r = await api(`/signup/check?slug=${encodeURIComponent(s)}`).catch(() => null);
    if (!ctx.alive() || s !== f.slug || !r) return;
    setSlugStatus(r.available
      ? `<span class="pill ok">✓ Available</span> <span class="muted">${esc(location.origin)}/#/c/${esc(s)}</span>`
      : `<span class="pill bad">${esc(r.reason)}</span>`);
  }, 350);
  function setSlugStatus(html) {
    slugStatus = html;
    const s = el.querySelector('#slug-status');
    if (s) s.innerHTML = html;
  }

  draw();
  ctx.on({
    input(t) {
      if (!(t.name in f)) return;
      f[t.name] = t.value;
      if (t.name === 'name' && !slugTouched) {
        f.slug = slugify(t.value);
        el.querySelector('input[name="slug"]').value = f.slug;
        checkSlug();
      }
      if (t.name === 'slug') {
        slugTouched = true;
        f.slug = t.value.toLowerCase();
        checkSlug();
      }
    },
    change(a, t) {
      if (a === 'type') { f.businessType = t.value; draw(); }
      if (a === 'plan') f.planId = t.value;
    },
    async submit(kind, d) {
      if (kind !== 'signup') return;
      const form = el.querySelector('form[data-f="signup"]');
      if (!form.checkValidity()) {
        form.reportValidity();
        return;
      }
      await api('/signup', { method: 'POST', body: { ...d, businessType: f.businessType, planId: f.planId } });
      await ctx.refreshMe();
      toast(`Welcome! Your ${info.trialDays}-day free trial has started.`);
      ctx.go('#/staff/dash');
    },
  });
}
