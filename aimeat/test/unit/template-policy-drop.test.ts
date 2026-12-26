/**
 * @file test/unit/template-policy-drop.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The once-only boot step that clears the AI rules the project template wrote
 *   (services/workspace/operations/template-policy-drop.ts), with the real store (PostgreSQL too when DATABASE_URL
 *   is set).
 *
 *   Attack: a place whose rules a person saved must keep them: another level, another list, a list in
 *   another order, or written rules beside the template's values. Usage: an organism and a workspace that
 *   hold exactly the template's value lose it, and nothing else in the manifest changes. Ambiguous: a
 *   manifest with no policy is not written, an archived organism is cleared too, and a second run does
 *   nothing, so a person who later picks the same values keeps them.
 * @usage cd aimeat && pnpm exec vitest run test/unit/template-policy-drop.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { rmSync, existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { AimeatConfig } from '../../src/config.js';
import type { Storage, OrganismRecord, MemoryRecord } from '../../src/storage/interface.js';
import { dropTemplatePolicyOnce, isTemplatePolicy } from '../../src/services/workspace/operations/template-policy-drop.js';

requirePostgresWhenAsked('template-policy-drop');

const SQLITE_PATH = `./test/.template-policy-drop-${process.pid}.db`;
const PG_URL = process.env.DATABASE_URL ?? '';
const provs: Array<{ name: string; storage: Storage }> = [];
const STAMP = '2026-11-01T00:00:00.000Z';
const TEMPLATE = { agentAutonomy: 'L3', alwaysGate: ['external-release', 'spend', 'data-egress', 'data-model-change'] };

beforeAll(async () => {
    provs.push({ name: 'sqlite', storage: await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH }) });
    if (PG_URL) provs.push({ name: 'postgres-kysely', storage: await createStorage({ provider: 'postgres-kysely', dbUrl: PG_URL }) });
}, 60_000);

afterAll(async () => {
    for (const { storage } of provs) await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
    for (const suffix of ['', '-wal', '-shm']) {
        const p = SQLITE_PATH + suffix;
        if (existsSync(p)) { try { rmSync(p); } catch { /* the test's own scratch */ } }
    }
});

describe('isTemplatePolicy', () => {
    it('is the template value exactly', () => {
        expect(isTemplatePolicy(TEMPLATE)).toBe(true);
        expect(isTemplatePolicy({ ...TEMPLATE, agentRules: [] })).toBe(false);
        expect(isTemplatePolicy({ ...TEMPLATE, agentAutonomy: 'L2' })).toBe(false);
        expect(isTemplatePolicy({ ...TEMPLATE, alwaysGate: [...TEMPLATE.alwaysGate].reverse() })).toBe(false);
        expect(isTemplatePolicy({ ...TEMPLATE, alwaysGate: TEMPLATE.alwaysGate.slice(1) })).toBe(false);
        expect(isTemplatePolicy(undefined)).toBe(false);
    });
});

describe.each([['sqlite'], ['postgres-kysely']])('the step on %s', (name) => {
    const N = `aimeat-test-001-tp${randomUUID().slice(0, 8)}`;
    const alice = `alice@${N}`;
    const config = { nodeId: N } as AimeatConfig;
    const org = `tp-${randomUUID()}`;
    const archived = `tp-${randomUUID()}`;
    const storage = () => provs.find(p => p.name === name)?.storage;
    const put = (key: string, value: unknown) => storage()!.setMemory({ key, ownerGaii: alice, value, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: STAMP, updatedAt: STAMP } as MemoryRecord);
    const manifest = async (key: string) => (await storage()!.getMemory(alice, key))!;
    const seedOrg = (id: string, over: Partial<OrganismRecord> = {}) => storage()!.createOrganism({
        id, name: 'Template Org', description: 'x', type: 'project', interests: [], creatorGhii: alice, createdBy: alice, owners: [alice],
        admins: [alice], members: [alice], agentGaiis: [], boardId: 'b1', joinPolicy: 'invite_only', maxMembers: 10, visibility: 'private',
        moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false },
        memoryNamespace: `organism.${id}`, createdAt: STAMP, updatedAt: STAMP, ...over,
    } as OrganismRecord);
    const key = (ws: string) => `organism.${org}.w.${ws}.meta.manifest`;
    const base = { manifestVersion: '1', name: 'P', kind: 'project', objectTypes: [], entry: { loadHint: 'readme' } };

    it('clears the template value and leaves every rule a person set', async (ctx) => {
        if (!storage()) return ctx.skip();
        await seedOrg(org);
        await seedOrg(archived, { archivedAt: STAMP } as Partial<OrganismRecord>);
        await put(`organism.${org}.meta.workspaces`, { workspaces: ['w1', 'w2', 'w3', 'w4'].map(id => ({ id, name: id, createdAt: STAMP, createdBy: 'alice' })) });
        await put(`organism.${org}.meta.manifest`, { ...base, policy: TEMPLATE });
        await put(`organism.${archived}.meta.manifest`, { ...base, policy: TEMPLATE });
        await put(key('w1'), { ...base, policy: TEMPLATE });
        await put(key('w2'), { ...base, policy: { ...TEMPLATE, agentRules: ['Be brief.'] } });
        await put(key('w3'), { ...base, policy: { agentAutonomy: 'L1' } });
        await put(key('w4'), base);

        expect(await dropTemplatePolicyOnce(storage()!, config)).toBe(3);

        for (const k of [`organism.${org}.meta.manifest`, `organism.${archived}.meta.manifest`, key('w1')]) {
            const rec = await manifest(k);
            expect(rec.value, k).toEqual(base);
            expect(new Date(rec.updatedAt).toISOString(), k).toBe(STAMP);
        }
        expect((await manifest(key('w2'))).value).toEqual({ ...base, policy: { ...TEMPLATE, agentRules: ['Be brief.'] } });
        expect((await manifest(key('w3'))).value).toEqual({ ...base, policy: { agentAutonomy: 'L1' } });
        expect((await manifest(key('w4'))).version).toBe(1);
    });

    it('runs once: the same values set later are a choice and stay', async (ctx) => {
        if (!storage()) return ctx.skip();
        await put(key('w4'), { ...base, policy: TEMPLATE });
        expect(await dropTemplatePolicyOnce(storage()!, config)).toBeNull();
        expect((await manifest(key('w4'))).value).toEqual({ ...base, policy: TEMPLATE });
    });
});
