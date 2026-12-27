/**
 * @file test/unit/sso-detach-race.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description change-prover proof for F-dd4309bf83, on both storage providers: detach_connection reads
 *   the connection, checks that it is bound to the caller's organism, and then clears the binding. An
 *   operator who moves the same connection to another organism between that read and that write keeps
 *   the new binding: the owner of organism A never removes a binding to organism B. Before the fix the
 *   write was unconditional and B's binding was cleared ("expected null to be 'bobs'"); the detach now
 *   clears it with storage.clearSsoConnectionOrganismIf and answers 404 NOT_FOUND. The designed use
 *   (a detach with no race clears the binding) is proved beside it.
 *
 *   Runs SQLite always and PostgreSQL when DATABASE_URL is set (AIMEAT_CONFORMANCE_REQUIRE_POSTGRES=true
 *   makes a missing DATABASE_URL a failure).
 * @usage cd aimeat && pnpm exec vitest run test/unit/sso-detach-race.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-15 — Both providers, unique ids and cleanup for a shared database, the designed use.
 *   v1.0.0 — 2026-12-15 — Initial (change-prover run on 60b9569c5).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { Storage, OrganismRecord, OrganismMembershipRecord } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { createSsoConnection, updateSsoConnectionAdmin } from '../../src/services/sso/connections.js';
import { setGroupsDirectorySettings } from '../../src/services/organism-groups/groups.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders } from './erasure-test-kit.js';

requirePostgresWhenAsked('sso-detach-race');

const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);

const NODE = 'aimeat-local-001-dev';
let config: AimeatConfig;
beforeAll(() => {
  config = { ...loadConfig().config, nodeId: NODE, ssoConnectionsLocked: false, baseUrl: 'http://127.0.0.1:1' } as AimeatConfig;
});

describe.each(names)('detach_connection and an operator\'s concurrent rebinding, %s', (backend) => {
  const madeOrgs: string[] = [];
  const madeSso: string[] = [];
  afterAll(async () => {
    const storage = storageOf(backend);
    for (const id of madeSso) await storage.deleteSsoConnection(id).catch(() => false);
    for (const id of madeOrgs) await storage.deleteOrganism(id).catch(() => false);
  });

  async function organism(storage: Storage, id: string, owner: string): Promise<void> {
    const stamp = new Date().toISOString();
    await storage.createOrganism({
      id, name: `Org ${id}`, description: 'x', type: 'team', interests: [], creatorGhii: owner, createdBy: owner, owners: [owner],
      admins: [owner], members: [owner], agentGaiis: [], boardId: `b-${id}`, joinPolicy: 'invite_only',
      maxMembers: 50, visibility: 'private', moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false },
      memoryNamespace: `organism.${id}`, createdAt: stamp, updatedAt: stamp,
    } as OrganismRecord);
    madeOrgs.push(id);
    await storage.createMembership({ id: `m-${id}-${owner}`, organismId: id, ghii: owner, role: 'creator', status: 'active', joinedAt: stamp } as OrganismMembershipRecord);
  }

  /** Two organisms (alice owns A, bob owns B) and a connection bound to A. */
  async function scene(storage: Storage): Promise<{ a: string; b: string; conn: string; alice: string }> {
    const tag = randomUUID().slice(0, 8);
    const a = `alices-${tag}`, b = `bobs-${tag}`, conn = `contoso-${tag}`, alice = `alice${tag}`;
    await organism(storage, a, alice);
    await organism(storage, b, `bob${tag}`);
    const made = await createSsoConnection(config, storage, { id: conn, name: 'Contoso Oy', organism_id: a }, 'op');
    expect(made.ok).toBe(true);
    madeSso.push(conn);
    return { a, b, conn, alice };
  }

  it('the owner of A does not remove a binding the operator moved to B while the detach ran', async () => {
    const storage = storageOf(backend);
    const { a, b, conn, alice } = await scene(storage);

    // The operator's PUT lands right after detach read the connection, before detach writes.
    let moved = false;
    const racing = new Proxy(storage, {
      get(target, prop, receiver) {
        const v = Reflect.get(target, prop, receiver);
        if (prop !== 'getSsoConnection' || typeof v !== 'function') return typeof v === 'function' ? v.bind(target) : v;
        return async (id: string) => {
          const read = await (v as Storage['getSsoConnection']).call(target, id);
          if (!moved && id === conn) {
            moved = true;
            const r = await updateSsoConnectionAdmin(config, target, conn, { organism_id: b }, { owner: 'op', principal: 'op' });
            expect(r.ok).toBe(true);
          }
          return read;
        };
      },
    }) as unknown as Storage;

    const caller = callerFromAuth({ sub: alice, owner: alice, roles: ['owner'], scopes: [] }, NODE, racing);
    const r = await setGroupsDirectorySettings({ storage: racing, config }, caller, a, { detach_connection: conn });

    expect(moved).toBe(true);
    // The detach answers as for a connection not bound to A, the same refusal as before the race.
    expect(r.ok ? 200 : r.status).toBe(404);
    // The operator bound the connection to B; alice may remove it only from her own organism A.
    expect((await storage.getSsoConnection(conn))?.organismId).toBe(b);
  });

  it('the conditional clear changes nothing for another organism and clears the binding for its own', async () => {
    const storage = storageOf(backend);
    const { a, b, conn } = await scene(storage);
    expect(await storage.clearSsoConnectionOrganismIf(conn, b)).toBe(false);
    expect((await storage.getSsoConnection(conn))?.organismId).toBe(a);
    expect(await storage.clearSsoConnectionOrganismIf(conn, a)).toBe(true);
    expect((await storage.getSsoConnection(conn))?.organismId).toBeNull();
  });

  it('with no race, the owner of A removes the binding (the designed use)', async () => {
    const storage = storageOf(backend);
    const { a, conn, alice } = await scene(storage);
    const caller = callerFromAuth({ sub: alice, owner: alice, roles: ['owner'], scopes: [] }, NODE, storage);
    const r = await setGroupsDirectorySettings({ storage, config }, caller, a, { detach_connection: conn });
    expect(r.ok).toBe(true);
    expect((await storage.getSsoConnection(conn))?.organismId).toBeNull();
  });
});
