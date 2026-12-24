import { useState } from 'react';
import { useApp } from '../../app-context.jsx';
import { useAction, useData, useSubmit } from '../../hooks.js';
import { api, roleLabel, terms } from '../../lib.js';
import TableWrap from '../../components/TableWrap.jsx';
import { ask, FormError, PasswordInput, Wait } from '../../ui.jsx';

export default function StaffAccounts() {
  const { me, toast } = useApp();
  const T = terms(me.tenant.businessType);
  const [users, reloadUsers, usersError] = useData('/admin/users');
  const [stalls, reloadStalls, stallsError] = useData('/admin/stalls');
  const act = useAction();
  const blank = { name: '', email: '', password: '', role: 'stall_staff', stallId: '' };
  const [form, setForm] = useState(blank);

  const [add, refused, adding] = useSubmit(async () => {
    const r = await api('/admin/users', { method: 'POST', body: { ...form, stallId: form.stallId || stalls.stalls[0]?.id } });
    setForm(blank);
    toast(r.invited ? `Invitation emailed to ${r.user.email}. They choose their own password.` : 'Account created. Share the sign-in details with them privately.');
    reloadUsers();
  });
  if (!users || !stalls) return <Wait error={usersError || stallsError} retry={() => Promise.all([reloadUsers(), reloadStalls()])} />;
  const stallName = id => stalls.stalls.find(s => s.id === id)?.name || '—';

  const setActive = act(async (u, isActive) => {
    if (!isActive && !await ask(`Deactivate ${u.name}? They are signed out everywhere and can't sign in until you reactivate them.`, 'Deactivate')) return;
    await api(`/admin/users/${u.id}`, { method: 'PATCH', body: { isActive } });
    toast(isActive ? `${u.name} can sign in again` : `${u.name} is deactivated`);
    reloadUsers();
  });

  return (
    <div className="card"><h3>Staff accounts</h3>
      <TableWrap><table>
        <thead><tr><th>Name</th><th>Email</th><th>Role</th><th>{T.Stall}</th><th>Status</th><th><span className="sr-only">Actions</span></th></tr></thead>
        <tbody>
          {users.users.map(u => (
            <tr key={u.id}>
              <td>{u.name}</td><td>{u.email}</td><td>{roleLabel(u.role, me.tenant.businessType)}</td>
              <td>{u.stallId ? stallName(u.stallId) : '—'}</td>
              <td><span className={`pill ${u.isActive ? 'ok' : ''}`}>{u.isActive ? 'Active' : 'Deactivated'}</span></td>
              <td>{u.id === me.user.id ? <span className="small muted">You</span>
                : <button className="sm" onClick={() => setActive(u, !u.isActive)}>{u.isActive ? 'Deactivate' : 'Reactivate'}</button>}</td>
            </tr>
          ))}
        </tbody>
      </table></TableWrap>
      <h3 className="mt">Add a staff account</h3>
      <form className="form narrow" onSubmit={add}>
        <label>Name<input required maxLength={80} value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} /></label>
        <label>Email<input type="email" required value={form.email} onChange={e => setForm({ ...form, email: e.target.value })} /></label>
        <label>Temporary password (optional)<PasswordInput minLength={8} autoComplete="new-password" value={form.password} onChange={e => setForm({ ...form, password: e.target.value })} />
          <span className="small muted">Leave empty to email them an invitation to choose their own password.</span></label>
        <label>Role<select value={form.role} onChange={e => setForm({ ...form, role: e.target.value })}>
          <option value="stall_staff">{T.StallStaff} (kitchen screen for one {T.stall})</option>
          <option value="cashier">Cashier (counter billing{me.tenant.tableService ? ' and the floor' : ''})</option>
          {me.tenant.tableService && <option value="waiter">Waiter (tables: take orders, serve, settle bills)</option>}
          <option value="court_admin">{T.Place} admin</option>
        </select></label>
        {form.role === 'stall_staff' && (
          <label>{T.Stall}<select value={form.stallId || stalls.stalls[0]?.id || ''} onChange={e => setForm({ ...form, stallId: e.target.value })}>
            {stalls.stalls.map(s => <option key={s.id} value={s.id}>{s.emoji} {s.name}</option>)}
          </select></label>
        )}
        <FormError>{refused}</FormError>
        <button className="primary" disabled={adding}>{adding ? 'Adding…' : form.password ? 'Create account' : 'Send invitation'}</button>
      </form>
    </div>
  );
}
