import { verifyBanner } from './account.js';
import { api, esc, money, ago, store, toast, debounce, beep, empty, terms, applyBrand, loadRazorpay, icon, STATUS_PILL, STATUS_LABEL, PAY_LABEL, ROLE_LABEL, roleLabel } from './lib.js';

const NEXT = { new: ['preparing', 'Start preparing'], preparing: ['ready', 'Mark ready 🔔'], ready: ['collected', 'Handed over ✓'] };
const toCents = v => Math.round(parseFloat(v) * 100);

/* ======================= Kitchen display ======================= */
export async function kitchenView(el, ctx, embedded = false) {
  const T = terms(ctx.me.tenant?.businessType);
  const { stalls } = await api('/kitchen/stalls');
  if (!ctx.alive()) return;
  if (!stalls.length) { el.innerHTML = empty(`No ${T.stalls} yet. Add one in the ${T.Stalls} tab.`); return; }
  let sid = store.get('ch.kstall');
  if (!stalls.some(s => s.id === sid)) sid = stalls[0].id;
  let data, lastNew = null;

  async function load() {
    data = await api(`/kitchen/stalls/${sid}/tickets`);
    if (!ctx.alive()) return;
    const n = data.tickets.filter(t => t.status === 'new').length;
    if (lastNew !== null && n > lastNew) { beep(); toast('🔔 New order'); }
    lastNew = n;
    draw();
  }

  function draw() {
    const s = data.stall;
    const col = (status, label) => {
      const list = data.tickets.filter(t => t.status === status);
      return `<div class="col"><h3>${label}<span class="pill ${STATUS_PILL[status]}">${list.length}</span></h3>
        ${list.map(t => `<div class="card ticket s-${status}">
          <div class="row between"><b>#${t.number} · ${esc(t.customerName)}</b><span class="small muted">${ago(t.createdAt)}</span></div>
          <ul>${t.lines.map(l => `<li><b>${l.qty} ×</b> ${esc(l.name)}</li>`).join('')}</ul>
          ${t.paymentStatus === 'pending' ? '<div class="pill warn">Cash — collect payment</div>' : ''}
          <div class="mt"><button class="primary sm" data-a="advance" data-v="${t.id}" data-s="${NEXT[status][0]}">${NEXT[status][1]}</button></div>
        </div>`).join('') || '<div class="muted small">Nothing here</div>'}</div>`;
    };
    el.innerHTML = `<div class="row between" style="margin-bottom:12px">
        <h2>${esc(s.emoji)} ${esc(s.name)} — kitchen</h2>
        <div class="row">
          ${stalls.length > 1 ? `<select data-a="kstall" aria-label="Stall">${stalls.map(x => `<option value="${x.id}" ${x.id === sid ? 'selected' : ''}>${esc(x.emoji)} ${esc(x.name)}</option>`).join('')}</select>` : ''}
          <button class="sm" data-a="toggle-open">${s.isOpen ? `🟢 Open — close ${T.stall}` : `🔴 Closed — open ${T.stall}`}</button>
        </div></div>
      <div class="cols3">${col('new', 'New')}${col('preparing', 'Preparing')}${col('ready', 'Ready for pickup')}</div>
      ${embedded ? '' : '<p class="small muted mt">New orders appear automatically with a sound. Keep this screen open in the kitchen.</p>'}`;
  }

  await load();
  ctx.live('/api/kitchen/events', { order: debounce(load, 200) });
  const timer = setInterval(() => ctx.alive() && data && draw(), 30000);
  ctx.onCleanup(() => clearInterval(timer));

  ctx.on({
    async click(a, b) {
      if (a === 'advance') {
        const r = await api(`/kitchen/tickets/${b.dataset.v}`, { method: 'PATCH', body: { status: b.dataset.s } });
        if (r.ticket.status === 'ready') toast(`Order #${r.number} marked ready`);
        await load();
      }
      if (a === 'toggle-open') {
        await api(`/kitchen/stalls/${sid}`, { method: 'PATCH', body: { isOpen: !data.stall.isOpen } });
        await load();
      }
    },
    async change(a, t) {
      if (a === 'kstall') { sid = t.value; store.set('ch.kstall', sid); lastNew = null; await load(); }
    },
  });
}

/* ======================= Food court admin ======================= */
const TABS = [['dash', 'Dashboard'], ['kitchen', 'Kitchen'], ['stalls', 'Stalls'], ['menu', 'Menu'], ['orders', 'Orders'], ['payments', 'Payments'], ['alerts', 'SMS & WhatsApp'], ['staff', 'Staff'], ['branding', 'Branding'], ['billing', 'Billing'], ['settings', 'Settings']];
const BANNER = { info: 'info', warn: 'warn', locked: 'bad' };

export async function adminView(el, ctx, tab = 'dash') {
  if (!TABS.some(([k]) => k === tab)) tab = 'dash';
  const T = terms(ctx.me.tenant.businessType);
  // Trial / payment status shown on every admin screen when there is something to say.
  const b = await api('/billing').catch(() => null);
  if (!ctx.alive()) return;
  const s = b?.state;
  const t = ctx.me.tenant;
  el.innerHTML = `<div class="admin">
    <nav class="sidenav" aria-label="Admin sections">
      <div class="biz">${t.logo ? `<img src="${esc(t.logo)}" alt="">` : `<span class="logo-mark">${esc(t.name[0])}</span>`}<span>${esc(t.name)}</span></div>
      ${TABS.map(([k, l]) => `<a href="#/staff/${k}" class="${tab === k ? 'on' : ''}" ${tab === k ? 'aria-current="page"' : ''}>${icon(k)}${k === 'stalls' ? T.Stalls : l}</a>`).join('')}
    </nav>
    <div>
      ${verifyBanner(ctx.me)}
      ${s?.message && s.level !== 'ok' ? `<div class="banner ${BANNER[s.level]}">
        <span><span class="pill ${BANNER[s.level]}">${s.level === 'locked' ? 'Ordering paused' : s.status === 'trialing' ? 'Free trial' : 'Billing'}</span> ${esc(s.message)}</span>
        ${tab === 'billing' ? '' : `<a class="btn sm primary" href="#/staff/billing">${icon('billing')} Billing</a>`}</div>` : ''}
      <div id="tab"></div>
    </div></div>`;
  const body = el.querySelector('#tab');
  const views = { dash: dashTab, kitchen: (e, c) => kitchenView(e, c, true), stalls: stallsTab, menu: menuTab, orders: ordersTab, payments: paymentsTab, alerts: alertsTab, staff: staffTab, branding: brandingTab, billing: billingTab, settings: settingsTab };
  await views[tab](body, ctx);
}

