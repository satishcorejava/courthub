import { api, esc, toast, empty, roleLabel } from './lib.js';

const box = inner => `<div class="card form auth">${inner}</div>`;

/** /#/forgot: ask for a reset link. Always shows the same message, whether or not the email has an account. */
export function forgotView(el, ctx) {
  el.innerHTML = `<form data-f="forgot">${box(`
    <h2>Forgot your password?</h2>
    <p class="small muted">Enter the email you sign in with. We'll send you a link to choose a new password.</p>
    <label>Email<input name="email" type="email" autocomplete="username" required></label>
    <button class="primary" type="submit">Send reset link</button>
    <p class="small"><a href="#/login">Back to sign in</a></p>`)}</form>`;
  ctx.on({
    async submit(kind, d) {
      await api('/auth/forgot', { method: 'POST', body: d });
      el.innerHTML = box(`<h2>Check your email</h2>
        <p>If <b>${esc(d.email)}</b> has an account, a reset link is on its way. It works for 1 hour.</p>
        <p class="small muted">Nothing arrived? Check your spam folder, or try again in a few minutes.</p>
        <p class="small"><a href="#/login">Back to sign in</a></p>`);
    },
  });
}

/** /#/reset/<token>: choose a new password (also the "Set my password" link in invitation emails). */
export function resetView(el, ctx, token) {
  el.innerHTML = `<form data-f="reset">${box(`
    <h2>Choose a password</h2>
    <label>New password (at least 8 characters)<input name="password" type="password" minlength="8" required autocomplete="new-password"></label>
    <label>Type it again<input name="confirm" type="password" minlength="8" required autocomplete="new-password"></label>
    <button class="primary" type="submit">Save password and sign in</button>`)}</form>`;
  ctx.on({
    async submit(kind, d) {
      if (d.password !== d.confirm) throw new Error('The two passwords do not match');
      try {
        await api('/auth/reset', { method: 'POST', body: { token, password: d.password } });
      } catch (err) {
        if (err.code === 'BAD_TOKEN') {
          el.innerHTML = box(`<h2>This link has expired</h2><p>${esc(err.message)}</p><a class="btn primary" href="#/forgot">Get a new link</a>`);
          return;
        }
        throw err;
      }
      await ctx.refreshMe();
      toast('Password saved. You are signed in.');
      ctx.go('#/staff');
    },
  });
}

/** /#/verify/<token>: confirm an email address from the link in the welcome email. */
export async function verifyView(el, ctx, token) {
  try {
    const r = await api('/auth/verify', { method: 'POST', body: { token } });
    if (!ctx.alive()) return;
    if (ctx.me) await ctx.refreshMe();
    el.innerHTML = box(`<h2>✅ Email confirmed</h2><p><b>${esc(r.email)}</b> is confirmed. Thank you!</p>
      <a class="btn primary" href="${ctx.me ? '#/staff' : '#/login'}">${ctx.me ? 'Go to dashboard' : 'Sign in'}</a>`);
  } catch (err) {
    el.innerHTML = box(`<h2>This link didn't work</h2><p>${esc(err.message)}</p>
      <p class="small muted">Signed in? Use "Send link again" on your Account page.</p><a class="btn" href="#/account">Account</a>`);
  }
}

/** /#/account: your details, email confirmation and password change. */
export function accountView(el, ctx) {
  if (!ctx.me) return ctx.go('#/login');
  const u = ctx.me.user, t = ctx.me.tenant;
  if (t) ctx.setBrand({ slug: t.slug, name: t.name, logo: t.logo, color: t.brandColor });
  el.innerHTML = `<div class="two" style="max-width:900px;margin:auto">
    <div class="card"><h3>Your account</h3>
      <p><b>${esc(u.name)}</b><br><span class="muted">${roleLabel(u.role, ctx.me.tenant?.businessType)}${ctx.me.tenant ? ` · ${esc(ctx.me.tenant.name)}` : ''}</span></p>
      <p>${esc(u.email)} ${u.emailVerified ? '<span class="pill ok">Confirmed</span>' : '<span class="pill warn">Not confirmed</span>'}</p>
      ${u.emailVerified ? '' : '<p class="small muted">We sent you a confirmation link. Can\'t find it?</p><button class="sm" data-a="resend">Send link again</button>'}
    </div>
    <form class="card form" data-f="password"><h3>Change password</h3>
      <label>Current password<input name="currentPassword" type="password" required autocomplete="current-password"></label>
      <label>New password (at least 8 characters)<input name="newPassword" type="password" minlength="8" required autocomplete="new-password"></label>
      <button class="primary" type="submit">Change password</button>
      <p class="small muted">You will stay signed in here and be signed out on other devices.</p>
    </form></div>`;
  ctx.on({
    async click(a) {
      if (a !== 'resend') return;
      await api('/auth/resend-verification', { method: 'POST' });
      toast(`Confirmation link sent to ${u.email}`);
    },
    async submit(kind, d, form) {
      await api('/auth/change-password', { method: 'POST', body: d });
      form.reset();
      toast('Password changed. Other devices have been signed out.');
    },
  });
}

export const verifyBanner = me => (me?.user && !me.user.emailVerified
  ? `<div class="banner warn"><span><span class="pill warn">Email</span>
      Please confirm your email address (${esc(me.user.email)}) using the link we sent you.</span>
      <a class="btn sm" href="#/account">Send link again</a></div>` : '');

export { empty };
