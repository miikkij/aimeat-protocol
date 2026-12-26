/**
 * @file test/unit/extension-acts-for-keep.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who an unattended extension run reads as, asked by each of its three callers on a real
 *   storage: the scheduled extension job (services/schedule/extension-job.ts), the workflow extension
 *   step (services/workflow/internal/engine-steps.ts) and the data product extension source
 *   (services/dataproduct/internal/sources-io.ts). A run an agent or an ecosystem app started reads as that
 *   principal (coherence review C2, the owner's decision); a schedule, a workflow or a data product
 *   saved before the once-only step (services/extension/acts-for-keep.ts) keeps the owner's reach.
 *
 *   The sandbox run stands in here and records what it was asked; the keep step, its record and the
 *   reader (unattendedExtensionReader) are real. test/e2e-extension-unattended-acts-for.ts proves on a
 *   running node that a run reading as the agent is refused the owner's private file.
 *   USE KEPT: each caller's record saved before the step passes no actsFor, so the run reads with the
 *   owner's reach, as before; the owner's own run passes none either way.
 * @usage cd aimeat && pnpm exec vitest run test/unit/extension-acts-for-keep.test.ts
 * @version-history
 *   2026-12-18 — Initial (security review portion 27, coherence review C2's keep).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

type Asked = { actsFor?: { kind: string; id: string } };
const asked: Asked[] = [];
vi.mock('../../src/services/extension/system-run.js', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    runExtensionActionAsSystem: async (_deps: unknown, args: Asked) => {
        asked.push({ ...(args.actsFor ? { actsFor: args.actsFor } : {}) });
        return { result: { rows: [{ a: 1 }] }, reads: [], writes: [], labelSources: [] };
    },
}));
// The maker's standing is services/schedule/fire-refusal.ts's own test; here every maker may fire.
vi.mock('../../src/services/schedule/fire-refusal.js', () => ({ scheduleFireRefusal: async () => null }));

const { SqliteStorage } = await import('../../src/storage/providers/sqlite/index.js');
const { loadConfig } = await import('../../src/config.js');
const { keepUnattendedActsForOnce, ACTS_FOR_KEEP_STEP_KEY } = await import('../../src/services/extension/acts-for-keep.js');
const { unattendedExtensionReader } = await import('../../src/services/extension/system-run.js');
const { runExtensionJob } = await import('../../src/services/schedule/extension-job.js');
const { dispatchExtensionStep } = await import('../../src/services/workflow/internal/engine-steps.js');
const { readExtensionSource } = await import('../../src/services/dataproduct/internal/sources-io.js');

const config = { ...loadConfig().config, nodeId: 'test-node' };
const OWNER = 'alice@test-node';
const AGENT = 'bot#alice@test-node';
const ECO = 'eco:shop#alice@test-node';
const BEFORE = '2026-01-01T00:00:00.000Z';
const after = () => new Date(Date.now() + 60_000).toISOString();

let storage: InstanceType<typeof SqliteStorage>;
beforeEach(() => { storage = new SqliteStorage(':memory:'); asked.length = 0; });
afterEach(() => storage.close());

/** The step as the boot runs it, once. */
async function stepRan(): Promise<void> {
    expect((await keepUnattendedActsForOnce(storage as never, config)).ran).toBe(true);
    expect(((await storage.getMemory(`system@${config.nodeId}`, ACTS_FOR_KEEP_STEP_KEY))?.value as { at?: unknown })?.at).toEqual(expect.any(String));
}

/** A scheduled extension job made by `maker` at `createdAt`, fired; what the run was asked. */
async function scheduled(maker: { createdBy: string; createdByAgent?: boolean }, createdAt: string, updatedAt?: string): Promise<Asked> {
    await runExtensionJob(storage as never, config, undefined, {
        id: 'job-1', kind: 'extension', extensionName: 'probe', actionId: 'read', input: {}, cron: '0 5 * * *',
        ownerScope: OWNER, createdAt, ...(updatedAt ? { updatedAt } : {}), ...maker,
    } as never);
    return asked.at(-1)!;
}

/** A workflow extension step of a run for `principal` whose definition was saved at `updatedAt`. */
async function workflowStep(principal: { kind: string; id: string } | undefined, updatedAt: string): Promise<Asked> {
    const run = {
        runId: 'r1', workflowId: 'wf', vars: {}, mode: 'full-live', keyPrefix: '', status: 'running', steps: {},
        defSnapshot: { description: 'd', updatedAt }, resolved: [], ...(principal ? { principal } : {}),
    };
    const action = { kind: 'extension', extension: 'probe', action: 'read', input: {} };
    const ok = await new Promise<boolean>((resolve) => {
        dispatchExtensionStep({ storage, config } as never, OWNER, run as never, { id: 's1', description: 's', action } as never,
            action as never, (_o, _w, _r, _s, done) => { resolve(done); });
    });
    expect(ok).toBe(true);
    return asked.at(-1)!;
}

