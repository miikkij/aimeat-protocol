/**
 * @file test/unit/appdev-microservices.test.ts
 * @description Which Microservices Central aimeat_appdev_overview names (services/appdev/internal/microservices.ts):
 *   the person's own record wins over the operator's AIMEAT_MSC_CENTRAL_URL, a record the caller's
 *   classification reader hides is not read, an address carrying a user name or a password is never
 *   named, and the criteria carry this node's extension limits. The owner-scope reads over REST and
 *   MCP are in test/e2e-appdev-overview.ts.
 * @version-history
 *   v1.2.0 — 2026-12-15 — applications: offered only when a Central is named, with the check, the host side and the skill.
 *   v1.1.0 — 2026-12-08 — stores_first: the row spaces with this node's limits come before a service.
 *   v1.0.0 — 2026-11-07 — Initial.
 */
import { describe, it, expect } from 'vitest';
import type { AimeatConfig } from '../../src/config.js';
import type { ContentReader } from '../../src/services/classification/reader.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { centralUrl, microservicesFor, MICROSERVICES_RECORD_KEY } from '../../src/services/appdev/internal/microservices.js';

const NODE = 'test-node';
const ALICE = `alice@${NODE}`;
const view = { principal: ALICE, readsAll: true };
const configWith = (url: string) => ({
    nodeId: NODE, microservicesCentralUrl: url, extensionTimeoutMs: 5000, extensionMaxMemoryMb: 64,
    memoryMaxValueSizeKb: 1024, memoryMaxKeysPerAgent: 1000,
    wsRowsMaxPerWorkspace: 250000, wsRowsQuotaMb: 400, wsRowsMaxRowKb: 256, appSpaceMaxRows: 100000,
}) as unknown as AimeatConfig;
const readerShowing = (all: boolean) => ({ show: async <T>(records: readonly T[]) => (all ? [...records] : []) }) as unknown as ContentReader;
const seeing = readerShowing(true);

async function storageWith(value: unknown): Promise<SqliteStorage> {
    const storage = new SqliteStorage(':memory:');
    if (value !== undefined) {
        const now = new Date().toISOString();
        await storage.setMemory({ key: MICROSERVICES_RECORD_KEY, ownerGaii: ALICE, visibility: 'owner', tags: [], ttlHours: null, value, version: 1, createdAt: now, updatedAt: now } as never);
    }
    return storage;
}