async function dashTab(el, ctx) {
  const T = terms(ctx.me.tenant.businessType);
  let days = store.get('ch.days', 30);
  const cur = ctx.me.tenant.currency;
  const dismissKey = `ch.setup-dismissed.${ctx.me.tenant.id}`;
  const SETUP_LABELS = {
    stalls: T.place === 'restaurant' ? 'Set up your kitchen stations (e.g. Grill, Drinks)' : 'Add your stalls',
    menu: 'Add your menu items and prices',
    branding: 'Add your logo and brand colour',
    payments: 'Connect Razorpay for UPI and card payments (optional: cash works without it)',
    staff: `Create ${T.StallStaff.toLowerCase()} accounts for the kitchen screens (optional)`,
    first_order: 'Place a test order from your ordering page',
  };
  const checklist = s => {
    if (s.complete && store.get(dismissKey, false)) return '';
    if (store.get(dismissKey, false)) return '';
    const done = s.steps.filter(x => x.done).length;
    return `<div class="card" style="margin-bottom:12px">
      <div class="row between"><h3 style="margin:0">${s.complete ? '🎉 You are ready to take orders' : 'Get your business ready'}</h3>
        <button class="sm" data-a="dismiss-setup">${s.complete ? 'Close' : 'Hide'}</button></div>
      <div class="row small muted mt"><span>${done} of ${s.steps.length} done</span></div>
      <div class="progress"><div style="width:${(done / s.steps.length) * 100}%"></div></div>
      <ul class="checklist">${s.steps.map(x => `<li class="${x.done ? 'done' : ''}"><span class="tick">${x.done ? '✓' : ''}</span>
        <span class="label">${SETUP_LABELS[x.key]}</span>
        ${x.done ? '' : x.tab ? `<a class="btn sm" href="#/staff/${x.tab}">Open</a>`
          : `<a class="btn sm" href="#/c/${esc(ctx.me.tenant.slug)}" target="_blank" rel="noopener">Open ordering page</a>`}</li>`).join('')}</ul>
    </div>`;
  };
  async function load() {
    const [d, setup] = await Promise.all([api(`/admin/dashboard?days=${days}`), api('/admin/setup')]);
    if (!ctx.alive()) return;
    const m = c => money(c, cur);
    const maxStall = Math.max(1, ...d.byStall.map(s => s.sales));
    const maxDay = Math.max(1, ...d.byDay.map(x => x.sales));
    el.innerHTML = `${checklist(setup)}<div class="page-head"><div><h2>Overview</h2><p class="muted small" style="margin:0">How ${esc(ctx.me.tenant.name)} is doing</p></div>
      <select data-a="days" aria-label="Period">${[1, 7, 30, 90].map(n => `<option value="${n}" ${n === days ? 'selected' : ''}>${n === 1 ? 'Last 24 hours' : `Last ${n} days`}</option>`).join('')}</select></div>
      <div class="grid g-kpi">${[['Sales', m(d.salesCents)], ['Orders', d.ordersCount], ['Average order', m(d.avgOrderCents)], ['Orders in progress', d.activeOrders]]
        .map(([l, v]) => `<div class="card kpi"><div class="l">${l}</div><div class="v">${v}</div></div>`).join('')}</div>
      <div class="two mt">
        <div class="card"><h3>Sales by ${T.stall}</h3>
          ${d.byStall.map(s => `<div class="barrow"><span class="small">${esc(s.emoji)} ${esc(s.name)}</span><div class="barbg"><div class="barfill" style="width:${(s.sales / maxStall) * 100}%"></div></div><span class="small" style="text-align:right">${m(s.sales)}</span></div>`).join('') || `<span class="muted">No ${T.stalls}</span>`}
          ${T.place === 'food court' ? '<p class="small muted">Use this to settle each stall\'s share (before tax).</p>' : ''}</div>
        <div class="card"><h3>Top items</h3>
          <table>${d.topItems.map((i, n) => `<tr><td>${n + 1}. ${esc(i.name)}</td><td class="num">${i.qty} sold</td><td class="num">${m(i.sales)}</td></tr>`).join('') || '<tr><td class="muted">No sales yet</td></tr>'}</table></div>
      </div>
      <div class="card mt"><h3>Sales by day</h3>
        ${d.byDay.slice(-14).map(x => `<div class="barrow"><span class="small">${new Date(x.day + 'T00:00:00Z').toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })}</span><div class="barbg"><div class="barfill" style="width:${(x.sales / maxDay) * 100}%"></div></div><span class="small" style="text-align:right">${m(x.sales)}</span></div>`).join('') || '<span class="muted">No sales in this period</span>'}
      </div>`;
  }
  await load();
  ctx.live('/api/kitchen/events', { order: debounce(load, 1000) });
  ctx.on({
    async change(a, t) { if (a === 'days') { days = +t.value; store.set('ch.days', days); await load(); } },
    async click(a) { if (a === 'dismiss-setup') { store.set(dismissKey, true); await load(); } },
  });
}

async function stallsTab(el, ctx) {
  const T = terms(ctx.me.tenant.businessType);
  async function load() {
    const d = await api('/admin/stalls');
    if (!ctx.alive()) return;
    const full = d.stalls.length >= d.maxStalls;
    el.innerHTML = `<div class="card"><div class="row between"><h3>${T.Stalls}</h3><span class="pill info">${d.stalls.length} of ${d.maxStalls >= 999 ? 'unlimited' : d.maxStalls} on ${esc(d.planName)} plan</span></div>
      <div class="tablewrap"><table><tr><th>${T.Stall}</th><th>${T.place === 'food court' ? 'Cuisine' : 'Section'}</th><th class="num">Items</th><th>Status</th><th></th></tr>
      ${d.stalls.map(s => `<tr><td>${esc(s.emoji)} ${esc(s.name)}</td><td>${esc(s.cuisine)}</td><td class="num">${s.itemCount}</td>
        <td><span class="pill ${s.isOpen ? 'ok' : ''}">${s.isOpen ? 'Open' : 'Closed'}</span></td>
        <td class="row"><button class="sm" data-a="toggle" data-v="${s.id}" data-open="${s.isOpen}">${s.isOpen ? 'Close' : 'Open'}</button>
        <button class="sm danger" data-a="remove" data-v="${s.id}" data-name="${esc(s.name)}">Remove</button></td></tr>`).join('')}</table></div>
      <h3 class="mt">Add a ${T.stall}</h3>
      ${full ? `<div class="pill warn">${T.Stall} limit reached. Ask the platform admin to upgrade your plan.</div>`
        : `<form class="inline-form" data-f="add"><input name="emoji" value="🌮" style="flex:0 0 64px" aria-label="Icon"><input name="name" placeholder="${T.Stall} name" required maxlength="60"><input name="cuisine" placeholder="${T.place === 'food court' ? 'Cuisine' : 'e.g. Burgers'}" maxlength="60"><button class="primary">Add ${T.stall}</button></form>`}</div>`;
  }
  await load();
  ctx.on({
    async click(a, b) {
      if (a === 'toggle') await api(`/admin/stalls/${b.dataset.v}`, { method: 'PATCH', body: { isOpen: b.dataset.open !== 'true' } });
      if (a === 'remove') {
        if (!confirm(`Remove ${b.dataset.name}? Its menu is hidden and its staff accounts are deactivated. Past orders stay in reports.`)) return;
        await api(`/admin/stalls/${b.dataset.v}`, { method: 'DELETE' });
        toast(`${T.Stall} removed`);
      }
      await load();
    },
    async submit(kind, d) {
      await api('/admin/stalls', { method: 'POST', body: d });
      toast(`${T.Stall} added`);
      await load();
    },
  });
}

