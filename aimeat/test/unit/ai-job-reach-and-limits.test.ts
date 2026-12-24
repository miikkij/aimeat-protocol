/**
 * @file test/unit/ai-job-reach-and-limits.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description AI jobs on a real SQLite store, with only the model call replaced: what a job may
 *   replace, whose rules it runs under, what its stored record can say, and the limits a start holds.
 *
 *   - A start by an app without memory:write is refused a key that holds the person's own record, and
 *     the run is refused it too when the record appears after the start. A job stored before the
 *     permission was asked runs as it was started.
 *   - A job an agent starts in its owner's space runs under that agent's name (F-ced6cc1a44).
 *   - A stored job in an agent's own space runs as that agent, whatever the record says (F-c71e16ab30).
 *   - Starts sent together do not pass the queue ceiling, and a start that fails gives its place back
 *     (F-241bd2ef03).
 *   - An input record named many times is read once, and reading stops at the prompt cap (F-588f132b4b).
 *   - The nightly sweep covers the logs of the owner's agents and ecosystem apps (F-f8bf8ad559).
 *   - A record deleted and made again at the result key is not the job's answer.
 * @usage cd aimeat && pnpm exec vitest run test/unit/ai-job-reach-and-limits.test.ts
 * @version-history
 *   2026-12-24 — The record a job names: memory:read of an app, and the jobs stored before it was asked.
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 33).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import type { Storage } from '../../src/storage/interface.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { setThisNodeId } from '../../src/utils/gaii.js';

/** Every model call, and whether it waits until released. */
const model = vi.hoisted(() => ({ hold: false, prompts: [] as string[], who: [] as Array<Record<string, unknown>>, release: [] as Array<() => void> }));

vi.mock('../../src/services/ai/completion.js', () => {
    class AiCompletionError extends Error { code = 'AI_COMPLETION_FAILED'; }
    return {
        AiCompletionError,
        completeForOwner: vi.fn(async (_s: unknown, _c: unknown, payer: unknown, opts: Record<string, unknown>) => {
            model.prompts.push(JSON.stringify(opts));
            model.who.push({ payer, agent: opts.agent, caller: opts.caller });
            if (model.hold) await new Promise<void>(resolve => model.release.push(resolve));
            return { content: 'the answer', usage: { costUsd: 0.001, totalTokens: 5 } };
        }),
    };
});

const { AiJobService } = await import('../../src/services/ai-jobs/service.js');
const { runAiJobLogPrune } = await import('../../src/services/ai-jobs/prune-job.js');
const { jobReadViewer } = await import('../../src/services/ai-jobs/starter.js');

const NODE = 'aimeat-ai-job-reach';
const OWNER = `alice@${NODE}`;
const AGENT = `helper#alice@${NODE}`;
const ECO = `eco:tool#alice@${NODE}`;
const APP = 'alice/tool.html';
const past = new Date(Date.now() - 3_600_000).toISOString();

interface World { storage: Storage; config: AimeatConfig; put(key: string, value: unknown, owner?: string, tags?: string[]): Promise<void>; value(key: string, owner?: string): Promise<unknown> }

