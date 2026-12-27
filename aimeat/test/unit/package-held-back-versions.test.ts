/**
 * @file test/unit/package-held-back-versions.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who reads a draft and a withdrawn package version, and who puts a withdrawn one back, over
 *   the real routers and SQLite. A draft is its author's. A withdrawn version is its author's, an
 *   operator's, and a holder's: an account that installed a copy of it or bought the package. A beta
 *   version reads as before. A version an operator withdrew goes back only by an operator; one its own
 *   author withdrew is the author's to publish again.
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/package-held-back-versions.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-26 — A version its author withdrew and published again is no longer listed to other
 *     nodes as withdrawn (change-prover).
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 63, decisions U4-2 and U4-3). Red on the code
 *     before: every version of a public package answered 200 to everybody, and the author's status change
 *     put back a version an operator had withdrawn.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { MemoryRecord, PackageInstanceRecord, PackageRecord, Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { packagesRouter } from '../../src/routes/packages.js';
import { registerPackageTools } from '../../src/mcp/packages.js';
import { agentSessionCaller } from '../../src/services/caller-context.js';
import { installPackage } from '../../src/services/packages/install/package-install.js';
import { withdrawnVersions } from '../../src/services/packages/compose/internal/package-withdrawal-record.js';
import { repositoryListing } from '../../src/services/packages/sale/package-entitlements.js';
import { NS_PACKAGE_ACCOUNT_SALES, saleKey } from '../../src/services/packages/sale/package-account-entitlement.js';
import { NS_UPDATE_NOTICES } from '../../src/services/packages/compose/internal/package-notices.js';

const NODE = 'aimeat-unit-pkgheld-001';
const config = { ...loadConfig().config, nodeId: NODE, packageCreateRole: 'owner', packageRepository: true } as AimeatConfig;
const AS: Record<string, unknown> = {
  alice: { sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [] },
  alicesAgent: { sub: `claude#alice@${NODE}`, owner: 'alice', roles: ['agent'], scopes: ['packages:publish'] },
  bob: { sub: 'bob', owner: 'bob', roles: ['owner'], scopes: [] },
  carol: { sub: 'carol', owner: 'carol', roles: ['owner', 'operator'], scopes: [] },
  dave: { sub: 'dave', owner: 'dave', roles: ['owner'], scopes: [] },
  // Another node's bob: its owner is the whole home identity (auth/jwt.ts verifyJWT).
  visitor: { sub: 'bob@other-node', owner: 'bob@other-node', roles: ['federated'], scopes: [], federated: true },
};
const GROUP = 'tables::alice';
const OLD = 'v2026-12-01-1000', DRAFT = 'v2026-12-02-1000', BETA = 'v2026-12-03-1000', NEW = 'v2026-12-04-1000';
const REASON = 'It shows the wrong totals.';

let storage: Storage;
let server: Server;
let base = '';

const pkg = (version: string, status: PackageRecord['status'], extra: Partial<PackageRecord> = {}): PackageRecord => ({
  id: `id-${extra.packageGroupId ?? GROUP}-${version}`, packageGroupId: GROUP, name: 'tables', author: 'alice', authorGhii: `alice@${NODE}`, version,
  changelog: '', description: 'd', category: 'utility', tags: [], visibility: 'public', status,
  components: [{ id: 'csm', type: 'csm', label: 'c', content: '{"fields":[]}', contentHash: 'h', dependencies: [] }],
  manifest: '', createdAt: '2026-12-05T10:00:00.000Z', updatedAt: '2026-12-05T10:00:00.000Z', ...extra,
});

const copyOf = (owner: string, version: string, group = GROUP): PackageInstanceRecord => ({
  id: `copy-${owner}-${version}`, packageGroupId: group, packageVersion: version, packageRecordId: `id-${group}-${version}`,
  owner, ownerGhii: `${owner}@${NODE}`, label: 'Tables', installedComponents: [], status: 'installed', mode: 'managed',
  installedAt: '2026-12-05T10:00:00.000Z', updatedAt: '2026-12-05T10:00:00.000Z',
});

beforeEach(async () => {
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  for (const [name, roles] of [['alice', ['owner']], ['bob', ['owner']], ['dave', ['owner']], ['carol', ['owner', 'operator']]] as const) {
    await storage.createOwner({ name, publicKey: `pk-${name}`, roles, createdAt: '2026-12-01T00:00:00.000Z' } as never);
  }
  await storage.createPackage(pkg(OLD, 'published'));
  await storage.createPackage(pkg(DRAFT, 'draft'));
  await storage.createPackage(pkg(BETA, 'beta'));
  await storage.createPackage(pkg(NEW, 'published'));
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { const as = req.headers['x-as']; if (typeof as === 'string') req.auth = AS[as] as never; next(); });
  app.use(packagesRouter(config, storage));
  server = await new Promise<Server>(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(async () => { await new Promise(resolve => server.close(resolve)); });

interface Data { status?: string; packages?: Array<{ version: string }>; versions?: Array<{ version: string }>; total?: number }
async function ask(as: string | null, method: string, path: string, body?: unknown): Promise<{ status: number; code?: string; message?: string; data?: Data }> {
  const res = await fetch(`${base}/v1/packages${path}`, {
    method, headers: { 'content-type': 'application/json', ...(as ? { 'x-as': as } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const parsed = JSON.parse(await res.text()) as { data?: Data; error?: { code: string; message: string } };
  return { status: res.status, code: parsed.error?.code, message: parsed.error?.message, data: parsed.data };
}
const at = (version: string, rest = '', group = GROUP) => `/${encodeURIComponent(group)}/versions/${version}${rest}`;
const versionsOf = async (as: string | null) => (await ask(as, 'GET', `/${encodeURIComponent(GROUP)}/versions`)).data?.versions?.map(v => v.version);
const withdraw = (as: string, version = OLD, group = GROUP) => ask(as, 'POST', at(version, '/withdraw', group), { reason: REASON });
const setStatus = (as: string, status: string, version = OLD) => ask(as, 'PATCH', at(version), { status });
const stored = async (version = OLD) => (await storage.getPackageByGroupAndVersion(GROUP, version))!;

describe('a draft version', () => {
  it('is its author\'s: everybody else gets the answer of a version that does not exist', async () => {
    for (const as of [null, 'bob', 'visitor', 'carol']) {
      const hidden = await ask(as, 'GET', at(DRAFT));
      const missing = await ask(as, 'GET', at('v2000-01-01-0000'));
      expect({ as, status: hidden.status, code: hidden.code }).toEqual({ as, status: 404, code: 'NOT_FOUND' });
      expect({ ...missing, message: missing.message?.replace('v2000-01-01-0000', DRAFT) }, String(as)).toEqual(hidden);
      expect((await fetch(`${base}/v1/packages/${encodeURIComponent(GROUP)}/export?version=${DRAFT}`, { headers: as ? { 'x-as': as } : {} })).status, String(as)).toBe(404);
      expect(await versionsOf(as), String(as)).toEqual([NEW, BETA, OLD]);
    }
    for (const as of ['alice', 'alicesAgent']) {
      expect((await ask(as, 'GET', at(DRAFT))).status, as).toBe(200);
      expect(await versionsOf(as), as).toEqual([NEW, BETA, DRAFT, OLD]);
    }
  });

  it('is listed to its author, and to nobody else', async () => {
    for (const status of ['draft', 'withdrawn']) {
      if (status === 'withdrawn') await withdraw('alice', DRAFT);
      for (const as of [null, 'bob', 'visitor', 'carol']) {
        for (const query of [`?status=${status}`, `?status=${status}&author=alice`]) {
          expect((await ask(as, 'GET', query)).data, `${as} ${query}`).toMatchObject({ packages: [], total: 0 });
        }
      }
      for (const query of [`?status=${status}`, `?status=${status}&author=alice`]) {
        expect((await ask('alice', 'GET', query)).data?.packages?.map(p => p.version), query).toEqual([DRAFT]);
      }
    }
  });

  it('is not installed by another account, and its author is told that it is not published', async () => {
    expect(await installPackage({ storage, config } as never, { owner: 'bob' } as never, { groupId: GROUP, version: DRAFT } as never))
      .toMatchObject({ ok: false, status: 404, code: 'NOT_FOUND' });
    expect(await installPackage({ storage, config } as never, { owner: 'alice' } as never, { groupId: GROUP, version: DRAFT } as never))
      .toMatchObject({ ok: false, status: 400, code: 'NOT_PUBLISHED' });
    expect((await storage.listInstances({ packageGroupId: GROUP, limit: 10, offset: 0 })).total).toBe(0);
  });

  it('stays its author\'s when it is deleted, and an archived published version reads as before', async () => {
    expect((await ask('alice', 'DELETE', at(DRAFT))).status).toBe(200);
    expect((await ask('alice', 'DELETE', at(OLD))).status).toBe(200);
    expect((await stored(DRAFT)).status).toBe('archived');
    expect((await ask('bob', 'GET', at(DRAFT))).code).toBe('NOT_FOUND');
    expect((await ask('alice', 'GET', at(DRAFT))).data?.status).toBe('archived');
    expect((await ask('bob', 'GET', at(OLD))).data?.status).toBe('archived');
    expect((await ask('bob', 'GET', '?status=archived')).data?.packages?.map(p => p.version)).toEqual([OLD]);
    // Archived again by the status change and with the whole group: what it was before stays known.
    expect((await setStatus('alice', 'archived', DRAFT)).status).toBe(200);
    expect((await ask('alice', 'DELETE', `/${encodeURIComponent(GROUP)}`)).status).toBe(200);
    expect((await ask('bob', 'GET', at(DRAFT))).code).toBe('NOT_FOUND');
    expect((await ask('bob', 'GET', at(NEW))).data?.status).toBe('archived');
  });

  it('a version archived before this change reads as before', async () => {
    await storage.createPackage(pkg('v2026-11-01-1000', 'archived'));
    expect((await ask('bob', 'GET', at('v2026-11-01-1000'))).status).toBe(200);
  });
});

describe('a beta version', () => {
  it('reads as before for everybody', async () => {
    for (const as of [null, 'bob', 'visitor', 'alice']) {
      expect((await ask(as, 'GET', at(BETA))).data?.status, String(as)).toBe('beta');
      expect((await ask(as, 'GET', '?status=beta')).data?.packages?.map(p => p.version), String(as)).toEqual([BETA]);
    }
  });
});

describe('a withdrawn version', () => {
  it('is read by its author, an operator and an account that has a copy of that version', async () => {
    await storage.createInstance(copyOf('bob', OLD));
    await storage.createInstance(copyOf('dave', NEW));
    expect((await withdraw('alice')).status).toBe(200);
    for (const as of [null, 'dave', 'visitor']) {
      expect((await ask(as, 'GET', at(OLD))).code, String(as)).toBe('NOT_FOUND');
      expect(await versionsOf(as), String(as)).toEqual([NEW, BETA]);
    }
    for (const as of ['alice', 'carol', 'bob']) {
      expect((await ask(as, 'GET', at(OLD))).data?.status, as).toBe('withdrawn');
      expect(await versionsOf(as), as).toContain(OLD);
    }
    // The copy itself is as it was, and the newer version is there to update to.
    expect((await storage.getInstance(`copy-bob-${OLD}`))).toMatchObject({ status: 'installed', packageVersion: OLD });
    expect((await ask('bob', 'GET', `/${encodeURIComponent(GROUP)}`)).data).toMatchObject({ version: NEW });
  });

  it('is read by an account that bought the package', async () => {
    const sold = 'reports::alice';
    await storage.createPackage(pkg(OLD, 'published', { packageGroupId: sold, name: 'reports', visibility: 'private' }));
    const now = new Date().toISOString();
    await storage.setMemory({
      key: saleKey(sold), ownerGaii: NS_PACKAGE_ACCOUNT_SALES, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: now, updatedAt: now,
      value: {
        groupId: sold, author: 'alice', state: 'on_sale', preview: [], updatedAt: now, prices: [{ id: 'p1', amount: 1_000_000, currency: 'EUR', createdAt: now }],
        purchases: [{ buyer: 'bob', order: 'cs_1', priceId: 'p1', amount: 1_000_000, currency: 'EUR', handler: 'test.money', sellerGhii: `alice@${NODE}`, boughtAt: now, state: 'paid', confirmed: true, covers: 'line' }],
      },
    } as MemoryRecord);
    expect((await withdraw('alice', OLD, sold)).status).toBe(200);
    expect((await ask('bob', 'GET', at(OLD, '', sold))).data?.status).toBe('withdrawn');
    expect((await ask('dave', 'GET', at(OLD, '', sold))).status).toBe(402);
    expect((await ask('carol', 'GET', at(OLD, '', sold))).status).toBe(200);
  });
});

describe('putting a withdrawn version back', () => {
  it('a version an operator withdrew stays withdrawn for its author, whatever way they take', async () => {
    expect((await withdraw('carol')).status).toBe(200);
    for (const as of ['alice', 'alicesAgent']) {
      for (const status of ['published', 'beta', 'draft']) {
        const r = await setStatus(as, status);
        expect({ as, status, answer: r.status, code: r.code }).toEqual({ as, status, answer: 403, code: 'WITHDRAWN_BY_OPERATOR' });
        expect(r.message).toContain(REASON);
        expect((await stored()).status).toBe('withdrawn');
      }
    }
    // Archiving takes nothing back, and the archived version does not come back as another status either.
    expect((await setStatus('alice', 'archived')).status).toBe(200);
    expect((await setStatus('alice', 'published')).code).toBe('WITHDRAWN_BY_OPERATOR');
    expect((await ask('alice', 'DELETE', at(OLD))).status).toBe(200);
    expect((await setStatus('alice', 'beta')).code).toBe('WITHDRAWN_BY_OPERATOR');
    expect((await stored()).status).toBe('archived');
    expect((await ask('bob', 'GET', at(OLD))).code).toBe('NOT_FOUND');
    // The author's other versions are the author's.
    expect((await setStatus('alice', 'archived', NEW)).status).toBe(200);
    expect((await setStatus('alice', 'published', NEW)).status).toBe(200);
  });

  it('an operator puts it back to what it was, and nothing else', async () => {
    expect((await withdraw('carol', BETA)).status).toBe(200);
    expect((await setStatus('carol', 'published', BETA)).status).toBe(400);
    expect((await stored(BETA)).status).toBe('withdrawn');
    expect((await setStatus('carol', 'beta', BETA)).data?.status).toBe('beta');
    expect(await withdrawnVersions(storage, GROUP)).toEqual({});
    expect((await ask('bob', 'GET', at(BETA))).status).toBe(200);
    // From here it is the author's again, and an operator changes no status that is not a withdrawal's.
    expect((await setStatus('alice', 'published', BETA)).status).toBe(200);
    expect(await setStatus('carol', 'archived', BETA)).toMatchObject({ status: 403, code: 'FORBIDDEN' });
    expect((await stored(BETA)).status).toBe('published');
  });

  it('the withdraw tool answers as the route: an operator\'s agent withdraws, another account\'s agent does not', async () => {
    const tool = (agent: string, scopes: string[]) => {
      const tools = new Map<string, (input: unknown) => Promise<{ isError?: boolean; content: Array<{ text: string }> }>>();
      const mcp = { registerTool: (name: string, _def: unknown, handler: never) => { tools.set(name, handler); } };
      const gaii = `claude#${agent}@${NODE}`;
      registerPackageTools(mcp as never, storage, config, () => gaii, new Map(), scopes, () => agentSessionCaller(gaii, agent, scopes, NODE, storage));
      return tools.get('aimeat_package_withdraw')!({ group_id: GROUP, version: OLD, reason: REASON });
    };
    // An agent of an operator without the operator word is an ordinary agent.
    for (const [agent, scopes] of [['bob', ['packages:publish', 'operator:admin']], ['carol', ['packages:publish']]] as const) {
      expect((await tool(agent, [...scopes])).isError).toBe(true);
      expect((await stored()).status).toBe('published');
    }
    const out = await tool('carol', ['packages:publish', 'operator:admin']);
    expect({ error: out.isError, status: (await stored()).status }).toEqual({ error: undefined, status: 'withdrawn' });
    expect((await setStatus('alice', 'published')).code).toBe('WITHDRAWN_BY_OPERATOR');
  });

  it('a version its own author withdrew is the author\'s to publish again', async () => {
    expect((await withdraw('alice')).status).toBe(200);
    expect(await setStatus('carol', 'published')).toMatchObject({ status: 403, code: 'FORBIDDEN' });
    expect((await setStatus('alice', 'published')).data?.status).toBe('published');
    expect((await ask('bob', 'GET', at(OLD))).status).toBe(200);
    // Other nodes are told of the withdrawn versions from this record (package-entitlements.ts repositoryListing).
    expect(await withdrawnVersions(storage, GROUP)).toEqual({});
    const listed = async () => (await repositoryListing(storage, 'another-node', {} as never)).find(r => r.group_id === GROUP)?.withdrawn;
    expect(await listed()).toBeUndefined();
    // As a draft or in the archive it is not served, so it stays listed as withdrawn.
    expect((await withdraw('alice')).status).toBe(200);
    expect((await setStatus('alice', 'draft')).status).toBe(200);
    expect(await listed()).toMatchObject([{ version: OLD, round: 2 }]);
    expect((await setStatus('alice', 'beta')).status).toBe(200);
    expect(await listed()).toBeUndefined();
  });

  it('an operator\'s withdrawal that lands as the author publishes their own withdrawn version again stands', async () => {
    const { id } = await stored();
    expect((await withdraw('alice')).status).toBe(200);
    const real = storage.updatePackage.bind(storage);
    let raced = false;
    storage.updatePackage = async (which, updates) => {
      const done = await real(which, updates);
      if (!raced && which === id && updates.status === 'published') { raced = true; storage.updatePackage = real; await withdraw('carol'); }
      return done;
    };
    expect((await setStatus('alice', 'published')).code).toBe('WITHDRAWN_BY_OPERATOR');
    expect(raced).toBe(true);
    expect((await stored()).status).toBe('withdrawn');
    expect(await withdrawnVersions(storage, GROUP)).toMatchObject({ [OLD]: { by: 'carol' } });
  });

  it('a withdrawal stored before this change counts as the operator\'s when somebody else than the author made it', async () => {
    await storage.updatePackage((await stored()).id, { status: 'withdrawn', updatedAt: new Date().toISOString() });
    const now = new Date().toISOString();
    await storage.setMemory({
      key: `withdrawn.${GROUP}`, ownerGaii: 'package-withdrawals', visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: now, updatedAt: now,
      value: { groupId: GROUP, versions: { [OLD]: { version: OLD, reason: REASON, by: 'carol', at: now } } },
    } as MemoryRecord);
    expect((await setStatus('alice', 'published')).code).toBe('WITHDRAWN_BY_OPERATOR');
    expect((await setStatus('carol', 'published')).data?.status).toBe('published');
  });

  it('a withdrawal that lands while the author publishes the version stands', async () => {
    const id = (await stored()).id;
    await setStatus('alice', 'draft');
    const real = storage.updatePackage.bind(storage);
    let raced = false;
    storage.updatePackage = async (which, updates) => {
      if (!raced && which === id && updates.status === 'published') { raced = true; storage.updatePackage = real; await withdraw('carol'); }
      return real(which, updates);
    };
    const r = await setStatus('alice', 'published');
    expect(raced).toBe(true);
    expect(r).toMatchObject({ status: 403, code: 'WITHDRAWN_BY_OPERATOR' });
    expect((await stored()).status).toBe('withdrawn');
  });

  it('a version withdrawn again after it was put back reaches the copies again', async () => {
    await storage.createInstance(copyOf('bob', OLD));
    const told = async () => ((await storage.getMemory(NS_UPDATE_NOTICES, `copy-bob-${OLD}:withdrawn`))?.value as { version?: string } | undefined)?.version;
    expect((await withdraw('carol')).status).toBe(200);
    const first = await told();
    expect(first).toBe(OLD);
    expect((await setStatus('carol', 'published')).status).toBe(200);
    expect((await withdraw('carol')).status).toBe(200);
    expect(await told()).not.toBe(first);
    expect((await stored()).status).toBe('withdrawn');
    expect((await setStatus('alice', 'published')).code).toBe('WITHDRAWN_BY_OPERATOR');
  });
});
