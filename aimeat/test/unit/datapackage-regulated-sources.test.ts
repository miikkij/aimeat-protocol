/**
 * @file test/unit/datapackage-regulated-sources.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A data package version built from records in a regulated data domain keeps that domain's
 *   protection whatever the classification mode (security audit 2026-12, F-efb0be9ce0;
 *   services/datapackage-record/source-labels.ts), against SqliteStorage(':memory:') with a stub source of
 *   regulated domains. With classification off, or on with no active policy in the records' scope, the
 *   version used to record no label source, so an outside AI reader got the rows and the CSV in clear.
 *   Now: an outside AI reader gets the rows pseudonymised (protect), the CSV bytes held back, and a
 *   local-mode version not at all; the person and an agent on a local model read whole; items in the
 *   owner's own namespace, which no register can name, are still not recorded.
 * @usage cd aimeat && pnpm exec vitest run test/unit/datapackage-regulated-sources.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-14 — Initial (security audit 2026-12, F-efb0be9ce0).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { ContentLabelTarget } from '../../src/storage/interface.js';
import { memoryTarget } from '../../src/services/classification/labels.js';
import { readerFor } from '../../src/services/classification/reader.js';
import { setRegulatedSource, type RegulatedFact } from '../../src/services/classification/regulated-gate.js';
import { resetClassificationAudit } from '../../src/services/classification/audit.js';
import {
    versionSourceTargets, storedFileShownTo, storedFilesShownTo, SOURCE_TARGETS_KEPT,
} from '../../src/services/datapackage-record/source-labels.js';
import { publishPackage, readAllRows } from '../../src/services/datapackage/store.js';
import { loadConfig } from '../../src/config.js';

const N = 'test-node';
const ALICE = `alice@${N}`;
const AGENT = `far#${ALICE}`;
const agentAuth = { sub: AGENT, owner: 'alice', roles: ['agent'], scopes: ['storage:read'] };
const personAuth = { sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [] as string[] };
const ROWS = [{ id: 'p1', contact: 'maija@example.com', nimi: 'Maija Meikäläinen', visits: 3 }];
const SOURCES = [memoryTarget(ALICE, 'organism.o1.w.ws1.patients.p1'), memoryTarget(ALICE, 'organism.o1.w.ws1.patients.p2')];

describe.each(['off', 'owner'] as const)('a package from a regulated workspace, classification %s (F-efb0be9ce0)', (classificationMode) => {
    let storage: SqliteStorage;
    let mode: RegulatedFact['mode'] = 'protect';
    const config = () => ({ ...loadConfig().config, nodeId: N, classificationMode });
    const deps = () => ({ storage, config: config() });
    const fact = (): RegulatedFact => ({ domains: ['health'], mode, registers: ['reg-1'], container: 'workspace\u0000organism:o1\u0000ws1' });

    beforeEach(() => {
        storage = new SqliteStorage(':memory:');
        resetClassificationAudit();
        mode = 'protect';
        // The register names workspace ws1 of organism o1: its records, not the owner's own package files.
        setRegulatedSource(async (_d, targets) => targets.map(t => (t && t.scope === 'organism:o1' && t.key.includes('.w.ws1.') ? fact() : null)));
    });
    afterEach(() => { setRegulatedSource(null); storage.close(); resetClassificationAudit(); vi.restoreAllMocks(); });

    /** Publish as a data product build does: the label source is what versionSourceTargets answers. */
    const publish = async () => {
        const labelSource = await versionSourceTargets(deps(), SOURCES);
        const published = await publishPackage(deps(), ALICE, {
            name: 'visits', changes: 'First.', visibility: 'public', resources: [{ name: 'items', rows: ROWS, schema: 'infer' }],
        } as Parameters<typeof publishPackage>[2], { gaii: ALICE, kind: 'manual' }, { labelSource });
        expect(published.ok, JSON.stringify(published)).toBe(true);
        const pkgKey = (await storage.listStorageFiles(ALICE)).map(f => f.key).find(k => /^datapkg\/visits\/[a-f0-9]{64}\/data\//.test(k))!;
        return {
            read: (auth: typeof agentAuth | null) => readAllRows(deps(), 'pkg:alice/visits', N, 'items', auth),
            pkgKey,
        };
    };

    it('the version records its workspace sources', async () => {
        expect((await versionSourceTargets(deps(), SOURCES))?.map(t => t.key)).toHaveLength(2);
    });

    it('protect: an outside AI reader gets the rows with the details replaced', async () => {
        const { read } = await publish();
        const rows = (await read(agentAuth))!.rows;
        expect(rows).toHaveLength(1);
        // Only the start of the stand-in: its hex part can itself read as a phone number and be replaced
        // a second time, a separate matter of pseudonymise.ts.
        expect(rows[0]!.contact).toMatch(/^\[email-/);
        expect(rows[0]!.contact).not.toContain('maija@example.com');
        expect(rows[0]!.visits).toBe(3);
    });

    it('protect: an anonymous reader of the public package gets the rows protected too', async () => {
        const { read } = await publish();
        expect(JSON.stringify((await read(null))!.rows)).not.toContain('maija@example.com');
    });

    it('local: the version is held back from an outside AI reader', async () => {
        const { read } = await publish();
        mode = 'local';
        expect(await read(agentAuth)).toBeNull();
    });

    it('the CSV bytes (GET /v1/pub) are held from an outside AI reader, and a list still names the file', async () => {
        const { pkgKey } = await publish();
        const meta = { key: pkgKey, ownerGaii: ALICE, workspaceRef: null as string | null };
        expect(await storedFileShownTo(deps(), readerFor(deps(), agentAuth), ALICE, pkgKey, meta)).toBeUndefined();
        expect((await storedFilesShownTo(deps(), readerFor(deps(), agentAuth), [meta])).map(f => f.key)).toEqual([pkgKey]);
        mode = 'local';
        expect(await storedFilesShownTo(deps(), readerFor(deps(), agentAuth), [meta])).toEqual([]);
    });

    it('use kept: the person reads rows and CSV whole, and an agent on a local model reads the rows whole', async () => {
        const { read, pkgKey } = await publish();
        expect((await read(personAuth))!.rows).toEqual(ROWS);
        const meta = { key: pkgKey, ownerGaii: ALICE, workspaceRef: null as string | null };
        expect(await storedFileShownTo(deps(), readerFor(deps(), personAuth), ALICE, pkgKey, meta)).toBe(meta);
        vi.spyOn(storage, 'getAgent').mockResolvedValue({ gaii: AGENT, owner: 'alice', runtimeSource: { kind: 'python', llm: 'local' } } as never);
        expect((await read(agentAuth))!.rows).toEqual(ROWS);
    });

    it('use kept: with no regulated domain on the node, an outside AI reader reads the rows as before', async () => {
        setRegulatedSource(async (_d, targets) => targets.map(() => null));
        const { read } = await publish();
        expect((await read(agentAuth))!.rows).toEqual(ROWS);
    });

    it('items in the owner\'s own namespace, which no register names, are still not recorded', async () => {
        expect(await versionSourceTargets(deps(), [memoryTarget(ALICE, 'notes.a')])).toBeNull();
    });

    it('above the bound, one item per container is kept', async () => {
        const many: ContentLabelTarget[] = [
            ...Array.from({ length: SOURCE_TARGETS_KEPT + 1 }, (_, i) => memoryTarget(ALICE, `organism.o1.w.ws1.patients.n${i}`)),
            memoryTarget(ALICE, 'organism.o1.w.ws2.other.x'),
        ];
        const kept = await versionSourceTargets(deps(), many);
        expect(kept).toHaveLength(2);
        expect(kept!.some(t => t.key.includes('ws1'))).toBe(true);
        expect(kept!.some(t => t.key.includes('ws2'))).toBe(true);
    });
});
