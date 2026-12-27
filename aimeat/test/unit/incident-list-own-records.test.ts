/**
 * @file test/unit/incident-list-own-records.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The Security page's incident list reads the node's own records only (security review
 *   portion 45, F-8f1793a9b7). With the real SQLite store and a person who holds more than a thousand
 *   entries of their own under the same key prefix: the node's incidents stay on the list and in the
 *   open count, an incident is found by its id, and the two start steps that ask whether their
 *   incident is open already find it. The usage case: the person's entries stay theirs.
 * @usage cd aimeat && pnpm exec vitest run test/unit/incident-list-own-records.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 45).
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../src/utils/logger.js', async (importOriginal) => {
    const real = await importOriginal<Record<string, unknown>>();
    const quiet: unknown = new Proxy({}, { get: () => () => quiet });
    return { ...real, logger: quiet };
});

import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage, MemoryRecord } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { seedBuiltinExtensions } from '../../src/services/extension/builtin-extension-seeder.js';
import { BUILTIN_EXTENSIONS } from '../../src/data/builtin-extensions/index.js';
import {
    findSecurityIncident, listSecurityIncidents, recordSecurityIncident, securityIncidentsOfType, securityOwner,
} from '../../src/services/security-incident.js';

const NODE = 'aimeat-incidents';
const config = { nodeId: NODE } as AimeatConfig;
const BOB = `bob@${NODE}`;
let storage: Storage;

/** The most keys one account may hold by default (config.ts), all of them under the incidents' prefix. */
const BOBS_ENTRIES = 1000;

async function bobsOwnEntries(): Promise<void> {
    const later = Date.now() + 60_000;
    const rows: MemoryRecord[] = [];
    for (let i = 0; i < BOBS_ENTRIES; i++) {
        const at = new Date(later + i).toISOString();
        rows.push({
            key: `security.incident.${String(i).padStart(4, '0')}`, ownerGaii: BOB, value: { id: `bob-${i}`, type: 'zip_import', status: 'open', createdAt: at },
            visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at,
        });
    }
    await storage.bulkSetMemory(rows);
}

beforeEach(() => { storage = new SqliteStorage(':memory:') as unknown as Storage; });

describe('the incident list holds the node\'s own incidents', () => {
    it('stays whole when one person holds a thousand entries under the same prefix', async () => {
        const a = await recordSecurityIncident(storage, config, { type: 'federation', code: 'PEER_KEY', actorGhii: 'carol@aimeat-other-node', detail: 'one' });
        const b = await recordSecurityIncident(storage, config, { type: 'config_setting', code: 'SETTING_NOT_ACCEPTED', actorGhii: securityOwner(NODE), detail: 'two' });
        await bobsOwnEntries();

        const list = await listSecurityIncidents(storage, config);
        expect(list.items.map(i => i.id).sort()).toEqual([a.id, b.id].sort());
        expect(list).toMatchObject({ open: 2, total: 2 });
        expect((await findSecurityIncident(storage, config, a.id))?.ownerGaii).toBe(securityOwner(NODE));
        expect(await findSecurityIncident(storage, config, 'bob-1')).toBeNull();
        expect(await securityIncidentsOfType(storage, config, 'config_setting')).toHaveLength(1);
        // Usage: the person's entries are theirs, unread and unchanged.
        expect(await storage.countMemory([BOB], { prefix: 'security.incident.' })).toBe(BOBS_ENTRIES);
    });

    it('reads no page of the person\'s entries on the way', async () => {
        await recordSecurityIncident(storage, config, { type: 'federation', code: 'PEER_KEY', actorGhii: 'carol@aimeat-other-node', detail: 'one' });
        await bobsOwnEntries();
        const read = vi.spyOn(storage, 'listAllMemory');
        await securityIncidentsOfType(storage, config, 'federation');
        const rows = (await Promise.all(read.mock.results.map(r => r.value as Promise<{ items: MemoryRecord[] }>))).flatMap(r => r.items);
        expect(rows.filter(r => r.ownerGaii === BOB)).toHaveLength(0);
    });

    it('the start steps that report a held name open one incident, whatever else is under the prefix', async () => {
        const name = BUILTIN_EXTENSIONS[0]!.name;
        await storage.createExtension({
            name, version: '0.0.1', description: 'installed early', author: 'carol', status: 'active', requiredApis: [], actions: [],
            config: {}, limits: { memoryMb: 16, timeoutMs: 1000, maxApiCalls: 5 }, federation: { advertise: false, capabilities: [] },
            installedBy: 'carol', installedAt: new Date().toISOString(),
        } as never);
        const whole = loadConfig().config;
        await seedBuiltinExtensions(storage, whole);
        await bobsOwnEntries();
        await seedBuiltinExtensions(storage, whole);
        expect(await securityIncidentsOfType(storage, whole, 'extension_name')).toHaveLength(1);
    });
});
