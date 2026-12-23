/**
 * @file test/unit/ai-job-prompt-memory.test.ts
 * @description The memory the prompts of unfinished AI jobs take together has a limit
 *   (ai.job_max_held_prompt_bytes; security review portion 33, F-2a39bd2b41). The number of queued
 *   jobs and the size of one prompt were limited and their product was not, so one account's queue of
 *   large prompts could take all the memory of the process. One account may fill half of the limit,
 *   a finished or cancelled job gives its room back, and a job that is alone always starts.
 *   Beside it: many starts sent together all start (they used up the attempts of the conditional write of
 *   the live index), and a start that storage refuses leaves no job in the queue.
 * @usage pnpm exec vitest run test/unit/ai-job-prompt-memory.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 33, F-2a39bd2b41).
 */
import { describe, it, expect, vi } from 'vitest';
import type { AimeatConfig } from '../../src/config.js';
import type { Storage, MemoryRecord } from '../../src/storage/interface.js';

vi.mock('../../src/services/ai/completion.js', () => {
    class AiCompletionError extends Error { code = 'AI_COMPLETION_FAILED'; }
    return {
        AiCompletionError,
        // Never answers: the first job holds the one slot, and every later one stays queued.
        completeForOwner: vi.fn(() => new Promise(() => { /* held open */ })),
    };
});

const { AiJobService } = await import('../../src/services/ai-jobs/service.js');

const NODE = 'aimeat-local-001-dev';
const ALICE = `alice@${NODE}`;
const AGENT = `claude#alice@${NODE}`;
const BOB = `bob@${NODE}`;
const CAROL = `carol@${NODE}`;

/** Room for eight prompts of LARGE: each is held as the assembled prompt and in the record. */
const LARGE = 10_000;
const HELD = 2 * 2 * LARGE;
const config = {
    nodeId: NODE, aiJobSlots: 1, aiJobMaxChain: 3, aiJobMaxQueued: 1000, aiJobMaxQueuedPerOwner: 200,
    aiJobMaxPromptBytes: 1_000_000, aiJobMaxHeldPromptBytes: 8 * HELD + 4000, aiJobLogRetentionDays: 7, sttMaxMb: 1,
    // The AI call limit of an account is another rule: high here, so only the queue answers.
    rateLimits: { openrouter: { windowMs: 60_000, max: 100_000 } },
    memoryQuotaMb: 100,memoryMaxKeysPerAgent: 1000, memoryMaxValueSizeKb: 1024, memoryOverageMorselsPerMbMonth: 0,
} as unknown as AimeatConfig;

function memoryStorage(): Storage {
    const rows = new Map<string, MemoryRecord>();
    return {
        getMemory: async (owner: string, key: string) => rows.get(`${owner}::${key}`) ?? null,
        setMemory: async (r: MemoryRecord) => { rows.set(`${r.ownerGaii}::${r.key}`, r); return r; },
        deleteMemory: async (owner: string, key: string) => rows.delete(`${owner}::${key}`),
        listMemory: async (owner: string, opts: { prefix?: string } = {}) => [...rows.values()]
            .filter(r => r.ownerGaii === owner && r.key.startsWith(opts.prefix ?? '')),
        listMemoryForOwners: async () => [],
        getAgentsByOwner: async () => [],
        getEcosystemAppsByOwner: async () => [],
        getAgent: async () => null,
        findApplicableSchema: async () => null,
        countMemory: async () => rows.size,
        sumMemoryBytes: async () => 0,
        getMemoryTotals: async () => ({ keys: rows.size, bytes: 0 }),
        createMemoryIfAbsent: async (r: MemoryRecord) => {
            if (rows.has(`${r.ownerGaii}::${r.key}`)) return null;
            rows.set(`${r.ownerGaii}::${r.key}`, r); return r;
        },
        setMemoryIfVersion: async (r: MemoryRecord, v: number) => {
            if (rows.get(`${r.ownerGaii}::${r.key}`)?.version !== v) return null;
            rows.set(`${r.ownerGaii}::${r.key}`, r); return r;
        },
    } as unknown as Storage;
}

let n = 0;
const fresh = (over: Partial<AimeatConfig> = {}) => new AiJobService({ ...config, ...over } as AimeatConfig, memoryStorage());
const start = (service: InstanceType<typeof AiJobService>, principal: string, size = LARGE) =>
    service.startJob({ prompt: 'x'.repeat(size), result_key: `out.${++n}` }, { ownerGhii: principal, createdBy: principal });
const startMany = (service: InstanceType<typeof AiJobService>, principal: string, count: number) =>
    Promise.allSettled(Array.from({ length: count }, () => start(service, principal)));
