import { useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { FileText, ShieldCheck, Upload } from 'lucide-react';
import { get, upload } from '../../lib/api';
import { docLabel, fmtDate } from '../../lib/format';
import { Banner, Button, Card, CardHeader, DataTable, Empty, Field, PageHeader, Select, toast } from '../../components/ui';
import { Async, FileButton, errMsg } from '../../components/shared';

const LABEL: Record<string, string> = {
  KYC_ID: 'National ID', KYC_PASSPORT: 'Passport', KYC_PHOTO: 'Photo of you holding your ID', PROOF_OF_RESIDENCE: 'Proof of residence (utility bill, lease)', PAYSLIP: 'Payslip or employer letter',
  DEPOSIT_PROOF: 'Proof of a payment', LOAN_SUPPORT: 'Loan supporting document', BUSINESS_REG: 'Business registration', AGREEMENT: 'Loan agreement', STATEMENT: 'Statement', RECEIPT: 'Receipt',
};

export function DocumentsPage() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['documents'], queryFn: () => get<{ documents: any[]; kinds: string[] }>('/me/documents') });
  const [kind, setKind] = useState('KYC_ID');
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  const send = async (file: File) => {
    setBusy(true);
    try {
      const form = new FormData();
      form.append('kind', kind);
      form.append('file', file);
      await upload('/me/documents', form);
      toast.success('Uploaded. Our team will review it.');
      await qc.invalidateQueries();
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <PageHeader title="Documents" subtitle="Upload identity and income documents, and keep your signed agreements and receipts in one place." />
      <div className="grid gap-5 lg:grid-cols-3">
        <Card className="lg:col-span-1">
          <CardHeader title="Upload a document" icon={<Upload className="h-[18px] w-[18px]" />} />
          <Async q={q}>
            {({ kinds }) => (
              <div className="space-y-4 p-5">
                <Field label="What is it?"><Select value={kind} onChange={(e) => setKind(e.target.value)}>{kinds.map((k) => <option key={k} value={k}>{LABEL[k] ?? docLabel(k)}</option>)}</Select></Field>
                <input ref={input} type="file" accept="image/jpeg,image/png,application/pdf" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) void send(f); e.target.value = ''; }} />
                <Button full loading={busy} icon={<Upload className="h-4 w-4" />} onClick={() => input.current?.click()}>Choose a photo or PDF</Button>
                <p className="text-xs text-ink-400">JPEG, PNG or PDF, up to 4 MB. Make sure the whole document is visible and readable.</p>
                <Banner tone="info" title="Stored safely"><span className="flex items-start gap-1.5"><ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" />Documents are encrypted at rest and only staff who need them can open them.</span></Banner>
              </div>
            )}
          </Async>
        </Card>
        <Card className="lg:col-span-2">
          <CardHeader title="Your documents" />
          <Async q={q}>
            {({ documents }) => (
              <DataTable rowKey={(d: any) => d.id} rows={documents} empty={<Empty icon={<FileText className="h-5 w-5" />} title="No documents yet">Upload your ID to get verified.</Empty>} columns={[
                { key: 'k', header: 'Document', render: (d: any) => <div><p className="font-bold">{docLabel(d.kind)}</p><p className="max-w-[220px] truncate text-xs text-ink-400">{d.filename}</p></div> },
                { key: 'd', header: 'Added', hideOnMobile: true, render: (d: any) => fmtDate(d.createdAt) },
                { key: 's', header: 'Size', hideOnMobile: true, render: (d: any) => `${Math.max(1, Math.round(d.size / 1024))} KB` },
                { key: 'a', header: '', align: 'right', render: (d: any) => <FileButton path={`/me/documents/${d.id}/download`} label="Open" variant="ghost" /> },
              ]} />
            )}
          </Async>
        </Card>
      </div>
    </>
  );
}
