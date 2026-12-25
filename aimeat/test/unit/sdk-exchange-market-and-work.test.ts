/**
 * @file test/unit/sdk-exchange-market-and-work.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Three promises of AIMEAT.exchange:
 *     - the public market answers a person whose session has ended, and a limit, a server error or a lost
 *       connection stays an error;
 *     - one work order for two startWork() calls at the same moment, and two when the app asks for two;
 *     - update() of an agent-work listing keeps its plans.
 * @version-history
 *   v1.0.0 - 2026-12-25 - Initial (security review portion 56).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Body = Record<string, any>;
let calls: Array<{ key: string; body: Body | undefined }>;
let routes: Record<string, () => unknown>;
let publicReads: string[];
let publicBody: Body;
let exchange: Body;

const MARKET = 'GET /v1/exchange/offerings';
const refused = (code: string) => () => ({ ok: false, error: { code, message: `refused: ${code}` } });

beforeEach(async () => {
  calls = [];
  routes = {};
  publicReads = [];
  publicBody = { ok: true, data: { offerings: [{ offeringId: 'off-1' }], total: 1 } };
  const page: Body = {
    __AIMEAT_SDK_CFG__: { nodeId: 'node.test', baseUrl: 'https://node.test' },
    AIMEAT: { auth: { on() {}, off() {}, getSession: () => ({ jwt: 'test', ghii: 'alice@node.test', fetch: async (path: string, opts: RequestInit = {}) => {
      const key = `${(opts.method ?? 'GET').toUpperCase()} ${path.split('?')[0]}`;
      calls.push({ key, body: opts.body ? JSON.parse(String(opts.body)) as Body : undefined });
      const answer = routes[key];
      if (!answer) throw new Error(`no route ${key}`);
      return answer();
    } }) } },
  };
  vi.stubGlobal('window', page);
  vi.stubGlobal('document', { readyState: 'complete', querySelector: () => null, getElementById: () => null, addEventListener() {}, referrer: '' });
  vi.stubGlobal('location', new URL('https://market.apps.node.test/'));
  vi.stubGlobal('fetch', async (url: string) => {
    publicReads.push(new URL(url).pathname);
    return new Response(JSON.stringify(publicBody), { status: 200, headers: { 'content-type': 'application/json' } });
  });
  vi.resetModules();
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  await import('../../src/static/sdk-libs/exchange/index.js');
  exchange = page.AIMEAT.exchange;
});
afterEach(() => { vi.unstubAllGlobals(); });

describe('the public market with a session that has ended', () => {
  for (const code of ['AUTH_REQUIRED', 'INVALID_TOKEN', 'UNAUTHORIZED', 'FORBIDDEN']) {
    it(`the node answers ${code}: the person reads the market as a visitor`, async () => {
      routes[MARKET] = refused(code);
      expect(await exchange.list({})).toMatchObject({ offerings: [{ offeringId: 'off-1' }] });
      expect(publicReads).toEqual(['/v1/exchange/offerings']);
    });
  }

  for (const code of ['login_required', 'consent_required', 'FEDERATED_SESSION_EXPIRED', 'REFRESH_REVOKED']) {
    it(`the session cannot be renewed (${code}): the person reads the market as a visitor`, async () => {
      routes[MARKET] = () => { throw Object.assign(new Error('the session ended'), { status: 401, code }); };
      expect(await exchange.list({})).toMatchObject({ offerings: [{ offeringId: 'off-1' }] });
    });
  }

  it('a limit and a server error stay errors, and no second read goes out', async () => {
    for (const code of ['RATE_LIMITED', 'INTERNAL_ERROR']) {
      routes[MARKET] = refused(code);
      await expect(exchange.list({})).rejects.toMatchObject({ code });
    }
    expect(publicReads).toEqual([]);
  });

  it('no network, and a renewal that got no answer, stay errors', async () => {
    routes[MARKET] = () => { throw new TypeError('Failed to fetch'); };
    await expect(exchange.list({})).rejects.toThrow('Failed to fetch');
    routes[MARKET] = () => { throw Object.assign(new Error('Session refresh failed'), { status: 502, code: '' }); };
    await expect(exchange.list({})).rejects.toMatchObject({ status: 502 });
    expect(publicReads).toEqual([]);
  });

  it('a session that holds reads with the session, as before', async () => {
    routes[MARKET] = () => ({ ok: true, data: { offerings: [{ offeringId: 'mine' }], total: 1 } });
    expect(await exchange.list({})).toMatchObject({ offerings: [{ offeringId: 'mine' }] });
    expect(publicReads).toEqual([]);
  });
});

describe('startWork', () => {
  const WORK = 'POST /v1/exchange/work';
  let made: number;
  beforeEach(() => {
    made = 0;
    routes[WORK] = () => ({ ok: true, data: { work: { id: `work-${++made}` } } });
  });
  const job = { offeringId: 'off-1', input: { text: 'a report' }, note: 'today' };

  it('two calls at the same moment are one work order', async () => {
    const [a, b] = await Promise.all([exchange.startWork(job), exchange.startWork({ ...job })]);
    expect(a).toEqual({ id: 'work-1' });
    expect(b).toEqual({ id: 'work-1' });
    expect(calls.map(c => c.key)).toEqual([WORK]);
    expect(calls[0]!.body).toEqual({ offering_id: 'off-1', input: { text: 'a report' }, note: 'today' });
  });

  it('another input, and allowDuplicate, are orders of their own', async () => {
    await Promise.all([exchange.startWork(job), exchange.startWork({ ...job, input: { text: 'another' } })]);
    expect(made).toBe(2);
    await Promise.all([exchange.startWork({ ...job, allowDuplicate: true }), exchange.startWork({ ...job, allowDuplicate: true })]);
    expect(made).toBe(4);
    expect(calls.at(-1)!.body, 'the option is for the library, not for the node').not.toHaveProperty('allowDuplicate');
  });

  it('the same order after the first one has ended is a new one, and a refused one can be tried again', async () => {
    await exchange.startWork(job);
    await exchange.startWork(job);
    expect(made).toBe(2);
    routes[WORK] = refused('NO_CONTRACT');
    await expect(exchange.startWork(job)).rejects.toMatchObject({ code: 'NO_CONTRACT' });
    await expect(exchange.startWork(job)).rejects.toMatchObject({ code: 'NO_CONTRACT' });
    expect(calls).toHaveLength(4);
  });
});

describe('update()', () => {
  const LIST = 'POST /v1/exchange/offerings';
  const plans = [{ id: 'ten', model: 'bundle', blockCalls: 10, blockPrice: 9_000_000 }];
  const agentWork = {
    offeringId: 'off-1', kind: 'agent-work', surface: { kind: 'agent-work', agentName: 'bot', taskType: 'report' },
    unit: 'money', basePrice: 1_000_000, currency: 'EUR', title: 'Reports', plans,
  };
  beforeEach(() => { routes[LIST] = () => ({ ok: true, data: { offering: { offeringId: 'off-1' } } }); });

  it('a new title keeps the plans of an agent-work listing', async () => {
    publicBody = { ok: true, data: { offering: agentWork } };
    await exchange.update('off-1', { title: 'Better reports' });
    expect(calls[0]!.body).toMatchObject({ title: 'Better reports', plans, price_money: { amount: 1_000_000, currency: 'EUR' } });
  });

  it('a patch that names plans wins', async () => {
    publicBody = { ok: true, data: { offering: agentWork } };
    await exchange.update('off-1', { plans: [] });
    expect(calls[0]!.body!.plans).toEqual([]);
  });

  it('a listing whose plans come from its source sends none', async () => {
    publicBody = { ok: true, data: { offering: { offeringId: 'off-1', kind: 'ext-action', ext: 'prices', action: 'read', plans, title: 'Prices' } } };
    await exchange.update('off-1', { title: 'Prices now' });
    expect(calls[0]!.body).not.toHaveProperty('plans');
  });
});
