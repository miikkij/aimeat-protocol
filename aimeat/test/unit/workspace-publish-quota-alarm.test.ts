/**
 * @file test/unit/workspace-publish-quota-alarm.test.ts
 * @description A workspace publish raises the memory bands (80% and 95%) for the principals it wrote
 *   keys for. A publish stores `.version.N` and `.latest` straight through storage and asked no band,
 *   so an account filled by published records (an organisation node's import, a form taking feedback)
 *   heard nothing until its key limit refused a draft. Real SQLite storage, a key limit of 20, and the
 *   bell entry read back from the recipient's own notifications.
 * @version-history
 *   v1.0.0 — 2026-12-01 — Written with checkMemoryQuotaAlarmFromTotals.
 */
import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage, MemoryRecord } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { createOrganismHelpers } from '../../src/routes/organisms/shared.js';
import { NOTIF_PREFIX } from '../../src/services/notify.js';
import { __resetQuotaAlarmThrottle } from '../../src/services/quota-alarm.js';

const ORG = '7a2b9c1d-3e4f-4a5b-8c6d-0e1f2a3b4c5d';
const WS = 'ws-quotaband1';
const SPACE = 'crm.contacts';

let storage: Storage;
let config: AimeatConfig;
let OWNER = '';

const root = () => `organism.${ORG}.w.${WS}`;

async function put(key: string, owner: string, value: unknown): Promise<void> {
    const now = new Date().toISOString();
    await storage.setMemory({ key, ownerGaii: owner, value, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: now, updatedAt: now } as MemoryRecord);
}

/** The titles of the owner's quota bell entries, waiting briefly: the alarm is never awaited by the publish. */
async function quotaTitles(expectAtLeast: number): Promise<string[]> {
    for (let i = 0; i < 40; i++) {
        const rows = await storage.listMemory(OWNER, { prefix: NOTIF_PREFIX });
        const titles = rows
            .map(r => r.value as { type?: string; title?: string })
            .filter(v => v?.type === 'quota_warning')
            .map(v => String(v.title));
        if (titles.length >= expectAtLeast) return titles;
        await new Promise(r => setTimeout(r, 25));
    }
    const rows = await storage.listMemory(OWNER, { prefix: NOTIF_PREFIX });
    return rows.map(r => r.value as { type?: string; title?: string }).filter(v => v?.type === 'quota_warning').map(v => String(v.title));
}

async function clearNotifications(): Promise<void> {
    const rows = await storage.listMemory(OWNER, { prefix: NOTIF_PREFIX });
    if (rows.length) await storage.bulkDeleteMemory(rows.map(r => ({ ownerGaii: OWNER, key: r.key })));
}

beforeAll(async () => {
    config = { ...loadConfig().config, memoryMaxKeysPerAgent: 20 };
    OWNER = `alice@${config.nodeId}`;
    storage = new SqliteStorage(':memory:') as unknown as Storage;
    const now = new Date().toISOString();
    await storage.createGHII({ username: 'alice', nodeId: config.nodeId, ghii: OWNER, displayName: 'Alice', ownerName: 'alice', verificationLevel: 0, totpEnabled: false, createdAt: now, updatedAt: now });
    await storage.createOrganism({
        id: ORG, name: 'CRM', description: '', type: 'project', interests: [],
        creatorGhii: OWNER, createdBy: OWNER, owners: [OWNER], admins: [OWNER], members: [OWNER], agentGaiis: [],
        boardId: 'board-q', joinPolicy: 'invite_only', maxMembers: 100, visibility: 'private',
        moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false },
        memoryNamespace: `organism.${ORG}`, createdAt: now, updatedAt: now,
    });
    await storage.createMembership({ id: 'm-q', organismId: ORG, ghii: 'alice', role: 'creator', status: 'active', joinedAt: now });
    // Two keys of the owner's own before any publish: the registry and the manifest.
    await put(`organism.${ORG}.meta.workspaces`, OWNER, { workspaces: [{ id: WS, name: 'CRM', createdAt: now, createdBy: 'alice' }] });
    await put(`${root()}.meta.manifest`, OWNER, {
        manifestVersion: '1', name: 'CRM', kind: 'project',
        objectTypes: [{ name: 'contact', namespace: SPACE, mode: 'records', backing: 'memory', versioned: true }],
    });
});

beforeEach(() => { __resetQuotaAlarmThrottle(); });

describe('a workspace publish raises the memory bands', () => {
    it('below 80% the batch publish raises nothing', async () => {
        const H = createOrganismHelpers(config, storage);
        // 3 records: .latest + .version.1 each, 2 + 6 = 8 of 20 keys (40%).
        const values = Object.fromEntries(['c1', 'c2', 'c3'].map(id => [id, { value: { id, name: id } }]));
        const out = await H.publishDraftsBatch(ORG, WS, SPACE, Object.keys(values), OWNER, undefined, values);
        expect(out.results.every(r => r.ok)).toBe(true);
        await new Promise(r => setTimeout(r, 100));
        expect(await quotaTitles(0)).toEqual([]);
    });

    it('a batch publish that takes the account past 80% raises the 80% band to its owner', async () => {
        const H = createOrganismHelpers(config, storage);
        // 4 more: 8 + 8 = 16 of 20 keys (80%).
        const values = Object.fromEntries(['c4', 'c5', 'c6', 'c7'].map(id => [id, { value: { id, name: id } }]));
        const out = await H.publishDraftsBatch(ORG, WS, SPACE, Object.keys(values), OWNER, undefined, values);
        expect(out.results.every(r => r.ok)).toBe(true);
        const titles = await quotaTitles(1);
        expect(titles).toHaveLength(1);
        expect(titles[0]).toContain('80%');
    });

    it('a single publish raises the 80% band at 90% and the 95% band past it', async () => {
        await clearNotifications();
        const H = createOrganismHelpers(config, storage);
        // One record more: 16 + 2 = 18 (90%), and one more after it: 20 (100%).
        for (const id of ['c8', 'c9']) {
            await put(`${root()}.${SPACE}.${id}.draft`, OWNER, { id, name: id });
            const out = await H.publishDraft(ORG, WS, SPACE, id, OWNER, null);
            expect(out.ok).toBe(true);
        }
        // The title carries the measured share, not the band: 90% raises the 80% band, past 95% the 95% band.
        const titles = await quotaTitles(2);
        const shares = titles.map(t => Number(/(\d+)%/.exec(t)?.[1] ?? 0));
        expect(shares.some(p => p >= 80 && p < 95), JSON.stringify(titles)).toBe(true);
        expect(shares.some(p => p >= 95), JSON.stringify(titles)).toBe(true);
    });
});