const started = (all: PromiseSettledResult<unknown>[]) => all.filter(r => r.status === 'fulfilled').length;

describe('the memory of the prompts held for unfinished jobs', () => {
    it('one account fills half of it, its agent included, and the next start answers 429', async () => {
        const service = fresh();
        for (let i = 0; i < 4; i++) await start(service, i % 2 ? AGENT : ALICE);
        await expect(start(service, ALICE)).rejects.toMatchObject({ code: 'AI_JOB_LIMIT_REACHED', status: 429 });
        await expect(start(service, AGENT)).rejects.toMatchObject({ code: 'AI_JOB_LIMIT_REACHED', status: 429 });
        await expect(start(service, BOB)).resolves.toMatchObject({ state: 'queued' });
    });

    it('starts sent together are counted against each other', async () => {
        const service = fresh();
        expect(started(await startMany(service, ALICE, 20))).toBe(4);
    });

    it('all accounts together stop at the limit, with a time to try again', async () => {
        const service = fresh();
        expect(started(await startMany(service, ALICE, 4))).toBe(4);
        expect(started(await startMany(service, BOB, 4))).toBe(4);
        await expect(start(service, CAROL)).rejects.toMatchObject({ code: 'AI_JOB_QUEUE_FULL', status: 503, retryAfterSeconds: 30 });
    });
});

describe('many starts at once', () => {
    it('all of them start, are in the live index, and reach the day log when they are cancelled together', async () => {
        const storage = memoryStorage();
        const service = new AiJobService(config, storage);
        const jobs = await Promise.all(Array.from({ length: 40 }, () => start(service, ALICE, 20)));
        const index = await storage.getMemory(`system@${NODE}`, 'ai.jobs.active');
        expect((index!.value as unknown[]).length).toBe(40);
        // The first one holds the slot with a call that never answers; the rest wait and end together.
        await Promise.all(jobs.slice(1).map(j => service.cancelJob(ALICE, j.job_id)));
        const day = await storage.getMemory(ALICE, `ai.jobs.log.${new Date().toISOString().slice(0, 10)}`);
        expect((day!.value as unknown[]).length).toBe(39);
    });

    it('a start storage refuses leaves no job behind and no place taken', async () => {
        const storage = memoryStorage();
        const service = new AiJobService({ ...config, aiJobMaxQueuedPerOwner: 1 } as AimeatConfig, storage);
        const real = storage.createMemoryIfAbsent.bind(storage);
        storage.createMemoryIfAbsent = async () => { throw new Error('the database is away'); };
        await expect(start(service, ALICE)).rejects.toThrow('the database is away');
        storage.createMemoryIfAbsent = real;
        expect((await storage.listMemory(ALICE, { prefix: 'ai.jobs.' })).length).toBe(0);
        await expect(start(service, ALICE)).resolves.toMatchObject({ state: 'queued' });
    });
});

describe('what stays as it was', () => {
    it('small prompts queue up to the count, far past the number of large ones', async () => {
        const service = fresh();
        const all = await Promise.allSettled(Array.from({ length: 150 }, () => start(service, ALICE, 20)));
        expect(started(all)).toBe(150);
    });

    it('a cancelled job gives its room back', async () => {
        const service = fresh();
        const jobs = [];
        for (let i = 0; i < 4; i++) jobs.push(await start(service, ALICE));
        await expect(start(service, ALICE)).rejects.toMatchObject({ code: 'AI_JOB_LIMIT_REACHED' });
        await service.cancelJob(ALICE, jobs[3]!.job_id);
        await expect(start(service, ALICE)).resolves.toMatchObject({ state: 'queued' });
    });

    it('a transcription holds no prompt, so it starts beside prompts that fill the limit', async () => {
        const storage = memoryStorage();
        (storage as unknown as { getStorageFileMeta: unknown }).getStorageFileMeta = async (owner: string, key: string) =>
            ({ ownerGaii: owner, key, mimeType: 'audio/webm', size: 1000, visibility: 'private' });
        const service = new AiJobService(config, storage);
        await startMany(service, ALICE, 4);
        await startMany(service, BOB, 4);
        const audio = (who: string) => service.startJob({ op: 'transcribe', audio_key: 'talk.webm', result_key: `out.${++n}` }, { ownerGhii: who, createdBy: who });
        await expect(audio(ALICE)).resolves.toMatchObject({ state: 'queued' });
        await expect(audio(CAROL)).resolves.toMatchObject({ state: 'queued' });
    });

    it('a prompt larger than the whole limit starts when the account has no other job', async () => {
        const service = fresh({ aiJobMaxHeldPromptBytes: 1000 });
        await expect(start(service, ALICE)).resolves.toMatchObject({ state: 'queued' });
    });
});