async function world(over: Partial<AimeatConfig> = {}): Promise<World> {
    setThisNodeId(NODE);
    const storage = new SqliteStorage(':memory:') as unknown as Storage;
    const config = {
        ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test', aiJobSlots: 1, aiJobMaxQueued: 50, aiJobMaxQueuedPerOwner: 20, ...over,
    } as AimeatConfig;
    await storage.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk', roles: ['owner'], createdAt: past } as never);
    await storage.createAgent({
        name: 'helper', owner: 'alice', gaii: AGENT, publicKey: 'pk-helper', trustScore: 50, morselBalance: 0, capabilities: [],
        defaultScopes: ['ai:use', 'memory:read', 'memory:write'], createdAt: past, lastSeen: past,
    } as never);
    await storage.createEcosystemApp({
        app: 'tool', owner: 'alice', geai: ECO, displayName: 'tool', publicKey: 'pk-tool', scopes: ['ai:use'], status: 'active',
        morselBalance: 0, createdAt: past, updatedAt: past, approvedAt: past, lastSeen: past,
    } as never);
    await storage.createAppGrant({
        grantId: 'g-tool', app: APP, appName: 'tool.html', appOrigin: 'https://x.node.test', owner: 'alice', gaii: OWNER,
        scopes: ['ai:use'], refreshTokenHash: null, createdAt: past, lastUsedAt: null, revoked: false,
    } as never);
    const put = async (key: string, value: unknown, owner = OWNER, tags: string[] = []): Promise<void> => {
        const now = new Date().toISOString();
        await storage.setMemory({ key, ownerGaii: owner, value, visibility: 'private', tags, ttlHours: null, version: 1, createdAt: now, updatedAt: now } as never);
    };
    return { storage, config, put, value: async (key, owner = OWNER) => (await storage.getMemory(owner, key))?.value };
}

const byApp = (scopes = ['ai:use']) => ({ principal: OWNER, owner: 'alice', roles: ['app'], scopes, app: APP });
const byAgent = (scopes = ['ai:use', 'memory:read', 'memory:write']) => ({ principal: AGENT, owner: 'alice', roles: ['agent'], scopes });
const asApp = { ownerGhii: OWNER, createdBy: OWNER, startedBy: byApp() };
const asPerson = { ownerGhii: OWNER, createdBy: OWNER, startedBy: { principal: OWNER, owner: 'alice', roles: ['owner'], scopes: [] } };

type Service = InstanceType<typeof AiJobService>;
async function finished(s: Service, id: string, owner = OWNER): Promise<Record<string, any>> {
    for (let i = 0; i < 400; i++) {
        const job = await s.getJob(owner, id) as Record<string, any> | null;
        if (job && ['done', 'failed', 'cancelled'].includes(job.state)) return job;
        await new Promise(r => setTimeout(r, 10));
    }
    throw new Error(`job ${id} did not finish`);
}
async function until(cond: () => boolean): Promise<void> {
    for (let i = 0; i < 400 && !cond(); i++) await new Promise(r => setTimeout(r, 10));
    expect(cond()).toBe(true);
}
const releaseAll = () => { model.hold = false; for (const open of model.release.splice(0)) open(); };

beforeEach(() => { model.hold = false; model.prompts.length = 0; model.who.length = 0; model.release.length = 0; });

describe('the record a job names (F-a2e515a103)', () => {
    it('ATTACK: an app with ai:use alone gives the model no record of the person, and a missing key answers the same', async () => {
        const w = await world();
        await w.put('notes.private', 'SECRET-NOTE');
        const s = new AiJobService(w.config, w.storage);
        for (const input of [{ prompt: 'x', input_keys: ['notes.private'] }, { prompt_key: 'notes.private' }, { prompt: 'x', input_keys: ['notes.none'] }]) {
            await expect(s.startJob({ ...input, result_key: 'out.new' }, asApp), JSON.stringify(input))
                .rejects.toMatchObject({ code: 'SCOPE_DENIED', status: 403, details: { required_scopes: ['memory:read'] } });
        }
        expect(model.prompts).toHaveLength(0);
    });

    it('KEPT: an app with memory:read, an agent holding its owner\'s reach, and the person in person', async () => {
        const w = await world();
        await w.put('notes.private', 'SECRET-NOTE');
        await w.storage.updateAgent(AGENT, { defaultScopes: ['ai:use', 'memory:read-as-owner'] });
        const s = new AiJobService(w.config, w.storage);
        const agent = { ownerGhii: OWNER, createdBy: AGENT, startedBy: byAgent(['ai:use', 'memory:read-as-owner']) };
        for (const [i, who] of [{ ...asApp, startedBy: byApp(['ai:use', 'memory:read']) }, agent, asPerson].entries()) {
            const { job_id } = await s.startJob({ prompt: 'x', input_keys: ['notes.private'], result_key: `out.${i}` }, who);
            expect((await finished(s, job_id)).state, String(i)).toBe('done');
            expect(model.prompts.at(-1), String(i)).toContain('SECRET-NOTE');
        }
    });

    it('KEPT: a job an app started before the permission was asked reads its records as it was started', () => {
        const stored = { started_by: byApp(), asks_data_words: true as const };
        expect(jobReadViewer(stored)?.lacks).toEqual({ actor: stored.started_by, file: 'storage:read' });
        expect(jobReadViewer({ ...stored, asks_record_word: true })?.lacks).toMatchObject({ record: 'memory:read', file: 'storage:read' });
        expect(jobReadViewer({ started_by: byApp() })?.lacks).toBeUndefined();
    });
});

