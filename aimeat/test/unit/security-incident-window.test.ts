/**
 * @file test/unit/security-incident-window.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The node's incident store finds its newest incidents however many it holds (security
 *   review portion 19, lead's note to F-e92eec9eec). With the real SQLite store: the incident reads
 *   took the first 1000 records in key order, and a key starts with the time it was written, so on a
 *   node holding more than 1000 incidents the newest were the ones left out. The operator's list did
 *   not show a new incident, and a person's start could not close the report of the stop it ended.
 *   Now the list is the newest ones, and an incident is found by its id wherever it is.
 *   The usage case: on a node with a few incidents, the list and the close work as before.
 * @usage cd aimeat && pnpm exec vitest run test/unit/security-incident-window.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-16 — Initial (security review portion 19, FY2).
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../src/utils/logger.js', async (importOriginal) => {
    const real = await importOriginal<Record<string, unknown>>();
    const quiet: unknown = new Proxy({}, { get: () => () => quiet });
    return { ...real, logger: quiet };
});

import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { listSecurityIncidents, findSecurityIncident, securityOwner } from '../../src/services/security-incident.js';
import { writeStopReport, endStopReport, type StopReport } from '../../src/services/agent/stop-report.js';

const NODE = 'aimeat-incidents';
let storage: Storage;
const config = { nodeId: NODE, baseUrl: 'https://node.test' } as AimeatConfig;

beforeEach(() => { storage = new SqliteStorage(':memory:') as unknown as Storage; });

/** `n` older incidents, written straight to the store with times before now. */
async function olderIncidents(n: number): Promise<void> {
    const base = Date.now() - 10 * 86_400_000;
    for (let i = 0; i < n; i++) {
        const at = new Date(base + i * 1000).toISOString();
        await storage.setMemory({
            key: `security.incident.${at}.${String(i).padStart(8, '0')}`, ownerGaii: securityOwner(NODE),
            value: { id: `old-${i}`, type: 'zip_import', code: 'ZIP_BOMB', actor: `bob@${NODE}`, detail: 'old', source: '', status: 'resolved', createdAt: at },
            visibility: 'private', tags: ['security'], ttlHours: null, version: 1, createdAt: at, updatedAt: at,
        } as never);
    }
}

const stop = (): StopReport => ({
    kind: 'stop', reach: 'own', at: new Date().toISOString(), by: `alice@${NODE}`, owner: 'alice',
    agents: { would_stop: 1 } as never, stopped: [], required: [], kept: [], points: [],
    timing: { survey_ms: 1, stop_ms: 1, total_ms: 2 }, log: { incident: null, operator_log: false, owners_told: 0, siem: 'not_configured' },
});

describe('the incident store finds its newest incidents', () => {
    it('on a node holding more than 1000 incidents, a new stop is listed and its start closes it', async () => {
        await olderIncidents(1005);
        const id = await writeStopReport({ storage, config }, stop());
        expect(id).toBeTruthy();
        const listed = await listSecurityIncidents(storage, config);
        expect(listed.items[0]?.id).toBe(id);
        expect(await findSecurityIncident(storage, config, id!)).not.toBeNull();
        const ended = await endStopReport({ storage, config }, id!, { at: new Date().toISOString(), by: `alice@${NODE}`, how: 'person', released_tasks: 0, started_agents: 1, ms: 5 });
        expect(ended?.ended?.how).toBe('person');
        expect((await findSecurityIncident(storage, config, id!))?.value).toMatchObject({ status: 'resolved' });
    });

    it('an old incident past the newest 1000 is still found by its id', async () => {
        await olderIncidents(1005);
        expect(await findSecurityIncident(storage, config, 'old-0')).not.toBeNull();
    });

    it('usage: on a node with a few incidents, a stop is listed and its start closes it', async () => {
        await olderIncidents(3);
        const id = await writeStopReport({ storage, config }, stop());
        expect((await listSecurityIncidents(storage, config)).items.map(i => i.id)).toContain(id);
        const ended = await endStopReport({ storage, config }, id!, { at: new Date().toISOString(), by: `alice@${NODE}`, how: 'person', released_tasks: 0, started_agents: 1, ms: 5 });
        expect(ended?.ended?.how).toBe('person');
    });
});