async function menuTab(el, ctx) {
  const T = terms(ctx.me.tenant.businessType);
  const { stalls } = await api('/admin/stalls');
  if (!ctx.alive()) return;
  if (!stalls.length) { el.innerHTML = empty(`Add a ${T.stall} first.`); return; }
  const cur = ctx.me.tenant.currency;
  let sid = store.get('ch.mstall');
  if (!stalls.some(s => s.id === sid)) sid = stalls[0].id;
  async function load() {
    const { items } = await api(`/admin/items?stallId=${sid}`);
    if (!ctx.alive()) return;
    el.innerHTML = `<div class="card">
      <div class="row between"><h3>Menu</h3><select data-a="stall" aria-label="Stall">${stalls.map(s => `<option value="${s.id}" ${s.id === sid ? 'selected' : ''}>${esc(s.emoji)} ${esc(s.name)}</option>`).join('')}</select></div>
      <div class="tablewrap"><table><tr><th>Item</th><th>Type</th><th>Price (${cur})</th><th>Available</th><th></th></tr>
      ${items.map(i => `<tr><td>${esc(i.name)}<div class="small muted">${esc(i.description)}</div></td>
        <td><button class="sm" data-a="veg" data-v="${i.id}" data-veg="${i.isVeg}"><span class="pill ${i.isVeg ? 'ok' : 'bad'}">${i.isVeg ? 'Veg' : 'Non-veg'}</span></button></td>
        <td><input type="number" min="0" step="0.01" value="${i.priceCents / 100}" style="width:100px" data-a="price" data-v="${i.id}" aria-label="Price of ${esc(i.name)}"></td>
        <td><input type="checkbox" ${i.isAvailable ? 'checked' : ''} data-a="avail" data-v="${i.id}" aria-label="${esc(i.name)} available"></td>
        <td><button class="sm danger" data-a="delete" data-v="${i.id}" data-name="${esc(i.name)}">Delete</button></td></tr>`).join('') || '<tr><td colspan="5" class="muted">No items yet</td></tr>'}
      </table></div>
      <h3 class="mt">Add an item</h3>
      <form class="inline-form" data-f="add"><input name="name" placeholder="Item name" required maxlength="80"><input name="description" placeholder="Description" maxlength="200">
        <input name="price" type="number" min="0" step="0.01" placeholder="Price" required style="flex:0 0 110px">
        <label class="row small"><input type="checkbox" name="isVeg" checked> Veg</label><button class="primary">Add item</button></form></div>`;
  }
  await load();
  ctx.on({
    async click(a, b) {
      if (a === 'veg') await api(`/admin/items/${b.dataset.v}`, { method: 'PATCH', body: { isVeg: b.dataset.veg !== 'true' } });
      if (a === 'delete') {
        if (!confirm(`Delete ${b.dataset.name} from the menu?`)) return;
        await api(`/admin/items/${b.dataset.v}`, { method: 'DELETE' });
      }
      await load();
    },
    async change(a, t) {
      if (a === 'stall') { sid = t.value; store.set('ch.mstall', sid); return load(); }
      if (a === 'price') {
        const c = toCents(t.value);
        if (!Number.isFinite(c) || c < 0) throw new Error('Enter a valid price');
        await api(`/admin/items/${t.dataset.v}`, { method: 'PATCH', body: { priceCents: c } });
        toast('Price updated');
      }
      if (a === 'avail') {
        await api(`/admin/items/${t.dataset.v}`, { method: 'PATCH', body: { isAvailable: t.checked } });
        toast(t.checked ? 'Back on the menu' : 'Marked sold out');
      }
    },
    async submit(kind, d) {
      await api('/admin/items', { method: 'POST', body: { stallId: sid, name: d.name, description: d.description, priceCents: toCents(d.price), isVeg: !!d.isVeg } });
      toast('Item added');
      await load();
    },
  });
}

