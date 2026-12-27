/**
 * @file test/unit/extension-caller-app.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description ctx.caller.app (services/extension/invoke.ts): the hosted app an app grant's call came
 *   from, read from the grant record, on a real storage through the real invoke sequence. The sandbox
 *   run is replaced by a recorder of the ctx.caller it is handed, which crosses into the VM whole
 *   (runtime.ts __callerJson).
 *
 *   Audit finding F-ba3dfaa0e2: an extension that lets only its own page approve something could not
 *   tell that page from any other app of the same owner holding ext:invoke, because nothing in
 *   ctx.caller named the app.
 *
 *   FAIL FIRST, 2026-12-20: every test but the last was red on the code before the change (ctx.caller
 *   had no `app` key at all, so the app grant's case read undefined and every null case read
 *   undefined too). The last one asserts what stays the same and was green before and after.
 * @usage cd aimeat && pnpm exec vitest run test/unit/extension-caller-app.test.ts
 * @version-history
 *   2026-12-25 — Whose extension a plain name is when an app calls it for a visitor.
 *   2026-12-20 — Initial (wish wish-lis-osa-n-kee-mik-sovellus-sit-kutsuu-ctx-caller-app).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

// What the script would see: the ctx.caller each run is handed.
const seen: Array<Record<string, unknown>> = [];
vi.mock('../../src/services/extension/runtime.js', async (importOriginal) => {
  const real = await importOriginal<Record<string, unknown>>();
  return {
    ...real,
    executeExtensionAction: async (_script: string, ctx: { caller: Record<string, unknown> }) => {
      seen.push(JSON.parse(JSON.stringify(ctx.caller)) as Record<string, unknown>);
      return { done: true };
    },
  };
});

const { SqliteStorage } = await import('../../src/storage/providers/sqlite/index.js');
const { loadConfig } = await import('../../src/config.js');
const { invokeExtensionAction } = await import('../../src/services/extension/invoke.js');
const { applyExtensionDecision } = await import('../../src/services/publish-decisions/internal/apply-extension-decision.js');
const { memoryValueDigest } = await import('../../src/services/publish-requests/store.js');
type Caller = import('../../src/services/extension/invoke.js').ExtensionInvokeCaller;
type InvokeArgs = import('../../src/services/extension/invoke.js').ExtensionInvokeArgs;

const NODE = 'n';
const ALICE = `alice@${NODE}`;
const SCRIPT = 'export default async (ctx) => ({ app: ctx.caller.app });';
const extension = () => ({
  name: 'tuki', version: '1.0.0', description: 'd', author: 'alice', status: 'active', requiredApis: [],
  actions: [
    { id: 'approve', method: 'POST', path: '/approve', inputSchema: {}, outputSchema: {}, scriptContent: SCRIPT, public: true },
    { id: 'decide', method: 'POST', path: '/decide', inputSchema: {}, outputSchema: {}, scriptContent: SCRIPT, decision: 'person' },
  ],
  // The app the extension gates, which a party signs in to.
  config: { app: 'alice/tuki.html' },
  limits: { memoryMb: 16, timeoutMs: 5000, maxApiCalls: 100 }, federation: { advertise: false, capabilities: [] },
  installedBy: 'alice', installedAt: new Date().toISOString(),
});
const grant = (grantId: string, app: string, extra: Record<string, unknown> = {}) => ({
  grantId, app, appName: app, appOrigin: 'https://alice.apps.n.test', owner: 'alice', gaii: ALICE,
  scopes: ['ext:invoke'], refreshTokenHash: null, createdAt: new Date().toISOString(), lastUsedAt: null, revoked: false, ...extra,
});

let storage: InstanceType<typeof SqliteStorage>;
const config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://n.test' };

beforeEach(async () => {
  seen.length = 0;
  storage = new SqliteStorage(':memory:');
  await storage.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk', roles: ['owner'], createdAt: new Date().toISOString() } as never);
  await storage.createExtension(extension() as never);
  await storage.createAppGrant(grant('g-tuki', 'alice/tuki.html') as never);
  await storage.createAppGrant(grant('g-other', 'alice/other.html') as never);
});

/** Run `approve` as `caller` and answer the ctx.caller the run was handed. */
async function callerSeen(caller: Caller, extra: Partial<InvokeArgs> = {}): Promise<Record<string, unknown>> {
  const out = await invokeExtensionAction({
    config, storage: storage as never, enforcePaywall: (async () => ({ ok: true })) as never,
    extRef: 'tuki', actionId: 'approve', input: {}, caller, paywall: { res: {} as never }, ...extra,
  });
  expect(out.kind, JSON.stringify(out)).toBe('ok');
  expect(seen).toHaveLength(1);
  return seen[0];
}
const appCaller = (grantId: string | null): Caller => ({ gaii: ALICE, metered: ALICE, owner: 'alice', kind: 'app', roles: ['app'], scopes: ['ext:invoke'], appGrantId: grantId });

describe('ctx.caller.app names the app an app grant calls from', () => {
  it('an app grant gets its own app, as owner/file.html', async () => {
    expect((await callerSeen(appCaller('g-tuki'))).app).toBe('alice/tuki.html');
  });

  it('another app of the same owner gets its own app, not the extension\'s page', async () => {
    expect((await callerSeen(appCaller('g-other'))).app).toBe('alice/other.html');
  });

  it('a grant written with the owner as a GHII reads with the bare owner name', async () => {
    await storage.createAppGrant(grant('g-ghii', `alice@${NODE}/tuki.html`) as never);
    expect((await callerSeen(appCaller('g-ghii'))).app).toBe('alice/tuki.html');
  });

  it('a value the client sends in the input never becomes the field', async () => {
    const seenBy = await callerSeen(appCaller('g-other'), { input: { app: 'alice/tuki.html', caller: { app: 'alice/tuki.html' } } });
    expect(seenBy.app).toBe('alice/other.html');
  });
});

