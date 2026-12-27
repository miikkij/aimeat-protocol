/**
 * @file test/unit/operator-surface-bounds.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Bounds on the operator's own routes and on what they publish: the erase of another
 *   person's account, the delete of an identity profile, the operator role given and taken, the
 *   operator's fields on the public pages, the public status reads, and the count of wrong admin
 *   passwords. Routes and storage are real; the storage is SQLite in memory.
 * @usage cd aimeat && pnpm exec vitest run test/unit/operator-surface-bounds.test.ts
 * @version-history
 *   v1.0.1 — 2026-12-24 — The person who erases their own account gives their password.
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 45: F-9e3ba591e4, F-721dffe9dc, F-56b90a7b7a,
 *     F-20e8882737, F-0d0348377e, F-f51b8df1aa, coherence C1 and C2).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { OwnerRecord, Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { ownersRouter } from '../../src/routes/owners.js';
import { adminFeaturesRouter } from '../../src/routes/admin/features.js';
import { adminMonitoringRouter } from '../../src/routes/admin/monitoring.js';
import { portalRouter } from '../../src/routes/portal.js';
import { statsRouter } from '../../src/routes/stats.js';
import { mountHealthRoute } from '../../src/routes/health.js';
import { StatsCollector } from '../../src/services/stats.js';
import { clearCache } from '../../src/services/cache.js';
import { aiRegionNotice } from '../../src/services/ai/privacy-ai-region.js';
import { checkAdminPasswordOnNode, resetAdminPasswordMisses } from '../../src/services/node-admin/password.js';
import * as operatorHome from '../../src/services/operators.js';
import { hashPassword } from '../../src/services/sign-in/password.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { initNodeKeys, issueJWT } from '../../src/auth/jwt.js';

const N = 'surface-node';
const AT = '2026-01-01T00:00:00.000Z';
const servers: Server[] = [];
const conf = (over: Partial<AimeatConfig> = {}): AimeatConfig => ({ ...loadConfig().config, nodeId: N, baseUrl: 'http://localhost:40319', ...over });

async function serve(router: express.Router, nonce = ''): Promise<string> {
  const app = express();
  app.use(express.json());
  app.use((_q, res, next) => { res.locals.cspNonce = nonce; next(); });
  app.use(router);
  const s = await new Promise<Server>(r => { const x = app.listen(0, '127.0.0.1', () => r(x)); });
  servers.push(s);
  return `http://localhost:${(s.address() as AddressInfo).port}`;
}
async function store(...people: Array<[name: string, roles: string[], extra?: Partial<OwnerRecord>]>): Promise<Storage> {
  const s = new SqliteStorage(':memory:') as unknown as Storage;
  for (const [name, roles, extra] of people) {
    await s.createOwner({ name, publicKey: `pk-${name}`, roles, createdAt: AT });
    if (extra) await s.updateOwner(name, extra);
    await s.createGHII({ username: name, nodeId: N, ghii: `${name}@${N}`, displayName: name, verificationLevel: 0, ownerName: name, totpEnabled: false, createdAt: AT, updatedAt: AT } as never);
  }
  return s;
}
const OP = ['owner', 'operator'];
const tokenOf = (name: string, roles = OP) => issueJWT({ sub: name, owner: name, node: N, roles } as never, 600);
async function send(url: string, method: string, token: string, body?: unknown): Promise<{ status: number; body: any }> {
  const r = await fetch(url, { method, headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return { status: r.status, body: await r.json() };
}

beforeAll(async () => { const kp = await generateKeyPair(); await initNodeKeys(kp.publicKey, kp.privateKey); });
beforeEach(() => { clearCache(); resetAdminPasswordMisses(); });
afterAll(async () => { for (const s of servers) await new Promise<void>(r => s.close(() => r())); });

describe('DELETE /v1/owners/:name by an operator (coherence C1)', () => {
  const consent = { legal_records_consent: { exported: true, accepts_duty: true } };
  async function node(over: Partial<AimeatConfig>) {
    const s = await store(['opal', OP], ['alice', ['owner']]);
    await s.createApp({ ownerGaii: `alice@${N}`, ownerName: 'alice', filename: 'shop.html', versionNumber: 1, manifest: { name: 'shop', description: 'x' }, mimeType: 'text/html', size: 4, data: Buffer.from('page'), createdAt: AT } as never);
    await s.setMemory({ key: 'audit.apps.shop.html', ownerGaii: `alice@${N}`, value: { entries: [{ at: AT, action: 'app.published', by: `alice@${N}` }] }, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: AT, updatedAt: AT } as never);
    return { s, url: await serve(ownersRouter(conf(over), s)) };
  }

  it('the operator\'s request gives no confirmation in the person\'s name, and nothing is erased', async () => {
    const { s, url } = await node({ appLegalRecords: 'export-and-consent' } as never);
    const r = await send(`${url}/v1/owners/alice`, 'DELETE', await tokenOf('opal'), consent);
    expect([r.status, r.body.error?.code]).toEqual([409, 'LEGAL_RECORDS_CONSENT_REQUIRED']);
    expect(await s.getOwner('alice')).not.toBeNull();
    expect(await s.listMemoryKeysByPrefix('legalconsent.')).toHaveLength(0);
  });

  it('use: the person gives it and is erased; an operator erases an active account in one call where none is asked for', async () => {
    const strict = await node({ appLegalRecords: 'export-and-consent' } as never);
    // The person also confirms the deletion with their password (services/owner/erasure-confirmation.ts).
    await strict.s.updateGHII(`alice@${N}`, { passwordHash: await hashPassword('Alice-password-1') });
    // The missing consent is answered before the confirmation is checked, so it spends no attempt and no code.
    for (let i = 0; i < 6; i++) {
      const r = await send(`${strict.url}/v1/owners/alice`, 'DELETE', await tokenOf('alice', ['owner']), { password: 'Wrong-password-1' });
      expect([r.status, r.body.error?.code, r.body.error?.details?.apps]).toEqual([409, 'LEGAL_RECORDS_CONSENT_REQUIRED', ['shop.html']]);
    }
    expect((await send(`${strict.url}/v1/owners/alice`, 'DELETE', await tokenOf('alice', ['owner']), { ...consent, password: 'Alice-password-1' })).status).toBe(200);
    expect(await strict.s.getOwner('alice')).toBeNull();
    const plain = await node({ appLegalRecords: 'keep' } as never);
    const r = await send(`${plain.url}/v1/owners/alice`, 'DELETE', await tokenOf('opal'));
    expect([r.status, r.body.data?.deleted, r.body.data?.owner]).toEqual([200, true, 'alice']);
    expect(await plain.s.getOwner('alice')).toBeNull();
    expect((await send(`${plain.url}/v1/owners/alice`, 'DELETE', await tokenOf('opal'))).status).toBe(404);
  });
});

describe('DELETE /v1/admin/ghii/:ghii (F-9e3ba591e4)', () => {
  const node = async (s: Storage) => serve(adminFeaturesRouter(conf(), s, {} as never));

  it('an operator does not delete the profile they sign in with', async () => {
    const s = await store(['opal', OP]);
    const r = await send(`${await node(s)}/v1/admin/ghii/${encodeURIComponent(`opal@${N}`)}`, 'DELETE', await tokenOf('opal'));
    expect([r.status, r.body.error?.code]).toEqual([400, 'INVALID_INPUT']);
    expect(await s.getGHII(`opal@${N}`)).not.toBeNull();
  });

  it('use: a profile with no account behind it is deleted', async () => {
    const s = await store(['opal', OP]);
    await s.createGHII({ username: 'erin', nodeId: N, ghii: `erin@${N}`, displayName: 'erin', verificationLevel: 0, ownerName: 'erin', totpEnabled: false, createdAt: AT, updatedAt: AT } as never);
    expect((await send(`${await node(s)}/v1/admin/ghii/${encodeURIComponent(`erin@${N}`)}`, 'DELETE', await tokenOf('opal'))).status).toBe(200);
    expect(await s.getGHII(`erin@${N}`)).toBeNull();
  });
});

describe('the operator role given and taken (F-f51b8df1aa)', () => {
  /** Storage whose account list answers late, so two requests read it before either writes. */
  const slow = (s: Storage): Storage => new Proxy(s, {
    get(target, key) {
      const v = Reflect.get(target, key) as unknown;
      if (typeof v !== 'function') return v;
      const f = (v as (...a: unknown[]) => unknown).bind(target);
      return key === 'listOwners' ? async () => { const rows = await f(); await new Promise(r => setTimeout(r, 40)); return rows; } : f;
    },
  });
  const takeFromEachOther = async (url: string) => {
    const [alice, bob] = [await tokenOf('alice'), await tokenOf('bob')];
    return Promise.all([
      send(`${url}/v1/admin/roles/revoke`, 'POST', alice, { owner: 'bob', role: 'operator' }),
      send(`${url}/v1/admin/roles/revoke`, 'POST', bob, { owner: 'alice', role: 'operator' }),
    ]);
  };
  const roles = async (s: Storage) => (await s.listOwners()).filter(o => o.roles.includes('operator') && !o.disabledAt).map(o => o.name).sort();

  it('two operators who take it from each other at once leave one', async () => {
    const s = await store(['alice', OP], ['bob', OP]);
    const url = await serve(adminMonitoringRouter(conf(), slow(s)));
    const both = await takeFromEachOther(url);
    expect(await roles(s)).toHaveLength(1);
    expect(both.map(r => r.status).sort()[0]).toBe(200);
  });

  it('a deactivated operator does not count as the one who stays', async () => {
    const s = await store(['alice', OP], ['bob', OP], ['carol', OP, { disabledAt: AT, disabledBy: 'alice' }]);
    const url = await serve(adminMonitoringRouter(conf(), slow(s)));
    await takeFromEachOther(url);
    expect(await roles(s)).toHaveLength(1);
  });

  it('use: give, take back, and each refusal says the same as before', async () => {
    const s = await store(['alice', OP], ['bob', ['owner']]);
    const url = await serve(adminMonitoringRouter(conf(), s));
    const act = async (what: 'grant' | 'revoke', owner: string) => send(`${url}/v1/admin/roles/${what}`, 'POST', await tokenOf('alice'), { owner, role: 'operator' });
    expect((await act('grant', 'nobody')).body.error.message).toBe('Owner not found: nobody');
    expect((await act('revoke', 'bob')).body.error.message).toBe('Owner "bob" does not have operator role');
    expect((await act('revoke', 'alice')).body.error.message).toBe('The last operator cannot be revoked');
    expect((await act('grant', 'bob')).body.data).toEqual({ owner: 'bob', role: 'operator', granted: true });
    expect((await act('grant', 'bob')).body.error.message).toBe('Owner "bob" already has operator role');
    expect(await roles(s)).toEqual(['alice', 'bob']);
    expect((await act('revoke', 'alice')).body.error.message).toBe('You cannot revoke your own operator role');
    expect((await act('revoke', 'bob')).body.data).toEqual({ owner: 'bob', role: 'operator', revoked: true });
    expect(await roles(s)).toEqual(['alice']);
    expect((await s.getOwner('bob'))?.roles).toEqual(['owner']);
  });
});

