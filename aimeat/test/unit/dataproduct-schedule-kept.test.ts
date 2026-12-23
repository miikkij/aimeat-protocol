/**
 * @file test/unit/dataproduct-schedule-kept.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A data product keeps its schedule when the new one is refused or cannot be stored
 *   (services/dataproduct/service.ts defineProduct; security review portion 40, C4). The refusals a node
 *   is configured into (how many schedules an owner may have, how often one may run) and a storage
 *   failure in the middle are here; the unreadable cron over HTTP is in test/e2e-dataproduct.ts, D9.5b.
 * @usage cd aimeat && pnpm exec vitest run test/unit/dataproduct-schedule-kept.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial, with the fix.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/utils/logger.js', async (importOriginal) => {
    const real = await importOriginal<Record<string, unknown>>();
    const quiet: unknown = new Proxy({}, { get: (_t, p) => (p === 'then' ? undefined : () => quiet) });
    return { ...real, logger: quiet };
});

import { functionNode, NODE, type FunctionNode } from './ai-functions/function-node.js';
import type { AimeatConfig } from '../../src/config.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { defineProduct, getProduct, type DataProductCtx } from '../../src/services/dataproduct/service.js';

const ALICE = `alice@${NODE}`;
let n: FunctionNode;
let limits: Partial<AimeatConfig>;

beforeEach(async () => {
    limits = {};
    n = functionNode();
    await n.account('alice');
    const at = new Date().toISOString();
    await n.storage.setMemory({
        key: 'towns', ownerGaii: ALICE, value: [{ town: 'Espoo', people: 300 }], visibility: 'private', tags: [],
        ttlHours: null, version: 1, createdAt: at, updatedAt: at,
    });
});
afterEach(() => { vi.restoreAllMocks(); n.close(); });

const ctx = (): DataProductCtx => ({
    deps: { storage: n.storage, config: { ...n.config, ...limits } },
    caller: callerFromAuth({ sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [] }, NODE, n.storage),
});
const define = (title: string, cron: string) => defineProduct(ctx(), 'towns-daily', { title, sources: [{ kind: 'memory', key: 'towns' }], schedule: { cron } });
/** The product's schedules, and the title and the time its definition has. */
async function state() {
    const jobs = await n.storage.listScheduledJobs({ ownerScope: ALICE });
    const def = await getProduct(ctx(), 'towns-daily') as { data?: { definition?: { title?: string; schedule?: { cron?: string } } } };
    return { crons: jobs.map(j => j.cron), title: def.data?.definition?.title, cron: def.data?.definition?.schedule?.cron };
}

describe('a data product\'s schedule', () => {
    it.each([
        ['a time the clock cannot read', 'not a cron', {}, 'INVALID_CRON'],
        ['a time more frequent than the node allows', '* * * * *', { scheduleMinIntervalSeconds: 3600 }, 'SCHEDULE_TOO_FREQUENT'],
    ] as Array<[string, string, Partial<AimeatConfig>, string]>)('%s is refused, and the definition and the old schedule stay', async (_what, cron, over, code) => {
        expect(await define('Before', '0 6 * * 1')).toMatchObject({ ok: true });
        limits = over;
        expect(await define('After', cron)).toMatchObject({ ok: false, code });
        expect(await state()).toEqual({ crons: ['0 6 * * 1'], title: 'Before', cron: '0 6 * * 1' });
    });

    it('the new schedule cannot be stored: the old one stays and builds on', async () => {
        expect(await define('Before', '0 6 * * 1')).toMatchObject({ ok: true });
        vi.spyOn(n.storage, 'createScheduledJob').mockRejectedValueOnce(new Error('disk full'));
        await define('After', '0 7 * * *').catch((err: Error) => expect(err.message).toBe('disk full'));
        expect((await state()).crons).toEqual(['0 6 * * 1']);
    });

    it('USE KEPT: an owner at the count of schedules moves the product to another time, and it has one schedule after it', async () => {
        expect(await define('Before', '0 6 * * 1')).toMatchObject({ ok: true });
        limits = { scheduleMaxPerOwner: 1 };
        expect(await define('After', '0 7 * * *')).toMatchObject({ ok: true, data: { schedule: { cron: '0 7 * * *' } } });
        expect(await state()).toEqual({ crons: ['0 7 * * *'], title: 'After', cron: '0 7 * * *' });
    });

    it('USE KEPT: the same time again keeps the same schedule', async () => {
        expect(await define('Before', '0 6 * * 1')).toMatchObject({ ok: true });
        const [before] = await n.storage.listScheduledJobs({ ownerScope: ALICE });
        expect(await define('After', '0 6 * * 1')).toMatchObject({ ok: true });
        expect((await n.storage.listScheduledJobs({ ownerScope: ALICE })).map(j => j.id)).toEqual([before!.id]);
    });
});
