import { useQuery } from '@tanstack/react-query';
import { Download } from 'lucide-react';
import { get } from '../../lib/api';
import { Badge, Banner, Card } from '../../components/ui';
import { Async, FileButton } from '../../components/shared';
import { PublicShell } from '../../components/layout';

interface LegalDoc { slug: string; title: string; version: string; status: string; intro: string; sections: Array<{ heading: string; paragraphs: string[] }> }

/** The customer terms and the privacy notice, readable by anyone before they register. */
export function LegalPage({ slug }: { slug: 'terms' | 'privacy' }) {
  const q = useQuery({ queryKey: ['legal', slug], queryFn: () => get<LegalDoc>(`/public/legal/${slug}`) });
  return (
    <PublicShell>
      <Async q={q}>
        {(d) => (
          <article className="mt-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div><h1 className="text-3xl font-extrabold tracking-tight">{d.title}</h1><p className="mt-1 text-sm text-ink-400">Version {d.version}</p></div>
              <FileButton path={`/public/legal/${slug}/pdf`} label="Download PDF" size="md" icon={<Download className="h-4 w-4" />} download filename={`tatmaq-${slug}-${d.version}.pdf`} />
            </div>
            {d.status.includes('DRAFT') && <div className="mt-4"><Banner tone="warn" title={d.status}>This wording is a draft. It will be reviewed and approved by legal counsel before Tatmaq handles real customers.</Banner></div>}
            <Card className="mt-5 space-y-6 p-6 sm:p-8">
              <p className="text-ink-700">{d.intro}</p>
              {d.sections.map((s) => (
                <section key={s.heading}>
                  <h2 className="text-lg font-extrabold">{s.heading}</h2>
                  {s.paragraphs.map((p, i) => <p key={i} className="mt-2 text-sm leading-relaxed text-ink-600">{p}</p>)}
                </section>
              ))}
            </Card>
            <p className="mt-4 flex items-center gap-2 text-xs text-ink-400"><Badge tone="amber">Draft</Badge> Questions about these terms? Ask us in the app or at our office.</p>
          </article>
        )}
      </Async>
    </PublicShell>
  );
}
