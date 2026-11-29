import { useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { BadgeCheck, Ban, CheckCircle2, QrCode, ShieldAlert, Upload, UserX } from 'lucide-react';
import { get, post, upload } from '../../lib/api';
import { docLabel, fmtDate, fmtDateTime, fmtMoney, humanize } from '../../lib/format';
import { useAuth } from '../../state/auth';
import { Amount, Avatar, Badge, Banner, Button, Card, CardHeader, Checkbox, DataTable, Field, KV, Modal, PageHeader, Select, StatusBadge, Textarea, toast } from '../../components/ui';
import { Async, BackLink, FileButton, errMsg, useAction } from '../../components/shared';
import { ReasonModal } from './parts';
import { AccountView } from './AccountView';

type Dialog = null | 'kyc' | 'approve' | 'reject' | 'restrict' | 'status' | 'document' | 'merchant-on' | 'merchant-off';

export function CustomerDetailPage() {
  const { id } = useParams();
  const { can } = useAuth();
  const q = useQuery({ queryKey: ['admin-customer', id], queryFn: () => get<any>(`/admin/customers/${id}`) });
  const [dialog, setDialog] = useState<Dialog>(null);
  const [openAccount, setOpenAccount] = useState<number | null>(null);

  return (
    <Async q={q}>
      {(d) => {
        const p = d.profile;
        const pending = p.status === 'PENDING_APPROVAL';
        const live = ['ACTIVE', 'SUSPENDED', 'RESTRICTED'].includes(p.status);
        const hasId = d.documents.some((x: any) => ['KYC_ID', 'KYC_PASSPORT'].includes(x.kind));
        return (
          <>
            <PageHeader back={<BackLink to="/admin/customers">Customers</BackLink>}
              title={<span className="flex items-center gap-3"><Avatar name={p.fullName} size={40} />{p.fullName}</span>}
              subtitle={<>{p.customerNumber ?? 'Application'} · {humanize(p.type)} · applied {fmtDate(p.createdAt)}</>}
              actions={<>
                {pending && can('kyc.verify') && <Button variant="outline" icon={<BadgeCheck className="h-4 w-4" />} onClick={() => setDialog('kyc')}>Verify ID</Button>}
                {pending && can('customers.approve') && <><Button variant="outline" icon={<UserX className="h-4 w-4" />} onClick={() => setDialog('reject')}>Reject</Button><Button icon={<CheckCircle2 className="h-4 w-4" />} onClick={() => setDialog('approve')}>Approve</Button></>}
                {live && can('accounts.restrict') && <Button variant="outline" icon={<Ban className="h-4 w-4" />} onClick={() => setDialog(p.status === 'ACTIVE' ? 'restrict' : 'status')}>{p.status === 'ACTIVE' ? 'Suspend or restrict' : 'Reinstate or close'}</Button>}
              </>} />

            {pending && <div className="mb-4"><Banner tone={p.kycStatus === 'VERIFIED' ? 'success' : 'warn'} title={p.kycStatus === 'VERIFIED' ? 'ID verified. Ready to approve.' : 'Verify the ID first'}>{hasId ? 'An identity document has been uploaded. Open it below, compare it with the details given, then record the verification level.' : 'The applicant has not uploaded an identity document yet.'}</Banner></div>}
            {p.status === 'REJECTED' && <div className="mb-4"><Banner tone="error" title="Rejected">{p.rejectionReason}</Banner></div>}
            {d.statusReason && ['SUSPENDED', 'RESTRICTED', 'CLOSED'].includes(p.status) && <div className="mb-4"><Banner tone="error" title={`Account ${humanize(p.status).toLowerCase()}`}>{d.statusReason}</Banner></div>}

            <div className="grid gap-5 lg:grid-cols-3">
              <div className="space-y-5">
                <Card>
                  <CardHeader title="Profile" action={<StatusBadge status={p.status} />} />
                  <div className="px-5 pb-3"><KV rows={[
                    ['National ID', p.nationalId], ['Date of birth', fmtDate(p.dateOfBirth)], ['Mobile', p.phone], ['Email', p.email ?? '-'], ['Address', p.address],
                    ['Next of kin', p.nextOfKin ? `${p.nextOfKin.name} (${p.nextOfKin.relationship}) ${p.nextOfKin.phone}` : '-'],
                    ...(p.business ? ([['Business', `${p.business.name}${p.business.registrationNumber ? ` · ${p.business.registrationNumber}` : ''}`]] as Array<[string, string]>) : []),
                    ['Employer', p.employment?.employer ? `${p.employment.employer}${p.employment.monthsEmployed !== undefined ? `, ${p.employment.monthsEmployed} months` : ''}` : '-'],
                    ['Last sign-in', fmtDateTime(d.user.lastLoginAt)],
                  ]} /></div>
                </Card>
                <Card>
                  <CardHeader title="Verification" icon={<ShieldAlert className="h-[18px] w-[18px]" />} />
                  <div className="px-5 pb-3"><KV rows={[
                    ['ID status', <Badge key="k" tone={p.kycStatus === 'VERIFIED' ? 'green' : 'amber'}>{humanize(p.kycStatus)}</Badge>], ['Limit level', humanize(p.kycTier)], ['Risk rating', <Badge key="r" tone={p.riskRating === 'HIGH' ? 'red' : p.riskRating === 'MEDIUM' ? 'amber' : 'slate'}>{humanize(p.riskRating)}</Badge>], ['Approved by', d.approvedBy ?? '-'], ['Approved on', fmtDate(p.approvedAt)],
                  ]} /></div>
                  {can('kyc.verify') && !pending && <div className="px-5 pb-4"><Button size="sm" variant="outline" onClick={() => setDialog('kyc')}>Change level or rating</Button></div>}
                </Card>
                {live && (
                  <Card>
                    <CardHeader title="Card payments" icon={<QrCode className="h-[18px] w-[18px]" />} />
                    <div className="px-5 pb-4 text-sm text-ink-600">
                      <p>{p.merchant ? <>This customer <b>can accept</b> Tatmaq QR card payments, and receives them into their own account.</> : 'This customer cannot accept QR card payments.'}</p>
                      {can('cards.merchants') && <div className="mt-3"><Button size="sm" variant={p.merchant ? 'outline' : 'primary'} onClick={() => setDialog(p.merchant ? 'merchant-off' : 'merchant-on')}>{p.merchant ? 'Stop accepting payments' : 'Allow to accept payments'}</Button></div>}
                    </div>
                  </Card>
                )}
              </div>

              <div className="space-y-5 lg:col-span-2">
                <Card>
                  <CardHeader title="Documents" action={can('customers.manage') && <Button size="sm" variant="outline" icon={<Upload className="h-4 w-4" />} onClick={() => setDialog('document')}>Add document</Button>} />
                  <DataTable rowKey={(x: any) => x.id} rows={d.documents} empty={<p className="px-5 pb-5 text-sm text-ink-400">No documents uploaded.</p>} columns={[
                    { key: 'k', header: 'Document', render: (x: any) => <div><p className="font-bold">{docLabel(x.kind)}</p><p className="max-w-[260px] truncate text-xs text-ink-400">{x.filename}</p></div> },
                    { key: 'd', header: 'Added', hideOnMobile: true, render: (x: any) => fmtDate(x.createdAt) },
                    { key: 'a', header: '', align: 'right', render: (x: any) => <FileButton path={`/admin/documents/${x.id}/download`} label="Open" variant="ghost" /> },
                  ]} />
                </Card>

                {d.accounts.length > 0 && (
                  <Card>
                    <CardHeader title="Accounts" subtitle="Open one to see its activity and statements" />
                    <DataTable rowKey={(a: any) => a.id} rows={d.accounts} onRowClick={(a: any) => setOpenAccount(a.id)} columns={[
                      { key: 'n', header: 'Account', render: (a: any) => <div><p className="font-bold">{a.nickname ?? humanize(a.category)}</p><p className="text-xs text-ink-400">{a.accountNumber} · {a.currency}</p></div> },
                      { key: 's', header: 'Status', render: (a: any) => <StatusBadge status={a.status} /> },
                      { key: 'l', header: 'Balance', align: 'right', render: (a: any) => <Amount minor={a.ledger} currency={a.currency} className="font-bold" /> },
                      { key: 'h', header: 'On hold', align: 'right', hideOnMobile: true, render: (a: any) => fmtMoney(a.holds, a.currency) },
                    ]} />
                  </Card>
                )}

                {d.loans.length > 0 && (
                  <Card>
                    <CardHeader title="Loans" />
                    <DataTable rowKey={(l: any) => l.id} rows={d.loans} columns={[
                      { key: 'r', header: 'Loan', render: (l: any) => <Link to={`/admin/loans/${l.id}`} className="font-bold text-brand-700 hover:underline">{l.reference}</Link> },
                      { key: 'o', header: 'Outstanding', align: 'right', render: (l: any) => fmtMoney(l.principalOutstanding, l.currency) },
                      { key: 'b', header: 'Arrears', render: (l: any) => (l.daysPastDue ? <Badge tone="red">{l.daysPastDue} days</Badge> : <Badge tone="green">Current</Badge>) },
                      { key: 's', header: 'Status', render: (l: any) => <StatusBadge status={l.status} /> },
                    ]} />
                  </Card>
                )}

                {d.deposits.length > 0 && (
                  <Card>
                    <CardHeader title="Recent deposits" />
                    <DataTable rowKey={(x: any) => x.id} dense rows={d.deposits} columns={[
                      { key: 'r', header: 'Reference', render: (x: any) => x.reference }, { key: 'c', header: 'Channel', hideOnMobile: true, render: (x: any) => humanize(x.channel) },
                      { key: 'a', header: 'Amount', align: 'right', render: (x: any) => fmtMoney(x.amount, x.currency) }, { key: 's', header: 'Status', render: (x: any) => <StatusBadge status={x.status} /> },
                    ]} />
                  </Card>
                )}

                {d.alerts.length > 0 && <Card><CardHeader title="Compliance alerts" /><ul className="divide-y divide-ink-100">{d.alerts.map((a: any) => <li key={a.id} className="flex items-center justify-between px-5 py-3 text-sm"><span className="font-semibold">{humanize(a.rule_code)}</span><span className="flex items-center gap-2"><StatusBadge status={a.severity} /><StatusBadge status={a.status} /><span className="text-xs text-ink-400">{fmtDate(a.created_at)}</span></span></li>)}</ul></Card>}
              </div>
            </div>

            {openAccount !== null && <AccountView id={openAccount} onClose={() => setOpenAccount(null)} />}
            {dialog === 'kyc' && <KycModal id={p.id} current={p} documents={d.documents} onClose={() => setDialog(null)} />}
            {dialog === 'document' && <DocumentModal id={p.id} onClose={() => setDialog(null)} />}
            {dialog === 'approve' && <ApproveModal id={p.id} requested={p.employment?.requestedCurrencies ?? ['USD']} verified={p.kycStatus === 'VERIFIED'} onClose={() => setDialog(null)} />}
            <ReasonModal open={dialog === 'reject'} onClose={() => setDialog(null)} title="Reject this application" label="Reason, shown to the applicant" min={5} confirmLabel="Reject application" danger success="Application rejected" onConfirm={(reason) => post(`/admin/customers/${p.id}/reject`, { reason })} />
            <ReasonModal open={dialog === 'merchant-on'} onClose={() => setDialog(null)} title="Allow this customer to accept card payments" label="Why is this customer a merchant? (for example: registered tuck shop, Mbare market)" min={5} confirmLabel="Allow" success="This customer can now accept QR card payments" onConfirm={(reason) => post(`/admin/customers/${p.id}/merchant`, { enabled: true, reason })} />
            <ReasonModal open={dialog === 'merchant-off'} onClose={() => setDialog(null)} title="Stop this customer accepting card payments" label="Reason" min={5} confirmLabel="Stop" danger success="Card payments switched off for this customer" onConfirm={(reason) => post(`/admin/customers/${p.id}/merchant`, { enabled: false, reason })} />
            {(dialog === 'restrict' || dialog === 'status') && <StatusModal id={p.id} mode={dialog} onClose={() => setDialog(null)} />}
          </>
        );
      }}
    </Async>
  );
}

function KycModal({ id, current, documents, onClose }: { id: number; current: any; documents: any[]; onClose: () => void }) {
  const hasId = documents.some((x) => ['KYC_ID', 'KYC_PASSPORT'].includes(x.kind));
  const hasResidence = documents.some((x) => x.kind === 'PROOF_OF_RESIDENCE');
  const [tier, setTier] = useState(current.kycTier !== 'TIER1' ? current.kycTier : hasResidence ? 'TIER2' : 'TIER1');
  const [risk, setRisk] = useState(current.riskRating ?? 'LOW');
  const [notes, setNotes] = useState('');
  const missingResidence = tier !== 'TIER1' && !hasResidence;
  const save = useAction(() => post(`/admin/customers/${id}/kyc`, { tier, riskRating: risk, notes: notes || undefined }), { success: 'Verification recorded', onSuccess: onClose });
  return (
    <Modal open onClose={onClose} title="Record verification" footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button loading={save.busy} disabled={!hasId || missingResidence} onClick={() => save.run()}>Save</Button></>}>
      <div className="space-y-4">
        <Banner tone="info">Compare the uploaded ID with the name, number and date of birth on the application. The level sets the customer's limits.</Banner>
        {!hasId && <Banner tone="error" title="No identity document on file">Add the customer's ID or passport first, using Add document.</Banner>}
        <Field label="Verification level"><Select value={tier} onChange={(e) => setTier(e.target.value)}><option value="TIER2">Tier 2: ID and proof of residence</option><option value="TIER3">Tier 3: higher limits, full checks</option><option value="BUSINESS">Business: registration checked</option><option value="TIER1">Tier 1: ID seen, basic limits</option></Select></Field>
        {missingResidence && hasId && <Banner tone="warn" title="Proof of residence is missing">Tier 2 and above need a utility bill or lease on file. Add it with Add document, or choose Tier 1 for now.</Banner>}
        <Field label="Risk rating"><Select value={risk} onChange={(e) => setRisk(e.target.value)}><option value="LOW">Low</option><option value="MEDIUM">Medium</option><option value="HIGH">High (one-time codes on every payment)</option></Select></Field>
        <Field label="Notes" optional><Textarea value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
      </div>
    </Modal>
  );
}

function DocumentModal({ id, onClose }: { id: number; onClose: () => void }) {
  const qc = useQueryClient();
  const [kind, setKind] = useState('KYC_ID');
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const send = async (file: File) => {
    setBusy(true);
    try {
      const form = new FormData();
      form.append('kind', kind);
      form.append('file', file);
      await upload(`/admin/customers/${id}/documents`, form);
      toast.success('Document added to the customer file');
      await qc.invalidateQueries();
      onClose();
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open onClose={onClose} title="Add a document to this file" footer={<Button variant="ghost" onClick={onClose}>Close</Button>}>
      <div className="space-y-4">
        <p className="text-sm text-ink-600">Use this when a customer hands over paper documents at the office. Scan or photograph them clearly first.</p>
        <Field label="What is it?"><Select value={kind} onChange={(e) => setKind(e.target.value)}>{['KYC_ID', 'KYC_PASSPORT', 'KYC_PHOTO', 'PROOF_OF_RESIDENCE', 'PAYSLIP', 'BUSINESS_REG', 'LOAN_SUPPORT'].map((k) => <option key={k} value={k}>{docLabel(k)}</option>)}</Select></Field>
        <input ref={input} type="file" accept="image/jpeg,image/png,application/pdf" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) void send(f); e.target.value = ''; }} />
        <Button full loading={busy} icon={<Upload className="h-4 w-4" />} onClick={() => input.current?.click()}>Choose a photo or PDF</Button>
        <p className="text-xs text-ink-400">JPEG, PNG or PDF, up to 4 MB. Stored encrypted, and the upload is recorded against your name.</p>
      </div>
    </Modal>
  );
}

