/**
 * @file test/unit/incident-decision-once.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One decision on one case of an incident runs its action once (security review portion 45,
 *   F-e19c5d2fbd; services/incident/cases.ts), with the real SQLite store and actions that take time:
 *   two decisions on one case at the same moment run one action, two decisions on two cases are both
 *   kept, an incident deleted while an action runs stays deleted, an action that fails leaves the case
 *   to be decided again, and a mark left by a stopped process ends. Closing, deciding and deleting an
 *   incident are written to the operator trail with who did it (F-7faba6bc5c).
 * @usage cd aimeat && pnpm exec vitest run test/unit/incident-decision-once.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 45).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('../../src/utils/logger.js', async (importOriginal) => {
    const real = await importOriginal<Record<string, unknown>>();
    const quiet: unknown = new Proxy({}, { get: () => () => quiet });
    return { ...real, logger: quiet };
});
const trail: Array<{ kind: string } & Record<string, unknown>> = [];
vi.mock('../../src/services/node-admin/siem-export.js', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    siemEmit: (kind: string, data: Record<string, unknown>) => { trail.push({ kind, ...data }); },
}));

import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import {
    recordSecurityIncident, findSecurityIncident, deleteSecurityIncident, resolveSecurityIncident, type IncidentEntry, type SecurityIncidentValue,
} from '../../src/services/security-incident.js';
import { decideIncidentEntry, type EntryActor } from '../../src/services/incident/incident-entries.js';
import { decideIncidentCase } from '../../src/services/incident-decisions.js';
import { ERASURE_LEFTOVER_INCIDENT_TYPE } from '../../src/services/incident/erasure-leftover-schedules.js';

const NODE = 'aimeat-incidents';
const config = { nodeId: NODE } as AimeatConfig;
const BY = { principal: `helper#carol@${NODE}` };
const PERSON = { operatorGhii: `carol@${NODE}`, principal: BY.principal };
let storage: Storage;

const entry = (id: string): IncidentEntry => ({ id, kind: 'schedule', where: id, what: `the schedule ${id}`, action: 'delete', status: 'open' });
const open = async (...ids: string[]) =>
    (await recordSecurityIncident(storage, config, { type: ERASURE_LEFTOVER_INCIDENT_TYPE, code: 'LEFT', actorGhii: `system@${NODE}`, detail: 'left', entries: ids.map(entry) })).id;
const valueOf = async (id: string) => (await findSecurityIncident(storage, config, id))?.value as SecurityIncidentValue | undefined;
const acts = () => trail.filter(t => t.kind === 'operator').map(t => [t.act, t.actor, t.incident]);

/** An action that waits until it is told to end, and counts its runs. */
function slowAction() {
    let runs = 0;
    let end!: () => void;
    const ended = new Promise<void>(r => { end = r; });
    let began!: () => void;
    const started = new Promise<void>(r => { began = r; });
    const act: EntryActor = async (_s, _c, e) => { runs++; began(); await ended; return `did ${e.id}`; };
    return { act, end, started, runs: () => runs };
}

beforeEach(() => { storage = new SqliteStorage(':memory:') as unknown as Storage; trail.length = 0; });
afterEach(() => { vi.useRealTimers(); });

