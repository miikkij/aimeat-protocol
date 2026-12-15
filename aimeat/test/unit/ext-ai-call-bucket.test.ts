/**
 * @file test/unit/ext-ai-call-bucket.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An extension's AI calls are paid by its installer and counted in a bucket of their own,
 *   per extension and calling account (services/account/limits.ts takeExtensionAiCallOnNode,
 *   rate_limits.extension_ai_call), never in the installer's own AI call limit. Until 2026-12-15 every
 *   ctx.ai.start counted against the installer's limit, so another account that called the
 *   installer's extension could use up the installer's whole allowance, chat included (security audit,
 *   u005 lead; the developer's decision of 2026-12-15). The real AI job service on SQLite storage; the
 *   model call is held open, so nothing is spent.
 * @usage cd aimeat && pnpm exec vitest run test/unit/ext-ai-call-bucket.test.ts
 * @version-history
 *   2026-12-15 — Initial (u005 lead).
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import type { AimeatConfig } from '../../src/config.js';
import type { Storage } from '../../src/storage/interface.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { buildExtensionAi } from '../../src/services/ai-jobs/ext-capability.js';
import { takeAiCallOnNode } from '../../src/services/account/limits.js';
import { useUsageLimits } from '../../src/config/usage-limits.js';

vi.mock('../../src/services/ai/completion.js', () => {
    class AiCompletionError extends Error { code = 'AI_COMPLETION_FAILED'; status = 502; }
    // Answers with a provider failure at once: no model is called and nothing is spent. The limit is
    // taken before this call, so the count is what the test reads.
    return { AiCompletionError, completeForOwner: vi.fn(async () => { throw new AiCompletionError('no provider in this test'); }) };
});

const { AiJobService } = await import('../../src/services/ai-jobs/service.js');
const { buildExtensionFnCall } = await import('../../src/services/ai-functions/ext-fn.js');
const { functionRecords, rowFor, upsertRow } = await import('../../src/services/ai-functions/store.js');
const { checkDefinition } = await import('../../src/services/ai-functions/definition.js');

/** A prompt function of `ownerGhii`, written as the store writes it. */
async function plantFunction(storage: Storage, ownerGhii: string): Promise<string> {
    const r = checkDefinition({
        title: 'T', summary: 'S', name: 'upper', version: '1.0.0', prompt: 'Upper-case the text.',
        input: { type: 'object', properties: { text: { type: 'string' } } }, output: { type: 'object', properties: { upper: { type: 'string' } } },
    });
    if (!r.ok) throw new Error(r.message);
    const now = new Date().toISOString();
    await functionRecords(storage).put(ownerGhii, 'upper', { spec: 'aimeat.ai-function/v1', name: 'upper', ownerGhii, current: '1.0.0', versions: [{ version: '1.0.0', def: r.value, publishedAt: now, publishedBy: ownerGhii }], createdAt: now, updatedAt: now });
    await upsertRow(storage, rowFor(ownerGhii.split('@')[0]!, ownerGhii, r.value, { visibility: 'private', status: 'active', now }));
    return `aifn:${ownerGhii.split('@')[0]}/upper`;
}

const NODE = 'aimeat-local-001-dev';
let n = 0;
/** Fresh accounts for each case: the counts live as long as the module does. */
const accounts = () => { n++; const t = `${Date.now().toString(36)}${n}`; return { alice: `alice${t}@${NODE}`, bob: `bob${t}@${NODE}` }; };

const config = {
    nodeId: NODE, aiJobSlots: 1, aiJobMaxChain: 3, aiJobMaxQueued: 1000, aiJobMaxQueuedPerOwner: 1000,
    aiJobMaxPromptBytes: 1_000_000, aiJobLogRetentionDays: 7, sttMaxMb: 1,
    memoryQuotaMb: 100, memoryMaxKeysPerAgent: 1000, memoryMaxValueSizeKb: 1024, memoryOverageMorselsPerMbMonth: 0,
    // The installer's own AI call limit: three a minute.
    rateLimits: { openrouter: { windowMs: 60_000, max: 3 } },
} as unknown as AimeatConfig;

function serviceOn(): { service: InstanceType<typeof AiJobService>; storage: Storage } {
    const storage = new SqliteStorage(':memory:') as unknown as Storage;
    return { service: new AiJobService(config, storage), storage };
}

afterEach(() => useUsageLimits(null));

