/**
 * @file test/unit/sign-out-of-node.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The sign-out a page of the node makes for an app (src/static/app-frame-core.js
 *   signOutOfNode, used by the isolated frame's page and by /app-silent.html?mode=logout): it names this
 *   browser's push address to the node and drops the browser's subscription, and it signs out whatever
 *   the browser's service worker does (security review, item 32.1).
 * @usage cd aimeat && pnpm exec vitest run test/unit/sign-out-of-node.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (security review, item 32.1).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// @ts-expect-error a browser module the node serves as it is, with no declaration file
import { signOutOfNode } from '../../src/static/app-frame-core.js';

const ADDRESS = 'https://push.test/device-1';
const order: string[] = [];
let sent: { url: string; body: unknown; credentials: string } | null = null;

function browser(registration: unknown, ended: boolean | null): void {
  vi.stubGlobal('navigator', registration === undefined ? {} : { serviceWorker: { getRegistration: () => registration } });
  vi.stubGlobal('fetch', async (url: string, init: { body?: string; credentials: string }) => {
    order.push('revoke');
    sent = { url, body: init.body ? JSON.parse(init.body) : undefined, credentials: init.credentials };
    return { json: async () => ({ ok: true, data: { revoked: true, push_device_ended: ended } }) };
  });
}
const subscribed = () => Promise.resolve({
  pushManager: { getSubscription: async () => ({ endpoint: ADDRESS, unsubscribe: async () => { order.push('unsubscribe'); return true; } }) },
});

beforeEach(() => { order.length = 0; sent = null; vi.spyOn(console, 'warn').mockImplementation(() => {}); });
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers(); });

describe('signOutOfNode', () => {
  it('names the browser in the sign-out request, then drops the subscription', async () => {
    browser(subscribed(), true);
    await signOutOfNode();
    expect(sent).toEqual({ url: '/v1/auth/revoke', body: { push_endpoint: ADDRESS }, credentials: 'include' });
    expect(order).toEqual(['revoke', 'unsubscribe']);
  });

  it('keeps the subscription when another account uses it', async () => {
    browser(subscribed(), false);
    await signOutOfNode();
    expect(order).toEqual(['revoke']);
  });

  it.each([
    ['has no service workers', () => undefined],
    ['has no registration', () => Promise.resolve(undefined)],
    ['refuses to say', () => Promise.reject(new Error('blocked'))],
  ])('signs out in a browser that %s', async (_name, registration) => {
    browser(registration(), null);
    await signOutOfNode();
    expect(sent).toMatchObject({ url: '/v1/auth/revoke', body: undefined });
  });

  it('signs out though the service worker never answers', async () => {
    vi.useFakeTimers();
    browser(new Promise(() => {}), null);
    const done = signOutOfNode();
    await vi.advanceTimersByTimeAsync(1500);
    await done;
    expect(order).toEqual(['revoke']);
  });
});