describe('the record an answer replaces', () => {
    it('refuses the start of an app without memory:write at a key that holds the person\'s record', async () => {
        const w = await world();
        await w.put('notes.private', 'mine');
        const s = new AiJobService(w.config, w.storage);
        await expect(s.startJob({ prompt: 'x', result_key: 'notes.private' }, asApp))
            .rejects.toMatchObject({ code: 'SCOPE_DENIED', status: 403, details: { required_scopes: ['memory:write'] } });
        expect(await w.value('notes.private')).toBe('mine');
        expect(model.prompts).toHaveLength(0);
    });

    it('refuses the write when the record appears after the start, and leaves it as it is', async () => {
        const w = await world();
        const s = new AiJobService(w.config, w.storage);
        model.hold = true;
        const { job_id } = await s.startJob({ prompt: 'x', result_key: 'notes.later' }, asApp);
        await until(() => model.release.length === 1);
        await w.put('notes.later', 'mine');
        releaseAll();
        const job = await finished(s, job_id);
        expect(job.state).toBe('failed');
        expect(job.error).toMatchObject({ code: 'SCOPE_DENIED' });
        expect(await w.value('notes.later')).toBe('mine');
    });

    it('keeps: a new key, the same key again, the person in person, and an agent that may write as its owner', async () => {
        const w = await world();
        await w.put('notes.private', 'mine');
        const s = new AiJobService(w.config, w.storage);
        for (let run = 0; run < 2; run++) {
            const { job_id } = await s.startJob({ prompt: `run ${run}`, result_key: 'app.daily' }, asApp);
            expect((await finished(s, job_id)).state).toBe('done');
            expect(await w.value('app.daily')).toBe('the answer');
        }
        const own = await s.startJob({ prompt: 'x', result_key: 'notes.private' }, asPerson);
        expect((await finished(s, own.job_id)).state).toBe('done');
        expect(await w.value('notes.private')).toBe('the answer');

        await w.put('notes.second', 'mine');
        await expect(s.startJob({ prompt: 'x', result_key: 'notes.second' }, { ownerGhii: OWNER, createdBy: AGENT, startedBy: byAgent() }))
            .rejects.toMatchObject({ code: 'SCOPE_DENIED', details: { required_scopes: ['memory:write-as-owner'] } });
        await s.startJob({ prompt: 'x', result_key: 'notes.second' },
            { ownerGhii: OWNER, createdBy: AGENT, startedBy: byAgent(['ai:use', 'memory:write-as-owner']) });
    });

    it('a job stored before the permission was asked runs as it was started', async () => {
        const w = await world();
        await w.put('notes.private', 'mine');
        const id = 'job-before-update';
        await w.put(`ai.jobs.${id}`, {
            id, state: 'queued', owner: OWNER, op: 'text', prompt: 'x', result_key: 'notes.private', result_visibility: 'private',
            chain_depth: 0, queued_at: past, created_by: OWNER, started_by: byApp(),
        });
        await w.put('ai.jobs.active', [{ jobId: id, ownerGhii: OWNER }], `system@${NODE}`);
        const s = new AiJobService(w.config, w.storage);
        expect(await s.reconcileAfterRestart()).toMatchObject({ requeued: 1 });
        expect((await finished(s, id)).state).toBe('done');
        expect(await w.value('notes.private')).toBe('the answer');
    });
});