describe('one decision runs its action once', () => {
    it('two decisions on one entry at the same moment: one action, one answer, one refusal', async () => {
        const id = await open('job-1');
        const slow = slowAction();
        const first = decideIncidentEntry(config, storage, { incidentId: id, name: 'job-1', resolution: 'delete', by: BY }, slow.act);
        await slow.started;
        const second = decideIncidentEntry(config, storage, { incidentId: id, name: 'job-1', resolution: 'delete', by: BY }, slow.act);
        await new Promise(r => setTimeout(r, 30));
        slow.end();
        expect(await second).toMatchObject({ ok: false, code: 'CONFLICT' });
        expect(await first).toMatchObject({ ok: true, data: { entry_done: 'did job-1', incident_status: 'resolved' } });
        expect(slow.runs()).toBe(1);
        const e = (await valueOf(id))!.entries![0]!;
        expect(e).toMatchObject({ status: 'done', decidedBy: BY.principal });
        expect(e).not.toHaveProperty('deciding');
    });

    it('two decisions on two entries at the same moment are both kept', async () => {
        const id = await open('job-1', 'job-2');
        const slow = slowAction();
        const both = ['job-1', 'job-2'].map(name => decideIncidentEntry(config, storage, { incidentId: id, name, resolution: 'delete', by: BY }, slow.act));
        await slow.started;
        slow.end();
        expect((await Promise.all(both)).every(r => r.ok)).toBe(true);
        expect((await valueOf(id))!).toMatchObject({ status: 'resolved', entries: [{ status: 'done' }, { status: 'done' }] });
    });

    it('an incident deleted while the action runs does not come back', async () => {
        const id = await open('job-1');
        const slow = slowAction();
        const decided = decideIncidentEntry(config, storage, { incidentId: id, name: 'job-1', resolution: 'delete', by: BY }, slow.act);
        await slow.started;
        expect((await deleteSecurityIncident(storage, config, id)).ok).toBe(true);
        slow.end();
        expect(await decided).toMatchObject({ ok: true, data: { entry_done: 'did job-1', incident_status: 'deleted' } });
        expect(await valueOf(id)).toBeUndefined();
    });

    it('usage: an action that fails leaves the entry to be decided again at once', async () => {
        const id = await open('job-1');
        const decide = (act: EntryActor) => decideIncidentEntry(config, storage, { incidentId: id, name: 'job-1', resolution: 'delete', by: BY }, act);
        await expect(decide(async () => { throw new Error('the store did not answer'); })).rejects.toThrow('did not answer');
        expect((await valueOf(id))!.entries![0]!.status).toBe('open');
        expect(await decide(async () => 'did it')).toMatchObject({ ok: true, data: { incident_status: 'resolved' } });
    });

    it('usage: the mark of a process that stopped ends, and the entry can be decided', async () => {
        const id = await open('job-1');
        void decideIncidentEntry(config, storage, { incidentId: id, name: 'job-1', resolution: 'delete', by: BY }, () => new Promise<string>(() => { /* never ends */ }));
        await new Promise(r => setTimeout(r, 30));
        vi.useFakeTimers({ now: Date.now() + 16 * 60_000, toFake: ['Date'] });
        expect(await decideIncidentEntry(config, storage, { incidentId: id, name: 'job-1', resolution: 'keep', by: BY }, async () => 'x'))
            .toMatchObject({ ok: true, data: { incident_status: 'resolved' } });
    });
});

describe('the operator trail of an incident', () => {
    it('closing, deciding and deleting name the exact principal and the incident, never the case', async () => {
        const id = await open('job-1');
        const kept = await decideIncidentCase(config, storage, { incidentId: id, name: 'job-1', resolution: 'keep', by: { ...BY, kind: 'ai' } });
        expect(kept.ok).toBe(true);
        const other = await open('job-2');
        expect((await resolveSecurityIncident(storage, config, other, PERSON)).ok).toBe(true);
        expect((await valueOf(other))!.resolvedBy).toBe(BY.principal);
        expect((await deleteSecurityIncident(storage, config, other, PERSON)).ok).toBe(true);
        expect(acts()).toEqual([
            ['incident.decide', BY.principal, id], ['incident.resolve', BY.principal, other], ['incident.delete', BY.principal, other],
        ]);
        expect(JSON.stringify(trail.filter(t => t.kind === 'operator'))).not.toContain('job-1');
    });

    it('usage: closing a closed incident again answers the same and writes nothing', async () => {
        const id = await open('job-1');
        const first = await resolveSecurityIncident(storage, config, id, PERSON);
        const again = await resolveSecurityIncident(storage, config, id, { ...PERSON, principal: `dave@${NODE}` });
        expect(again).toEqual(first);
        expect(acts()).toHaveLength(1);
        expect((await valueOf(id))!.resolvedBy).toBe(BY.principal);
    });
});
