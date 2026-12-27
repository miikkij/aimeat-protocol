/**
 * @file test/unit/app-forks-bounded.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The fork events one request reads are bounded (services/app/lineage.ts; security
 *   review portion 22, F-858d178ddc), on real SQLite storage.
 *     - Attack: an app with 300 recorded forks (app_forks is append-only, deleted forks stay in it). The
 *       lineage carries at most 250 nodes; it read and resolved every child before. The forks list
 *       lists the newest 250.
 *     - Usage kept: `count` and `directForkCount` still say 300, `truncated` says the list stops short;
 *       an app with three forks lists all three, newest first, with `truncated: false`.
 * @usage cd aimeat && pnpm exec vitest run test/unit/app-forks-bounded.test.ts
 * @version-history
 *   2026-12-16 — Initial (security review portion 22, F-858d178ddc).
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { collectAppLineage, appForksView, appLineageView } from '../../src/services/app/lineage.js';
import type { AppReader } from '../../src/services/app-access/read-gate.js';

const NODE_ID = 'forks-node';
const OWNER = 'alice';
const GHII = `${OWNER}@${NODE_ID}`;
const BIG = 'popular.html';
const SMALL = 'quiet.html';

let storage: Storage;
let config: AimeatConfig;

/** A caller with no account: the gates pass a public app. */
const nobody = (): AppReader => ({ auth: undefined, viewerOwner: async () => '', operatorReads: async () => false });

async function publish(filename: string): Promise<void> {
    const data = Buffer.from(`<h1>${filename}</h1>`);
    await storage.createApp({
        ownerGaii: GHII, ownerName: OWNER, filename, versionNumber: 1,
        manifest: { name: filename, description: 'd', version: '1.0.0', author: OWNER, category: 'tool', tags: [] } as never,
        mimeType: 'text/html', size: data.length, data, createdAt: new Date().toISOString(),
    });
}

async function fork(source: string, n: number): Promise<void> {
    await storage.recordAppFork({
        id: `fork_${source}_${n}`, sourceOwnerGaii: GHII, sourceOwnerName: OWNER, sourceFilename: source, sourceVersion: 1,
        childOwnerGaii: `bob${n}@${NODE_ID}`, childOwnerName: `bob${n}`, childFilename: `copy-${n}.html`,
        forkedByGaii: `bob${n}@${NODE_ID}`, forkedAt: new Date(Date.UTC(2026, 0, 1, 0, 0, n)).toISOString(),
    });
}

beforeAll(async () => {
    setThisNodeId(null);
    storage = new SqliteStorage(':memory:') as unknown as Storage;
    config = { ...loadConfig().config, nodeId: NODE_ID, baseUrl: 'https://node.test' };
    await publish(BIG);
    await publish(SMALL);
    for (let n = 0; n < 300; n++) await fork(BIG, n);
    for (let n = 0; n < 3; n++) await fork(SMALL, n);
});

describe('the fork events one request reads', () => {
    it('attack: the lineage of an app with 300 forks carries at most 250 nodes', async () => {
        const lineage = await collectAppLineage(storage, OWNER, BIG);
        expect(lineage).not.toBeNull();
        expect(lineage!.nodes.length).toBeLessThanOrEqual(250);
    });

    it('usage kept: the lineage still counts every direct fork', async () => {
        const out = await appLineageView(storage, config, OWNER, BIG, nobody);
        expect(out.ok && out.data.directForkCount).toBe(300);
    });

    it('attack: the forks list lists the newest 250, and says it stops short of the 300', async () => {
        const out = await appForksView(storage, config, OWNER, BIG, nobody);
        expect(out.ok).toBe(true);
        if (!out.ok) return;
        expect(out.data.forks.length).toBe(250);
        expect(out.data.count).toBe(300);
        expect(out.data.truncated).toBe(true);
        expect(out.data.forks[0].filename).toBe('copy-299.html');
    });

    it('usage kept: an app with three forks lists all three, newest first', async () => {
        const out = await appForksView(storage, config, OWNER, SMALL, nobody);
        expect(out.ok).toBe(true);
        if (!out.ok) return;
        expect(out.data.forks.map(f => f.filename)).toEqual(['copy-2.html', 'copy-1.html', 'copy-0.html']);
        expect(out.data.count).toBe(3);
        expect(out.data.truncated).toBe(false);
        expect(out.data.forks[0].status).toBe('deleted');
    });
});
