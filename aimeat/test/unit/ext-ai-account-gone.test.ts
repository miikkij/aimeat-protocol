/**
 * @file test/unit/ext-ai-account-gone.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An extension action that is running when its installer's account is erased. Its script
 *   can go on and ask for the next AI job (ctx.ai.start) or the next AI function (ctx.ai.fn), on the
 *   key and in the namespace of a name that has no account any more. The real invoke sequence, the
 *   real AI job service and the real function builder; the sandbox is replaced by a function that is
 *   handed the ctx the script would get (security review portion 31, src/services/ai/account-watch.ts).
 * @usage cd aimeat && pnpm exec vitest run test/unit/ext-ai-account-gone.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial, with the fix.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { ExtensionCtx } from '../../src/services/extension-record/ctx-contract.js';

let script: (ctx: ExtensionCtx) => Promise<unknown>;
const services = vi.hoisted(() => ({ aiJobs: null as unknown }));
vi.mock('../../src/utils/url-validator.js', async (importOriginal) => {
    const { providerNet } = await import('../helpers/ai-unit-node.js');
    return { ...await importOriginal<object>(), safeFetch: (url: string, init?: RequestInit) => providerNet.fetch(url, init) };
});
vi.mock('../../src/services/extension/runtime.js', async (importOriginal) => ({
    ...await importOriginal<object>(), executeExtensionAction: async (_code: string, ctx: ExtensionCtx) => script(ctx),
}));
vi.mock('../../src/services/node/context.js', async (importOriginal) => ({
    ...await importOriginal<object>(), nodeContext: () => ({ scheduler: null, email: null, aiJobs: services.aiJobs, workflow: null, tunnel: null, extensionRun: runExtensionActionAsSystem }),
}));
import { providerNet, type AiUnitNode } from '../helpers/ai-unit-node.js';
import { goneNode, leftOf, says, settled } from '../helpers/account-gone.js';
import { ACCOUNT_GONE } from '../../src/services/ai/account-watch.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { invokeExtensionAction } from '../../src/services/extension/invoke.js';
import { runExtensionActionAsSystem } from '../../src/services/extension/system-run.js';
import { registerExtensionFnBuilder } from '../../src/services/extension/ai-fn-hook.js';
import { AiJobService } from '../../src/services/ai-jobs/service.js';
import { fireOnDone } from '../../src/services/ai-jobs/internal/on-done.js';
import { buildExtensionFnCall } from '../../src/services/ai-functions/ext-fn.js';
import { checkDefinition } from '../../src/services/ai-functions-record/definition.js';
import { functionRecords, rowFor, upsertRow } from '../../src/services/ai-functions-record/store.js';

let node: AiUnitNode;
let n = 0;
const now = () => new Date().toISOString();

beforeEach(async () => {
    node = await goneNode(`aimeat-ext-gone-${n++}`);
    providerNet.answer = () => says('{"upper":"HEI"}');
    await node.storage.createOwner({ name: 'bob', displayName: 'bob', publicKey: 'pk', roles: ['owner'], createdAt: now() } as never);
    await node.storage.createExtension({
        name: 'summer', version: '1.0.0', description: 'd', author: 'alice', status: 'active', requiredApis: [],
        actions: [{ id: 'go', method: 'POST', path: '/go', inputSchema: {}, outputSchema: {}, scriptContent: 'export default async (ctx) => { await ctx.ai.start({}); };' }],
        config: {}, limits: { memoryMb: 16, timeoutMs: 5000, maxApiCalls: 100 }, federation: { advertise: false, capabilities: [] },
        installedBy: 'alice', installedAt: now(),
    } as never);
    // A function of bob that anybody may run: it stays when alice is erased.
    const def = checkDefinition({
        title: 'T', summary: 'S', name: 'shout', version: '1.0.0', prompt: 'Say it louder.',
        input: { type: 'object', properties: { text: { type: 'string' } } }, output: { type: 'object', properties: { upper: { type: 'string' } } },
    });
    if (!def.ok) throw new Error(def.message);
    const bob = `bob@${node.config.nodeId}`;
    await functionRecords(node.storage).put(bob, 'shout', { spec: 'aimeat.ai-function/v1', name: 'shout', ownerGhii: bob, current: '1.0.0', versions: [{ version: '1.0.0', def: def.value, publishedAt: now(), publishedBy: bob }], createdAt: now(), updatedAt: now() });
    await upsertRow(node.storage, rowFor('bob', bob, def.value, { visibility: 'public', status: 'active', now: now() }));
    // The job service of the node, not started: a job it takes stays queued and is counted here.
    services.aiJobs = new AiJobService({ ...node.config, aiJobSlots: 0, aiJobMaxChain: 3, aiJobMaxQueued: 100, aiJobMaxQueuedPerOwner: 100, aiJobMaxPromptBytes: 100_000 } as never, node.storage);
    registerExtensionFnBuilder(buildExtensionFnCall(node));
});
afterEach(() => node.close());

const erase = async () => { await eraseOwner(node.storage, node.config.nodeId, 'alice', node.config); node.ledger.length = 0; };
const invoke = async () => {
    const out = await invokeExtensionAction({
        config: node.config, storage: node.storage, enforcePaywall: (async () => ({ ok: true })) as never, extRef: 'summer', actionId: 'go', input: {},
        caller: { gaii: node.owner, metered: node.owner, owner: 'alice', kind: 'owner', roles: ['owner'], scopes: [], appGrantId: null }, paywall: { res: {} as never },
    });
    await settled();
    return (out as { result?: unknown }).result;
};
const callback = async () => {
    const out = await fireOnDone({ storage: node.storage, config: node.config, service: services.aiJobs as never },
        { id: 'job-1', owner: node.owner, state: 'done', result_key: 'k', chain_depth: 0, on_done: { extension: 'summer', action: 'go' } } as never, null);
    await settled();
    return out;
};
const job = (key: string) => ({ prompt: 'Hei', result_key: key });
const fn = (ctx: ExtensionCtx) => ctx.ai!.fn!('aifn:bob/shout', { text: 'hei' });

describe('an extension action still running when its installer is erased', () => {
    it('DENIAL: ctx.ai.start queues no further job', async () => {
        let answer: unknown;
        script = async (ctx) => { await erase(); answer = await ctx.ai!.start(job('notes.b')); return {}; };
        await invoke();
        expect(answer).toMatchObject({ ok: false, code: ACCOUNT_GONE });
        expect(await leftOf(node)).toEqual([]);
    });

    it('DENIAL: ctx.ai.fn asks no model', async () => {
        let answer: unknown;
        script = async (ctx) => { await erase(); answer = await fn(ctx); return {}; };
        await invoke();
        expect(answer).toMatchObject({ ok: false, code: ACCOUNT_GONE });
        expect(providerNet.sent).toHaveLength(0);
        expect(await leftOf(node)).toEqual([]);
    });

    it('DENIAL: the callback of a finished job queues no next job', async () => {
        let answer: unknown;
        script = async (ctx) => { await erase(); answer = await ctx.ai!.start(job('notes.c')); return {}; };
        await callback();
        expect(answer).toMatchObject({ ok: false, code: ACCOUNT_GONE });
        expect(await leftOf(node)).toEqual([]);
    });
});

describe('KEPT: the installer is there', () => {
    it('one run starts two jobs and runs a function', async () => {
        const answers: unknown[] = [];
        script = async (ctx) => { answers.push(await ctx.ai!.start(job('notes.a')), await ctx.ai!.start(job('notes.b')), await fn(ctx)); return {}; };
        await invoke();
        expect(answers).toMatchObject([{ ok: true }, { ok: true }, { ok: true, output: { upper: 'HEI' } }]);
    });

    it('a callback starts the next job of the chain', async () => {
        let answer: unknown;
        script = async (ctx) => { answer = await ctx.ai!.start(job('notes.c')); return {}; };
        expect(await callback()).toMatchObject({ ok: true });
        expect(answer).toMatchObject({ ok: true });
    });
});
