/**
 * @file notifications-push-person.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The Notifications page keeps this browser's push subscription registered for the person
 *   who turned it on, and drops it when another person opens the page (security review portion 55).
 *   Runs public/js/services/notifications.js with a push manager and a node the test answers for.
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/notifications-push-person.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (security review portion 55).
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const seen = vi.hoisted(() => ({ who: 'alice@n1' as string | null, posts: [] as Array<[string | null, string, any]> }));
vi.mock('/js/api.js', () => ({
  apiGet: async () => ({ ok: true, data: { vapidPublicKey: 'AQID' } }),
  apiPost: async (path: string, body: any) => { seen.posts.push([seen.who, path, body]); return { ok: true }; },
  apiPut: async () => ({ ok: true }), apiDelete: async () => ({ ok: true }),
}));
vi.mock('/js/services/auth.js', () => ({ getGhii: () => seen.who }));

// @ts-expect-error a browser module the node serves as it is, with no declaration file
const notif = await import('../../public/js/services/notifications.js');
const g = globalThis as any;
const store = new Map<string, string>();
let sub: any = null;

beforeEach(() => {
  store.clear(); seen.posts.length = 0; seen.who = 'alice@n1'; sub = null;
  g.window = { PushManager: class {} };
  g.localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); }, removeItem: (k: string) => { store.delete(k); } };
  const registration = { pushManager: {
    getSubscription: async () => sub,
    subscribe: async () => {
      sub = { endpoint: 'https://push.test/1', toJSON: () => ({ endpoint: 'https://push.test/1', keys: { p256dh: 'p', auth: 'a' } }), unsubscribe: async () => { sub = null; return true; } };
      return sub;
    },
  } };
  Object.defineProperty(g, 'navigator', { configurable: true, value: { serviceWorker: {
    getRegistration: async () => registration, register: async () => registration, ready: Promise.resolve(registration),
  } } });
});

describe('this browser as a push device in the node\'s own pages', () => {
  it('is not registered to another person who opens the page, and is dropped', async () => {
    await notif.subscribeThisBrowser();
    seen.who = 'bob@n1';
    expect(await notif.thisBrowserSubscription()).toBe(null);
    expect(seen.posts.map((p) => p[0]), 'no registration in the name of the next person').toEqual(['alice@n1']);
    expect(sub).toBe(null);
  });

  it('stays the device of the person who turned it on, and is registered again for them', async () => {
    await notif.subscribeThisBrowser();
    expect(await notif.thisBrowserSubscription()).toMatchObject({ endpoint: 'https://push.test/1' });
    expect(seen.posts.map((p) => [p[0], p[1]])).toEqual([['alice@n1', '/v1/push/subscribe'], ['alice@n1', '/v1/push/subscribe']]);
  });
});