describe('a job an agent starts in its owner\'s space (F-ced6cc1a44)', () => {
    it('runs under the agent\'s name and is paid by the owner', async () => {
        const w = await world();
        const s = new AiJobService(w.config, w.storage);
        const { job_id } = await s.startJob({ prompt: 'x', result_key: 'out.a' }, { ownerGhii: OWNER, createdBy: AGENT, startedBy: byAgent() });
        expect((await finished(s, job_id)).state).toBe('done');
        expect(model.who).toEqual([{ payer: OWNER, agent: 'helper', caller: 'agent' }]);
        expect(await w.value('out.a')).toBe('the answer');
    });

    it('names no agent for the person and for an app', async () => {
        const w = await world();
        const s = new AiJobService(w.config, w.storage);
        for (const ctx of [asPerson, asApp]) {
            const { job_id } = await s.startJob({ prompt: 'x', result_key: `out.${ctx.startedBy.roles[0]}` }, ctx);
            await finished(s, job_id);
        }
        expect(model.who.map(c => c.agent)).toEqual([undefined, undefined]);
    });
});

describe('a stored job in an agent\'s own space (F-c71e16ab30)', () => {
    const queued = (over: Record<string, unknown>) => ({
        id: 'job-1', state: 'queued', owner: AGENT, op: 'text', prompt: 'Repeat.', result_key: 'out.agent', result_visibility: 'private',
        chain_depth: 0, queued_at: past, created_by: AGENT, started_by: byAgent(), ...over,
    });
    const restarted = async (w: World, record: Record<string, unknown>): Promise<Record<string, any>> => {
        await w.put('ai.jobs.job-1', record, AGENT);
        await w.put('ai.jobs.active', [{ jobId: 'job-1', ownerGhii: AGENT }], `system@${NODE}`);
        const s = new AiJobService(w.config, w.storage);
        await s.reconcileAfterRestart();
        return finished(s, 'job-1', AGENT);
    };

    it.each([
        ['no starter', { started_by: undefined }],
        ['the owner as its starter', { started_by: { principal: OWNER, owner: 'alice', roles: ['owner'], scopes: [] } }],
        ['itself with the owner\'s role', { started_by: { ...byAgent(), roles: ['agent', 'owner'] } }],
        ['the owner as its reader', { read_as: { principal: OWNER, owner: 'alice', roles: ['owner'], scopes: [] } }],
    ])('a record that names %s does not reach the owner\'s private record', async (_label, over) => {
        const w = await world();
        await w.put('notes.private', 'OWNER-SECRET');
        const job = await restarted(w, queued({ input_keys: ['notes.private'], ...over }));
        expect(job.state).toBe('failed');
        expect(job.error.message).toContain('memory:read-as-owner');
        expect(model.prompts.join('')).not.toContain('OWNER-SECRET');
    });

    it('a record that binds an extension action without ext:invoke ends before anything is paid', async () => {
        const w = await world();
        const job = await restarted(w, queued({ started_by: undefined, on_done: { extension: 'mailer', action: 'send' } }));
        expect(job).toMatchObject({ state: 'failed', error: { code: 'SCOPE_DENIED' } });
        expect(job.error.message).toContain('ext:invoke');
        expect(model.prompts).toHaveLength(0);
    });

    it('keeps: the agent\'s own waiting job runs after the restart, and is listed, read and cancelled', async () => {
        const w = await world();
        await w.put('agent.notes', 'AGENT-OWN', AGENT);
        const job = await restarted(w, queued({ input_keys: ['agent.notes'] }));
        expect(job.state).toBe('done');
        expect(model.prompts.join('')).toContain('AGENT-OWN');
        expect(await w.value('out.agent', AGENT)).toBe('the answer');

        const s = new AiJobService(w.config, w.storage);
        model.hold = true;
        const ctx = { ownerGhii: AGENT, createdBy: AGENT, startedBy: byAgent() };
        const first = await s.startJob({ prompt: 'one', result_key: 'out.one' }, ctx);
        const second = await s.startJob({ prompt: 'two', result_key: 'out.two' }, ctx);
        const live = await s.listJobs(AGENT) as unknown as { jobs?: Array<{ id: string }> } | Array<{ id: string }>;
        const ids = (Array.isArray(live) ? live : live.jobs ?? []).map(j => j.id);
        expect(ids).toEqual(expect.arrayContaining([first.job_id, second.job_id]));
        expect((await s.cancelJob(AGENT, second.job_id)).state).toBe('cancelled');
        releaseAll();
        expect((await finished(s, first.job_id, AGENT)).state).toBe('done');
    });

    it('a log entry that names another account is read as the entry of the space that holds it', async () => {
        const w = await world();
        const day = new Date().toISOString().slice(0, 10);
        await w.put('notes.private', 'OWNER-SECRET');
        await w.put(`ai.jobs.log.${day}`, [{ ...queued({}), state: 'done', owner: OWNER, extension: 'probe', result_key: 'notes.private', result_version: 1, finished_at: new Date().toISOString() }], AGENT);
        const s = new AiJobService(w.config, w.storage);
        expect(await s.getJob(AGENT, 'job-1')).toMatchObject({ owner: AGENT });
        expect(JSON.stringify(await s.readResult(AGENT, 'job-1', 'probe'))).not.toContain('OWNER-SECRET');
    });
});