/** A data product's extension source read by a caller of `kind` from a definition saved at `savedAt`. */
async function productSource(kind: string, principal: string, savedAt: string): Promise<Asked> {
    const caller = { principal, owner: 'alice', ownerGhii: OWNER, kind, has: () => true };
    await readExtensionSource({
        deps: { storage, config } as never, caller: caller as never,
        spec: { id: 'one', kind: 'extension', ext: 'probe', action: 'read', rows_at: 'rows' } as never,
        productName: 'stock', savedAt,
    });
    return asked.at(-1)!;
}

describe('an unattended run an agent or an ecosystem app started reads as it; one saved before the step keeps the owner\'s reach', () => {
    it('a schedule: the agent\'s new one reads as the agent; one made before the step, and the owner\'s, read as the owner', async () => {
        await stepRan();
        expect((await scheduled({ createdBy: AGENT, createdByAgent: true }, after())).actsFor).toEqual({ kind: 'agent', id: AGENT });
        expect((await scheduled({ createdBy: ECO, createdByAgent: true }, after())).actsFor).toEqual({ kind: 'ecosystem', id: ECO });
        expect((await scheduled({ createdBy: AGENT, createdByAgent: true }, BEFORE)).actsFor).toBeUndefined();
        expect((await scheduled({ createdBy: 'alice' }, after())).actsFor).toBeUndefined();
    });

    it('a schedule made before the step and edited after it reads as the agent: its last save counts (change proof, portion 27)', async () => {
        await stepRan();
        expect((await scheduled({ createdBy: AGENT, createdByAgent: true }, BEFORE, after())).actsFor).toEqual({ kind: 'agent', id: AGENT });
        expect((await scheduled({ createdBy: AGENT, createdByAgent: true }, BEFORE, BEFORE)).actsFor).toBeUndefined();
    });

    it('a workflow: an agent\'s run of a definition saved after the step reads as the agent; one saved before reads as the owner', async () => {
        await stepRan();
        expect((await workflowStep({ kind: 'agent', id: AGENT }, after())).actsFor).toEqual({ kind: 'agent', id: AGENT });
        expect((await workflowStep({ kind: 'agent', id: AGENT }, BEFORE)).actsFor).toBeUndefined();
        expect((await workflowStep({ kind: 'owner', id: OWNER }, after())).actsFor).toBeUndefined();
        expect((await workflowStep(undefined, after())).actsFor).toBeUndefined();
    });

    it('a data product: an agent\'s build of a definition saved after the step reads as the agent; one saved before reads as the owner', async () => {
        await stepRan();
        expect((await productSource('agent', AGENT, after())).actsFor).toEqual({ kind: 'agent', id: AGENT });
        expect((await productSource('agent', AGENT, BEFORE)).actsFor).toBeUndefined();
        expect((await productSource('owner', OWNER, after())).actsFor).toBeUndefined();
    });

    it('a node where the step has not run yet keeps every run at the owner\'s reach', async () => {
        expect((await scheduled({ createdBy: AGENT, createdByAgent: true }, after())).actsFor).toBeUndefined();
        expect((await workflowStep({ kind: 'agent', id: AGENT }, after())).actsFor).toBeUndefined();
        expect((await productSource('agent', AGENT, after())).actsFor).toBeUndefined();
    });

    it('the step runs once: a second boot keeps the first time', async () => {
        await stepRan();
        const first = (await storage.getMemory(`system@${config.nodeId}`, ACTS_FOR_KEEP_STEP_KEY))?.value;
        expect((await keepUnattendedActsForOnce(storage as never, config)).ran).toBe(false);
        expect((await storage.getMemory(`system@${config.nodeId}`, ACTS_FOR_KEEP_STEP_KEY))?.value).toEqual(first);
    });

    it('the reader: no actsFor reads with the owner\'s reach; an agent\'s reads with the scopes it holds now, a gone one with none', async () => {
        const ext = { installedByPrincipal: 'alice', unattendedReadAuthority: undefined };
        expect(await unattendedExtensionReader(storage as never, ext, 'alice', OWNER)).toEqual({ gaii: OWNER, owner: 'alice', roles: ['owner'], scopes: ['*'] });
        const gone = await unattendedExtensionReader(storage as never, ext, 'alice', OWNER, { kind: 'agent', id: AGENT });
        expect(gone).toEqual({ gaii: AGENT, owner: 'alice', roles: ['agent'], scopes: [] });
        // Another owner's agent never narrows this owner's run: it reads as the owner, as before.
        const foreign = await unattendedExtensionReader(storage as never, ext, 'alice', OWNER, { kind: 'agent', id: 'bot#bob@test-node' });
        expect(foreign.gaii).toBe(OWNER);
    });
});
