/**
 * @file test/unit/sdk-iam-membership-finish.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description AIMEAT.iam.membership.finish() on the page the card page returned to, when the node
 *   answers that the checkout is not open. It reads the checkout and says what it holds: a member when
 *   it was completed, still completing while another request completes it, and the node's own refusal
 *   when it was cancelled or lapsed. The join panel and the kit's joinRequest say it, and neither
 *   offers the purchase again while the paid one is being completed.
 * @version-history
 *   v1.0.0 - 2026-12-25 - Initial (security review portion 55).
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { installGlobals } from './phaser-stub.mjs';

declare const document: any;
declare const window: any;

const APP = 'alice/club.html';
const BASE = '/v1/apps/alice/club.html';
const CHECKOUT = '/v1/commerce/checkout-sessions/cs-1';

let restore: () => void;
let iam: any;
let atelier: any;
let calls: string[];
let routes: Record<string, () => any>;
let member: boolean;

async function settle() { for (let i = 0; i < 30; i++) await new Promise((r) => setTimeout(r, 0)); }
function mount() { const host = document.createElement('div'); document.body.appendChild(host); return host; }
const refused = (status: string) => ({ ok: false, status: 409, error: { code: 'SESSION_NOT_OPEN', message: `Checkout session is ${status}; only open sessions can change` } });
/** The checkout is not open when the page completes it, and a read says `status`. */
function notOpen(status: string) {
  routes['POST ' + CHECKOUT + '/complete'] = () => refused(status);
  routes['GET ' + CHECKOUT] = () => ({ ok: true, status: 200, data: { session: { id: 'cs-1', status } } });
}

beforeAll(async () => {
  restore = installGlobals({ motion: 'less' });
  const session = {
    jwt: 'test',
    fetch: async (path: string, opts: any = {}) => {
      const key = (opts.method || 'GET').toUpperCase() + ' ' + path;
      calls.push(key);
      return routes[key] ? routes[key]() : { ok: false, status: 404, error: { code: 'NOT_FOUND', message: 'no route ' + key } };
    },
  };
  window.AIMEAT = { auth: { getSession: () => session, on() {}, off() {} } };
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  await import('../../src/static/sdk-libs/iam/index.js');
  iam = window.AIMEAT.iam;
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  atelier = await import('../../src/static/sdk-libs/atelier/members.js');
});
afterAll(() => restore());
afterEach(() => { for (const n of [...document.body.children]) document.body.removeChild(n); });

beforeEach(async () => {
  calls = [];
  member = false;
  const row = () => (member ? { role: 'member', since: '2026-12-25', expires_at: '2027-01-24T00:00:00Z' } : null);
  routes = {
    ['GET ' + BASE + '/members/me']: () => ({ ok: true, data: { isOwner: false, member: row() } }),
    ['GET ' + BASE + '/membership']: () => ({ ok: true, status: 200, data: {
      for_sale: [{ role: 'member', amount: 4900000, currency: 'EUR', days: 30, renews: true, buy_here: true }],
      seller: { display_name: 'Alice' }, guest: { open: false }, me: { is_owner: false, member: row(), subscriptions: [] },
    } }),
  };
  window.history = { state: null, replaceState: (_s: any, _t: string, url: string) => { window.location = new URL(url); } };
  window.location = new URL('https://club.apps.node.example/?aimeat_checkout=cs-1&stripe_session=cs_test_1');
  await iam.init({ app: APP, roles: ['member'] });
});

describe('membership.finish() on a checkout that is not open', () => {
  it('a checkout the node completed itself makes a member', async () => {
    notOpen('completed');
    expect(await iam.membership.finish()).toEqual({ member: true });
  });

  it('a checkout that is still being completed is no member yet, and says so', async () => {
    notOpen('completing');
    const done = await iam.membership.finish();
    expect(done.completing).toBe(true);
    expect(done.member).toBeFalsy();
  });

  it('a cancelled or lapsed checkout throws the refusal of the node with its code', async () => {
    for (const status of ['cancelled', 'expired']) {
      window.location.search = '?aimeat_checkout=cs-1&stripe_session=cs_test_1';
      notOpen(status);
      await expect(iam.membership.finish()).rejects.toMatchObject({
        code: 'SESSION_NOT_OPEN', status: 409, message: `Checkout session is ${status}; only open sessions can change`,
      });
    }
  });

  it('a checkout that cannot be read again throws the refusal and claims nothing', async () => {
    notOpen('completed');
    routes['GET ' + CHECKOUT] = () => ({ ok: false, status: 404, error: { code: 'SESSION_NOT_FOUND', message: 'Checkout session not found: cs-1' } });
    await expect(iam.membership.finish()).rejects.toMatchObject({ code: 'SESSION_NOT_OPEN' });
  });

  it('a purchase this page completes makes a member, and the checkout is not read again', async () => {
    routes['POST ' + CHECKOUT + '/complete'] = () => ({ ok: true, status: 200, data: { session: { id: 'cs-1', status: 'completed' } } });
    expect(await iam.membership.finish()).toEqual({ member: true });
    expect(calls).not.toContain('GET ' + CHECKOUT);
  });
});

describe('the screens on that page', () => {
  it('the join panel says that the payment is being completed and offers no second purchase', async () => {
    notOpen('completing');
    const host = mount();
    iam.JoinPanel({ target: host });
    await settle();
    expect(host.textContent).toContain('Your payment is being completed.');
    expect(host.textContent).not.toContain('Buy membership');
  });

  it('the kit\'s joinRequest says it too, and offers no second purchase', async () => {
    notOpen('completing');
    const host = mount();
    atelier.joinRequest({ target: host, app: APP });
    await settle();
    expect(host.textContent).toContain('Your payment is being completed.');
    expect(host.textContent).not.toContain('Buy membership');
  });

  it('the join panel gives the reason of a purchase that did not go through, and still sells', async () => {
    notOpen('cancelled');
    const host = mount();
    iam.JoinPanel({ target: host });
    await settle();
    expect(host.textContent).toContain('Checkout session is cancelled');
    expect(host.textContent).toContain('Buy membership');
  });

  it('both show the membership when the purchase went through', async () => {
    notOpen('completed');
    member = true;
    const host = mount();
    iam.JoinPanel({ target: host });
    await settle();
    expect(host.textContent).toContain('You are a member until');
  });
});
