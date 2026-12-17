import { api, esc, money, store, toast, debounce, empty, loadRazorpay, poweredBy, icon, hueOf, STATUS_PILL, STATUS_LABEL } from './lib.js';

/** Customer ordering page: /#/c/<slug>. No login; tracked orders are remembered in this browser. */
export async function customerView(el, ctx, slug) {
  const load = async () => {
    try {
      return await api(`/public/courts/${encodeURIComponent(slug)}`);
    } catch (err) {
      if (err.status === 403 || err.status === 404) {
        el.innerHTML = empty(`<h2>${err.status === 403 ? '⛔' : '🤷'} ${esc(err.message)}</h2>`);
        return null;
      }
      throw err;
    }
  };
  let data = await load();
  if (!data || !ctx.alive()) return;
  const brandOf = c => ({ slug: c.slug, name: c.name, logo: c.logo, color: c.color, whiteLabel: c.whiteLabel });
  ctx.setBrand(brandOf(data.court));
  const isRestaurant = data.court.businessType === 'restaurant';

  const cartKey = `ch.cart.${slug}`, ordersKey = `ch.orders.${slug}`;
  let cart = store.get(cartKey, {});              // itemId -> qty
  let tracked = store.get(ordersKey, []);         // [{ id, token }]
  let trackedViews = [];
  let filter = 'all';
  const form = { customerName: store.get('ch.name', ''), customerPhone: store.get('ch.phone', ''), paymentMethod: 'upi', notifyChannel: 'none' };
  const cur = () => data.court.currency;
  const channels = () => data.court.notifyChannels || [];
  const methods = () => data.court.paymentMethods || ['cash'];
  const method = () => (methods().includes(form.paymentMethod) ? form.paymentMethod : methods()[0]);
  const alertLine = o => o.notifyChannel && o.notifyChannel !== 'none'
    ? `📱 We'll ${o.notifyChannel === 'whatsapp' ? 'WhatsApp' : 'text'} ${esc(o.notifyTo)} when it's ready.` : '';
  const itemById = id => data.items.find(i => i.id === id);
  const stallById = id => data.stalls.find(s => s.id === id);
  const saveCart = () => store.set(cartKey, cart);

  function pruneCart() {
    for (const id of Object.keys(cart)) {
      const i = itemById(id);
      if (!i || !i.isAvailable || !stallById(i.stallId)?.isOpen) delete cart[id];
    }
    saveCart();
  }

  async function refreshTracked() {
    const views = await Promise.all(tracked.map(t =>
      api(`/public/orders/${t.id}?token=${t.token}`).then(r => r.order).catch(() => null)));
    trackedViews = views.filter(v => v && v.status !== 'collected');
    tracked = tracked.filter(t => trackedViews.some(v => v.id === t.id));
    store.set(ordersKey, tracked);
  }

  function draw() {
    const m = c => money(c, cur());
    const items = data.items.filter(i => filter === 'all' || i.stallId === filter);
    const lines = Object.entries(cart).map(([id, qty]) => ({ item: itemById(id), qty })).filter(l => l.item);
    const byStall = {};
    lines.forEach(l => (byStall[l.item.stallId] ||= []).push(l));
    const subtotal = lines.reduce((a, l) => a + l.item.priceCents * l.qty, 0);
    const tax = Math.round((subtotal * data.court.taxRateBp) / 10000);

    const c = data.court, multi = data.stalls.length > 1;
    el.innerHTML = `<div class="layout"><section>
      <div class="menu-head"><div class="court-head">${c.logo ? `<img src="${esc(c.logo)}" alt="">` : ''}<div>
        <h2 style="margin:0">${esc(c.name)}</h2>
        <p class="tagline">${esc(c.tagline || (isRestaurant ? (c.location || '') : 'Order from any stall · one cart, one payment'))}</p></div></div></div>
      ${c.acceptingOrders === false ? `<div class="banner warn">
        <span><b>Online ordering is paused right now.</b> <span class="muted">Please order at the counter. You can still browse the menu.</span></span></div>` : ''}
      ${multi ? `<div class="chips menu-chips">
        <button class="tab sm ${filter === 'all' ? 'on' : ''}" data-a="filter" data-v="all">${isRestaurant ? 'Full menu' : 'All stalls'}</button>
        ${data.stalls.map(s => `<button class="tab sm ${filter === s.id ? 'on' : ''}" data-a="filter" data-v="${s.id}">${esc(s.emoji)} ${esc(s.name)}${s.isOpen ? '' : ' (closed)'}</button>`).join('')}
      </div>` : ''}
      <div class="grid g-items">${items.map(i => {
        const s = stallById(i.stallId), paused = c.acceptingOrders === false, off = paused || !s.isOpen || !i.isAvailable, q = cart[i.id] || 0;
        return `<div class="card item ${off && !paused ? 'off' : ''}">
          <div class="item-media" style="--h:${hueOf(s.id)}" aria-hidden="true">${esc(s.emoji)}
            <span class="veg-mark ${i.isVeg ? '' : 'nonveg'}" title="${i.isVeg ? 'Vegetarian' : 'Non-vegetarian'}"></span></div>
          <div class="item-body">
            <h3>${esc(i.name)}</h3>
            <p class="desc">${[isRestaurant ? '' : esc(s.name), esc(i.description)].filter(Boolean).join(' · ')}</p>
            <div class="item-foot"><span class="price">${m(i.priceCents)}</span>
            ${off ? (paused ? '' : `<span class="pill">${s.isOpen ? 'Sold out' : isRestaurant ? 'Not available now' : 'Stall closed'}</span>`)
                  : q ? `<span class="stepper"><button data-a="dec" data-v="${i.id}" aria-label="Remove one ${esc(i.name)}">−</button><b>${q}</b><button data-a="add" data-v="${i.id}" aria-label="Add one ${esc(i.name)}">+</button></span>`
                  : `<button class="primary add-btn" data-a="add" data-v="${i.id}" aria-label="Add ${esc(i.name)}">Add</button>`}</div>
          </div></div>`;
      }).join('') || empty('No items yet.')}</div>
    </section>
    <aside class="grid">
      <div class="card" id="cart"><h3 class="row" style="gap:8px">${icon('cart')} Your order</h3>
      ${lines.length ? `${Object.entries(isRestaurant ? { all: lines } : byStall).map(([sid, ls]) => `
        <div style="margin-bottom:8px">${isRestaurant ? '' : `<div class="small muted">${esc(stallById(sid).emoji)} ${esc(stallById(sid).name)}</div>`}
        ${ls.map(l => `<div class="cart-line"><span><b>${l.qty}×</b> ${esc(l.item.name)}</span><b>${m(l.item.priceCents * l.qty)}</b></div>`).join('')}</div>`).join('')}
        <hr>
        <div class="row between small muted"><span>Subtotal</span><span>${m(subtotal)}</span></div>
        <div class="row between small muted"><span>Tax (${data.court.taxRateBp / 100}%)</span><span>${m(tax)}</span></div>
        <div class="cart-total"><span>Total</span><span>${m(subtotal + tax)}</span></div>
        <form class="form mt" data-f="checkout">
          <label>Name for pickup<input name="customerName" value="${esc(form.customerName)}" maxlength="60" required></label>
          ${channels().length ? `<label>Message me when it's ready<select name="notifyChannel" data-a="notify">
              <option value="none">No thanks, I'll watch the pickup board</option>
              ${channels().includes('whatsapp') ? `<option value="whatsapp" ${form.notifyChannel === 'whatsapp' ? 'selected' : ''}>WhatsApp</option>` : ''}
              ${channels().includes('sms') ? `<option value="sms" ${form.notifyChannel === 'sms' ? 'selected' : ''}>SMS</option>` : ''}
            </select></label>
            ${form.notifyChannel !== 'none' ? `<label>Mobile number<input name="customerPhone" type="tel" inputmode="tel" autocomplete="tel"
              value="${esc(form.customerPhone)}" maxlength="24" placeholder="${esc(data.court.phoneCountryCode)} 98765 43210" required></label>` : ''}` : ''}
          <label>Payment<select name="paymentMethod" data-a="paymethod">
            ${[['upi', 'UPI'], ['card', 'Card'], ['cash', 'Cash at counter']].filter(([v]) => methods().includes(v))
              .map(([v, l]) => `<option value="${v}" ${method() === v ? 'selected' : ''}>${l}</option>`).join('')}
          </select></label>
          <button class="primary lg" type="submit">${method() === 'cash' ? `Place order · pay ${m(subtotal + tax)} at counter` : `Pay ${m(subtotal + tax)}`}</button>
        </form>`
      : `<div class="empty" style="padding:18px 8px"><div style="font-size:34px">🛍️</div><div class="small">Your order is empty. Add items from ${isRestaurant ? 'the menu' : 'any stall'}.</div></div>`}
      </div>
      ${trackedViews.length ? `<div class="card"><h3>My orders</h3>${trackedViews.map(o => `
        <div style="margin-bottom:10px"><div class="row between"><b>#${o.number}</b><span class="pill ${STATUS_PILL[o.status]}">${STATUS_LABEL[o.status] || o.status}</span></div>
        ${['awaiting_payment', 'expired'].includes(o.status)
          ? `<div class="small muted">Not sent to the kitchen yet: payment not completed.</div>
             <button class="primary sm mt" data-a="pay-now" data-v="${o.id}">Pay ${money(o.totalCents, cur())} now</button>`
          : o.tickets.map(t => `<div class="row between small"><span>${esc(t.stallEmoji)} ${esc(t.stallName)}</span><span class="pill ${STATUS_PILL[t.status]}">${t.status}</span></div>`).join('')}
        ${o.paymentStatus === 'pending' ? '<div class="small muted">Pay at the counter when you collect.</div>' : ''}
        ${alertLine(o) ? `<div class="small muted">${alertLine(o)}</div>` : ''}</div>`).join('')}</div>` : ''}
    </aside></div>${poweredBy(brandOf(c))}
    ${lines.length ? `<button class="cart-bar" data-a="goto-cart"><span>${icon('cart')} ${lines.reduce((a, l) => a + l.qty, 0)} item${lines.reduce((a, l) => a + l.qty, 0) > 1 ? 's' : ''}</span><span>View order · ${m(subtotal + tax)}</span></button>` : ''}`;
  }

  await refreshTracked();
  if (!ctx.alive()) return;
  pruneCart();
  draw();

  ctx.live(`/api/public/courts/${encodeURIComponent(slug)}/events`, {
    order: async ev => {
      if (!tracked.some(t => t.id === ev.id)) return;
      const before = trackedViews.find(v => v.id === ev.id)?.status;
      await refreshTracked();
      if (!ctx.alive()) return;
      draw();
      if (ev.status === 'ready' && before !== 'ready') toast(`🔔 Order #${ev.number} is ready — please collect it`);
    },
    menu: debounce(async () => {
      const fresh = await load();
      if (!fresh || !ctx.alive()) return;
      data = fresh;
      ctx.setBrand(brandOf(data.court));
      pruneCart();
      draw();
    }, 300),
  });

  function showPlaced(o) {
    ctx.modal(`<div class="card" style="text-align:center"><div style="font-size:42px">🎉</div>
      <h2>Order #${o.number} placed</h2>
      <p class="muted">${o.paymentStatus === 'paid' ? `Paid ${money(o.totalCents, cur())}` : `Pay ${money(o.totalCents, cur())} at the counter`}.
      ${isRestaurant ? 'Sent to the kitchen' : `Sent to ${o.tickets.length} stall${o.tickets.length > 1 ? 's' : ''}`}. We'll show it here and on the pickup board when it's ready.</p>
      ${alertLine(o) ? `<p>${alertLine(o)}</p>` : ''}
      <button class="primary" data-a="close-modal">OK</button></div>`);
  }

  let pendingPay = null; // { order, token } while a payment window is open

  async function openPayment(order, payment, token) {
    pendingPay = { order, token };
    if (payment.provider === 'mock') {
      ctx.modal(`<div class="card"><h2>Test payment</h2>
        <p><b>${money(payment.amountCents, payment.currency)}</b> for order #${order.number}</p>
        <p class="small muted">Simulated payment for development: no real money moves. The food court admin can connect
        Razorpay in the Payments tab to take real UPI and card payments.</p>
        <div class="row"><button class="primary" data-a="mock-pay">Pay (test)</button>
        <button data-a="mock-fail">Simulate failure</button><button data-a="close-modal">Cancel</button></div></div>`);
      return;
    }
    await loadRazorpay();
    const rz = new window.Razorpay({
      key: payment.keyId,
      amount: payment.amountCents,
      currency: payment.currency,
      name: data.court.name,
      description: payment.description,
      order_id: payment.providerOrderId,
      prefill: { name: form.customerName, contact: form.customerPhone },
      theme: { color: getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#d9480f' },
      handler: resp => confirmPay(resp).catch(err => toast(err.message, true)),
      modal: { ondismiss: () => toast('Payment not completed. You can pay from "My orders".') },
    });
    rz.on('payment.failed', r => toast(r.error?.description || 'Payment failed', true));
    rz.open();
  }

  async function confirmPay(payload) {
    const { order, token } = pendingPay;
    const r = await api(`/public/orders/${order.id}/pay/confirm`, { method: 'POST', body: { token, ...payload } });
    pendingPay = null;
    await refreshTracked();
    if (!ctx.alive()) return;
    draw();
    showPlaced(r.order);
  }

  ctx.on({
    async click(a, b) {
      if (a === 'pay-now') {
        const t = tracked.find(x => x.id === b.dataset.v), o = trackedViews.find(x => x.id === b.dataset.v);
        const r = await api(`/public/orders/${o.id}/pay`, { method: 'POST', body: { token: t.token } });
        return openPayment(o, r.payment, t.token);
      }
      if (a === 'mock-pay') {
        ctx.modal('');
        return confirmPay({ mockResult: 'success' });
      }
      if (a === 'mock-fail') return confirmPay({ mockResult: 'failed' });
      if (a === 'goto-cart') return document.getElementById('cart')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      if (!['filter', 'add', 'dec'].includes(a)) return;
      if (a === 'filter') filter = b.dataset.v;
      if (a === 'add') cart[b.dataset.v] = Math.min((cart[b.dataset.v] || 0) + 1, 20);
      if (a === 'dec' && --cart[b.dataset.v] <= 0) delete cart[b.dataset.v];
      saveCart();
      draw();
    },
    input(t) {
      if (t.name in form) form[t.name] = t.value;
    },
    change(a, t) {
      if (t.name in form) form[t.name] = t.value;
      if (a === 'notify' || a === 'paymethod') draw();
    },
    async submit(kind, d) {
      if (kind !== 'checkout') return;
      store.set('ch.name', d.customerName);
      if (d.customerPhone) store.set('ch.phone', d.customerPhone);
      if (!channels().includes(d.notifyChannel)) d.notifyChannel = 'none';
      const items = Object.entries(cart).map(([itemId, qty]) => ({ itemId, qty }));
      let res;
      try {
        res = await api(`/public/courts/${encodeURIComponent(slug)}/orders`, { method: 'POST', body: { ...d, items } });
      } catch (err) {
        if (err.code === 'ITEM_UNAVAILABLE') {
          const fresh = await load();
          if (fresh) { data = fresh; pruneCart(); draw(); }
        }
        throw err;
      }
      const o = res.order;
      cart = {};
      saveCart();
      tracked.push({ id: o.id, token: res.trackToken });
      store.set(ordersKey, tracked);
      await refreshTracked();
      draw();
      if (res.payment) return openPayment(o, res.payment, res.trackToken);
      if (res.paymentError) return toast(`${res.paymentError} Your order is saved under "My orders".`, true);
      showPlaced(o);
    },
  });
}

/** Pickup board for a TV: /#/board/<slug>. */
export async function boardView(el, ctx, slug) {
  slug ||= ctx.site.brand?.slug;
  const court = (await api(`/public/courts/${encodeURIComponent(slug)}`)).court;
  const brand = { slug: court.slug, name: court.name, logo: court.logo, color: court.color, whiteLabel: court.whiteLabel };
  ctx.setBrand(brand);
  const draw = async () => {
    const b = await api(`/public/courts/${encodeURIComponent(slug)}/board`);
    if (!ctx.alive()) return;
    el.innerHTML = `<h1 class="court-head">${court.logo ? `<img src="${esc(court.logo)}" alt="">` : ''}${esc(court.name)}</h1><div class="board">
      <div class="card"><h2>⏳ Preparing</h2><div class="nums">${b.preparing.map(n => `<div class="bignum">${n}</div>`).join('') || '<span class="muted">No orders</span>'}</div></div>
      <div class="card"><h2>✅ Ready — please collect</h2><div class="nums">${b.ready.map(n => `<div class="bignum ready">${n}</div>`).join('') || '<span class="muted">No orders</span>'}</div></div>
    </div><p class="muted small mt">Updates live. Show this page on a TV near the pickup counter.</p>${poweredBy(brand)}`;
  };
  await draw();
  ctx.live(`/api/public/courts/${encodeURIComponent(slug)}/events`, { order: debounce(draw, 200) });
}
