import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Copy, KeyRound, Lock, Pencil, Plus, ShieldCheck, Smartphone, UserCog } from 'lucide-react';
import { get, post } from '../../lib/api';
import { fmtDateTime, humanize } from '../../lib/format';
import { Badge, Banner, Button, Card, CardHeader, Checkbox, DataTable, Field, Input, Modal, PageHeader, StatusBadge, Textarea, toast } from '../../components/ui';
import { Async, useAction } from '../../components/shared';
import { useAuth } from '../../state/auth';
import { PinModal } from './parts';

export function StaffPage() {
  const { config } = useAuth();
  const [resettingMfa, setResettingMfa] = useState<any | null>(null);
  const q = useQuery({ queryKey: ['admin-staff'], queryFn: () => get<{ staff: any[]; roles: Record<string, { name: string; description: string; permissions: string[]; locked: boolean }>; permissions: Record<string, string>; reserved: string[] }>('/admin/staff') });
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<any | null>(null);
  const [secret, setSecret] = useState<{ name: string; password: string } | null>(null);
  const [showRole, setShowRole] = useState<string | null>(null);
  const [editRole, setEditRole] = useState<string | null>(null);
  const toggle = useAction((s: any) => post(`/admin/staff/${s.id}/status`, { status: s.status === 'ACTIVE' ? 'DISABLED' : 'ACTIVE' }), { success: 'Staff account updated' });
  const reset = useAction(async (s: any) => ({ name: s.fullName, ...(await post<{ temporaryPassword: string }>(`/admin/staff/${s.id}/reset-password`)) }), { onSuccess: (r) => setSecret({ name: r.name, password: r.temporaryPassword }) });

  return (
    <>
      <PageHeader title="Staff and roles" subtitle="Who can do what. Each person has their own login, and nobody can approve their own work." actions={<Button icon={<Plus className="h-4 w-4" />} onClick={() => setCreating(true)}>Add staff member</Button>} />
      <Async q={q}>
        {({ staff, roles, permissions, reserved }) => (
          <div className="space-y-5">
            <Card>
              <DataTable rowKey={(s: any) => s.id} rows={staff} columns={[
                { key: 'n', header: 'Staff member', render: (s: any) => <div><p className="font-bold">{s.fullName}</p><p className="text-xs text-ink-400">{s.staffNumber} · {s.jobTitle ?? 'No title'}</p></div> },
                { key: 'c', header: 'Contact', hideOnMobile: true, render: (s: any) => <div><p>{s.email}</p><p className="text-xs text-ink-400">{s.phone}</p></div> },
                { key: 'r', header: 'Role', render: (s: any) => <div className="flex flex-wrap gap-1">{s.roles.map((r: string) => <Badge key={r} tone="blue">{roles[r]?.name ?? humanize(r)}</Badge>)}</div> },
                { key: 'm', header: 'Authenticator', hideOnMobile: true, render: (s: any) => (config?.simulation ? <span className="text-xs text-ink-400">Not used in the demo</span> : <Badge tone={s.authenticator ? 'green' : 'amber'}>{s.authenticator ? 'Set up' : 'Not yet'}</Badge>) },
                { key: 'l', header: 'Last sign-in', hideOnMobile: true, render: (s: any) => (s.lastLoginAt ? fmtDateTime(s.lastLoginAt) : 'Never') },
                { key: 's', header: 'Status', render: (s: any) => <StatusBadge status={s.status} /> },
                { key: 'a', header: '', align: 'right', render: (s: any) => (
                  <div className="flex flex-wrap justify-end gap-1.5">
                    <Button size="sm" variant="ghost" icon={<UserCog className="h-4 w-4" />} onClick={() => setEditing(s)}>Roles</Button>
                    <Button size="sm" variant="ghost" icon={<KeyRound className="h-4 w-4" />} loading={reset.busy} onClick={() => reset.run(s)}>Reset password</Button>
                    {!config?.simulation && s.authenticator && <Button size="sm" variant="ghost" icon={<Smartphone className="h-4 w-4" />} onClick={() => setResettingMfa(s)}>Reset authenticator</Button>}
                    <Button size="sm" variant="outline" loading={toggle.busy} onClick={() => toggle.run(s)}>{s.status === 'ACTIVE' ? 'Disable' : 'Enable'}</Button>
                  </div>
                ) },
              ]} />
            </Card>

            <Card>
              <CardHeader title="What each role can do" icon={<ShieldCheck className="h-[18px] w-[18px]" />} subtitle="Duties are split on purpose: the person who prepares something is never the person who approves it." />
              <div className="grid gap-px bg-ink-100 lg:grid-cols-3">
                {Object.entries(roles).map(([key, r]) => (
                  <div key={key} className="bg-white p-5">
                    <p className="font-extrabold">{r.name}</p><p className="mt-0.5 text-xs text-ink-400">{r.description}</p>
                    <div className="mt-3 flex flex-wrap items-center gap-3">
                      <button onClick={() => setShowRole(showRole === key ? null : key)} className="text-xs font-bold text-brand-700">{showRole === key ? 'Hide' : 'Show'} {r.permissions.length} permissions</button>
                      {r.locked ? <span className="flex items-center gap-1 text-xs text-ink-400"><Lock className="h-3 w-3" /> Always holds everything</span> : <button onClick={() => setEditRole(key)} className="flex items-center gap-1 text-xs font-bold text-ink-500 hover:text-ink"><Pencil className="h-3 w-3" /> Edit permissions</button>}
                    </div>
                    {showRole === key && <ul className="mt-2 space-y-1 text-xs text-ink-600">{r.permissions.map((p) => <li key={p}><b>{p}</b> <span className="text-ink-400">{permissions[p]}</span></li>)}</ul>}
                  </div>
                ))}
              </div>
            </Card>

            {resettingMfa && (
              <PinModal open onClose={() => setResettingMfa(null)} title="Reset authenticator" confirmLabel="Reset authenticator" danger success="Authenticator removed. They will set up a new one at their next sign-in." onConfirm={(pin) => post(`/admin/staff/${resettingMfa.id}/reset-mfa`, { pin })}>
                <Banner tone="warn">This signs <b>{resettingMfa.fullName}</b> out everywhere and removes their authenticator and recovery codes. Do it when they have lost their phone, and only after you are sure it is really them asking.</Banner>
              </PinModal>
            )}
            {editRole && <RoleEditor code={editRole} role={roles[editRole]!} permissions={permissions} reserved={reserved} onClose={() => setEditRole(null)} />}
            {creating && <CreateModal roles={roles} onClose={() => setCreating(false)} onCreated={(name, password) => { setCreating(false); setSecret({ name, password }); }} />}
            {editing && <RolesModal staff={editing} roles={roles} onClose={() => setEditing(null)} />}
          </div>
        )}
      </Async>
      {secret && (
        <Modal open onClose={() => setSecret(null)} title="Temporary password" footer={<Button onClick={() => setSecret(null)}>Done</Button>}>
          <div className="space-y-4">
            <p className="text-sm text-ink-600">Give this to <b>{secret.name}</b> in person or over a secure channel. It is shown only once. They must replace it and choose a PIN at first sign-in.</p>
            <div className="flex items-center justify-between rounded-xl bg-ink-50 px-4 py-3"><code className="text-lg font-bold tracking-wide">{secret.password}</code><Button size="sm" variant="outline" icon={<Copy className="h-4 w-4" />} onClick={() => { navigator.clipboard?.writeText(secret.password); toast.info('Copied'); }}>Copy</Button></div>
          </div>
        </Modal>
      )}
    </>
  );
}

