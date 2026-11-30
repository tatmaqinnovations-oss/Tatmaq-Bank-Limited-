import { Link } from 'react-router-dom';
import { Logo } from './ui';
import { DisplayPicker } from './DisplayToggle';
import { useAuth } from '../state/auth';

/**
 * The foot of every public page: one centred column, so it reads the same on a phone and on a wide screen. It says who Tatmaq is and how it is
 * regulated only as far as the go-live record says so, and shows contact details only once they have been filled in.
 */
export function PublicFooter({ tone = 'light' }: { tone?: 'light' | 'plain' }) {
  const { config } = useAuth();
  const inst = config?.institution;
  const contact = inst?.contact;
  const name = inst?.legalName ?? 'Tatmaq Bank Limited';
  const links: Array<[string, string]> = [['/tariff', 'Rates and charges'], ['/terms', 'Terms'], ['/privacy', 'Privacy'], ['/complaints', 'Complaints'], ['/login', 'Sign in']];
  const reach = [contact?.email && { href: `mailto:${contact.email}`, text: contact.email }, contact?.phone && { href: `tel:${contact.phone.replace(/\s+/g, '')}`, text: contact.phone }].filter(Boolean) as Array<{ href: string; text: string }>;
  return (
    <footer className={tone === 'light' ? 'border-t border-ink-100 bg-white' : ''} data-testid="public-footer">
      <div className="mx-auto flex max-w-6xl flex-col items-center gap-5 px-4 py-10 text-center text-sm text-ink-500">
        <Logo size={28} />
        <nav aria-label="Footer" className="flex flex-wrap justify-center gap-x-6 gap-y-2 font-semibold">
          {links.map(([to, label]) => <Link key={to} to={to} className="hover:text-ink">{label}</Link>)}
          {config?.registrationOpen !== false && <Link to="/register" className="hover:text-ink">Open an account</Link>}
        </nav>
        <div className="max-w-2xl space-y-1 text-xs leading-relaxed text-ink-400">
          <p className="font-semibold text-ink-500">{name} · Zimbabwe</p>
          <p>{inst?.licence ? `${name} is ${inst.licence.description} (registration ${inst.licence.reference}). It is not a commercial bank.` : `${name} has not yet been registered or licensed by the Reserve Bank of Zimbabwe. Until it is, it is not a microfinance institution and not a commercial bank.`}</p>
          {contact?.address && <p>{contact.address}</p>}
          {reach.length > 0 && <p className="flex flex-wrap justify-center gap-x-4">{reach.map((r) => <a key={r.href} href={r.href} className="font-semibold text-ink-500 hover:text-ink">{r.text}</a>)}</p>}
          {contact?.hours && <p>{contact.hours}</p>}
        </div>
        <DisplayPicker />
      </div>
    </footer>
  );
}
