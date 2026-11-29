export class ApiError extends Error {
  status: number;
  code: string;
  details?: Record<string, string> & { [k: string]: unknown };
  requestId?: string;
  constructor(status: number, code: string, message: string, details?: any, requestId?: string) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
    this.requestId = requestId;
  }
}

let csrf = '';
export const setCsrf = (token: string) => {
  csrf = token;
};

export const newIdempotencyKey = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}-${Math.random().toString(16).slice(2)}`);

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

async function request(method: Method, path: string, body?: unknown, idempotencyKey?: string): Promise<Response> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (body !== undefined && !(body instanceof FormData)) headers['Content-Type'] = 'application/json';
  if (method !== 'GET' && csrf) headers['x-csrf-token'] = csrf;
  if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
  return fetch(`/api${path}`, {
    method,
    headers,
    credentials: 'same-origin',
    body: body === undefined ? undefined : body instanceof FormData ? body : JSON.stringify(body),
  });
}

async function fail(res: Response): Promise<never> {
  let payload: any = null;
  try {
    payload = await res.json();
  } catch {
    /* not JSON */
  }
  const e = payload?.error;
  throw new ApiError(res.status, e?.code ?? 'ERROR', e?.message ?? `Request failed (${res.status})`, e?.details, e?.requestId);
}

export async function api<T = any>(method: Method, path: string, body?: unknown, opts: { idempotencyKey?: string } = {}): Promise<T> {
  const res = await request(method, path, body, opts.idempotencyKey);
  if (!res.ok) return fail(res);
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

export const get = <T = any>(path: string) => api<T>('GET', path);
export const post = <T = any>(path: string, body?: unknown, idempotencyKey?: string) => api<T>('POST', path, body ?? {}, { idempotencyKey });
export const put = <T = any>(path: string, body?: unknown) => api<T>('PUT', path, body ?? {});
export const patch = <T = any>(path: string, body?: unknown) => api<T>('PATCH', path, body ?? {});
export const del = <T = any>(path: string) => api<T>('DELETE', path);

export async function upload<T = any>(path: string, form: FormData): Promise<T> {
  const res = await request('POST', path, form);
  if (!res.ok) return fail(res);
  return (await res.json()) as T;
}

/** Downloads a PDF/CSV through the authenticated API and either opens it or saves it. */
export async function openFile(path: string, opts: { download?: boolean; filename?: string } = {}) {
  const res = await request('GET', path);
  if (!res.ok) return fail(res);
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const cd = res.headers.get('content-disposition') ?? '';
  const name = opts.filename ?? cd.match(/filename="([^"]+)"/)?.[1] ?? 'document';
  if (opts.download || !blob.type.includes('pdf')) {
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.click();
  } else {
    window.open(url, '_blank', 'noopener');
  }
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