describe('ctx.caller.app is null for every caller that is not an app grant', () => {
  const nullFor = async (caller: Caller, extra: Partial<InvokeArgs> = {}) => {
    const c = await callerSeen(caller, extra);
    expect('app' in c, JSON.stringify(c)).toBe(true);
    expect(c.app).toBeNull();
  };

  it('the owner\'s own session', async () => {
    await nullFor({ gaii: ALICE, metered: ALICE, owner: 'alice', kind: 'owner', roles: ['owner'], scopes: [], appGrantId: null });
  });

  it('an agent, even one whose caller carries a grant id', async () => {
    await nullFor({ gaii: `claude#${ALICE}`, metered: `claude#${ALICE}`, owner: 'alice', kind: 'agent', roles: ['agent'], scopes: ['ext:invoke'], appGrantId: 'g-tuki' });
  });

  it('an access token (an owner-level or narrowed token holds no grant)', async () => {
    await nullFor({ gaii: ALICE, metered: ALICE, owner: 'alice', kind: 'owner', roles: ['owner'], scopes: ['ext:invoke'], appGrantId: null });
  });

  it('an ecosystem app', async () => {
    const eco = `eco:drum#${ALICE}`;
    await nullFor({ gaii: eco, metered: eco, owner: 'alice', kind: 'ecosystem', roles: ['ecosystem'], scopes: ['ext:invoke'], appGrantId: null });
  });

  it('a visitor on a public action', async () => {
    const nobody = `anonymous@${NODE}`;
    await nullFor({ gaii: nobody, metered: nobody, owner: '', kind: 'anonymous', roles: [], scopes: [], appGrantId: null });
  });

  it('a party registered to the app', async () => {
    const ref = `party:alice/ap-1@${NODE}`;
    await nullFor({ gaii: ref, metered: ref, owner: ref, kind: 'party', roles: [], scopes: [], appGrantId: null },
      { party: { appId: 'alice/tuki.html', appOwner: 'alice', ref, name: 'bob', displayName: 'Bob' } });
  });

  it('a run inside another run (ctx.buy\'s seller action), even with a grant id', async () => {
    await nullFor(appCaller('g-tuki'), { admission: 'inherited' });
  });

  it('an app grant whose grant is gone, revoked or another account\'s', async () => {
    await nullFor(appCaller('g-missing'));
    seen.length = 0;
    await storage.createAppGrant(grant('g-revoked', 'alice/tuki.html', { revoked: true }) as never);
    await nullFor(appCaller('g-revoked'));
    seen.length = 0;
    await storage.createAppGrant(grant('g-bob', 'alice/tuki.html', { owner: 'bob', gaii: `bob@${NODE}` }) as never);
    await nullFor(appCaller('g-bob'));
    seen.length = 0;
    await nullFor(appCaller(null));
  });

  it('a decision: person action the node runs after the person approved it', async () => {
    const request = {
      id: '00000000-0000-4000-8000-0000000000c1', kind: 'extension-decision',
      target: { extension: 'tuki', action: 'decide', input: '{}', digest: memoryValueDigest({ script: SCRIPT, decision: 'person' }) },
    };
    const out = await applyExtensionDecision({ storage: storage as never, config }, ALICE, request as never, { by: ALICE, kind: 'human' } as never);
    expect(out).toEqual({ ok: true });
    expect(seen).toHaveLength(1);
    expect('app' in seen[0]).toBe(true);
    expect(seen[0].app).toBeNull();
  });
});

describe('a plain extension name in an app is the app owner\'s, for a visitor with one of their own', () => {
  const BOB = `bob@${NODE}`;
  // Each extension gates an app of its holder, so isAppOwner says whose ran: the caller's own or not.
  const bobs = (appGrantId: string | null): Caller => ({ gaii: BOB, metered: BOB, owner: 'bob', kind: appGrantId ? 'app' : 'owner', roles: [], scopes: ['ext:invoke'], appGrantId });
  beforeEach(async () => {
    for (const owner of ['alice', 'bob']) await storage.createExtension({ ...extension(), name: `${owner}/sää`, installedBy: owner, config: { app: `${owner}/any.html` } } as never);
    await storage.createAppGrant(grant('g-visitor', 'alice/tuki.html', { owner: 'bob', gaii: BOB }) as never);
  });

  it('an app session of the visitor, and a page the visitor opened without one', async () => {
    expect((await callerSeen(bobs('g-visitor'), { extRef: 'sää' })).isAppOwner).toBe(false);
    seen.length = 0;
    expect((await callerSeen(bobs(null), { extRef: 'sää', fromApp: 'alice/tuki.html' })).isAppOwner).toBe(false);
  });

  it('a direct call still reaches the caller\'s own', async () => {
    expect((await callerSeen(bobs(null), { extRef: 'sää' })).isAppOwner).toBe(true);
  });
});

describe('kept: the rest of ctx.caller', () => {
  it('an app grant\'s caller keeps its identity, roles and scopes', async () => {
    const c = await callerSeen(appCaller('g-tuki'));
    expect(c).toMatchObject({ gaii: ALICE, owner: 'alice', roles: ['app'], scopes: ['ext:invoke'], isAppOwner: true, anonymous: false });
  });
});
