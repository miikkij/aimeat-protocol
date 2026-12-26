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
 *   v1.2.0 — 2026-12-26 — The person's unsent message goes with the session (Jouni, 2026-12-26).
 *   v1.1.0 — 2026-12-25 — The app's proof, the node's no, and what the address keeps (security review portion 55).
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

  /** A browser store that lists its keys, as localStorage does. */
  function keeps(entries: Record<string, string>): Map<string, string> {
    const map = new Map(Object.entries(entries));
    vi.stubGlobal('localStorage', {
      get length() { return map.size; }, key: (i: number) => [...map.keys()][i] ?? null,
      getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => { map.set(k, v); }, removeItem: (k: string) => { map.delete(k); },
    });
    return map;
  }
  const HERS = { aimeat_session: '{"jwt":"a"}', aimeat_owner_key: 'k', aimeat_last_identity: '{"owner":"alice"}', 'aimeat.private.inbox-overview.alice@n1': '[]', 'aimeat-lang': 'fi' };

  it('hands the node the app\'s proof, and removes what this address kept of the person', async () => {
    const kept = keeps(HERS);
    browser(undefined, null);
    const proof = { origin: 'https://x.apps.node.test', token: 't' };
    expect(await signOutOfNode({ forApp: proof })).toEqual({ ok: true });
    expect(sent?.body).toEqual({ for_app: proof });
    expect([...kept.keys()]).toEqual(['aimeat-lang']);
  });

  it.each([true, false])('takes the person\'s unsent message with the session, and only when it ended (%s)', async (revoked) => {
    const draft = (who: string) => `aimeat.own|${who}@n1|aimeat.inbox.draft.c1`;
    const kept = keeps({ aimeat_session: '{"owner":"alice","ghii":"alice@n1"}', [draft('alice')]: 'hers', [draft('bob')]: 'his' });
    browser(undefined, null);
    vi.stubGlobal('fetch', async () => ({ json: async () => ({ ok: true, data: { revoked } }) }));
    await signOutOfNode({ forApp: { origin: 'https://x.apps.node.test', token: 't' } });
    expect([...kept.keys()]).toEqual(revoked ? [draft('bob')] : ['aimeat_session', draft('alice'), draft('bob')]);
  });

  it('changes nothing in the browser when the node ended no session', async () => {
    const kept = keeps(HERS);
    browser(subscribed(), null);
    vi.stubGlobal('fetch', async () => ({ json: async () => ({ ok: true, data: { revoked: false, reason: 'app_not_signed_in' } }) }));
    expect(await signOutOfNode({ forApp: { origin: 'https://y.apps.node.test', token: '' } })).toEqual({ ok: false, error: 'confirm' });
    expect(kept.size).toBe(5);
    expect(order).toEqual([]);
  });
});
