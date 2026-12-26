/**
 * @file use-another-account.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description "Use another account" on the agent connect pages signs out as Log out does (security
 *   review portion 55): this browser's notifications end, and nothing the node's address keeps of the
 *   person stays for the next one. Runs public/js/sign-in-return.js with the sign-out module it loads
 *   (src/static/app-frame-core.js), on a browser the test answers for.
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/use-another-account.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-26 — The person's unsent message goes too (Jouni, 2026-12-26).
 *   v1.0.0 — 2026-12-25 — Initial (security review portion 55).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const core = vi.hoisted(() => ({ missing: false }));
vi.mock('/app-frame-core.js', async () => {
  if (core.missing) throw new Error('404');
  // @ts-expect-error a browser module the node serves as it is, with no declaration file
  return import('../../src/static/app-frame-core.js');
});

const PATH = '/v1/oauth/consent?client_id=c';
const store = new Map<string, string>();
let went = '';
let calls: Array<{ url: string; init: any }> = [];
let dropped = false;

beforeEach(() => {
  vi.resetModules();
  store.clear(); went = ''; calls = []; dropped = false; core.missing = false;
  for (const [k, v] of Object.entries({
    aimeat_session: '{"owner":"alice"}', aimeat_owner_key: 'k', aimeat_last_identity: '{"owner":"alice"}',
    'aimeat.private.inbox.alice@n1': 'the messages of alice', 'aimeat-lang': 'fi',
  })) store.set(k, v);
  vi.stubGlobal('localStorage', {
    get length() { return store.size; }, key: (i: number) => [...store.keys()][i] ?? null,
    getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); }, removeItem: (k: string) => { store.delete(k); },
  });
  vi.stubGlobal('location', { origin: 'https://node.test', replace: (to: string) => { went = to; } });
  vi.stubGlobal('navigator', { serviceWorker: { getRegistration: async () => ({ pushManager: {
    getSubscription: async () => ({ endpoint: 'https://push.test/1', unsubscribe: async () => { dropped = true; return true; } }),
  } }) } });
  vi.stubGlobal('fetch', async (url: string, init: any) => { calls.push({ url, init }); return { json: async () => ({ ok: true, data: { revoked: true, push_device_ended: true } }) }; });
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

// @ts-expect-error a browser module the node serves as it is, with no declaration file
const press = async () => (await import('../../public/js/sign-in-return.js')).useAnotherAccount('the-token', PATH, 'fi');

describe('Use another account', () => {
  it('ends the session and this browser\'s notifications, and keeps nothing of the person', async () => {
    await press();
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe('/v1/auth/revoke');
    expect(calls[0]!.init).toMatchObject({ method: 'POST', credentials: 'include', headers: { Authorization: 'Bearer the-token' } });
    expect(JSON.parse(calls[0]!.init.body ?? '{}'), 'the node is told which device to stop').toEqual({ push_endpoint: 'https://push.test/1' });
    expect(dropped).toBe(true);
    expect([...store.keys()]).toEqual(['aimeat-lang']);
    expect(went).toBe(`/v1/portal?sign_in_return=${encodeURIComponent(PATH)}&lang=fi`);
  });

  it('keeps nothing of the person when the node gives no answer either, and goes on', async () => {
    vi.stubGlobal('fetch', async () => { throw new TypeError('Failed to fetch'); });
    await press();
    expect([...store.keys()]).toEqual(['aimeat-lang']);
    expect(went).toContain('/v1/portal?');
  });

  it.each([false, true])('takes the person\'s unsent message, and leaves another person\'s (sign-out module missing: %s)', async (missing) => {
    core.missing = missing;
    store.set('aimeat_session', '{"owner":"alice","ghii":"alice@n1"}');
    store.set('aimeat.own|alice@n1|aimeat.inbox.draft.c1', 'Alice\'s unsent words');
    store.set('aimeat.own|bob@n1|aimeat.inbox.draft.c1', 'Bob\'s unsent words');
    await press();
    expect([...store.keys()]).toEqual(['aimeat-lang', 'aimeat.own|bob@n1|aimeat.inbox.draft.c1']);
  });

  it('still signs out when the module cannot be loaded', async () => {
    core.missing = true;
    await press();
    expect(calls.map((c) => c.url)).toEqual(['/v1/auth/revoke']);
    expect(store.has('aimeat_session')).toBe(false);
    expect(went).toContain('/v1/portal?');
  });
});
