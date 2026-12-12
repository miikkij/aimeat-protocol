/**
 * @file test/unit/file-store-erasure.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description eraseOwnerFileStores: an erased account's own stores record and its approval go, another
 *   person's stay, and an answer the erased account gave others as an operator (or through one of its
 *   agents) names the pseudonym instead of the account (review in portions, unit M2).
 * @version-history
 *   v1.0.0 — 2026-12-13 — Initial.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import {
    APPROVALS_KEY, FILE_STORE_PRINCIPAL, OWNER_STORE_PREFIX, eraseOwnerFileStores, readApprovals, updateApprovals,
} from '../../src/services/file-store/owner-file-store.js';

const NODE = 'fs-erasure-test';
let storage: Storage;
let config: AimeatConfig;

beforeAll(async () => {
    setThisNodeId(NODE);
    storage = new SqliteStorage(':memory:') as unknown as Storage;
    config = { ...loadConfig().config, nodeId: NODE };
    const at = new Date().toISOString();
    for (const account of ['bob', 'carol']) {
        await storage.setMemory({
            key: `${OWNER_STORE_PREFIX}${account}`, ownerGaii: FILE_STORE_PRINCIPAL(NODE),
            value: { spec: 'aimeat.owner-file-stores/v2', owner: account, stores: [] },
            visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at,
        } as never);
    }
    await updateApprovals({ storage, config }, () => ({
        spec: 'aimeat.file-store-approvals/v1',
        owners: [
            { owner: 'bob', state: 'approved', at, by: `olga@${NODE}` },
            { owner: 'carol', state: 'approved', at, by: `olga@${NODE}` },
            { owner: 'dave', state: 'declined', at, by: `helper#olga@${NODE}` },
            { owner: 'erin', state: 'approved', at, by: `pat@${NODE}` },
            { owner: 'olga', state: 'approved', at, by: `olga@${NODE}` },
        ],
    }));
});

afterAll(() => { setThisNodeId(null); });

describe('eraseOwnerFileStores', () => {
    it('removes the erased account\'s stores record and its approval, and keeps another person\'s', async () => {
        await eraseOwnerFileStores({ storage, config }, 'bob', 'erased-party-1');
        expect(await storage.getMemory(FILE_STORE_PRINCIPAL(NODE), `${OWNER_STORE_PREFIX}bob`)).toBeNull();
        expect(await storage.getMemory(FILE_STORE_PRINCIPAL(NODE), `${OWNER_STORE_PREFIX}carol`)).not.toBeNull();
        const approvals = await readApprovals({ storage, config });
        expect(approvals.owners.map(o => o.owner)).not.toContain('bob');
        expect(approvals.owners.map(o => o.owner)).toContain('carol');
    });

    it('names the pseudonym on the answers an erased operator, or its agent, gave others; another operator\'s answer keeps its name', async () => {
        await eraseOwnerFileStores({ storage, config }, 'olga', 'erased-party-2');
        const approvals = await readApprovals({ storage, config });
        const byOwner = Object.fromEntries(approvals.owners.map(o => [o.owner, o]));
        expect(byOwner.olga).toBeUndefined();
        expect(byOwner.carol.by).toBe('erased-party-2');
        expect(byOwner.carol.state).toBe('approved');
        expect(byOwner.dave.by).toBe('erased-party-2');
        expect(byOwner.erin.by).toBe(`pat@${NODE}`);
        expect(JSON.stringify((await storage.getMemory(FILE_STORE_PRINCIPAL(NODE), APPROVALS_KEY))?.value)).not.toContain('olga');
    });
});
