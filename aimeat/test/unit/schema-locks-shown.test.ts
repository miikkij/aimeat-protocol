/**
 * @file test/unit/schema-locks-shown.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which node-wide lock rows the list shows (services/schema-lock/internal/shown.ts), over rows as an
 *   older version stored them: with the real store, on SQLite.
 *
 *   The rows an older node can hold: the seeder's under an earlier node id, a reserved name's, the
 *   operator's own and their agent's, an ordinary account's that stayed node-wide, an erased account's,
 *   an organism's. Alice sees the node's, the operator's, her own and her organisms'; the operator all; a
 *   caller with no sign-in the node's and the operator's. The list changes no row, so what governs a
 *   write is as before.
 * @usage cd aimeat && pnpm exec vitest run test/unit/schema-locks-shown.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-26 — A caller with no sign-in.
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AimeatConfig } from '../../src/config.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { locksShownTo } from '../../src/services/schema-lock/internal/shown.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { SchemaRecord, Storage } from '../../src/storage/interface.js';

const NODE = 'aimeat-shown-1';
const AT = '2026-02-01T00:00:00.000Z';
const config = { nodeId: NODE } as AimeatConfig;
let storage: Storage;

const row = (keyPattern: string, lockedBy: string): SchemaRecord =>
    ({ keyPattern, applyTo: 'prefix', schemaJson: { type: 'object' }, schemaMode: 'open', lockedBy, setAt: AT, updatedAt: AT });

const ROWS: SchemaRecord[] = [
    row('seeded', 'system@an-earlier-node-id'), row('reserved', 'system'),
    row('ops', 'olga'), row('opsagent', `bot#olga@${NODE}`),
    row('alices', `alice@${NODE}`), row('alicesagent', `bot#alice@${NODE}`),
    row('bobs', 'bob'), row('erased', 'erased:1234'),
    row('organism.o-alice.shared.x', 'alice'), row('organism.o-bob.shared.x', 'bob'), row('organism.*.w.*.x', 'olga'),
    row(`csm.bob.never-registered`, 'bob'),
];

const as = (name: string, roles = ['owner']) => callerFromAuth({ sub: name, owner: name, roles, scopes: [] }, NODE, storage);
const keys = async (name: string, roles?: string[]) => (await locksShownTo({ storage, config }, as(name, roles), ROWS)).map(r => r.keyPattern);

beforeAll(async () => {
    storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' });
    for (const [name, roles] of [['olga', ['owner', 'operator']], ['alice', ['owner']], ['bob', ['owner']]] as const) {
        await storage.createOwner({ name, publicKey: `pk-${name}`, createdAt: '2026-01-01T00:00:00.000Z', roles: [...roles] } as never);
    }
    for (const who of ['alice', 'bob']) {
        await storage.createOrganism({
            id: `o-${who}`, name: who, description: 'x', type: 'project', interests: [], creatorGhii: who, createdBy: who, owners: [who], admins: [],
            members: [who], agentGaiis: [], boardId: `b-${who}`, joinPolicy: 'approval_required', maxMembers: 5, visibility: 'private',
            moderationConfig: { flagsEnabled: true, autoHideThreshold: 5, appealsEnabled: false }, memoryNamespace: `organism.o-${who}`, createdAt: AT, updatedAt: AT,
        } as never);
        await storage.createMembership({ id: `m-${who}`, organismId: `o-${who}`, ghii: who, role: 'creator', status: 'active', joinedAt: AT } as never);
    }
});
afterAll(async () => { await (storage as unknown as { close?: () => void | Promise<void> }).close?.(); });

describe('the node-wide locks the list shows', () => {
    it('alice sees the node\'s, the operator\'s, her own and her organism\'s', async () => {
        expect(await keys('alice')).toEqual(['seeded', 'reserved', 'ops', 'opsagent', 'alices', 'alicesagent', 'organism.o-alice.shared.x', 'organism.*.w.*.x']);
    });
    it('bob sees his, and no row of alice\'s', async () => {
        expect(await keys('bob')).toEqual(['seeded', 'reserved', 'ops', 'opsagent', 'bobs', 'organism.o-bob.shared.x', 'organism.*.w.*.x', 'csm.bob.never-registered']);
    });
    it('a caller with no sign-in sees the node\'s and the operator\'s, and no ordinary account\'s or organism\'s', async () => {
        const rows = await locksShownTo({ storage, config }, null, ROWS);
        expect(rows.map(r => r.keyPattern)).toEqual(['seeded', 'reserved', 'ops', 'opsagent', 'organism.*.w.*.x']);
    });
    it('the operator sees every row, an erased account\'s too', async () => {
        expect(await keys('olga', ['owner', 'operator'])).toEqual(ROWS.map(r => r.keyPattern));
    });
});