function RoleChoice({ roles, value, onChange }: { roles: Record<string, { name: string; description: string }>; value: string[]; onChange: (v: string[]) => void }) {
  return (
    <div className="space-y-3">
      {Object.entries(roles).map(([key, r]) => (
        <Checkbox key={key} checked={value.includes(key)} onChange={(on) => onChange(on ? [...value, key] : value.filter((x) => x !== key))}><b>{r.name}</b><br /><span className="text-xs text-ink-400">{r.description}</span></Checkbox>
      ))}
    </div>
  );
}

function CreateModal({ roles, onClose, onCreated }: { roles: Record<string, { name: string; description: string }>; onClose: () => void; onCreated: (name: string, password: string) => void }) {
  const { config } = useAuth();
  const [f, setF] = useState({ fullName: '', email: '', phone: '', jobTitle: '', department: '' });
  const [sel, setSel] = useState<string[]>([]);
  const save = useAction(() => post<{ temporaryPassword: string }>('/admin/staff', { ...f, jobTitle: f.jobTitle || undefined, department: f.department || undefined, roles: sel }), { success: 'Staff account created', onSuccess: (r) => onCreated(f.fullName, r.temporaryPassword) });
  return (
    <Modal open onClose={onClose} wide title="Add a staff member" footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button loading={save.busy} disabled={f.fullName.trim().length < 3 || !/^\S+@\S+\.\S+$/.test(f.email) || f.phone.length < 9 || sel.length === 0} onClick={() => save.run()}>Create account</Button></>}>
      <div className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2"><Field label="Full name"><Input value={f.fullName} onChange={(e) => setF({ ...f, fullName: e.target.value })} /></Field><Field label="Work email"><Input type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></Field><Field label={config?.simulation ? 'Mobile (receives sign-in codes)' : 'Mobile'}><Input inputMode="tel" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></Field><Field label="Job title" optional><Input value={f.jobTitle} onChange={(e) => setF({ ...f, jobTitle: e.target.value })} /></Field></div>
        <div><p className="mb-2 text-sm font-semibold text-ink-700">Role</p><RoleChoice roles={roles} value={sel} onChange={setSel} /></div>
        <Banner tone="info">{config?.simulation ? 'Staff always sign in with a one-time code as well as their password.' : 'At first sign-in they set up an authenticator app on their phone, and use it with their password every time.'}</Banner>
      </div>
    </Modal>
  );
}

