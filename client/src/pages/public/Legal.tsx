import { useQuery } from '@tanstack/react-query';
import { Download } from 'lucide-react';
import { get } from '../../lib/api';
import { Badge, Banner, Card } from '../../components/ui';
import { Async, FileButton } from '../../components/shared';
import { PublicShell } from '../../components/layout';

interface LegalDoc { slug: string; title: string; version: string; status: string; intro: string; sections: Array<{ heading: string; paragraphs: string[] }> }

/** "8. Loans" becomes "loans": a stable address for each section, so a link can point at the exact clause. */
const anchor = (heading: string) => heading.replace(/^\d+\.\s*/, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

/** The customer terms and the privacy notice, readable by anyone before they register. */
export function LegalPage({ slug }: { slug: 'terms' | 'privacy' }) {
  const q = useQuery({ queryKey: ['legal', slug], queryFn: () => get<LegalDoc>(`/public/legal/${slug}`) });
  return (
    <PublicShell size="reading">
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
              <nav aria-label="In this document" className="rounded-xl bg-ink-50 p-4">
                <p className="text-xs font-bold uppercase tracking-widest text-ink-400">In this document</p>
                <ol className="mt-2 grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
                  {d.sections.map((s) => <li key={s.heading}><a href={`#${anchor(s.heading)}`} className="text-brand-700 hover:underline">{s.heading}</a></li>)}
                </ol>
              </nav>
              {d.sections.map((s) => (
                <section key={s.heading} id={anchor(s.heading)} className="scroll-mt-24">
                  <h2 className="text-lg font-extrabold">{s.heading}</h2>
                  {s.paragraphs.map((p, i) => <p key={i} className="mt-2 text-sm leading-relaxed text-ink-600">{p}</p>)}
                </section>
              ))}
            </Card>
            <p className="mt-4 flex items-center gap-2 text-xs text-ink-400">{d.status.includes('DRAFT') && <Badge tone="amber">Draft</Badge>} Questions about this document? Ask us in the app or at our office, in English, ChiShona or isiNdebele.</p>
          </article>
        )}
      </Async>
    </PublicShell>
  );
}