async function ordersTab(el, ctx) {
  const cur = ctx.me.tenant.currency;
  async function load() {
    const { orders } = await api('/admin/orders?limit=100');
    if (!ctx.alive()) return;
    el.innerHTML = `<div class="card"><h3>Recent orders</h3><div class="tablewrap"><table>
      <tr><th>#</th><th>Customer</th><th>Stalls</th><th>Payment</th><th class="num">Total</th><th>Status</th><th>Placed</th><th></th></tr>
      ${orders.map(o => `<tr><td><b>${o.number}</b></td><td>${esc(o.customerName)}${o.customerPhone ? `<div class="small muted">${esc(o.customerPhone)}</div>` : ''}</td>
        <td>${o.tickets.map(t => `<span title="${esc(t.stallName)}: ${t.status}">${esc(t.stallEmoji)}</span>`).join(' ')}</td>
        <td>${o.paymentMethod.toUpperCase()} <span class="pill ${PAY_LABEL[o.paymentStatus][1]}">${PAY_LABEL[o.paymentStatus][0]}</span>
          ${o.paymentProvider === 'razorpay' && o.paymentRef ? `<div class="small muted">${esc(o.paymentRef)}</div>` : ''}</td>
        <td class="num">${money(o.totalCents, cur)}</td><td><span class="pill ${STATUS_PILL[o.status]}">${STATUS_LABEL[o.status] || o.status}</span></td>
        <td class="small muted">${ago(o.createdAt)}</td>
        <td>${o.paymentStatus === 'pending' ? `<button class="sm" data-a="pay" data-v="${o.id}" data-s="paid">Cash received</button>`
          : o.paymentStatus === 'paid' ? `<button class="sm danger" data-a="pay" data-v="${o.id}" data-s="refunded" data-n="${o.number}"
              data-msg="${esc(`Refund ${money(o.totalCents, cur)} for order #${o.number}?${o.paymentProvider === 'razorpay' ? ' The money goes back to the customer through Razorpay.' : o.paymentProvider === 'mock' ? ' (Simulated payment: no real money moves.)' : ' Give the cash back at the counter.'}`)}">Refund</button>` : ''}</td></tr>`).join('') || '<tr><td colspan="8" class="muted">No orders yet</td></tr>'}
      </table></div></div>`;
  }
  await load();
  ctx.live('/api/kitchen/events', { order: debounce(load, 500) });
  ctx.on({
    async click(a, b) {
      if (a !== 'pay') return;
      if (b.dataset.s === 'refunded' && !confirm(b.dataset.msg)) return;
      await api(`/admin/orders/${b.dataset.v}/payment`, { method: 'PATCH', body: { status: b.dataset.s } });
      toast(b.dataset.s === 'refunded' ? 'Refunded' : 'Marked as paid');
      await load();
    },
  });
}

async function paymentsTab(el, ctx) {
  async function load(p) {
    p ||= await api('/admin/payments');
    if (!ctx.alive()) return;
    const webhookUrl = `${location.origin}${p.webhookPath}`;
    el.innerHTML = `<div class="two">
      <div class="card"><h3>Online payments (UPI &amp; cards)</h3>
        ${p.connected ? `<p><span class="pill ok">Connected</span> <span class="pill ${p.mode === 'live' ? 'ok' : 'warn'}">${p.mode === 'live' ? 'Live mode' : 'Test mode'}</span></p>
          <p class="small">Razorpay key <code class="link">${esc(p.keyId)}</code>, connected ${ago(p.connectedAt)}.</p>
          ${p.mode === 'test' ? '<p class="small muted">Test mode: customers can use Razorpay test cards and UPI; no real money moves. Switch to your live keys when you are ready.</p>' : ''}
          ${p.webhookConfigured ? '' : '<p class="pill warn">Add a webhook secret so payments are confirmed even if a customer closes the page.</p>'}
          <button class="sm danger" data-a="disconnect">Disconnect</button>`
        : `<p><span class="pill">Not connected</span></p>
          <p class="small">${p.simulated
            ? 'Development mode: card and UPI use a <b>simulated</b> payment until you connect Razorpay.'
            : 'Customers can only pay <b>cash at the counter</b> until you connect Razorpay.'}</p>`}
        <p class="small muted">Payments go straight into <b>your</b> Razorpay account and settle to your bank. CourtHub never holds your money.</p>
      </div>
      <form class="card form" data-f="connect"><h3>${p.connected ? 'Update keys' : 'Connect Razorpay'}</h3>
        <p class="small muted">In the Razorpay Dashboard: <b>Settings → API Keys</b> to generate keys, and turn on automatic payment capture.</p>
        <label>Key ID<input name="keyId" placeholder="rzp_test_… or rzp_live_…" required autocomplete="off" value="${esc(p.keyId || '')}"></label>
        <label>Key secret<input name="keySecret" type="password" required autocomplete="off"></label>
        <label>Webhook secret (recommended)<input name="webhookSecret" type="password" autocomplete="off"></label>
        <div class="small muted">Webhook: in <b>Settings → Webhooks</b>, add this URL with the events <b>payment.captured</b> and <b>order.paid</b>, and the same secret as above:</div>
        <code class="link">${esc(webhookUrl)}</code>
        <button class="primary">Check keys &amp; save</button></form>
    </div>`;
  }
  await load();
  ctx.on({
    async submit(kind, d) {
      const p = await api('/admin/payments', { method: 'PUT', body: d });
      toast('Razorpay connected');
      await load(p);
    },
    async click(a) {
      if (a !== 'disconnect') return;
      if (!confirm('Disconnect Razorpay? Customers will not be able to pay online until you connect again.')) return;
      await load(await api('/admin/payments', { method: 'DELETE' }));
      toast('Disconnected');
    },
  });
}

const MSG_PILL = { sent: 'ok', queued: 'warn', failed: 'bad' };

async function alertsTab(el, ctx) {
  async function load() {
    const d = await api('/admin/notifications');
    if (!ctx.alive()) return;
    if (!d.planIncludes) {
      el.innerHTML = empty(`<h2>📱 SMS &amp; WhatsApp alerts</h2>
        <p>Text customers automatically when their order is ready, so they don't crowd the counter.</p>
        <p>Included in the <b>Pro</b> and <b>Enterprise</b> plans. Ask the platform admin to upgrade.</p>`);
      return;
    }
    const s = d.settings, k = d.last30Days;
    const pct = k.orders ? Math.round((k.optedIn / k.orders) * 100) : 0;
    el.innerHTML = `
      <div class="grid g-kpi">${[['Messages sent (30 days)', k.sent], ['Failed', k.failed], ['Waiting to send', k.queued], ['Customers who opted in', `${pct}%`]]
        .map(([l, v]) => `<div class="card kpi"><div class="l">${l}</div><div class="v">${v}</div></div>`).join('')}</div>
      <div class="two mt">
        <form class="card form" data-f="alerts"><h3>Alert settings</h3>
          <label class="row"><input type="checkbox" name="whatsappEnabled" ${s.whatsappEnabled ? 'checked' : ''}> <span>Offer WhatsApp alerts</span></label>
          <label class="row"><input type="checkbox" name="smsEnabled" ${s.smsEnabled ? 'checked' : ''}> <span>Offer SMS alerts</span></label>
          <label class="row"><input type="checkbox" name="notifyOnPlaced" ${s.notifyOnPlaced ? 'checked' : ''}> <span>Also send a confirmation when the order is placed (doubles message volume)</span></label>
          <label>Country code for local numbers<input name="phoneCountryCode" value="${esc(s.phoneCountryCode)}" maxlength="5" pattern="\\+[1-9][0-9]{0,3}" style="max-width:100px"></label>
          <button class="primary">Save</button></form>
        <div class="card"><h3>How it works</h3><ul class="small">
          <li>At checkout, customers choose WhatsApp, SMS or no alert and enter their number.</li>
          <li>When the <b>last</b> stall marks its part ready, the customer gets one message with the order number and the stalls to collect from.</li>
          <li>Failed messages are retried 3 times automatically; you can retry again below.</li>
          <li>Numbers are only used for this order's alerts.</li></ul></div>
      </div>
      <div class="card mt"><h3>Message log</h3><div class="tablewrap"><table>
        <tr><th>When</th><th>Order</th><th>Type</th><th>To</th><th>Message</th><th>Status</th><th></th></tr>
        ${d.messages.map(m => `<tr><td class="small muted">${ago(m.createdAt)}</td><td><b>#${m.orderNumber}</b></td>
          <td>${m.channel === 'whatsapp' ? 'WhatsApp' : 'SMS'} · ${m.event === 'ready' ? 'Ready' : 'Placed'}</td>
          <td class="small">${esc(m.to)}</td><td class="small" style="max-width:340px">${esc(m.body)}${m.error ? `<div class="pill bad" title="${esc(m.error)}">${esc(m.error.slice(0, 60))}</div>` : ''}</td>
          <td><span class="pill ${MSG_PILL[m.status]}">${m.status}</span></td>
          <td>${m.status === 'failed' ? `<button class="sm" data-a="retry" data-v="${m.id}">Retry</button>` : ''}</td></tr>`).join('')
          || '<tr><td colspan="7" class="muted">No messages yet. They appear here when customers who opted in get their order ready.</td></tr>'}
      </table></div></div>`;
  }
  await load();
  ctx.live('/api/kitchen/events', { order: debounce(load, 1500) });
  ctx.on({
    async click(a, b) {
      if (a !== 'retry') return;
      const r = await api(`/admin/notifications/${b.dataset.v}/retry`, { method: 'POST' });
      toast(r.status === 'sent' ? 'Message sent' : `Still failing: ${r.error}`, r.status !== 'sent');
      await load();
    },
    async submit(kind, d) {
      const { tenant } = await api('/admin/settings', { method: 'PATCH', body: {
        whatsappEnabled: !!d.whatsappEnabled, smsEnabled: !!d.smsEnabled, notifyOnPlaced: !!d.notifyOnPlaced, phoneCountryCode: d.phoneCountryCode,
      } });
      Object.assign(ctx.me.tenant, tenant);
      toast('Alert settings saved');
      await load();
    },
  });
}

async function brandingTab(el, ctx) {
  const { tenant, plan } = await api('/admin/settings');
  if (!ctx.alive()) return;
  const T = terms(tenant.businessType);
  const st = { color: tenant.brandColor || '#d9480f', logo: tenant.logo, tagline: tenant.tagline, domain: tenant.customDomain };

  const preview = () => `
    <div class="card" style="--accent:${esc(st.color)}">
      <div class="row between"><div class="court-head"><h3 class="court-head" style="margin:0">${st.logo ? `<img src="${esc(st.logo)}" alt="">` : ''}${esc(tenant.name)}</h3></div>
        <span class="small muted">${esc(st.tagline)}</span></div>
      <div class="card item mt"><h3>Sample item</h3><div class="row between mt"><span class="price">₹199</span>
        <button type="button" class="primary sm" style="background:${esc(st.color)};border-color:${esc(st.color)}">Add +</button></div></div>
      ${plan.whiteLabel ? '<p class="small muted mt">No CourtHub branding is shown to your customers.</p>' : '<p class="small muted mt" style="text-align:center">Powered by CourtHub</p>'}
    </div>`;

  el.innerHTML = `<div class="two">
    <form class="card form" data-f="brand"><h3>Your brand</h3>
      <p class="small muted">Shown on your ordering page, pickup board, kitchen screens and admin.</p>
      <div class="row"><img class="logo-preview" id="logo-img" alt="Logo preview" ${st.logo ? `src="${esc(st.logo)}"` : 'hidden'}>
        <div class="grid" style="gap:6px"><label class="btn sm" style="display:inline-block">Upload logo
          <input type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml" data-a="logo-file" hidden></label>
          <button type="button" class="sm" data-a="logo-clear">Remove logo</button>
          <span class="small muted">PNG, JPG, WebP or SVG, up to 150 KB. Square works best.</span></div></div>
      <label>Brand colour<div class="row"><input type="color" name="brandColor" value="${esc(st.color)}" style="width:56px;height:36px;padding:2px">
        <code class="link" id="color-hex">${esc(st.color)}</code></div></label>
      <label>Tagline<input name="tagline" value="${esc(st.tagline)}" maxlength="100" placeholder="e.g. Smash burgers, made fresh"></label>
      <label>Your own web address
        ${plan.whiteLabel
          ? `<input name="customDomain" value="${esc(st.domain)}" placeholder="order.yourbrand.com" autocomplete="off">`
          : `<span class="pill warn">Included in the Solo Restaurant and Enterprise plans</span>`}</label>
      ${plan.whiteLabel ? `<div class="small muted">At your domain provider, add a <b>CNAME</b> record for this address pointing to
        <code class="link">${esc(location.host)}</code>. Once it resolves, customers can order at that address with only your brand on it.</div>` : ''}
      <button class="primary">Save branding</button></form>
    <div><h3>Preview</h3><div id="brand-preview">${preview()}</div></div></div>`;

  const refresh = () => {
    el.querySelector('#brand-preview').innerHTML = preview();
    const img = el.querySelector('#logo-img');
    img.hidden = !st.logo;
    if (st.logo) img.src = st.logo;
    el.querySelector('#color-hex').textContent = st.color;
  };

  ctx.on({
    input(t) {
      if (t.name === 'brandColor') st.color = t.value;
      if (t.name === 'tagline') st.tagline = t.value;
      if (t.name === 'brandColor' || t.name === 'tagline') refresh();
    },
    async change(a, t) {
      if (a !== 'logo-file' || !t.files[0]) return;
      const f = t.files[0];
      if (!['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml'].includes(f.type)) throw new Error('Choose a PNG, JPG, WebP or SVG image');
      if (f.size > 150 * 1024) throw new Error('That image is over 150 KB. Try a smaller one.');
      st.logo = await new Promise((resolve, reject) => {
        const r = new FileReader();
        r.onload = () => resolve(r.result);
        r.onerror = () => reject(new Error('Could not read that file'));
        r.readAsDataURL(f);
      });
      refresh();
    },
    click(a) {
      if (a === 'logo-clear') { st.logo = ''; refresh(); }
    },
    async submit(kind, d) {
      const body = { brandColor: st.color, logo: st.logo, tagline: d.tagline };
      if (plan.whiteLabel) body.customDomain = d.customDomain;
      const r = await api('/admin/branding', { method: 'PATCH', body });
      Object.assign(ctx.me.tenant, r.tenant);
      ctx.setBrand({ slug: r.tenant.slug, name: r.tenant.name, logo: r.tenant.logo, color: r.tenant.brandColor });
      toast('Branding saved');
    },
  });
}

const BILLING_LABEL = {
  manual: ['Billed directly by CourtHub', 'ok'], trialing: ['Free trial', 'info'], authenticated: ['Subscribed (starts after trial)', 'ok'],
  active: ['Active', 'ok'], past_due: ['Payment failed, retrying', 'warn'], halted: ['Payments stopped', 'bad'], cancelled: ['Cancelled', 'warn'],
};

async function billingTab(el, ctx) {
  const date = iso => (iso ? new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '—');
  let d;
  async function load(data) {
    d = data || await api('/billing');
    if (!ctx.alive()) return;
    const s = d.state, cur = d.plans.find(p => p.id === d.planId);
    const subscribed = ['authenticated', 'active', 'past_due'].includes(s.status);
    const [label, tone] = BILLING_LABEL[s.status] || [s.status, ''];
    el.innerHTML = `<div class="two">
      <div class="card"><h3>Your subscription</h3>
        <p><span class="pill ${tone}">${label}</span></p>
        <p><b>${esc(cur?.name || d.planId)}</b>${cur ? ` · ${money(cur.priceCents, cur.currency)}/month` : ''}</p>
        ${s.status === 'trialing' && s.trialEndsAt ? `<p class="small">Free trial ends <b>${date(s.trialEndsAt)}</b>. Subscribe now and you are only charged from that date.</p>` : ''}
        ${s.status === 'authenticated' ? `<p class="small">Your UPI AutoPay / card is set up. First payment on <b>${date(s.currentPeriodEnd || s.trialEndsAt)}</b>.</p>` : ''}
        ${['active', 'past_due'].includes(s.status) ? `<p class="small">Next payment around <b>${date(s.currentPeriodEnd)}</b>.</p>` : ''}
        ${s.status === 'cancelled' ? `<p class="small">No more charges. Online ordering stays on until <b>${date(s.currentPeriodEnd || s.trialEndsAt)}</b>.</p>` : ''}
        ${s.status === 'manual' ? '<p class="small muted">CourtHub invoices you directly. Nothing to do here.</p>' : ''}
        ${subscribed ? '<button class="sm danger" data-a="cancel">Cancel subscription</button>' : ''}
        ${d.provider === 'mock' ? '<p class="small muted mt">Development mode: subscriptions are simulated and nothing is charged.</p>' : ''}
        ${d.provider === 'none' ? '<p class="small muted mt">Billing is switched off on this platform.</p>' : ''}
      </div>
      <div class="card"><h3>${subscribed ? 'Change plan' : 'Choose a plan'}</h3>
        <div class="grid">${d.plans.map(p => `<div class="choice" style="cursor:default">
          <div class="row between"><b>${esc(p.name)}</b><b>${money(p.priceCents, p.currency)}/month</b></div>
          <ul class="small">${p.features.map(f => `<li>${esc(f)}</li>`).join('')}</ul>
          ${p.id === d.planId && (subscribed || s.status === 'manual') ? '<span class="pill ok">Current plan</span>'
            : s.status === 'manual' ? ''
            : subscribed ? `<button class="sm" data-a="change" data-v="${p.id}" data-name="${esc(p.name)}">Switch to ${esc(p.name)}</button>`
            : d.provider === 'none' ? '' : `<button class="primary sm" data-a="subscribe" data-v="${p.id}">Subscribe to ${esc(p.name)}</button>`}
        </div>`).join('')}</div>
        <p class="small muted">Pay monthly by UPI AutoPay or card through Razorpay. Cancel any time.</p>
      </div></div>
      <div class="card mt"><h3>Payment history</h3><div class="tablewrap"><table>
        <tr><th>Date</th><th>Plan</th><th class="num">Amount</th><th>Payment ID</th></tr>
        ${d.invoices.map(i => `<tr><td>${date(i.paidAt)}</td><td>${esc(d.plans.find(p => p.id === i.planId)?.name || i.planId)}</td>
          <td class="num">${money(i.amountCents, i.currency)}</td><td class="small muted">${esc(i.id)}</td></tr>`).join('')
          || '<tr><td colspan="4" class="muted">No payments yet.</td></tr>'}
      </table></div></div>`;
  }

  async function checkout(c) {
    if (c.provider === 'mock') {
      ctx.modal(`<div class="card"><h2>Test subscription</h2>
        <p><b>${esc(c.planName)}</b> · ${money(c.amountCents, c.currency)}/month</p>
        <p class="small muted">Simulated for development: no real money moves. With Razorpay switched on, this is where
        the owner sets up UPI AutoPay or a card mandate.</p>
        <div class="row"><button class="primary" data-a="mock-ok">Authorise (test)</button><button data-a="mock-fail">Simulate failure</button>
        <button data-a="close-modal">Cancel</button></div></div>`);
      return;
    }
    await loadRazorpay();
    new window.Razorpay({
      key: c.keyId, subscription_id: c.subscriptionId, name: 'CourtHub', description: `${c.planName} plan`,
      prefill: { name: ctx.me.user.name, email: ctx.me.user.email },
      theme: { color: getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#d9480f' },
      handler: resp => confirm(resp).catch(err => toast(err.message, true)),
      modal: { ondismiss: () => toast('Subscription not completed. You can try again any time.') },
    }).open();
  }
  async function confirm(payload) {
    await api('/billing/confirm', { method: 'POST', body: payload });
    ctx.modal('');
    toast('Subscription set up. Thank you!');
    await ctx.refreshMe();
    ctx.rerender();
  }

  await load();
  ctx.on({
    async click(a, b) {
      if (a === 'subscribe') return checkout((await api('/billing/subscribe', { method: 'POST', body: { planId: b.dataset.v } })).checkout);
      if (a === 'mock-ok') return confirm({ mockResult: 'success' });
      if (a === 'mock-fail') return confirm({ mockResult: 'failed' });
      if (a === 'change') {
        if (!confirm_(`Switch to the ${b.dataset.name} plan? The new price applies from now.`)) return;
        await api('/billing/change-plan', { method: 'POST', body: { planId: b.dataset.v } });
        await ctx.refreshMe();
        toast('Plan changed');
        ctx.rerender();
      }
      if (a === 'cancel') {
        if (!confirm_('Cancel your subscription? You will not be charged again. Online ordering stays on until the end of the period you have paid for.')) return;
        await api('/billing/cancel', { method: 'POST' });
        await ctx.refreshMe();
        toast('Subscription cancelled');
        ctx.rerender();
      }
    },
  });
}
const confirm_ = msg => window.confirm(msg);

async function staffTab(el, ctx) {
  const T = terms(ctx.me.tenant.businessType);
  const [{ users }, { stalls }] = await Promise.all([api('/admin/users'), api('/admin/stalls')]);
  if (!ctx.alive()) return;
  const stallName = id => stalls.find(s => s.id === id)?.name || '—';
  el.innerHTML = `<div class="card"><h3>Staff accounts</h3><div class="tablewrap"><table>
    <tr><th>Name</th><th>Email</th><th>Role</th><th>${T.Stall}</th><th>Status</th><th></th></tr>
    ${users.map(u => `<tr><td>${esc(u.name)}</td><td>${esc(u.email)}</td><td>${roleLabel(u.role, ctx.me.tenant.businessType)}</td><td>${u.stallId ? esc(stallName(u.stallId)) : '—'}</td>
      <td><span class="pill ${u.isActive ? 'ok' : ''}">${u.isActive ? 'Active' : 'Deactivated'}</span></td>
      <td>${u.id === ctx.me.user.id ? '<span class="small muted">You</span>' : `<button class="sm" data-a="active" data-v="${u.id}" data-on="${u.isActive}">${u.isActive ? 'Deactivate' : 'Reactivate'}</button>`}</td></tr>`).join('')}
    </table></div>
    <h3 class="mt">Add a staff account</h3>
    <form class="form" data-f="add" style="max-width:420px">
      <label>Name<input name="name" required maxlength="80"></label>
      <label>Email<input name="email" type="email" required></label>
      <label>Password (optional: leave blank and they choose their own from the invitation email)<input name="password" type="password" minlength="8" autocomplete="new-password"></label>
      <label>Role<select name="role"><option value="stall_staff">${T.StallStaff} (kitchen screen for one ${T.stall})</option><option value="court_admin">${T.Place} admin</option></select></label>
      <label>${T.Stall} (for ${T.StallStaff.toLowerCase()})<select name="stallId">${stalls.map(s => `<option value="${s.id}">${esc(s.emoji)} ${esc(s.name)}</option>`).join('')}</select></label>
      <button class="primary">Create account</button></form></div>`;
  ctx.on({
    async click(a, b) {
      if (a !== 'active') return;
      await api(`/admin/users/${b.dataset.v}`, { method: 'PATCH', body: { isActive: b.dataset.on !== 'true' } });
      await staffTab(el, ctx);
    },
    async submit(kind, d) {
      await api('/admin/users', { method: 'POST', body: d });
      toast(`Account created. We've emailed ${d.email} a link to set their password.`);
      await staffTab(el, ctx);
    },
  });
}