describe('the operator\'s fields on the public pages are text (F-721dffe9dc)', () => {
  const markup = '<script>x()</script><b>&"';
  const operator = (v: string) => ({
    ...conf().operator, name: v, type: 'company', businessId: v, address: v, country: v, email: v, securityEmail: v,
    hostingName: v, hostingUrl: `https://h.example/"${v}`, hostingLocation: v, supervisoryName: v, supervisoryUrl: `https://s.example/"${v}`,
    effectiveDate: '2026-11-01',
  }) as AimeatConfig['operator'];

  for (const path of ['/v1/privacy', '/v1/privacy/fi', '/v1/terms', '/v1/terms/fi']) {
    it(`${path}: no field adds an element, and none gets the nonce`, async () => {
      const s = await store(['opal', OP]);
      const url = await serve(portalRouter(conf({ operator: operator(markup), baseUrl: 'https://node.example' }), s), 'n0nce');
      const page = await (await fetch(url + path)).text();
      expect(page).not.toContain('x()</script>');
      expect(page).not.toContain('<b>&');
      expect(page).toContain('&lt;script&gt;x()&lt;/script&gt;&lt;b&gt;&amp;&quot;');
      expect(page).not.toMatch(/\{\{operator/);
    });
  }

  it('use: an ordinary operator reads as written, with the address block, the links and the markdown page', async () => {
    const s = await store(['opal', OP]);
    const plain = { ...operator('Alice & Bob Oy'), country: 'FI', email: 'hello@node.example', securityEmail: '', hostingUrl: 'https://h.example/a?b=1&c=2', supervisoryUrl: 'https://s.example/' };
    const url = await serve(portalRouter(conf({ operator: plain, baseUrl: 'https://node.example' }), s), 'n0nce');
    const page = await (await fetch(`${url}/v1/privacy`)).text();
    expect(page).toContain('Alice &amp; Bob Oy');
    expect(page).toContain('<p><strong>Postal address:</strong> Alice &amp; Bob Oy</p>');
    expect(page).toContain('href="mailto:hello@node.example"');
    expect(page).toContain('Finland');
    // Every script of the page itself still gets the nonce, the ones in the head too, and once.
    expect(page.match(/<script(?=[ >])/g)!.length).toBe(page.match(/<script[^>]* nonce="n0nce"/g)!.length);
    expect(page).not.toMatch(/nonce="n0nce"[^>]*nonce=/);
    const md = await (await fetch(`${url}/v1/privacy`, { headers: { accept: 'text/markdown' } })).text();
    expect(md).toContain('Alice & Bob Oy');
    const connect = await (await fetch(`${url}/v1/connect`)).text();
    expect(connect).toContain('https://node.example/v1/mcp');
  });

  it('the paragraph on AI regions names the model as text', () => {
    const html = aiRegionNotice(conf({ openrouterInstanceKey: 'k', modelDefaultChat: 'vendor/<i>m</i>', modelDefaultVision: 'vendor/<i>v</i>' } as never), 'en');
    expect(html).toContain('vendor/&lt;i&gt;m&lt;/i&gt;');
    expect(html).not.toContain('<i>');
    expect(html).toMatch(/^<p><strong>/);
  });
});

describe('the public status reads cost the same however large the node is', () => {
  const counted = (s: Storage) => {
    const calls: Record<string, number> = {};
    const p = new Proxy(s, {
      get(target, key) {
        const v = Reflect.get(target, key) as unknown;
        if (typeof v !== 'function') return v;
        return (...a: unknown[]) => { calls[String(key)] = (calls[String(key)] ?? 0) + 1; return (v as (...x: unknown[]) => unknown).apply(target, a); };
      },
    });
    return { p, calls };
  };

  it('GET /v1/stats reads the accounts once a minute for everyone but the operator (F-56b90a7b7a)', async () => {
    const s = await store(['opal', OP], ['alice', ['owner']], ['bob', ['owner']]);
    for (const [id, ownerGaii, recipient] of [['c1', `alice@${N}`, '*'], ['c2', `bob@${N}`, 'organism.x']]) {
      await s.createConsent({ id, ownerGaii, dataPattern: 'a.*', recipient, purpose: 'p', scope: 'local', expires: null, status: 'active', grantedAt: AT, revokedAt: null } as never);
    }
    const { p, calls } = counted(s);
    const url = await serve(statsRouter(conf({ statsEnabled: true, statsAccess: 'public' } as never), p, new StatsCollector()));
    const read = async (token?: string, q = '') => {
      const res = await fetch(`${url}/v1/stats${q}`, { headers: token ? { authorization: `Bearer ${token}` } : {} });
      return (await res.json() as { data: any }).data;
    };
    const first = await read();
    expect([first.active_owners, first.active_agents]).toEqual([3, 0]);
    expect(first.consent_permissions).toMatchObject({ active_rules: 2, by_wildcard: 1, by_organism: 1, unique_patterns: 1 });
    for (let i = 0; i < 4; i++) await read();
    expect((await read(undefined, '?from=2026-01-01&to=2026-01-02')).active_owners).toBe(3);
    expect(calls.listOwners).toBe(1);
    expect((calls.listConsents ?? 0) + (calls.listConsentsForAgents ?? 0)).toBe(1);
  });

  it('GET /v1/health reads the personal nodes once for several calls, and still answers their figures (F-20e8882737)', async () => {
    const s = await store(['alice', ['owner']]);
    for (const nodeId of ['personal-1', 'personal-2']) {
      await s.createPersonalNode({ nodeId, ownerName: 'alice', anchorNodeId: N, publicKey: 'pk', status: 'online', agentGaiis: [], lastSeen: AT, mailboxQuotaBytes: 1, mailboxUsedBytes: 0, visibility: 'private', createdAt: AT, updatedAt: AT } as never);
    }
    const { p, calls } = counted(s);
    const router = express.Router();
    mountHealthRoute(router, conf({ personalNodesEnabled: true, siteLbEnabled: true, siteLbOriginUrl: 'https://origin.example' } as never), p, { getOnlineCount: () => 1 } as never);
    const url = await serve(router);
    for (let i = 0; i < 5; i++) {
      const { data } = await (await fetch(`${url}/v1/health`)).json() as { data: any };
      expect(data.subsystems.mailbox).toEqual({ healthy: true, items_total: 0, bytes_total: 0, oldest_item_age_seconds: 0 });
      expect(data.subsystems.tunnel).toEqual({ healthy: true, connections_active: 1, last_connection_at: AT });
      expect(data.subsystems.storage).toEqual({ healthy: true });
      expect(data.site_lb.origin_url).toBe('https://origin.example');
    }
    expect(calls.listPersonalNodes).toBe(1);
    expect(calls.getMailboxStats).toBe(2);
    // The database probe is asked every time: a monitor reads it.
    expect(calls.getOwner).toBe(5);
  });
});

describe('wrong admin passwords count per network (F-0d0348377e)', () => {
  const config = { adminPassword: 'the-right-one', adminAuthRateLimitMax: 5, adminAuthRateLimitWindowMs: 60_000 };
  it('the addresses of one IPv6 network share a count', async () => {
    for (let i = 1; i <= 5; i++) expect((await checkAdminPasswordOnNode(config, `2001:db8:1:2::${i}`, `guess-${i}`)).kind).toBe('wrong');
    expect((await checkAdminPasswordOnNode(config, '2001:db8:1:2::99', 'guess-6')).kind).toBe('limited');
    expect((await checkAdminPasswordOnNode(config, '2001:db8:1:3::1', 'the-right-one')).kind).toBe('ok');
  });
  it('use: each IPv4 address has its own, also when it arrives as an IPv6-mapped one', async () => {
    for (let i = 1; i <= 5; i++) expect((await checkAdminPasswordOnNode(config, '::ffff:192.0.2.7', `guess-${i}`)).kind).toBe('wrong');
    expect((await checkAdminPasswordOnNode(config, '192.0.2.7', 'the-right-one')).kind).toBe('limited');
    expect((await checkAdminPasswordOnNode(config, '::ffff:192.0.2.8', 'the-right-one')).kind).toBe('ok');
  });
});

describe('who the node\'s operators are now (coherence C2)', () => {
  const rows = [
    { name: 'anonymous', createdAt: '2025-01-01T00:00:00.000Z', roles: OP },
    { name: 'alice', createdAt: '2025-02-01T00:00:00.000Z', roles: OP, disabledAt: AT },
    { name: 'carol', createdAt: '2025-04-01T00:00:00.000Z', roles: OP },
    { name: 'bob', createdAt: '2025-03-01T00:00:00.000Z', roles: OP, disabledAt: null },
    { name: 'dave', createdAt: '2025-01-15T00:00:00.000Z', roles: ['owner'] },
  ];
  it('a deactivated account and the anonymous one are not among them, and the oldest is by age', () => {
    const { activeOperators, oldestActiveOperator } = operatorHome as unknown as Record<string, (r: typeof rows) => any>;
    expect(activeOperators(rows).map((o: { name: string }) => o.name)).toEqual(['carol', 'bob']);
    expect(oldestActiveOperator(rows).name).toBe('bob');
    expect(oldestActiveOperator([rows[1]!])).toBeNull();
  });
  it('use: the list and the single recipient answer as before', async () => {
    const s = await store(['carol', OP], ['alice', OP, { disabledAt: AT, disabledBy: 'carol' }], ['bob', OP]);
    expect(await operatorHome.listOperatorGhiis(s, conf())).toEqual([`bob@${N}`, `carol@${N}`]);
    expect(await operatorHome.findOperatorGhii(s, conf())).toBe(`bob@${N}`);
  });
});

vi.setConfig({ testTimeout: 30_000 });
