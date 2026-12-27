/**
 * @file test/unit/schedule-forget.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A schedule whose new instruction waits for the owner takes the wait along when it goes
 *   (services/schedule/forget.ts; security review portion 40, C7). The node keeps the instruction the
 *   schedule had before under its own namespace, and that text is the account's:
 *   - a deleted schedule leaves no record of it, and the owner's question is settled `outdated`;
 *   - the erasure of the account leaves none, also not one an ended wait put in the bin;
 *   - the export of the account carries it on the schedule's row;
 *   - a start removes the ones an earlier delete left, and keeps the one of a schedule that exists.
 * @usage cd aimeat && pnpm exec vitest run test/unit/schedule-forget.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 40, second round).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/utils/logger.js', async (importOriginal) => {
    const real = await importOriginal<Record<string, unknown>>();
    const quiet: unknown = new Proxy({}, { get: (_t, p) => (p === 'then' ? undefined : () => quiet) });
    return { ...real, logger: quiet };
});

import { NODE, people, twoProviders, type People } from './erasure-test-kit.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { exportAccountRecords } from '../../src/services/owner-export/internal/export-records.js';
import { deleteLeftoverSchedule } from '../../src/services/incident/erasure-leftover-schedules.js';
import { HOLD_PREFIX, readInstructionHold } from '../../src/services/schedule/instruction-hold.js';
import { createScheduleRecord, deleteScheduleRecord, updateScheduleRecord, type ScheduleWriteCaller } from '../../src/services/schedule/write.js';
import { readPublishRequest } from '../../src/services/publish-requests/store.js';

requirePostgresWhenAsked('schedule-forget');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const EARLIER = 'EARLIER-INSTRUCTION';

describe.each(names)('a held schedule instruction goes with its schedule (%s)', (name) => {
    const st = () => storageOf(name);
    const config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'http://localhost' } as AimeatConfig;
    const deps = () => ({ storage: st(), config, scheduler: null });
    let p: People;
    let person: ScheduleWriteCaller;

    beforeEach(async () => {
        p = await people(st());
        // `*` does not cover it: reading as the owner is granted by its own name.
        await st().updateAgent(p.star, { defaultScopes: ['*', 'memory:read-as-owner'] });
        person = { owner: p.alice, identity: p.aliceGhii, isOwnerSession: true, scopes: ['*'], roles: ['owner'] };
    });

    /** The star agent's ai schedule, edited by the scout, which holds less: the edit waits for the owner. */
    async function held(): Promise<{ id: string; request: string }> {
        const star: ScheduleWriteCaller = { owner: p.alice, identity: p.star, isOwnerSession: false, scopes: ['*'], roles: ['agent'] };
        const made = await createScheduleRecord(deps(), star, { kind: 'ai', cron: '0 5 * * *', display_name: 'Digest', prompt: EARLIER, input_keys: [], output_key: 'digest.out' });
        if (!made.ok) throw new Error(`${made.code}: ${made.message}`);
        const scout: ScheduleWriteCaller = { owner: p.alice, identity: p.scout, isOwnerSession: false, scopes: ['ai:use', 'memory:write', 'memory:read'], roles: ['agent'] };
        const out = await updateScheduleRecord(deps(), scout, made.schedule.id, { prompt: 'New words.' });
        const request = (out as { approval_request?: { request_id?: string } }).approval_request?.request_id;
        if (!request) throw new Error(`the edit did not wait: ${JSON.stringify(out)}`);
        expect(await holds()).toContain(EARLIER);
        return { id: made.schedule.id, request };
    }
    /** Every hold record the node has for this account's schedules, the bin included, as text. */
    async function holds(): Promise<string> {
        const live = await st().listAllMemory({ prefix: HOLD_PREFIX, archived: 'include' });
        const binned = await st().listDeletedMemory(`system@${NODE}`);
        return JSON.stringify([...live.items, ...binned.filter(r => r.key.startsWith(HOLD_PREFIX))]);
    }
    const mine = async (id: string) => (await holds()).includes(id);

    it('the owner deletes the schedule: the record is gone for good, and the question is settled', async () => {
        const { id, request } = await held();
        expect(await deleteScheduleRecord(deps(), person, id)).toMatchObject({ ok: true });
        expect(await mine(id)).toBe(false);
        expect(await readPublishRequest(st(), p.aliceGhii, request)).toMatchObject({ state: 'outdated', outcome: { reason: expect.stringContaining('"Digest"') } });
    });

    it('the operator deletes a schedule an older erasure left: the same', async () => {
        const { id, request } = await held();
        await deleteLeftoverSchedule(st(), config, { id } as never);
        expect(await mine(id)).toBe(false);
        expect(await readPublishRequest(st(), p.aliceGhii, request)).toMatchObject({ state: 'outdated' });
    });

    it('the account is erased: no record holds the instruction, also not an ended one', async () => {
        const { id } = await held();
        const ended = await held();
        // The owner's own edit ends the wait of the second schedule.
        expect(await updateScheduleRecord(deps(), person, ended.id, { prompt: 'The owner\'s words.' })).toMatchObject({ ok: true });
        await eraseOwner(st(), NODE, p.alice, config);
        expect(await mine(id)).toBe(false);
        expect(await mine(ended.id)).toBe(false);
    });

    it('the export has the instruction the schedule had, while the new one waits', async () => {
        const { id } = await held();
        const { scheduled_jobs } = await exportAccountRecords(st(), p.aliceGhii, [p.aliceGhii, p.star, p.scout], p.alice);
        expect(scheduled_jobs.find(j => j.id === id)).toMatchObject({ held_instruction: { by: p.scout, previous_input: { prompt: EARLIER } } });
    });

    it('a start removes the record of a schedule that is gone and keeps the one of a schedule that exists', async () => {
        const { removeOrphanInstructionHolds } = await import('../../src/services/schedule/forget.js');
        const gone = await held();
        const kept = await held();
        await st().deleteScheduledJob(gone.id);
        await removeOrphanInstructionHolds(st(), NODE);
        expect(await mine(gone.id)).toBe(false);
        expect(await readInstructionHold(st(), NODE, kept.id)).toMatchObject({ previous_input: { prompt: EARLIER } });
    });

    it('USE KEPT: a delete leaves the wait of the account\'s other schedule, and its question, as they are', async () => {
        const gone = await held();
        const kept = await held();
        expect(await deleteScheduleRecord(deps(), person, gone.id)).toMatchObject({ ok: true });
        expect(await readInstructionHold(st(), NODE, kept.id)).toMatchObject({ request_id: kept.request });
        expect(await readPublishRequest(st(), p.aliceGhii, kept.request)).toMatchObject({ state: 'awaiting_owner' });
    });
});