describe('the Central aimeat_appdev_overview names', () => {
    it('is the operator\'s when the person names none, and none when neither does', async () => {
        const none = await microservicesFor(await storageWith(undefined), configWith(''), ALICE, view, seeing);
        expect(none.central).toBeNull();
        const node = await microservicesFor(await storageWith(undefined), configWith('https://msc.node.test/'), ALICE, view, seeing);
        expect(node.central).toEqual({ url: 'https://msc.node.test', from: 'node', mcp: 'https://msc.node.test/mcp' });
    });

    it('is the person\'s own when they named one, over the operator\'s', async () => {
        const out = await microservicesFor(await storageWith({ url: 'https://msc.own.test', project: 'alice' }), configWith('https://msc.node.test'), ALICE, view, seeing);
        expect(out.central).toEqual({ url: 'https://msc.own.test', from: 'owner', project: 'alice', mcp: 'https://msc.own.test/mcp' });
    });

    it('leaves out a record the caller\'s classification reader hides', async () => {
        const out = await microservicesFor(await storageWith({ url: 'https://msc.own.test' }), configWith('https://msc.node.test'), ALICE, view, readerShowing(false));
        expect(out.central).toEqual({ url: 'https://msc.node.test', from: 'node', mcp: 'https://msc.node.test/mcp' });
        expect(out.record_problem).toBeUndefined();
    });

    it('is never an address with a user name or a password in it, nor anything but http or https', async () => {
        for (const bad of ['https://user:pw@msc.test', 'https://user@msc.test', 'javascript:alert(1)', 'ftp://msc.test', 'not a url', '']) {
            expect(centralUrl(bad)).toBeNull();
        }
        const out = await microservicesFor(await storageWith({ url: 'https://user:pw@msc.own.test' }), configWith('https://msc.node.test'), ALICE, view, seeing);
        expect(out.central).toEqual({ url: 'https://msc.node.test', from: 'node', mcp: 'https://msc.node.test/mcp' });
        expect(String(out.record_problem)).toMatch(/no usable url/);
        expect(JSON.stringify(out)).not.toContain('pw@');
    });

    it('states this node\'s extension limits in its criteria', async () => {
        const out = await microservicesFor(await storageWith(undefined), configWith(''), ALICE, view, seeing);
        expect((out.suggest_when as string[])[0]).toContain('5 s of CPU, 64 MB');
    });

    it('names the node\'s row spaces, with this node\'s limits, before a service for data volume', async () => {
        const out = await microservicesFor(await storageWith(undefined), configWith(''), ALICE, view, seeing);
        const first = out.stores_first as { rule: string; stores: string[] };
        expect(first.rule).toMatch(/no reason for a service/);
        const rows = first.stores.find(s => s.startsWith('an organism workspace row space'));
        expect(rows).toContain('250000 rows per workspace (AIMEAT_WS_ROWS_MAX_PER_WORKSPACE)');
        expect(rows).toContain('400 MB of rows per organism');
        expect(rows).toContain('500 rows per write');
        expect(first.stores.find(s => s.startsWith('an app space row space'))).toContain('100000 rows per row space');
        const volume = (out.suggest_when as string[]).find(s => s.includes('relational database'));
        expect(volume).toContain('stores_first');
        expect(volume).not.toMatch(/1000 keys per account/);
        expect(String(out.stay_with_extension)).toContain('row spaces');
    });
});

describe('applications on a Central, in aimeat_appdev_overview', () => {
    it('are offered with the check, the host side and the skill when a Central is named', async () => {
        const out = await microservicesFor(await storageWith(undefined), configWith('https://msc.node.test'), ALICE, view, seeing);
        const apps = out.applications as Record<string, unknown>;
        expect(apps).toBeDefined();
        expect(String(apps.check)).toContain('msc_whoami');
        expect(String(apps.check)).toContain('apps: true');
        expect(String(apps.show_in_an_app)).toContain('aimeat-embed');
        expect(String(apps.show_in_an_app)).toContain('20 items');
        expect(apps.skill).toBe('node:aimeat-msc-applications');
        expect((apps.suggest_when as string[]).length).toBeGreaterThan(2);
    });

    it('send the builder to what the Central already holds before it builds a service or an application', async () => {
        const out = await microservicesFor(await storageWith(undefined), configWith('https://msc.node.test'), ALICE, view, seeing);
        const first = String(out.look_first);
        expect(first).toContain('msc_service_list');
        expect(first).toContain('msc_app_list');
        expect(first).toMatch(/before/i);
        const none = await microservicesFor(await storageWith(undefined), configWith(''), ALICE, view, seeing);
        expect(none.look_first).toBeUndefined();
    });

    it('name the data map rows that say which app shows which application', async () => {
        const out = await microservicesFor(await storageWith(undefined), configWith('https://msc.node.test'), ALICE, view, seeing);
        const map = String((out.applications as Record<string, unknown>).data_map);
        expect(map).toContain('aimeat_datamap_set');
        expect(map).toContain('embed.<application host>');
        expect(map).toContain('external-service');
    });

    it('are not offered on a node where neither the person nor the operator names a Central', async () => {
        const out = await microservicesFor(await storageWith(undefined), configWith(''), ALICE, view, seeing);
        expect(out.applications).toBeUndefined();
        expect(String(out.next)).toMatch(/No Central is named/);
    });
});