async function settingsTab(el, ctx) {
  const T = terms(ctx.me.tenant.businessType);
  const { tenant, plan, stallCount } = await api('/admin/settings');
  if (!ctx.alive()) return;
  const orderUrl = `${location.origin}/#/c/${tenant.slug}`, boardUrl = `${location.origin}/#/board/${tenant.slug}`;
  el.innerHTML = `<div class="two">
    <form class="card form" data-f="save"><h3>${T.Place} settings</h3>
      <label>Name<input name="name" value="${esc(tenant.name)}" required maxlength="80"></label>
      <label>Location<input name="location" value="${esc(tenant.location)}" maxlength="120"></label>
      <label>Tax rate (%)<input name="tax" type="number" min="0" max="50" step="0.01" value="${tenant.taxRateBp / 100}"></label>
      <label>Currency (ISO code)<input name="currency" value="${esc(tenant.currency)}" maxlength="3" pattern="[A-Za-z]{3}"></label>
      <button class="primary">Save</button></form>
    <div class="grid">
      <div class="card"><h3>Links</h3>
        <p class="small muted">Customer ordering page — print it as a QR code on tables and at the entrance:</p><code class="link">${esc(orderUrl)}</code>
        ${tenant.customDomain ? `<p class="small muted">Your own web address (once its DNS points here):</p><code class="link">https://${esc(tenant.customDomain)}</code>` : ''}
        <p class="small muted">Pickup board — open on the TV near the counter:</p><code class="link">${esc(boardUrl)}</code></div>
      <div class="card"><h3>Subscription</h3><p><b>${esc(plan.name)}</b> · ${money(plan.priceCents, plan.currency)}/month</p>
        <p class="small muted">${stallCount} of ${plan.maxStalls >= 999 ? 'unlimited' : plan.maxStalls} ${T.stalls} used. Contact the platform admin to change plan.</p></div>
    </div></div>`;
  ctx.on({
    async submit(kind, d) {
      const { tenant: t } = await api('/admin/settings', { method: 'PATCH', body: { name: d.name, location: d.location, taxRateBp: Math.round(parseFloat(d.tax) * 100), currency: d.currency } });
      Object.assign(ctx.me.tenant, t);
      toast('Settings saved');
    },
  });
}

/* ======================= SaaS platform admin ======================= */
// Makes links in a (development) email clickable; everything else is escaped.
const linkify = text => esc(text).replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1">$1</a>');
export async function platformView(el, ctx) {
  async function load() {
    const [d, em] = await Promise.all([api('/platform/overview'), api('/platform/emails')]);
    if (!ctx.alive()) return;
    const k = d.kpis, inr = c => money(c, 'INR');
    el.innerHTML = `<div class="page-head"><div><h2>Platform overview</h2><p class="muted small" style="margin:0">All businesses on CourtHub</p></div></div>
      <div class="grid g-kpi">${[['Businesses', k.tenants], ['Active', k.activeTenants], ['Paying', k.paying], ['Monthly recurring revenue', inr(k.mrrCents)], ['Annual run rate', inr(k.arrCents)], ['On free trial', k.onTrial], ['Payment problems', k.pastDue], ['Ordering paused', k.locked], ['Self sign-ups (30 days)', k.selfSignups30d], ['Stalls', k.stalls], ['Orders processed', k.orders], ['SMS/WhatsApp sent (30 days)', k.messages30d]]
        .map(([l, v]) => `<div class="card kpi"><div class="l">${l}</div><div class="v">${v}</div></div>`).join('')}</div>
      <div class="card mt"><h3>Businesses (tenants)</h3><div class="tablewrap"><table>
        <tr><th>Business</th><th>Admin</th><th>Plan</th><th class="num">Stalls</th><th class="num">Orders</th><th class="num">Sales</th><th class="num">Messages (30d)</th><th>Billing</th><th>Online payments</th><th>Status</th><th></th></tr>
        ${d.tenants.map(t => `<tr><td><b>${esc(t.name)}</b><div class="small muted">${terms(t.businessType).Place} · ${esc(t.location)} · <a href="#/c/${esc(t.slug)}">/${esc(t.slug)}</a>${t.customDomain ? ` · ${esc(t.customDomain)}` : ''}</div></td>
          <td class="small">${esc(t.adminEmail || '—')}
            ${t.signupSource === 'self' ? '<div><span class="pill info">Self sign-up</span></div>' : ''}
            ${t.trialEndsAt ? `<div class="muted">${new Date(t.trialEndsAt) > Date.now() ? 'Trial ends' : 'Trial ended'} ${new Date(t.trialEndsAt).toLocaleDateString()}</div>` : ''}</td>
          <td><select data-a="plan" data-v="${t.id}" aria-label="Plan for ${esc(t.name)}">${d.plans.map(p => `<option value="${p.id}" ${p.id === t.planId ? 'selected' : ''}>${esc(p.name)} (${money(p.priceCents, p.currency)}/mo)</option>`).join('')}</select></td>
          <td class="num">${t.stallCount}</td><td class="num">${t.orderCount}</td><td class="num">${money(t.gmvCents, t.currency)}</td><td class="num">${t.messages30d}</td>
          <td><span class="pill ${(BILLING_LABEL[t.billingStatus] || [])[1] || ''}">${(BILLING_LABEL[t.billingStatus] || [t.billingStatus])[0]}</span>
            ${t.billing.canTakeOrders ? '' : '<div><span class="pill bad">Ordering paused</span></div>'}
            ${['trialing', 'halted', 'cancelled'].includes(t.billingStatus) ? `<div class="row mt"><button class="sm" data-a="extend" data-v="${t.id}">+14 days trial</button>
              <button class="sm" data-a="manual" data-v="${t.id}" data-name="${esc(t.name)}">Bill directly</button></div>` : ''}</td>
          <td><span class="pill ${t.onlinePayments === 'live' ? 'ok' : t.onlinePayments === 'test' ? 'warn' : ''}">${t.onlinePayments === 'none' ? 'Not connected' : `Razorpay ${t.onlinePayments}`}</span></td>
          <td><span class="pill ${t.status === 'active' ? 'ok' : 'bad'}">${t.status}</span></td>
          <td><button class="sm ${t.status === 'active' ? 'danger' : ''}" data-a="status" data-v="${t.id}" data-s="${t.status === 'active' ? 'suspended' : 'active'}" data-name="${esc(t.name)}">${t.status === 'active' ? 'Suspend' : 'Reactivate'}</button></td></tr>`).join('')}
      </table></div></div>
      <div class="two mt">
        <form class="card form" data-f="tenant"><h3>Onboard a business</h3>
          <label>Business type<select name="businessType"><option value="food_court">Food court (many stalls)</option><option value="restaurant">Standalone restaurant (own brand)</option></select></label>
          <label>Business name<input name="name" required maxlength="80"></label>
          <label>Web address (used in its links)<input name="slug" required pattern="[a-z0-9]+(-[a-z0-9]+)*" minlength="3" maxlength="40" placeholder="e.g. city-centre"></label>
          <label>Location<input name="location" maxlength="120"></label>
          <label>Plan<select name="planId">${d.plans.map(p => `<option value="${p.id}">${esc(p.name)} — ${money(p.priceCents, p.currency)}/mo</option>`).join('')}</select></label>
          <label>Admin name<input name="adminName" required maxlength="80"></label>
          <label>Admin email<input name="adminEmail" type="email" required></label>
          <button class="primary">Create business</button></form>
        <div class="grid">${d.plans.map(p => `<div class="card"><div class="row between"><h3>${esc(p.name)}</h3><b>${money(p.priceCents, p.currency)}/mo</b></div>
          <div class="small muted">${p.maxStalls >= 999 ? 'Unlimited' : `Up to ${p.maxStalls}`} stalls / kitchen stations${p.whiteLabel ? ' · <b>white-label</b>' : ''}</div>
          <ul class="small">${p.features.map(f => `<li>${esc(f)}</li>`).join('')}</ul></div>`).join('')}</div>
      </div>
      <div class="card mt"><div class="row between"><h3>Recent emails</h3><span class="pill">${em.provider === 'mock' ? 'Development: not really sent' : esc(em.provider)}</span></div>
        <div class="tablewrap"><table><tr><th>When</th><th>To</th><th>Email</th><th>Business</th><th>Status</th></tr>
        ${em.emails.map(e => `<tr><td class="small muted">${ago(e.createdAt)}</td><td class="small">${esc(e.to)}</td>
          <td>${esc(e.subject)}${e.text ? `<details><summary class="small muted">Show email</summary><pre class="small" style="white-space:pre-wrap;max-width:460px">${linkify(e.text)}</pre></details>` : ''}</td>
          <td class="small">${esc(e.business || '—')}</td>
          <td><span class="pill ${e.status === 'sent' ? 'ok' : e.status === 'failed' ? 'bad' : 'warn'}" title="${esc(e.error)}">${e.status}</span></td></tr>`).join('')
          || '<tr><td colspan="5" class="muted">No emails yet.</td></tr>'}</table></div></div>`;
  }
  await load();
  ctx.on({
    input(t) {
      // Suggest a web address from the name until the user edits it.
      if (t.name === 'name' && t.form?.dataset.f === 'tenant') {
        const slug = t.form.elements.slug;
        if (!slug.dataset.touched) slug.value = t.value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
      }
      if (t.name === 'slug') t.dataset.touched = '1';
    },
    async change(a, t) {
      if (a !== 'plan') return;
      try {
        await api(`/platform/tenants/${t.dataset.v}`, { method: 'PATCH', body: { planId: t.value } });
        toast('Plan updated');
      } finally {
        await load();
      }
    },
    async click(a, b) {
      if (a === 'extend') {
        await api(`/platform/tenants/${b.dataset.v}`, { method: 'PATCH', body: { extendTrialDays: 14 } });
        toast('Trial extended by 14 days');
        return load();
      }
      if (a === 'manual') {
        if (!confirm(`Bill ${b.dataset.name} directly (outside Razorpay)? They will not be asked to subscribe and ordering will never be paused for billing.`)) return;
        await api(`/platform/tenants/${b.dataset.v}`, { method: 'PATCH', body: { billingStatus: 'manual' } });
        toast('Marked as billed directly');
        return load();
      }
      if (a !== 'status') return;
      if (b.dataset.s === 'suspended' && !confirm(`Suspend ${b.dataset.name}? Customers and staff will be blocked until you reactivate it.`)) return;
      await api(`/platform/tenants/${b.dataset.v}`, { method: 'PATCH', body: { status: b.dataset.s } });
      await load();
    },
    async submit(kind, d) {
      await api('/platform/tenants', { method: 'POST', body: d });
      toast(`${d.name} created. We've emailed ${d.adminEmail} a link to set their password.`);
      await load();
    },
  });
}
