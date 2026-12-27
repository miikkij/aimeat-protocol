/**
 * @file test/unit/ai-job-chain-and-erasure.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Two ends of an AI job, with the real SQLite store:
 *   - on_done starts the next job of a chain while its own job is still held, so the prompt of the job
 *     that is ending does not take the room of the one it starts (ai.job_max_held_prompt_bytes);
 *   - an account erased while its jobs end gets no day log written under its name afterwards.
 *   The model call and the extension run are stubs; the job service, the callback and ctx.ai.start are real.
 * @usage cd aimeat && pnpm exec vitest run test/unit/ai-job-chain-and-erasure.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (change prover, security review portion 40).
 */
import { describe, it, expect, vi } from 'vitest';
import type { AimeatConfig } from '../../src/config.js';
import type { Storage } from '../../src/storage/interface.js';

const chain = vi.hoisted(() => ({ next: null as unknown, prompt: '', open: false }));
vi.mock('../../src/services/ai/completion.js', () => {
    class AiCompletionError extends Error { code = 'AI_COMPLETION_FAILED'; }
    const answer = { content: 'ok', finishReason: 'stop', truncated: false, usage: { costUsd: 0.001, totalTokens: 5 } };
    return { AiCompletionError, completeForOwner: vi.fn(() => (chain.open ? new Promise(() => { /* never answers */ }) : Promise.resolve(answer))) };
});
vi.mock('../../src/services/ai-jobs/internal/start-checks.js', async (orig) => ({ ...(await orig<object>()), assertCallbackAllowed: async () => undefined }));
vi.mock('../../src/services/extension/system-run.js', () => ({
    runExtensionActionAsSystem: vi.fn(async (_d: unknown, o: { ai: (n?: unknown) => { start: (i: unknown) => Promise<unknown> } }) => {
        chain.next ??= await o.ai(undefined).start({ prompt: chain.prompt, result_key: 'out.second' });
        return {};
    }),
}));

const { runExtensionActionAsSystem } = await import('../../src/services/extension/system-run.js');
const { provideNodeService } = await import('../../src/services/node/context.js');
provideNodeService('extensionRun', runExtensionActionAsSystem);
const { AiJobService } = await import('../../src/services/ai-jobs/service.js');
const { SqliteStorage } = await import('../../src/storage/providers/sqlite/index.js');

const NODE = 'aimeat-local-001-dev';
const ALICE = `alice@${NODE}`;
const config = {
    nodeId: NODE, aiJobSlots: 1, aiJobMaxChain: 8, aiJobMaxQueued: 1000, aiJobMaxQueuedPerOwner: 200,
    aiJobMaxPromptBytes: 2_097_152, aiJobMaxHeldPromptBytes: 4 * 1048576, aiJobLogRetentionDays: 7, sttMaxMb: 1,
    rateLimits: { openrouter: { windowMs: 60_000, max: 100_000 } },
    memoryQuotaMb: 100, memoryMaxKeysPerAgent: 1000, memoryMaxValueSizeKb: 1024, memoryOverageMorselsPerMbMonth: 0,
} as unknown as AimeatConfig;
const wait = (ms: number) => new Promise(r => setTimeout(r, ms));

async function node(): Promise<Storage> {
    const storage = new SqliteStorage(':memory:') as unknown as Storage;
    await storage.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk', roles: ['owner'], createdAt: '2026-01-01T00:00:00.000Z' } as never);
    return storage;
}
const start = (service: InstanceType<typeof AiJobService>, prompt: string, key: string, more: object = {}) =>
    service.startJob({ prompt, result_key: key, ...more }, { ownerGhii: ALICE, createdBy: ALICE });
const jobRecords = async (storage: Storage) => (await storage.listMemory(ALICE, { prefix: 'ai.jobs.' })).map(r => r.key);

describe('a chain of jobs under the memory limit of prompts', () => {
    it('goes on: the job that ends takes no room from the one its callback starts', async () => {
        const size = 300 * 1024;
        Object.assign(chain, { next: null, prompt: 'y'.repeat(size), open: false });
        const service = new AiJobService(config, await node());
        const first = await start(service, 'x'.repeat(size), 'out.first', { on_done: { extension: 'summary', action: 'next' } });
        for (let i = 0; i < 200 && service.stats().live > 0; i++) await wait(10);
        expect(chain.next).toMatchObject({ ok: true });
        expect(await service.getJob(ALICE, first.job_id)).toMatchObject({ state: 'done' });
    });

    it('another job of the account still counts, so the limit holds beside a chain', async () => {
        Object.assign(chain, { next: null, open: true });
        const service = new AiJobService(config, await node());
        await start(service, 'x'.repeat(400 * 1024), 'out.a');
        await expect(start(service, 'x'.repeat(400 * 1024), 'out.b')).rejects.toMatchObject({ code: 'AI_JOB_LIMIT_REACHED', status: 429 });
    });
});

describe('an account erased while its jobs end', () => {
    async function endMany(erase: boolean): Promise<{ keys: string[]; logged: number }> {
        Object.assign(chain, { next: null, open: true });
        const real = await node();
        let slow = 0;
        // Each read takes a moment, as a database over a network does, so the logs are written over a while.
        const storage = new Proxy(real, { get(t, p) {
            const v = Reflect.get(t, p) as unknown;
            if (typeof v !== 'function') return v;
            if (p !== 'getMemory') return v.bind(t);
            return async (...a: unknown[]) => { if (slow) await wait(slow); return (v as (...x: unknown[]) => unknown).apply(t, a); };
        } });
        const service = new AiJobService(config, storage);
        const jobs = [];
        for (let i = 0; i < 20; i++) jobs.push(await start(service, 'x', `out.${i}`));
        slow = 5;
        // The first one holds the slot with a call that never answers; the others wait and end together.
        const ends = Promise.allSettled(jobs.slice(1).map(j => service.cancelJob(ALICE, j.job_id)));
        await wait(100);
        if (erase) {
            for (const r of await real.listMemory(ALICE)) await real.deleteMemory(ALICE, r.key);
            await real.deleteOwner('alice');
            await service.dropAccountJobs(ALICE);
        }
        await ends;
        await wait(100);
        const keys = await jobRecords(real);
        const log = keys.find(k => k.startsWith('ai.jobs.log.'));
        return { keys, logged: log ? ((await real.getMemory(ALICE, log))!.value as unknown[]).length : 0 };
    }

    it('nothing is written under its name afterwards', async () => {
        expect(await endMany(true)).toEqual({ keys: [], logged: 0 });
    }, 20_000);

    it('an account that stays gets every ended job in its day log', async () => {
        expect((await endMany(false)).logged).toBe(19);
    }, 20_000);
});
