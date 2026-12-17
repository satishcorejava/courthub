import { api, esc, toast, empty, applyBrand, terms, roleLabel, icon } from './lib.js';
import { customerView, boardView } from './customer.js';
import { kitchenView, adminView, platformView } from './staff.js';
import { signupView } from './signup.js';
import { forgotView, resetView, verifyView, accountView } from './account.js';

const $app = document.getElementById('app');
const $top = document.getElementById('top');
const $modal = document.getElementById('modal');

let me = null;            // { user, tenant, stall } when signed in
let site = { mode: 'platform' }; // or { mode: 'tenant', brand } on a business's own web address
let pageBrand = null;     // brand shown in the header on this page
let handlers = {};        // event handlers of the current view
let cleanups = [];        // things to stop when leaving the view (live connections, timers)
let routeSeq = 0;

/** Passed to every view. `alive()` turns false once the user navigates away. */
function makeCtx(seq) {
  return {
    get me() { return me; },
    get site() { return site; },
    async refreshMe() { me = await api('/auth/me'); },
    /** Re-render the whole current page (e.g. after billing changes, so banners update too). */
    rerender: () => route(),
    alive: () => seq === routeSeq,
    /** Show a business's logo, name and colour on this page. */
    setBrand(brand) {
      if (seq !== routeSeq) return;
      pageBrand = brand;
      applyBrand(brand);
      renderTop();
    },
    on: h => { if (seq === routeSeq) handlers = h; },
    onCleanup: fn => cleanups.push(fn),
    live(url, events) {
      const es = new EventSource(url);
      for (const [name, fn] of Object.entries(events)) es.addEventListener(name, e => fn(JSON.parse(e.data)));
      cleanups.push(() => es.close());
    },
    modal(html) { $modal.innerHTML = html ? `<div class="modal" data-a="close-modal">${html}</div>` : ''; },
    go: hash => { location.hash = hash; },
  };
}

/** Runs a handler and shows errors as a toast; an expired session sends the user to sign in. */
function run(fn) {
  Promise.resolve().then(fn).catch(err => {
    if (err.status === 401 && me) {
      me = null;
      location.hash = '#/login';
    }
    toast(err.message, true);
  });
}

document.addEventListener('click', e => {
  const el = e.target.closest('[data-a]');
  if (!el) return;
  const a = el.dataset.a;
  if (a === 'close-modal') {
    if (e.target === el || el.tagName === 'BUTTON') $modal.innerHTML = '';
    return;
  }
  if (a === 'logout') return run(async () => {
    await api('/auth/logout', { method: 'POST' });
    me = null;
    location.hash = '#/login';
    route();
  });
  if (el.tagName === 'SELECT' || el.type === 'checkbox' || el.tagName === 'INPUT') return;
  if (handlers.click) run(() => handlers.click(a, el, e));
});
document.addEventListener('change', e => {
  const el = e.target;
  if (el.dataset.a && handlers.change) run(() => handlers.change(el.dataset.a, el, e));
});
document.addEventListener('input', e => {
  if (handlers.input) handlers.input(e.target);
});
document.addEventListener('submit', e => {
  e.preventDefault();
  const f = e.target;
  const btn = f.querySelector('button[type="submit"], button:not([type])');
  if (btn) btn.disabled = true;
  const data = Object.fromEntries(new FormData(f));
  if (handlers.submit) {
    Promise.resolve()
      .then(() => handlers.submit(f.dataset.f, data, f))
      .catch(err => toast(err.message, true))
      .finally(() => { if (btn) btn.disabled = false; });
  }
});

function renderTop() {
  const u = me?.user;
  const b = pageBrand;
  const home = site.mode === 'tenant' || !b?.slug ? '#/' : `#/c/${b.slug}`;
  const initials = (u?.name || '?').split(/\s+/).map(w => w[0]).join('').slice(0, 2).toUpperCase();
  $top.innerHTML = `
    ${b ? `<a class="brand" href="${home}">${b.logo ? `<img src="${esc(b.logo)}" alt="">` : `<span class="logo-mark">${esc(b.name[0] || '•')}</span>`}<span style="color:var(--text)">${esc(b.name)}</span></a>`
        : '<a class="brand" href="#/"><span class="logo-mark">🍽️</span><b>Court<span>Hub</span></b></a>'}
    ${u ? `<span class="who" title="${esc(u.email)}"><span class="avatar">${esc(initials)}</span>
             <span class="who-text">${esc(u.name)} · ${roleLabel(u.role, me.tenant?.businessType)}</span></span>
           <a class="btn sm ghost" href="#/staff" title="Dashboard">${icon('dash')}<span class="hide-sm">Dashboard</span></a>
           <a class="btn sm ghost" href="#/account" title="Account">${icon('user')}<span class="hide-sm">Account</span></a>
           <button class="sm ghost" data-a="logout" title="Sign out">${icon('logout')}<span class="hide-sm">Sign out</span></button>`
        : `${site.mode === 'platform' && !b ? '<a class="btn sm primary" href="#/signup">Start free trial</a>' : ''}<a class="btn sm ghost" href="#/login">Sign in</a>`}`;
}

