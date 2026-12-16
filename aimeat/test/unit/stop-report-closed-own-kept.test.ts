/**
 * @file test/unit/stop-report-closed-own-kept.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An account keeps its newest 20 CLOSED reports of a stop of its own agents (Lifecycle
 *   Central decision decision-closed-own-account-stop-reports-are-kept-to-the-newest-20-pe,
 *   F-e92eec9eec). Each own-account stop wrote an incident into the node-wide store the operator reads,
 *   and nothing removed the closed ones, so one account's repeated stop and start pushed other incidents
 *   out of the newest 200 on the Security page. With the real SQLite store: after 22 closed stops alice
 *   keeps the newest 20, and her open stop, bob's stops, a place's stop and the node's stop all stay.
 * @usage cd aimeat && pnpm exec vitest run test/unit/stop-report-closed-own-kept.test.ts
 * @version-history
 *   2026-12-16 — Initial (security review portion 20).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('../../src/utils/logger.js', async (importOriginal) => {
    const real = await importOriginal<Record<string, unknown>>();
    const quiet: unknown = new Proxy({}, { get: () => () => quiet });
    return { ...real, logger: quiet };
});

import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { securityIncidentsOfType, type SecurityIncidentValue } from '../../src/services/security-incident.js';
import { writeStopReport, endStopReport, type StopReport, type StopReach } from '../../src/services/agent/stop-report.js';

const NODE = 'aimeat-stops';
let storage: Storage;
const config = { nodeId: NODE, baseUrl: 'https://node.test' } as AimeatConfig;
let clock = Date.parse('2026-12-01T00:00:00Z');

beforeEach(() => {
    storage = new SqliteStorage(':memory:') as unknown as Storage;
    vi.useFakeTimers({ toFake: ['Date'] });
});
afterEach(() => { vi.useRealTimers(); });

/** One second later than the last write, so "newest" is a fact and not a tie. */
const tick = () => { clock += 1000; vi.setSystemTime(clock); };

const report = (reach: StopReach, who: string): StopReport => ({
    kind: 'stop', reach, at: new Date().toISOString(), by: `${who}@${NODE}`,
    ...(reach === 'own' ? { owner: who } : {}),
    ...(reach === 'place' ? { organism: { id: `org-${who}`, name: `${who}'s place` } } : {}),
    agents: { would_stop: 1 } as never, stopped: [], required: [], kept: [], points: [],
    timing: { survey_ms: 1, stop_ms: 1, total_ms: 2 }, log: { incident: null, operator_log: false, owners_told: 0, siem: 'not_configured' },
});

/** A stop written and, unless `open`, closed by a person's start. Returns its incident id. */
async function stopAndStart(reach: StopReach, who: string, open = false): Promise<string> {
    tick();
    const id = await writeStopReport({ storage, config }, report(reach, who));
    expect(id).toBeTruthy();
    if (!open) {
        tick();
        const ended = await endStopReport({ storage, config }, id!, { at: new Date().toISOString(), by: `${who}@${NODE}`, how: 'person', released_tasks: 0, started_agents: 1, ms: 5 });
        expect(ended?.ended?.how).toBe('person');
    }
    return id!;
}

async function stops(): Promise<SecurityIncidentValue[]> {
    return (await securityIncidentsOfType(storage, config, 'agent_misuse')).map(r => r.value as SecurityIncidentValue);
}
/** The own-account stop reports of one account. */
const ofAccount = (all: SecurityIncidentValue[], who: string) =>
    all.filter(i => i.source === 'agent-stop-own' && (i.report as { owner?: string } | undefined)?.owner === who);

describe('closed own-account stop reports are kept to the newest 20 per account', () => {
    it('after 22 closed stops an account keeps the newest 20; its open stop and everything else stay', async () => {
        const bobIds = [await stopAndStart('own', 'bob'), await stopAndStart('own', 'bob'), await stopAndStart('own', 'bob')];
        const placeId = await stopAndStart('place', 'carol');
        const nodeId = await stopAndStart('node', 'dave');
        const alice: string[] = [];
        for (let i = 0; i < 22; i++) alice.push(await stopAndStart('own', 'alice'));
        const openId = await stopAndStart('own', 'alice', true);

        const all = await stops();
        const aliceClosed = ofAccount(all, 'alice').filter(i => i.status === 'resolved').map(i => i.id);
        expect(aliceClosed).toHaveLength(20);
        // The two oldest went, the newest twenty stayed.
        expect(aliceClosed).not.toContain(alice[0]);
        expect(aliceClosed).not.toContain(alice[1]);
        expect(new Set(aliceClosed)).toEqual(new Set(alice.slice(2)));
        // The open one, another account's, a place's and the node's stay.
        const ids = all.map(i => i.id);
        expect(ids).toContain(openId);
        for (const id of [...bobIds, placeId, nodeId]) expect(ids).toContain(id);
    });

    it('usage: with fewer than 20 closed stops nothing is removed', async () => {
        const ids: string[] = [];
        for (let i = 0; i < 5; i++) ids.push(await stopAndStart('own', 'erin'));
        const kept = ofAccount(await stops(), 'erin').map(i => i.id);
        expect(new Set(kept)).toEqual(new Set(ids));
    });
});
