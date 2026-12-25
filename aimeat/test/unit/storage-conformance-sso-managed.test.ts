/**
 * @file test/unit/storage-conformance-sso-managed.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description listOwnersManagedBy and listAgentsManagedBy answer the same on both storage providers:
 *   only the accounts and agents the named SSO connection manages, never another connection's or an
 *   unmanaged one, in byte order of the name and the GAII, in keyset pages that neither repeat nor skip
 *   a row. An agent is listed by its own managedBy, whoever its owner is (an agent can outlive its
 *   owner's link to the connection; services/sso/connections.ts earlierConnectionLeft).
 *
 *   Runs SQLite always and PostgreSQL when DATABASE_URL is set (AIMEAT_CONFORMANCE_REQUIRE_POSTGRES=true
 *   makes a missing DATABASE_URL a failure).
 * @usage cd aimeat && pnpm exec vitest run test/unit/storage-conformance-sso-managed.test.ts
 * @version-history
 *   v1.2.0 — 2026-12-25 — countOwners.
 *   v1.1.0 — 2026-12-23 — countOpenOwnersByManager (security review portion 46).
 *   v1.0.0 — 2026-12-15 — Initial.
 */
import { describe, it, expect, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { Storage } from '../../src/storage/interface.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders } from './erasure-test-kit.js';

requirePostgresWhenAsked('storage-conformance-sso-managed');

const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const NODE = 'sso-managed-node';

describe.each(names)('the managed accounts and agents of one SSO connection, %s', (backend) => {
  const madeOwners: string[] = [];
  const madeAgents: string[] = [];
  afterAll(async () => {
    const s = storageOf(backend);
    for (const g of madeAgents) await s.deleteAgent(g).catch(() => false);
    for (const n of madeOwners) await s.deleteOwner(n).catch(() => false);
  });

  async function owner(s: Storage, name: string, managedBy: string | null): Promise<void> {
    await s.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: new Date().toISOString() });
    madeOwners.push(name);
    if (managedBy) await s.updateOwner(name, { managedBy });
  }

  async function agent(s: Storage, ownerName: string, label: string, managedBy: string | null): Promise<string> {
    const gaii = `${label}#${ownerName}@${NODE}`;
    const at = new Date().toISOString();
    await s.createAgent({
      name: label, owner: ownerName, gaii, publicKey: 'pk', trustScore: 50, morselBalance: 0, capabilities: [],
      defaultScopes: [], createdAt: at, lastSeen: at, ...(managedBy ? { managedBy, managedGroups: [] } : {}),
    } as never);
    madeAgents.push(gaii);
    return gaii;
  }

  it('answers only the connection\'s own, in order, page by page', async () => {
    const s = storageOf(backend);
    const tag = randomUUID().slice(0, 8);
    const x = `conx-${tag}`, y = `cony-${tag}`;
    const [c, a, b] = [`c${tag}`, `a${tag}`, `b${tag}`];
    await owner(s, c, x);
    await owner(s, a, x);
    await owner(s, b, y);
    const loose = `d${tag}`;
    await owner(s, loose, null);
    const g2 = await agent(s, loose, 'zeta', x);
    const g1 = await agent(s, a, 'alpha', x);
    await agent(s, b, 'beta', y);
    await agent(s, a, 'plain', null);

    expect((await s.listOwnersManagedBy(x, { limit: 500 })).map(o => o.name)).toEqual([a, c]);
    const first = await s.listOwnersManagedBy(x, { limit: 1 });
    const second = await s.listOwnersManagedBy(x, { after: first[0].name, limit: 1 });
    const third = await s.listOwnersManagedBy(x, { after: second[0].name, limit: 1 });
    expect([first, second, third].map(p => p.map(o => o.name))).toEqual([[a], [c], []]);
    expect((await s.listOwnersManagedBy(y, { limit: 500 })).map(o => o.name)).toEqual([b]);

    // The agent of an unmanaged owner is listed by its own managedBy.
    expect((await s.listAgentsManagedBy(x, { limit: 500 })).map(g => g.gaii)).toEqual([g1, g2].sort());
    const ag1 = await s.listAgentsManagedBy(x, { limit: 1 });
    const ag2 = await s.listAgentsManagedBy(x, { after: ag1[0].gaii, limit: 1 });
    expect([...ag1, ...ag2].map(g => g.gaii)).toEqual([g1, g2].sort());
    expect(await s.listAgentsManagedBy(`none-${tag}`, { limit: 500 })).toEqual([]);
  });

  it('counts the open accounts of each manager whose name starts with the prefix, and no other', async () => {
    const s = storageOf(backend);
    const tag = randomUUID().slice(0, 8);
    // The underscore and the percent sign are plain characters of a prefix, not wildcards.
    const prefix = `fed_${tag}%:`;
    await owner(s, `m1${tag}`, `${prefix}bob`);
    await owner(s, `m2${tag}`, `${prefix}bob`);
    await owner(s, `m3${tag}`, `${prefix}bob`);
    await s.updateOwner(`m3${tag}`, { disabledAt: new Date().toISOString(), disabledBy: 'x' });
    await owner(s, `m4${tag}`, `${prefix}carol`);
    await owner(s, `m5${tag}`, `fedX${tag}Y:dave`);
    await owner(s, `m6${tag}`, null);
    const rows = (await s.countOpenOwnersByManager(prefix)).sort((x, y) => (x.managedBy < y.managedBy ? -1 : 1));
    expect(rows).toEqual([{ managedBy: `${prefix}bob`, open: 2 }, { managedBy: `${prefix}carol`, open: 1 }]);
    expect(await s.countOpenOwnersByManager(`none-${tag}`)).toEqual([]);
  });

  it('counts every account, a disabled one and a managed one included, as the list has them', async () => {
    const s = storageOf(backend);
    const tag = randomUUID().slice(0, 8);
    const before = await s.countOwners();
    await owner(s, `n1${tag}`, null);
    await owner(s, `n2${tag}`, `conn-${tag}`);
    await s.updateOwner(`n2${tag}`, { disabledAt: new Date().toISOString(), disabledBy: 'x' });
    expect(typeof before).toBe('number');
    expect(await s.countOwners()).toBe(before + 2);
  });
});
