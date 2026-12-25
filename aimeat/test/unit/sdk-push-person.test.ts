/**
 * @file sdk-push-person.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A browser that receives an app's notifications is one person's device (security review
 *   portion 55). The served library aimeat-push (src/static/sdk-libs/push/index.js) run as the browser
 *   ESM it is, with a push manager and a node the test answers for: another person's sign-in drops the
 *   device, state() answers for the person who is signed in, and the person who turned it on keeps it.
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/sdk-push-person.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (security review portion 55).
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const g = globalThis as any;
const store = new Map<string, string>();
const heard: Record<string, Array<() => void>> = {};
/** The devices the node holds, as (owner, endpoint). */
let rows: Array<{ owner: string; endpoint: string }> = [];
let sub: any = null;
let made = 0;
let session: any = null;

const sessionOf = (owner: string) => ({
  owner, ghii: `${owner}@n1`,
  fetch: async (path: string, opts: any = {}) => {
    if (path === '/v1/push/vapid-key') return { ok: true, data: { vapidPublicKey: 'AQID' } };
    if (opts.method === 'POST') { rows.push({ owner, endpoint: JSON.parse(opts.body).endpoint }); return { ok: true, data: { subscription: { app: 'bob/x.html' } } }; }
    rows = rows.filter((r) => !(r.owner === owner && path.endsWith(encodeURIComponent(r.endpoint))));
    return { ok: true };
  },
});
const emit = (name: string) => { for (const fn of [...(heard[name] ?? [])]) fn(); };
const signIn = (owner: string) => { session = sessionOf(owner); emit('login'); };
const settle = () => new Promise((r) => setTimeout(r, 0));

const pushManager = {
  getSubscription: async () => sub,
  subscribe: async () => {
    const endpoint = `https://push.test/${++made}`;
    sub = {
      endpoint, options: {}, toJSON: () => ({ endpoint, keys: { p256dh: 'p', auth: 'a' } }),
      unsubscribe: async () => { if (sub?.endpoint === endpoint) sub = null; return true; },
    };
    return sub;
  },
};

/** Open the app's page: the library loads anew; the browser keeps its subscription and its storage. */
async function openPage(): Promise<any> {
  vi.resetModules();
  for (const k of Object.keys(heard)) delete heard[k];
  g.window.AIMEAT = { auth: { getSession: () => session, on: (n: string, fn: () => void) => { (heard[n] ??= []).push(fn); } } };
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  await import('../../src/static/sdk-libs/push/index.js');
  return g.window.AIMEAT.push;
}

beforeEach(() => {
  store.clear(); rows = []; sub = null; made = 0; session = null;
  g.window = { AIMEAT: {}, PushManager: class {}, isSecureContext: true, atob: g.atob };
  g.Notification = { permission: 'granted' };
  g.localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); }, removeItem: (k: string) => { store.delete(k); } };
  const registration = { pushManager, active: { scriptURL: 'https://x.apps.node.test/sw.js' } };
  Object.defineProperty(g, 'navigator', { configurable: true, value: { serviceWorker: {
    getRegistration: async () => registration, register: async () => registration, ready: Promise.resolve(registration),
  } } });
});

describe('AIMEAT.push: a device is one person\'s', () => {
  it('another person\'s sign-in drops the device, and state() says off for them', async () => {
    session = sessionOf('alice');
    const push = await openPage();
    expect(await push.enable(session)).toMatchObject({ ok: true, enabled: true });
    expect(await push.state(session)).toMatchObject({ enabled: true });

    signIn('bob');
    expect(await push.state(session)).toMatchObject({ ok: true, enabled: false, endpoint: null });
    expect(sub, 'the browser gave the subscription up, so the node can reach alice here no more').toBe(null);

    // Bob turns his own on: a new device, registered for him alone.
    expect(await push.enable(session)).toMatchObject({ ok: true, endpoint: 'https://push.test/2' });
    expect(rows).toEqual([{ owner: 'alice', endpoint: 'https://push.test/1' }, { owner: 'bob', endpoint: 'https://push.test/2' }]);
    expect(await push.state(session)).toMatchObject({ enabled: true });
  });

  it('the device goes at the sign-in itself, with no call from the app', async () => {
    session = sessionOf('alice');
    await (await openPage()).enable(session);
    signIn('bob');
    await settle(); await settle();
    expect(sub).toBe(null);
  });

  it('the device goes when the page opens with another person signed in', async () => {
    session = sessionOf('alice');
    await (await openPage()).enable(session);
    session = sessionOf('bob');
    const push = await openPage();
    expect(await push.state(session)).toMatchObject({ enabled: false });
    expect(sub).toBe(null);
  });

  it('the same person keeps the device over a sign-in, a reload and a time with nobody signed in', async () => {
    session = sessionOf('alice');
    let push = await openPage();
    await push.enable(session);
    signIn('alice');
    expect(await push.state(session)).toMatchObject({ enabled: true });
    session = null;
    push = await openPage();
    expect(await push.state(null)).toMatchObject({ enabled: true, signedIn: false });
    signIn('alice');
    expect(await push.state(session)).toMatchObject({ enabled: true, endpoint: 'https://push.test/1' });
    expect(await push.disable(session)).toMatchObject({ ok: true, enabled: false, endpoint: 'https://push.test/1' });
    expect(rows).toEqual([]);
    expect(store.size).toBe(0);
  });

  it('a device from before the name was kept becomes the signed-in person\'s, and goes with the next one', async () => {
    await pushManager.subscribe();
    session = sessionOf('alice');
    const push = await openPage();
    expect(await push.state(session)).toMatchObject({ enabled: true });
    signIn('bob');
    expect(await push.state(session)).toMatchObject({ enabled: false });
    expect(sub).toBe(null);
  });
});