function RolesModal({ staff, roles, onClose }: { staff: any; roles: Record<string, { name: string; description: string }>; onClose: () => void }) {
  const [sel, setSel] = useState<string[]>(staff.roles);
  const save = useAction(() => post(`/admin/staff/${staff.id}/roles`, { roles: sel }), { success: 'Roles updated', onSuccess: onClose });
  return (
    <Modal open onClose={onClose} title={`Roles for ${staff.fullName}`} footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button loading={save.busy} disabled={sel.length === 0} onClick={() => save.run()}>Save</Button></>}>
      <RoleChoice roles={roles} value={sel} onChange={setSel} />
    </Modal>
  );
}

/** Proposes a new permission set for a role. The change is a request: a different Super Administrator must approve it before anything moves. */
function RoleEditor({ code, role, permissions, reserved, onClose }: { code: string; role: { name: string; permissions: string[] }; permissions: Record<string, string>; reserved: string[]; onClose: () => void }) {
  const [sel, setSel] = useState<string[]>(role.permissions);
  const [reason, setReason] = useState('');
  const groups = Object.keys(permissions).reduce<Record<string, string[]>>((g, p) => { (g[p.split('.')[0]!] ??= []).push(p); return g; }, {});
  const added = sel.filter((p) => !role.permissions.includes(p));
  const removed = role.permissions.filter((p) => !sel.includes(p));
  const save = useAction(() => post(`/admin/roles/${code}/propose`, { permissions: sel, reason }), { success: 'Sent for approval. Nothing changes until another Super Administrator approves it.', onSuccess: onClose });
  const toggle = (p: string) => setSel((l) => (l.includes(p) ? l.filter((x) => x !== p) : [...l, p]));
  return (
    <Modal open onClose={onClose} wide title={`What ${role.name} can do`} footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button loading={save.busy} disabled={(!added.length && !removed.length) || sel.length === 0 || reason.trim().length < 10} onClick={() => save.run()}>Send for approval</Button></>}>
      <div className="space-y-4">
        <Banner tone="info">Permissions that carry approval authority over the platform are reserved for the Super Administrator and shown locked. People who hold this role feel the change from their next action once it is approved.</Banner>
        <div className="grid gap-4 sm:grid-cols-2">
          {Object.entries(groups).map(([g, list]) => (
            <div key={g} className="rounded-xl border border-ink-100 p-3">
              <p className="mb-2 text-xs font-bold uppercase tracking-wide text-ink-400">{g.replace(/_/g, ' ')}</p>
              <div className="space-y-2">
                {list.map((p) => {
                  const locked = reserved.includes(p) && !role.permissions.includes(p);
                  return (
                    <label key={p} className={locked ? 'flex cursor-not-allowed items-start gap-2 text-xs text-ink-300' : 'flex cursor-pointer items-start gap-2 text-xs text-ink-600'} title={locked ? 'Reserved for the Super Administrator' : undefined}>
                      <input type="checkbox" className="mt-0.5 h-3.5 w-3.5 rounded border-ink-300 text-brand-700" checked={sel.includes(p)} disabled={locked} onChange={() => toggle(p)} />
                      <span><b className="text-ink-700">{p}</b> {locked && <Lock className="inline h-3 w-3" />}<br />{permissions[p]}</span>
                    </label>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
        {(added.length > 0 || removed.length > 0) && <p className="text-sm text-ink-600"><b className="text-emerald-600">+{added.length}</b> added, <b className="text-red-600">-{removed.length}</b> removed.</p>}
        <Field label="Why? (at least 10 characters)"><Textarea value={reason} onChange={(e) => setReason(e.target.value)} placeholder="For example: compliance review moves to the compliance officer" /></Field>
      </div>
    </Modal>
  );
}
