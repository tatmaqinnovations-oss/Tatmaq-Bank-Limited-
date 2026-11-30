import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../src/db/pool';
import { createApp } from '../src/app';
import { Client as HttpClient } from './client';
import { bootstrap, makeCustomer, makeStaff, PASSWORD } from './helpers';

// Its own file on purpose: the counters live in this process's memory and every test client comes from one address,
// so using them up here must not touch the other suites.
let server: Server;
let base: string;

class Client extends HttpClient {
  constructor() {
    super(base);
  }
}

let alice: Awaited<ReturnType<typeof makeCustomer>>;

describe('sign-in rate limit', () => {
  beforeAll(async () => {
    await bootstrap();
    const officer = await makeStaff('Officer', ['BANKING_ADMIN']);
    alice = await makeCustomer('Alice Limit', officer, { tier: 'TIER2' });
    server = createApp().listen(0);
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    await new Promise((r) => server.close(r));
    await pool.end();
  });

  it('never counts successful sign-ins, so a busy branch behind one address is not locked out', async () => {
    const c = new Client();
    await c.signIn('cust1@example.test', alice.userId);
    for (let i = 0; i < 35; i++) {
      const again = await c.call('POST', '/api/auth/login', { identifier: 'cust1@example.test', password: PASSWORD });
      expect(again.status).toBe(200);
      c.csrf = again.data.csrf; // every sign-in starts a fresh session with its own token
    }
  });

  it('stops password guessing from one address after 30 wrong attempts', async () => {
    const c = new Client();
    const statuses: number[] = [];
    for (let i = 0; i < 33; i++) {
      statuses.push((await c.raw('POST', '/api/auth/login', { identifier: `nobody${i}@example.test`, password: 'Wrong-Guess-1' })).status);
    }
    expect(statuses.slice(0, 30).every((s) => s === 401)).toBe(true);
    expect(statuses.slice(30)).toEqual([429, 429, 429]);
    // Even the right password is refused from that address until the window passes.
    expect((await c.raw('POST', '/api/auth/login', { identifier: 'cust1@example.test', password: PASSWORD })).status).toBe(429);
  });
});