async function route() {
  const seq = ++routeSeq;
  cleanups.forEach(f => f());
  cleanups = [];
  handlers = {};
  $modal.innerHTML = '';
  pageBrand = site.mode === 'tenant' ? site.brand : null;
  applyBrand(pageBrand);
  renderTop();
  const ctx = makeCtx(seq);
  const [page, arg] = location.hash.replace(/^#\/?/, '').split('/');
  try {
    // On a business's own web address, its ordering page is the home page.
    if (!page && site.mode === 'tenant') await customerView($app, ctx, site.brand.slug);
    else if (!page) await landingView($app, ctx);
    else if (page === 'c') await customerView($app, ctx, arg);
    else if (page === 'board') await boardView($app, ctx, arg);
    else if (page === 'login') loginView($app, ctx);
    else if (page === 'signup') await signupView($app, ctx, arg);
    else if (page === 'forgot') forgotView($app, ctx);
    else if (page === 'reset') resetView($app, ctx, arg);
    else if (page === 'verify') await verifyView($app, ctx, arg);
    else if (page === 'account') accountView($app, ctx);
    else if (page === 'staff') await staffView($app, ctx, arg);
    else $app.innerHTML = empty('Page not found. <a href="#/">Go home</a>');
  } catch (err) {
    if (!ctx.alive()) return;
    if (err.status === 401) {
      me = null;
      return ctx.go('#/login');
    }
    $app.innerHTML = empty(esc(err.message));
  }
  window.scrollTo(0, 0);
}

async function landingView(el, ctx) {
  const { courts } = await api('/public/courts');
  if (!ctx.alive()) return;
  const FEATURES = [
    ['phone', 'Order & pay by phone', 'Customers scan a QR code, order from the menu and pay by UPI or card. No app to install.'],
    ['kitchen', 'Live kitchen screens', 'Orders appear instantly with a sound. Each stall or station sees only its own tickets.'],
    ['tv', 'Pickup board', 'A TV shows "preparing" and "ready" numbers, so customers stop crowding the counter.'],
    ['alerts', 'WhatsApp & SMS alerts', 'Customers get a message the moment their food is ready to collect.'],
    ['branding', 'Your own brand', 'Your logo, colours and web address. No CourtHub branding on the Solo plan.'],
    ['chart', 'Sales at a glance', 'Sales by day, by stall and by item, with refunds and cash tracked in one place.'],
  ];
  el.innerHTML = `
    <section class="hero">
      <span class="eyebrow">${icon('zap')} Free for 14 days · No card needed</span>
      <h1>Online ordering for <span class="grad">fast-food restaurants</span> and food courts</h1>
      <p class="lead">Customers order and pay from their phone. Your kitchen gets live order screens, a TV shows pickup
        numbers, and customers get a WhatsApp when their food is ready. All under your own brand.</p>
      <div class="row"><a class="btn primary lg" href="#/signup/restaurant">Start free: restaurant ${icon('arrow')}</a>
        <a class="btn lg" href="#/signup/food-court">Start free: food court</a></div>
    </section>
    <div class="grid features">${FEATURES.map(([ic, t, d]) => `
      <div class="card feature"><div class="ic">${icon(ic)}</div><h3>${t}</h3><p>${d}</p></div>`).join('')}</div>
    <div class="section-title"><h2>Order now</h2><span class="muted small">${courts.length} places on CourtHub</span></div>
    <div class="grid g-items">${courts.map(c => `
      <div class="card biz-card"><div class="row between"><h3 class="court-head">${c.logo ? `<img src="${esc(c.logo)}" alt="">` : ''}${esc(c.name)}</h3>
        <span class="pill">${terms(c.businessType).Place}</span></div><div class="small muted">${esc(c.location || ' ')}</div>
        <div class="row"><a class="btn primary sm" href="#/c/${esc(c.slug)}">${icon('cart')} Order food</a>
        <a class="btn sm ghost" href="#/board/${esc(c.slug)}">${icon('tv')} Pickup board</a></div></div>`).join('') || empty('No businesses yet.')}
    </div>`;
}

function loginView(el, ctx) {
  if (me) return ctx.go('#/staff');
  el.innerHTML = `
    <form class="card form auth" data-f="login">
      <h2>Staff sign in</h2>
      <p class="small muted">${site.mode === 'tenant' ? `For ${esc(site.brand.name)} staff.` : 'For platform admins, business owners and kitchen staff.'} Customers don't need an account.</p>
      <label>Email<input name="email" type="email" autocomplete="username" required></label>
      <label>Password<input name="password" type="password" autocomplete="current-password" required></label>
      <button class="primary" type="submit">Sign in</button>
      <p class="small"><a href="#/forgot">Forgot your password?</a></p>
    </form>`;
  ctx.on({
    async submit(kind, d) {
      await api('/auth/login', { method: 'POST', body: d });
      me = await api('/auth/me');
      ctx.go('#/staff');
    },
  });
}

async function staffView(el, ctx, tab) {
  if (!me) return ctx.go('#/login');
  const role = me.user.role;
  if (role === 'platform_admin') return platformView(el, ctx);
  const t = me.tenant;
  ctx.setBrand({ slug: t.slug, name: t.name, logo: t.logo, color: t.brandColor });
  if (role === 'court_admin') return adminView(el, ctx, tab);
  return kitchenView(el, ctx);
}

window.addEventListener('hashchange', route);
(async () => {
  [site, me] = await Promise.all([api('/site').catch(() => ({ mode: 'platform' })), api('/auth/me').catch(() => null)]);
  route();
})();