function ApproveModal({ id, requested, verified, onClose }: { id: number; requested: string[]; verified: boolean; onClose: () => void }) {
  const [cur, setCur] = useState<string[]>(requested);
  const toggle = (c: string) => setCur((l) => (l.includes(c) ? l.filter((x) => x !== c) : [...l, c]));
  const save = useAction(() => post<{ accounts?: Array<{ accountNumber: string }>; customerNumber?: string }>(`/admin/customers/${id}/approve`, { currencies: cur }), {
    success: (r) => `Approved. ${r.customerNumber ? `Customer ${r.customerNumber}. ` : ''}${r.accounts?.length ?? 0} account(s) opened.`, onSuccess: onClose,
  });
  return (
    <Modal open onClose={onClose} title="Approve and open accounts" footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button loading={save.busy} disabled={cur.length === 0} onClick={() => save.run()}>Approve</Button></>}>
      <div className="space-y-4">
        {!verified && <Banner tone="warn">This customer's ID is not marked as verified. Verify it first, or the approval may be refused.</Banner>}
        <p className="text-sm text-ink-600">A permanent customer number and one account number per currency are created now. The customer is told by SMS and sets their PIN at next sign-in.</p>
        <div className="flex gap-6"><Checkbox checked={cur.includes('USD')} onChange={() => toggle('USD')}>US dollars account</Checkbox><Checkbox checked={cur.includes('ZWG')} onChange={() => toggle('ZWG')}>ZiG account</Checkbox></div>
      </div>
    </Modal>
  );
}

