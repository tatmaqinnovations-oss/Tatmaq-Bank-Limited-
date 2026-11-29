import { Link } from 'react-router-dom';
import { QrCode } from 'lucide-react';
import { Button, Card } from '../../components/ui';
import { PublicShell } from '../../components/layout';

/**
 * What anyone sees when they scan a Tatmaq card with an ordinary phone camera. It says the same thing whatever the code is and whether or
 * not it belongs to a real card, so it tells a stranger nothing about anyone's card or account.
 */
export function CardLandingPage() {
  return (
    <PublicShell>
      <Card className="mx-auto mt-6 max-w-md p-8 text-center">
        <span className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-brand-50 text-brand-700"><QrCode className="h-7 w-7" /></span>
        <h1 className="mt-4 font-display text-2xl font-bold">This is a Tatmaq Bank card</h1>
        <p className="mt-2 text-sm text-ink-600">If you found it, please return it to any Tatmaq Bank branch. Thank you.</p>
        <div className="mt-6 rounded-xl bg-ink-50 p-4 text-left text-sm text-ink-600">
          <p className="font-semibold text-ink">Is this your card?</p>
          <p className="mt-1">To pay, show it to a Tatmaq merchant and enter your PIN. If it is lost or stolen, sign in and freeze it at once.</p>
        </div>
        <Link to="/login" className="mt-5 block"><Button full variant="outline">Sign in to Tatmaq</Button></Link>
      </Card>
    </PublicShell>
  );
}
