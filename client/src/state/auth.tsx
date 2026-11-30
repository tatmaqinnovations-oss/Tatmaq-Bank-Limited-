import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { get, post, setCsrf } from '../lib/api';

export interface Me {
  authenticated: boolean;
  csrf?: string;
  user?: { id: number; kind: 'CUSTOMER' | 'STAFF'; username: string; status: string; mustChangePassword: boolean; hasPin: boolean; phone: string | null; email: string | null };
  actor?: { kind: 'CUSTOMER' | 'STAFF'; label: string; roles: string[]; permissions: string[] };
  profile?: any;
  unreadNotifications?: number;
  businessDate?: string;
  mode?: string;
}

export type Mode = 'SIMULATION' | 'SETUP' | 'PRODUCTION';

export interface PublicConfig {
  name: string;
  /** False while the deployment cannot serve people (nothing set up yet, database unreachable...). `state` and `message` say why. */
  ready: boolean;
  /** The database is ready but nobody can sign in yet: the web app shows the first-run setup. */
  setupRequired?: boolean;
  state?: string;
  message?: string;
  mode: Mode;
  simulation: boolean;
  businessDate: string;
  notice: string | null;
  registrationOpen: boolean;
  /** Without an SMS provider one-time codes arrive by email, so registration must collect an address. */
  emailRequired: boolean;
  /** Who Tatmaq is, as far as the go-live record says so. A licence, deposit protection and contact details appear only once they are recorded. */
  institution: {
    legalName: string;
    licence: { type: string; description: string; reference: string } | null;
    depositProtection: boolean;
    depositsKeptApart: boolean;
    contact: { email: string | null; phone: string | null; address: string | null; hours: string | null; whatsapp: string | null };
    dataProtectionOfficer: string | null;
    dataControllerLicence: string | null;
  };
  features: { moneyMovement: boolean; cards: boolean; /** QR card payments are switched on and customer money is open. */ qrPayments: boolean; loans: boolean };
  adapters: { payments: { settlement: 'SIMULATED' | 'MANUAL' | 'PARTNER'; name: string }; messaging: { name: string } };
  demo: { password: string; pin: string; customers: Array<{ label: string; identifier: string }>; staff: Array<{ label: string; identifier: string }> } | null;
}

interface Ctx {
  me: Me | null;
  config: PublicConfig | null;
  loading: boolean;
  refresh: () => Promise<Me>;
  reloadConfig: () => Promise<PublicConfig | null>;
  signOut: () => Promise<void>;
  can: (permission: string) => boolean;
  isStaff: boolean;
  isCustomer: boolean;
}

const AuthContext = createContext<Ctx | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<Me | null>(null);
  const [config, setConfig] = useState<PublicConfig | null>(null);
  const [loading, setLoading] = useState(true);
  const qc = useQueryClient();

  const refresh = useCallback(async () => {
    const m = await get<Me>('/auth/me');
    if (m.csrf) setCsrf(m.csrf);
    setMe(m);
    return m;
  }, []);

  const reloadConfig = useCallback(async () => {
    try {
      const c = await get<PublicConfig>('/public/config');
      setConfig(c);
      return c;
    } catch {
      setConfig(null);
      return null;
    }
  }, []);

  useEffect(() => {
    // Until the deployment is ready there is no session to look up: every other endpoint would answer 503.
    reloadConfig()
      .then((c) => (c && c.ready === false ? setMe({ authenticated: false }) : refresh().catch(() => setMe({ authenticated: false }))))
      .finally(() => setLoading(false));
  }, [refresh, reloadConfig]);

  const signOut = useCallback(async () => {
    try { await post('/auth/logout'); } catch { /* already signed out */ }
    setCsrf('');
    qc.clear();
    setMe({ authenticated: false });
  }, [qc]);

  const value = useMemo<Ctx>(() => {
    const perms = new Set(me?.actor?.permissions ?? []);
    return {
      me, config, loading, refresh, reloadConfig, signOut,
      can: (p) => perms.has('*') || perms.has(p),
      isStaff: me?.actor?.kind === 'STAFF',
      isCustomer: me?.actor?.kind === 'CUSTOMER',
    };
  }, [me, config, loading, refresh, reloadConfig, signOut]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): Ctx {
  const c = useContext(AuthContext);
  if (!c) throw new Error('useAuth must be used inside AuthProvider');
  return c;
}
