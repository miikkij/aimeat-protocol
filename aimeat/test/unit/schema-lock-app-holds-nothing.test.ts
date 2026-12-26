/**
 * @file test/unit/schema-lock-app-holds-nothing.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An app acts in its owner's identity and holds no schema lock (services/schema-lock/write.ts
 *   lockHold): a lock stored under the owner's identity, as a workspace's and an installed package's is,
 *   stays as it is when an app holding memory:write asks to change or remove it. The owner in person and
 *   the owner's agent with the permission change and remove the same lock.
 * @usage cd aimeat && pnpm exec vitest run test/unit/schema-lock-app-holds-nothing.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 72, F-6e342fdbc0).
 */
import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, people, now, NODE } from './erasure-test-kit.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { callerFromAuth, type CallerContext } from '../../src/services/caller-context.js';
import { removeSchemaLock, writeSchemaLock } from '../../src/services/schema-lock/write.js';
import type { OrganismMembershipRecord, OrganismRecord, SchemaRecord } from '../../src/storage/interface.js';

requirePostgresWhenAsked('schema-lock-app-holds-nothing');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const config: AimeatConfig = { ...loadConfig({}).config, nodeId: NODE };
const SHAPE = { type: 'object', required: ['title'], properties: { title: { type: 'string' } } };
const LOOSE = { type: 'object' };

beforeAll(() => { setThisNodeId(NODE); });

describe.each(names)('an app and the locks in its owner\'s identity (%s)', (which) => {
  /** Alice's organism with a lock of a workspace, and a lock a package installed on her own records. */
  async function world() {
    const s = storageOf(which);
    const p = await people(s);
    const org = randomUUID();
    await s.createOrganism({
      id: org, name: 'Harbour', description: 'x', type: 'project', interests: [], creatorGhii: p.aliceGhii, createdBy: p.aliceGhii,
      owners: [p.alice], admins: [], members: [p.alice], agentGaiis: [], boardId: `b-${org}`, joinPolicy: 'invite_only',
      maxMembers: 10, visibility: 'private', moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false },
      memoryNamespace: `organism.${org}`, createdAt: now(), updatedAt: now(),
    } as OrganismRecord);
    await s.createMembership({ id: `m-${org}`, organismId: org, ghii: p.alice, role: 'creator', status: 'active', joinedAt: now() } as OrganismMembershipRecord);
    const lock = (keyPattern: string, account?: string): SchemaRecord => ({ keyPattern, applyTo: 'prefix', schemaJson: SHAPE, schemaMode: 'open',
      lockedBy: p.aliceGhii, setAt: now(), updatedAt: now(), ...(account ? { account } : {}) });
    const places: Array<{ key: string; account?: string }> = [{ key: `organism.${org}.meta.plan` }, { key: 'recipes', account: p.alice }];
    for (const { key, account } of places) await s.setSchema(lock(key, account));

    const as = (sub: string, role: string, scopes: string[]) => callerFromAuth({ sub, owner: p.alice, roles: [role], scopes }, NODE, s);
    const change = (who: CallerContext, key: string) => writeSchemaLock({ storage: s, config }, who, key, { schema: LOOSE, apply_to: 'prefix', schema_mode: 'open' });
    const remove = (who: CallerContext, key: string) => removeSchemaLock({ storage: s, config }, who, key, 'prefix');
    const stored = async (at: { key: string; account?: string }) => (await s.getSchema(at.key, 'prefix', at.account))?.schemaJson ?? null;
    return { ...p, places, as, change, remove, stored };
  }

  it('an app holding memory:write changes and removes none of them', async () => {
    const w = await world();
    const app = w.as(w.aliceGhii, 'app', ['memory:read', 'memory:write', 'memory:write-as-owner', 'organism:write']);
    for (const at of w.places) {
      expect(await w.change(app, at.key), at.key).toMatchObject({ ok: false, status: 403, code: 'ACCESS_DENIED' });
      expect(await w.remove(app, at.key), at.key).toMatchObject({ ok: false, status: 403, code: 'NOT_SCHEMA_OWNER' });
      expect(await w.stored(at), at.key).toEqual(SHAPE);
    }
  });

  it('the owner in person changes and removes them', async () => {
    const w = await world();
    const owner = w.as(w.alice, 'owner', []);
    for (const at of w.places) {
      expect(await w.change(owner, at.key), at.key).toMatchObject({ ok: true });
      expect(await w.stored(at), at.key).toEqual(LOOSE);
      expect(await w.remove(owner, at.key), at.key).toMatchObject({ ok: true });
      expect(await w.stored(at), at.key).toBeNull();
    }
  });

  it('the owner\'s agent with the permission does too, and one with memory:write alone is told what it needs', async () => {
    const w = await world();
    const name = `helper#${w.aliceGhii}`;
    const alone = w.as(name, 'agent', ['memory:write']);
    const agent = w.as(name, 'agent', ['memory:write', 'memory:write-as-owner', 'organism:write']);
    for (const at of w.places) {
      expect(await w.remove(alone, at.key), at.key).toMatchObject({ ok: false, status: 403 });
      expect(await w.change(agent, at.key), at.key).toMatchObject({ ok: true });
      expect(await w.remove(agent, at.key), at.key).toMatchObject({ ok: true });
      expect(await w.stored(at), at.key).toBeNull();
    }
  });
});
