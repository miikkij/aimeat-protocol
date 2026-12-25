/**
 * @file test/unit/connections-google-services.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description connections.google_services: which services the node's own Google app offers.
 *
 *   A Google app is verified at Google for the scopes its consent screen declares, and a scope it
 *   does not declare shows the person an "unverified app" warning. So the operator lists what the
 *   app declares, and a service left out must (1) refuse a new connection through the node's app,
 *   (2) still connect a person who brought their own Google app, start AND callback, and (3) leave a
 *   connection already made with the node's app renewing. The callback half of (2) was refused with
 *   PROVIDER_DISABLED before 2026-11-30 for every provider the node offered no app for.
 *
 *   The round runs against scripts/lib/fake-mail-server.ts on a socket, with the `fake-mail` provider
 *   turned off for the node's app the same way offeredByNodeApp turns off a Google one.
 * @version-history
 *   2026-12-25 — The person signing in has an account; no case changed.
 *   v1.1.0 — 2026-11-30 — Unset or empty offers no Google service.
 *   v1.0.0 — 2026-11-30 — Initial.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { buildOutboundProviders, findProvider, listProviderMeta } from '../../src/services/connections/providers.js';
import type { OutboundProvider } from '../../src/services/connections/providers.js';
import { startAuthorization, completeAuthorization } from '../../src/services/connections/oauth.js';
import { ensureFreshCredential } from '../../src/services/connections/refresh.js';
import { sealCredential } from '../../src/services/connections/credential.js';
import { bindingHash } from '../../src/services/oauth/round-secrets.js';
import { GOOGLE_CONNECT_SERVICES } from '../../src/config/load-connections.js';
import { startFakeMailServer, type FakeMailServer } from '../../scripts/lib/fake-mail-server.js';
import type { AimeatConfig } from '../../src/config.js';
import { standingAccount } from '../helpers/standing-account.js';

process.env.AIMEAT_ALLOW_PRIVATE_EGRESS = 'true';

const KEY = Buffer.from('0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef', 'hex');
const BINDING = 'alices-browser';
const ALICE = 'alice@test-node';

function configWith(extra: Partial<AimeatConfig>): AimeatConfig {
  return {
    nodeId: 'test-node', baseUrl: 'http://127.0.0.1:40311', connectionsEnabled: true,
    connectGoogleClientId: 'node-google-app', connectGoogleClientSecret: 'node-google-secret',
    connectRedirectUri: '', connectFakeBaseUrl: '', ...extra,
  } as unknown as AimeatConfig;
}

describe('which Google services the node\'s own app offers', () => {
  it('a service left out is disabled with the setting named, and keeps its client for renewals', () => {
    const providers = buildOutboundProviders(configWith({ connectGoogleServices: ['google-calendar'] }));
    for (const id of ['google-mail', 'google-mail-send', 'youtube']) {
      const p = findProvider(providers, id)!;
      expect(p.enabled, id).toBe(false);
      expect(p.disabledReason, id).toMatch(/AIMEAT_CONNECT_GOOGLE_SERVICES/);
      expect(p.client?.id, id).toBe('node-google-app');
    }
    expect(findProvider(providers, 'google-calendar')!.enabled).toBe(true);
    // Still listed, so a person can bring their own app, but not as the node's.
    const meta = listProviderMeta(providers).find((m) => m.id === 'google-mail');
    expect(meta?.nodeConfigured).toBe(false);
  });

  it('every service is offered when the setting lists all of them', () => {
    const providers = buildOutboundProviders(configWith({ connectGoogleServices: [...GOOGLE_CONNECT_SERVICES] }));
    for (const id of GOOGLE_CONNECT_SERVICES) expect(findProvider(providers, id)!.enabled, id).toBe(true);
  });

  it('no service is offered when the setting is empty or absent, although the app is configured', () => {
    for (const services of [[], undefined]) {
      const providers = buildOutboundProviders(configWith({ connectGoogleServices: services }));
      for (const id of GOOGLE_CONNECT_SERVICES) expect(findProvider(providers, id)!.enabled, id).toBe(false);
    }
  });

  it('an unset variable is read as no service, and a listed one as that service', async () => {
    const { loadConnectionsConfig } = await import('../../src/config/load-connections.js');
    const before = process.env.AIMEAT_CONNECT_GOOGLE_SERVICES;
    try {
      delete process.env.AIMEAT_CONNECT_GOOGLE_SERVICES;
      expect(loadConnectionsConfig().connectGoogleServices).toEqual([]);
      process.env.AIMEAT_CONNECT_GOOGLE_SERVICES = ' google-calendar ,';
      expect(loadConnectionsConfig().connectGoogleServices).toEqual(['google-calendar']);
    } finally {
      if (before === undefined) delete process.env.AIMEAT_CONNECT_GOOGLE_SERVICES;
      else process.env.AIMEAT_CONNECT_GOOGLE_SERVICES = before;
    }
  });

  it('a Gmail connection through the node\'s app is refused; with the person\'s own app it starts on that app', async () => {
    const config = configWith({ connectGoogleServices: ['google-calendar'] });
    const storage = new SqliteStorage(':memory:');
    const ctx = { config, storage: storage as never, providers: buildOutboundProviders(config), key: KEY };
    const start = () => startAuthorization(ctx, {
      principal: ALICE, provider: 'google-mail', mode: 'personal', returnUrl: '/profile#access',
      bindBrowser: () => bindingHash(BINDING),
    });

    const refused = await start();
    expect(refused).toMatchObject({ ok: false, code: 'PROVIDER_DISABLED' });
    expect(refused.ok ? '' : refused.reason).toMatch(/does not offer Gmail/);

    await storage.upsertPrincipalProviderClient({
      id: 'alice-google', provider: 'google-mail', instance: null, principal: ALICE,
      clientId: 'alice-own-google-app', clientSecret: sealCredential({ shape: 'oauth2', accessToken: 'alice-secret' }, KEY),
      tenant: null, registeredAt: new Date().toISOString(),
    });
    const started = await start();
    expect(started.ok).toBe(true);
    if (started.ok) {
      const url = new URL(started.authorizeUrl);
      expect(url.searchParams.get('client_id')).toBe('alice-own-google-app');
      expect(url.searchParams.get('scope')).toBe('https://www.googleapis.com/auth/gmail.readonly');
    }
    storage.close();
  });
});

describe('a provider the node offers no app for, against a real authorization server', () => {
  let server: FakeMailServer;
  let base = '';
  beforeAll(async () => {
    server = await startFakeMailServer(0);
    base = `http://127.0.0.1:${server.port}`;
  });
  afterAll(async () => { await server.close(); });

  /** fake-mail, off for the node's app exactly as offeredByNodeApp turns a Google service off. */
  function context() {
    const config = configWith({ connectFakeBaseUrl: base });
    const providers = buildOutboundProviders(config).map((p): OutboundProvider =>
      p.id === 'fake-mail' ? { ...p, enabled: false, disabledReason: 'not offered by the node\'s app' } : p);
    const storage = new SqliteStorage(':memory:');
    return { ctx: { config, storage: storage as never, providers, key: KEY }, storage };
  }

  it('a round on the person\'s own app finishes at the callback and stores the connection on that app', async () => {
    const { ctx, storage } = context();
    await standingAccount(storage, 'alice');
    await storage.upsertPrincipalProviderClient({
      id: 'alice-fake', provider: 'fake-mail', instance: null, principal: ALICE,
      clientId: 'alice-own-app', clientSecret: sealCredential({ shape: 'oauth2', accessToken: 'alice-secret' }, KEY),
      tenant: null, registeredAt: new Date().toISOString(),
    });
    const started = await startAuthorization(ctx, {
      principal: ALICE, provider: 'fake-mail', mode: 'personal', returnUrl: '/profile#access',
      bindBrowser: () => bindingHash(BINDING),
    });
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    const done = await completeAuthorization(ctx, { state: started.state, code: 'code-1', binding: BINDING });
    expect(done).toMatchObject({ ok: true });
    if (done.ok) expect(done.connection.providerClientId).toBe('alice-fake');
    storage.close();
  });

  it('a connection made earlier with the node\'s app still renews', async () => {
    const { ctx, storage } = context();
    const now = new Date().toISOString();
    await storage.createConnection({
      id: 'earlier-1', principal: ALICE, mode: 'personal', provider: 'fake-mail', instance: null,
      accountLabel: 'Alice', externalId: 'alice',
      credential: sealCredential({ shape: 'oauth2', accessToken: 'fm-at-old', refreshToken: 'fm-rt-old' }, KEY),
      credentialShape: 'oauth2', scopes: ['mail.read'], expiresAt: new Date(Date.now() - 1000).toISOString(),
      status: 'active', lastOkAt: now, lastError: null, createdAt: now, updatedAt: now,
    } as never);
    const fresh = await ensureFreshCredential(ctx, 'earlier-1');
    expect(fresh).toMatchObject({ ok: true });
    storage.close();
  });
});