describe('an extension\'s AI calls and the installer\'s own limit (u005 lead)', () => {
    it('another account\'s calls through the installer\'s extension leave the installer\'s own limit whole', async () => {
        const { service } = serviceOn();
        const { alice, bob } = accounts();
        // Bob calls alice's extension three times, each run starting one AI job on alice's key.
        const ai = buildExtensionAi({ service, extName: 'summer', ownerGhii: alice, createdBy: bob });
        for (let i = 0; i < 3; i++) expect((await ai.start({ prompt: `p${i}`, result_key: `out.p${i}` })).ok).toBe(true);
        // Alice's own chat still has its three calls.
        for (let i = 0; i < 3; i++) expect((await takeAiCallOnNode(config, alice)).ok).toBe(true);
        expect((await takeAiCallOnNode(config, alice)).ok).toBe(false);
    });

    it('the installer still pays: the job is the installer\'s, and names the caller as who asked', async () => {
        const { service } = serviceOn();
        const { alice, bob } = accounts();
        const ai = buildExtensionAi({ service, extName: 'summer', ownerGhii: alice, createdBy: bob });
        const r = await ai.start({ prompt: 'hi', result_key: 'out.hi' });
        expect(r.ok).toBe(true);
        const job = await service.getJob(alice, (r as { job_id: string }).job_id);
        expect(job).toMatchObject({ owner: alice, created_by: bob, extension: 'summer' });
    });

    it('a caller within the extension\'s bucket is served; past it, refused with RATE_LIMITED, and another caller still is', async () => {
        useUsageLimits({ extensionAiCall: { windowMs: 60_000, max: 2 } });
        const { service } = serviceOn();
        const { alice, bob } = accounts();
        const carol = `carol${bob.slice(3)}`;
        const asBob = buildExtensionAi({ service, extName: 'summer', ownerGhii: alice, createdBy: bob });
        expect((await asBob.start({ prompt: 'a', result_key: 'out.a' })).ok).toBe(true);
        // An agent of bob's draws on bob's bucket too.
        const asBobsAgent = buildExtensionAi({ service, extName: 'summer', ownerGhii: alice, createdBy: `claude#${bob}` });
        expect((await asBobsAgent.start({ prompt: 'b', result_key: 'out.b' })).ok).toBe(true);
        const refused = await asBob.start({ prompt: 'c', result_key: 'out.c' });
        expect(refused).toMatchObject({ ok: false, code: 'RATE_LIMITED' });
        const asCarol = buildExtensionAi({ service, extName: 'summer', ownerGhii: alice, createdBy: carol });
        expect((await asCarol.start({ prompt: 'd', result_key: 'out.d' })).ok).toBe(true);
        // Another extension of alice's has a bucket of its own for bob.
        const other = buildExtensionAi({ service, extName: 'winter', ownerGhii: alice, createdBy: bob });
        expect((await other.start({ prompt: 'e', result_key: 'out.e' })).ok).toBe(true);
        // And alice's own limit is untouched by all of it.
        expect((await takeAiCallOnNode(config, alice)).ok).toBe(true);
    });

    it('ctx.ai.fn: another account\'s calls through the extension leave the installer\'s own limit whole', async () => {
        const { storage } = serviceOn();
        const { alice, bob } = accounts();
        const ref = await plantFunction(storage, alice);
        const fn = buildExtensionFnCall({ storage, config })({ extName: 'summer', installerGhii: alice, caller: { gaii: bob, kind: 'owner' } });
        // Each call takes its turn and then meets the provider failure of this test.
        for (let i = 0; i < 3; i++) expect(await fn(ref, { text: 'x' })).toMatchObject({ ok: false });
        for (let i = 0; i < 3; i++) expect((await takeAiCallOnNode(config, alice)).ok).toBe(true);
    });

    it('a start that is not an extension\'s still counts in the account\'s own limit', async () => {
        const { service } = serviceOn();
        const { alice } = accounts();
        for (let i = 0; i < 3; i++) await service.startJob({ prompt: `j${i}`, result_key: `out.j${i}` }, { ownerGhii: alice, createdBy: alice });
        await expect(service.startJob({ prompt: 'j4', result_key: 'out.j4' }, { ownerGhii: alice, createdBy: alice }))
            .rejects.toMatchObject({ code: 'RATE_LIMITED', status: 429 });
    });
});
