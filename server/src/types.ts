export type UserKind = 'CUSTOMER' | 'STAFF';

export interface Actor {
  userId: number;
  kind: UserKind;
  label: string;
  roles: string[];
  permissions: Set<string>;
  customerId?: number;
}

export interface RequestCtx {
  ip?: string;
  userAgent?: string;
  requestId?: string;
  deviceId?: string;
}

export const SYSTEM_ACTOR: Actor = {
  userId: 0,
  kind: 'STAFF',
  label: 'SYSTEM',
  roles: ['SYSTEM'],
  permissions: new Set(['*']),
};

export const NO_CTX: RequestCtx = {};
