/**
 * @file test/unit/datapackage-label-trail-regulated.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A data package an extension run publishes from records in a regulated data domain keeps
 *   that domain's protection with classification off (secaudit m11, part of F-efb0be9ce0;
 *   services/datapackage/label-trail.ts), against SqliteStorage(':memory:') with a stub source of
 *   regulated domains. The run reads the workspace records through a traced reader, as ctx does
 *   (tracedReader), and publishes through ctx.datapackage (makeExtensionDataPackage with the run's
 *   trail). The trail used to keep nothing with classification off, so the version recorded no source
 *   and an outside AI reader got the rows in clear. Now it gets them protected; the person reads them
 *   whole, and a run whose reads no register names records nothing, as before.
 * @usage cd aimeat && pnpm exec vitest run test/unit/datapackage-label-trail-regulated.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-14 — Initial (secaudit m11).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { memoryTarget } from '../../src/services/classification/labels.js';
import { readerFor } from '../../src/services/classification/reader.js';
import { setRegulatedSource, type RegulatedFact } from '../../src/services/classification/regulated-gate.js';
import { resetClassificationAudit } from '../../src/services/classification/audit.js';
import { makeLabelTrail, tracedReader } from '../../src/services/datapackage/label-trail.js';
import { makeExtensionDataPackage } from '../../src/services/datapackage/ext-capability.js';
import { readAllRows } from '../../src/services/datapackage/store.js';
import { versionLabelSources } from '../../src/services/datapackage-record/source-labels.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';

const N = 'test-node';
const ALICE = `alice@${N}`;
const agentAuth = { sub: `far#${ALICE}`, owner: 'alice', roles: ['agent'], scopes: ['storage:read'] };
const personAuth = { sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [] as string[] };
const ROWS = [{ id: 'p1', contact: 'maija@example.com', visits: 3 }];
const fact: RegulatedFact = { domains: ['health'], mode: 'protect', registers: ['reg-1'], container: 'workspace\u0000organism:o1\u0000ws1' };

describe('an extension run publishes from a regulated workspace, classification off (F-efb0be9ce0)', () => {
    let storage: SqliteStorage;
    const config = () => ({ ...loadConfig().config, nodeId: N, baseUrl: 'http://localhost', classificationMode: 'off', aiProvenance: false }) as AimeatConfig;
    const deps = () => ({ storage, config: config() });

    beforeEach(() => {
        storage = new SqliteStorage(':memory:');
        resetClassificationAudit();
        setRegulatedSource(async (_d, targets) => targets.map(t => (t && t.scope === 'organism:o1' && t.key.includes('.w.ws1.') ? fact : null)));
    });
    afterEach(() => { setRegulatedSource(null); storage.close(); resetClassificationAudit(); });

    /** One run: read the records through the traced reader, publish the rows through ctx.datapackage. */
    async function run(name: string, keys: string[]): Promise<void> {
        const trail = makeLabelTrail(deps());
        const reader = tracedReader(readerFor(deps(), personAuth), trail);
        await reader.show(keys.map(k => memoryTarget(ALICE, k)), t => t);
        const ctx = makeExtensionDataPackage({ config: config(), storage, ownerGhii: ALICE, producedBy: { gaii: ALICE, kind: 'manual', extension: 'feeder' }, trail });
        await ctx.publish({ name, changes: 'First.', visibility: 'public', resources: [{ name: 'items', rows: ROWS, schema: 'infer' }] });
    }

    it('the version records the workspace it read, and an outside AI reader gets the rows protected', async () => {
        await run('visits', ['organism.o1.w.ws1.patients.p1']);
        const hash = (await storage.listStorageFiles(ALICE)).map(f => f.key).find(k => /^datapkg\/visits\/[a-f0-9]{64}\/datapackage\.json$/.test(k))!.split('/')[2]!;
        expect((await versionLabelSources(storage, ALICE, 'visits', hash)).map(t => t.key)).toEqual(['organism.o1.w.ws1.patients.p1']);
        const rows = (await readAllRows(deps(), 'pkg:alice/visits', N, 'items', agentAuth))!.rows;
        expect(JSON.stringify(rows)).not.toContain('maija@example.com');
        expect(rows[0]!.visits).toBe(3);
    });

    it('kept: the person reads the rows whole, and a run whose reads no register names records nothing', async () => {
        await run('visits', ['organism.o1.w.ws1.patients.p1']);
        expect((await readAllRows(deps(), 'pkg:alice/visits', N, 'items', personAuth))!.rows).toEqual(ROWS);
        await run('notes', ['notes.a']);
        const hash = (await storage.listStorageFiles(ALICE)).map(f => f.key).find(k => /^datapkg\/notes\/[a-f0-9]{64}\/datapackage\.json$/.test(k))!.split('/')[2]!;
        expect(await versionLabelSources(storage, ALICE, 'notes', hash)).toEqual([]);
        expect((await readAllRows(deps(), 'pkg:alice/notes', N, 'items', agentAuth))!.rows).toEqual(ROWS);
    });
});