function StatusModal({ id, mode, onClose }: { id: number; mode: 'restrict' | 'status'; onClose: () => void }) {
  const qc = useQueryClient();
  const options = mode === 'restrict' ? [['SUSPENDED', 'Suspend: no money in or out'], ['RESTRICTED', 'Restrict: money can come in but not go out']] : [['ACTIVE', 'Reinstate (needs a second approver)'], ['CLOSED', 'Close the customer (needs a second approver)']];
  const [status, setStatus] = useState(options[0]![0]!);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const go = async () => {
    setBusy(true);
    setError('');
    try {
      const r = await post<{ applied: boolean }>(`/admin/customers/${id}/status`, { status, reason });
      toast.success(r.applied ? 'Status changed now' : 'Sent for approval. It takes effect once a second person approves.');
      await qc.invalidateQueries();
      onClose();
    } catch (e) { setError(errMsg(e)); } finally { setBusy(false); }
  };
  return (
    <Modal open onClose={onClose} title="Change customer status" footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant={status === 'SUSPENDED' || status === 'CLOSED' ? 'danger' : 'primary'} loading={busy} disabled={reason.trim().length < 5} onClick={go}>Apply</Button></>}>
      <div className="space-y-4">
        <Field label="New status"><Select value={status} onChange={(e) => setStatus(e.target.value)}>{options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select></Field>
        <Field label="Reason (recorded in the audit trail)"><Textarea value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        {mode === 'restrict' && <Banner tone="info">Protective actions apply immediately. Lifting them later needs a second person.</Banner>}
        {error && <Banner tone="error">{error}</Banner>}
      </div>
    </Modal>
  );
}