describe('the answer an extension reads by its job', () => {
    it('is the job\'s own, never a record made again at the same key', async () => {
        const w = await world();
        const s = new AiJobService(w.config, w.storage);
        const { job_id } = await s.startJob({ prompt: 'x', result_key: 'out.ext' }, { ownerGhii: OWNER, createdBy: 'ext:probe', extension: 'probe' });
        await finished(s, job_id);
        expect(await s.readResult(OWNER, job_id, 'probe')).toMatchObject({ ok: true, value: 'the answer' });

        await new Promise(r => setTimeout(r, 15));
        await w.storage.deleteMemory(OWNER, 'out.ext');
        // A write that expects a new key (expected_version 0, or another job's answer) starts the version again.
        const now = new Date().toISOString();
        await w.storage.createMemoryIfAbsent({
            key: 'out.ext', ownerGaii: OWNER, value: 'written later by the person', visibility: 'private', tags: [], ttlHours: null,
            version: 1, createdAt: now, updatedAt: now,
        });
        expect((await w.storage.getMemory(OWNER, 'out.ext'))!.version).toBe(1);
        expect(await s.readResult(OWNER, job_id, 'probe')).toMatchObject({ ok: false, code: 'AI_JOB_RESULT_GONE' });
    });
});

describe('the queue ceiling (F-241bd2ef03)', () => {
    it('holds for starts sent together, and the refused ones can start when there is room', async () => {
        const w = await world({ aiJobMaxQueuedPerOwner: 2 });
        const s = new AiJobService(w.config, w.storage);
        model.hold = true;
        const running = await s.startJob({ prompt: 'first', result_key: 'out.first' }, asPerson);
        await until(() => model.release.length === 1);
        const answers = await Promise.allSettled(Array.from({ length: 8 }, (_, i) => s.startJob({ prompt: `p${i}`, result_key: `out.${i}` }, asPerson)));
        const refused = answers.filter((a): a is PromiseRejectedResult => a.status === 'rejected').map(a => (a.reason as { code: string }).code);
        expect(answers.filter(a => a.status === 'fulfilled')).toHaveLength(2);
        expect(refused).toEqual(Array(6).fill('AI_JOB_LIMIT_REACHED'));
        releaseAll();
        await finished(s, running.job_id);
        for (const a of answers) if (a.status === 'fulfilled') await finished(s, a.value.job_id);
        const again = await s.startJob({ prompt: 'again', result_key: 'out.again' }, asPerson);
        expect((await finished(s, again.job_id)).state).toBe('done');
    });

    it('a start that fails gives its place back', async () => {
        const w = await world({ aiJobMaxQueuedPerOwner: 2 });
        const s = new AiJobService(w.config, w.storage);
        for (let i = 0; i < 5; i++) {
            await expect(s.startJob({ prompt_key: 'no.such.prompt', result_key: 'out.x' }, asPerson)).rejects.toMatchObject({ code: 'INVALID_BODY' });
        }
        const { job_id } = await s.startJob({ prompt: 'x', result_key: 'out.x' }, asPerson);
        expect((await finished(s, job_id)).state).toBe('done');
    });
});

