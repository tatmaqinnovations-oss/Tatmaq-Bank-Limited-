import { Link } from 'react-router-dom';
import { AtSign, Building2, Clock, FileText, LifeBuoy, Phone, Smartphone } from 'lucide-react';
import { useAuth } from '../../state/auth';
import { Card, PageHeader } from '../../components/ui';
import { PublicShell } from '../../components/layout';

/**
 * How complaints are handled, in the words and numbers the Reserve Bank's Consumer Protection Framework requires: written acknowledgement within
 * 48 hours, a named officer, an answer within 10 working days, updates every 7 days, and the way to take the matter further. Contact details
 * appear only once they have been filled in, so the page never shows an address or number that is not real.
 */
export function ComplaintsInfoPage() {
  const { config, me } = useAuth();
  const contact = config?.institution.contact;
  const signedIn = !!me?.authenticated && me.actor?.kind === 'CUSTOMER';
  const channels: Array<{ icon: typeof Phone; title: string; body: string; href?: string }> = [
    { icon: Smartphone, title: 'In the app', body: signedIn ? 'Open Help and complaints and tell us what happened.' : 'Sign in, open Help and complaints and tell us what happened. It is the fastest way, and you can follow it step by step.' },
    { icon: Building2, title: 'At our office', body: contact?.address ? `${contact.address}.${contact.hours ? ` ${contact.hours}.` : ''} Ask for the customer service officer, who writes your complaint down with you.` : 'Ask for the customer service officer at our office, who writes your complaint down with you. Our address and opening hours are in the app.' },
    ...(contact?.phone ? [{ icon: Phone, title: 'By phone', body: `Call ${contact.phone}. We write your complaint down and give you a reference number.`, href: `tel:${contact.phone.replace(/\s+/g, '')}` }] : []),
    ...(contact?.email ? [{ icon: AtSign, title: 'By email or letter', body: `Write to ${contact.email} with your name, your customer number and what happened.`, href: `mailto:${contact.email}` }] : []),
  ];
  const steps: Array<[string, string]> = [
    ['At once', 'We send you a written acknowledgement with a reference number. By law it can never take more than 48 hours.'],
    ['A named officer', 'We tell you who is handling your complaint, so you always know who to ask for.'],
    ['Within 10 working days', 'We investigate fairly and tell you our answer in writing, with what we found and what we have done.'],
    ['If it takes longer', 'We tell you why, and we update you at least every 7 days until it is answered.'],
  ];
  return (
    <PublicShell size="reading">
      <PageHeader title="How we handle complaints" subtitle="If something has gone wrong, we want to know, and we will put it right where we can. Complaining is free, and it never counts against you." />
      <div className="space-y-5">
        <Card className="p-6">
          <h2 className="text-lg font-extrabold">How to complain</h2>
          <p className="mt-1 text-sm text-ink-500">Any of these works, and you may use whichever suits you. You can speak to us in English, ChiShona or isiNdebele.</p>
          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            {channels.map((c) => (
              <div key={c.title} className="flex gap-3 rounded-xl border border-ink-100 p-4">
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-brand-50 text-brand-700"><c.icon className="h-5 w-5" /></span>
                <div className="min-w-0"><p className="font-bold">{c.title}</p><p className="mt-0.5 text-sm text-ink-500">{c.href ? <a href={c.href} className="font-semibold text-brand-700 hover:underline">{c.body}</a> : c.body}</p></div>
              </div>
            ))}
          </div>
          <div className="mt-4 text-center">
            {signedIn
              ? <Link to="/app/complaints" className="inline-flex items-center gap-2 rounded-xl bg-brand-700 px-5 py-2.5 text-sm font-bold text-white hover:bg-brand-800"><LifeBuoy className="h-4 w-4" /> Make a complaint</Link>
              : <Link to="/login" className="inline-flex items-center gap-2 rounded-xl bg-brand-700 px-5 py-2.5 text-sm font-bold text-white hover:bg-brand-800"><LifeBuoy className="h-4 w-4" /> Sign in to make a complaint</Link>}
          </div>
        </Card>

        <Card className="p-6">
          <h2 className="flex items-center gap-2 text-lg font-extrabold"><Clock className="h-5 w-5 text-brand-700" /> What we promise</h2>
          <ol className="mt-4 space-y-4">
            {steps.map(([t, b], i) => (
              <li key={t} className="flex gap-4">
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-brand-700 text-sm font-extrabold text-white">{i + 1}</span>
                <div><p className="font-bold">{t}</p><p className="text-sm text-ink-500">{b}</p></div>
              </li>
            ))}
          </ol>
        </Card>

        <Card className="p-6">
          <h2 className="flex items-center gap-2 text-lg font-extrabold"><FileText className="h-5 w-5 text-brand-700" /> If you are not satisfied</h2>
          <p className="mt-2 text-sm text-ink-600">You can take your complaint to the <b>Reserve Bank of Zimbabwe</b>, which supervises microfinance institutions. Address it to the <b>Director, Bank Supervision Division, Reserve Bank of Zimbabwe, 80 Samora Machel Avenue, Harare</b> (rbz.co.zw), for an out-of-court settlement. You may also use any other body the law gives you, or go to the courts. We will give you the details of whichever you choose, and we will cooperate fully with any investigation.</p>
          <p className="mt-3 text-sm text-ink-600">Please keep the reference number we gave you, and a copy of anything you send us.</p>
        </Card>

        <p className="text-center text-xs text-ink-400">Never write your PIN or password in a complaint, and never tell it to anyone, including staff. We will never ask for it.</p>
      </div>
    </PublicShell>
  );
}