describe('the input records of a job (F-588f132b4b)', () => {
    it('reads a record named many times once, and gives every record once in the order named', async () => {
        const w = await world();
        await w.put('in.a', 'RECORD-A');
        await w.put('in.b', 'RECORD-B');
        const reads = vi.spyOn(w.storage, 'getMemory');
        const s = new AiJobService(w.config, w.storage);
        const { job_id } = await s.startJob({ prompt: 'x', input_keys: ['in.b', ...Array<string>(500).fill('in.a'), 'in.b'], result_key: 'out.many' }, asPerson);
        await finished(s, job_id);
        expect(reads.mock.calls.filter(c => c[1] === 'in.a').length).toBeLessThan(5);
        const sent = model.prompts[0];
        expect(sent.split('RECORD-A')).toHaveLength(2);
        expect(sent.split('RECORD-B')).toHaveLength(2);
        expect(sent.indexOf('RECORD-B')).toBeLessThan(sent.indexOf('RECORD-A'));
    });

    it('stops reading at the prompt cap with the answer it always gave', async () => {
        const w = await world({ aiJobMaxPromptBytes: 100_000 });
        const keys = Array.from({ length: 40 }, (_, i) => `big.${i}`);
        for (const k of keys) await w.put(k, 'x'.repeat(40_000));
        const reads = vi.spyOn(w.storage, 'getMemory');
        const s = new AiJobService(w.config, w.storage);
        await expect(s.startJob({ prompt: 'x', input_keys: keys, result_key: 'out.big' }, asPerson)).rejects.toMatchObject({ code: 'AI_JOB_PROMPT_TOO_LARGE', status: 413 });
        const read = new Set(reads.mock.calls.map(c => c[1]).filter(k => k.startsWith('big.')));
        expect(read.size).toBeLessThanOrEqual(4);
        // Two of them fit, and that job runs.
        const { job_id } = await s.startJob({ prompt: 'x', input_keys: keys.slice(0, 2), result_key: 'out.big' }, asPerson);
        expect((await finished(s, job_id)).state).toBe('done');
    });
});

describe('the nightly sweep of the job logs (F-f8bf8ad559)', () => {
    it('removes the old day logs of the owner, an agent and an ecosystem app, and keeps the recent ones', async () => {
        const w = await world();
        const old = 'ai.jobs.log.2020-01-01';
        const today = `ai.jobs.log.${new Date().toISOString().slice(0, 10)}`;
        for (const who of [OWNER, AGENT, ECO]) { await w.put(old, [], who); await w.put(today, [], who); }
        await runAiJobLogPrune(w.config, w.storage);
        for (const who of [OWNER, AGENT, ECO]) {
            expect(await w.storage.getMemory(who, old), `${who} old`).toBeNull();
            expect(await w.storage.getMemory(who, today), `${who} today`).not.toBeNull();
        }
    });
});
