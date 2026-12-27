/**
 * @file test/unit/decide-runs-rules.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The rules of a decision run (services/decide/runs.ts, run-store.ts), on real SQLite with a
 *   provider that is a function of the test: how large a run may be, whether the agent that started it is
 *   still there and may still ask, who works a run that is resumed twice, whose finished runs the limit of
 *   50 removes, what `fields` narrows, and how long a finished run keeps the content it was given
 *   (security review portion 42).
 * @structure the harness · size (F-99776c9d15) · the starter (F-b9de6a9a78) · two resumes (F-f344fc7611) ·
 *   the limit of 50 (F-c43cd08b6e) · fields (F-791a50cda1) · what is kept (F-5a0049dbd4)
 * @usage cd aimeat && pnpm exec vitest run test/unit/decide-runs-rules.test.ts
 * @version-history
 *   2026-12-24 — A run over stored records asks memory:read of an app, at the start and at a resume.
 *   v1.0.0 — 2026-12-23 — Initial, with the fixes.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../../src/utils/url-validator.js', async (importOriginal) => {
    const { providerNet } = await import('../helpers/ai-unit-node.js');
    return { ...await importOriginal<object>(), safeFetch: (url: string, init?: RequestInit) => providerNet.fetch(url, init) };
});

import { aiUnitNode, gate, jsonAnswer, onNodeKey, providerNet, type AiUnitNode, type SentCall } from '../helpers/ai-unit-node.js';
import {
    startDecideRun, getDecideRun, listDecideRuns, resumeDecideRun, stopDecideRun, runViewerOf, type DecideRun, type StartRunInput,
} from '../../src/services/decide/runs.js';
import { forgetRunsOf, saveRun } from '../../src/services/decide/run-store.js';
import { runDecisionPrune } from '../../src/services/decide/prune-job.js';
import { getDecision, reviewDecision, type DecideCaller } from '../../src/services/decide/service.js';
import { appDataMapKey, DATA_MAP_SPEC } from '../../src/services/data-map-record/data-map-types.js';
import { forgetRemovedAgent } from '../../src/services/agent/internal/forget-agent-grants.js';

let node: AiUnitNode;
let n = 0;
beforeEach(async () => {
    providerNet.reset();
    providerNet.answer = answerOf;
    node = await aiUnitNode({ nodeId: `aimeat-decide-runs-${n++}`, settings: null, config: onNodeKey(50, {
        decideEnabled: true, decideInstanceKey: 'ts-node', decideProviderId: 'typesafe', decideProviderKind: 'hosted',
        decidePricePerMtok: 1, decideConcurrency: 1, decideCacheHours: 0,
    } as never) });
    await node.record('openrouter.settings', { daily_budget_usd: 50 });
});
afterEach(() => node.close());

function answerOf(call: SentCall): Response {
    const answers = Object.fromEntries(Object.keys(call.body.questions as object).map(id => [id, { type: 'noul', noul: 0.9 }]));
    return jsonAnswer({ model: 'jev', answers, usage: { input_tokens: 10, output_tokens: 1 }, request_id: 'r1' });
}
const QUESTIONS = { urgent: { type: 'noul', instructions: 'Is this urgent?' } } as StartRunInput['questions'];
const inPerson = (): DecideCaller => ({ gaii: node.owner, principal: node.owner, isOwner: true });
const SCOPES = ['ai:use', 'memory:read', 'memory:read-as-owner'];
const byAgent = (name = 'scout', scopes = SCOPES): DecideCaller => ({
    gaii: node.owner, principal: `${name}#${node.owner}`, isOwner: false, readsAll: scopes.includes('memory:read-as-owner'), readerAs: { roles: ['agent'], scopes },
});
const agentRecord = (name = 'scout', scopes = SCOPES) => node.storage.createAgent({
    name, owner: 'alice', gaii: `${name}#${node.owner}`, publicKey: `pk-${name}`, trustScore: 50, capabilities: [], morselBalance: 0,
    defaultScopes: scopes, createdAt: new Date().toISOString(), lastSeen: new Date().toISOString(), registeredBy: 'alice',
} as never);
const start = (caller: DecideCaller, input: Partial<StartRunInput>, count?: number) => startDecideRun(node.storage, node.config, caller, {
    questions: QUESTIONS, ...(count ? { items: Array.from({ length: count }, (_, i) => ({ subject: `s${i}`, state: { text: `item ${i}` } })) } : {}), ...input,
});
async function until(done: () => boolean | Promise<boolean>, what: string): Promise<void> {
    for (let i = 0; i < 400; i++) { if (await done()) return; await new Promise(r => setTimeout(r, 10)); }
    throw new Error(`never happened: ${what}`);
}
async function ended(id: string): Promise<DecideRun> {
    let run: DecideRun | null = null;
    await until(async () => { run = await getDecideRun(node.storage, node.owner, id); return !!run && run.state !== 'running'; }, `run ${id} ends`);
    return run as unknown as DecideRun;
}
const refusal = (e: unknown) => e as { code?: string; status?: number; message?: string };
const storedRuns = async () => (await node.storage.listMemory(node.owner, { prefix: 'decide.runs.' })).map(r => r.value as unknown as DecideRun);

/** A finished run as an earlier version of the node stored it. */
async function stored(id: string, over: Partial<DecideRun> = {}, at = new Date().toISOString()): Promise<void> {
    const run = {
        id, state: 'done', rule: null, provider: null, questions: QUESTIONS, items: [{ subject: 'a', state: { text: 'raw words of bob' } }], source: 'items',
        fields: null, gates: null, thresholds: null, names: ['Bob Smith'], results: { a: { decision_id: 'd1', values: { urgent: 0.9 } } },
        counts: { total: 1, done: 1, failed: 0, pending: 0 }, cost_usd: 0, principal: node.owner, app_id: null, created_at: at, updated_at: at, ...over,
    };
    await node.storage.setMemory({
        key: `decide.runs.${id}`, ownerGaii: node.owner, value: run, visibility: 'private', tags: ['decide', 'run'], ttlHours: null, version: 1, createdAt: at, updatedAt: at,
    } as never);
}

describe('how large a run may be', () => {
    it('DENIAL: a run past decide.max_run_kb is refused 413 and leaves no record', async () => {
        (node.config as { decideMaxRunKb?: number }).decideMaxRunKb = 64;
        const out = await start(inPerson(), { items: [{ subject: 'a', state: 'x'.repeat(80 * 1024) }] }).catch(refusal);
        expect(out).toMatchObject({ code: 'RUN_TOO_LARGE', status: 413 });
        expect((out as { message: string }).message).toMatch(/keys or prefix/);
        expect(await storedRuns()).toEqual([]);
        expect(providerNet.sent).toHaveLength(0);
    });

    it('DENIAL: a run that does not fit the memory quota of the account is refused as a memory write is', async () => {
        (node.config as { memoryQuotaMb: number }).memoryQuotaMb = 1;
        (node.config as unknown as { memoryOverageMorselsPerMbMonth: number }).memoryOverageMorselsPerMbMonth = 10;
        await node.record('notes.big', 'y'.repeat(900 * 1024));
        const out = await start(inPerson(), { items: [{ subject: 'a', state: 'x'.repeat(200 * 1024) }] }).catch(refusal);
        expect(out).toMatchObject({ code: 'QUOTA_EXCEEDED', status: 413 });
        expect(await storedRuns()).toEqual([]);
    });

    it('a large run writes its record a bounded number of times', async () => {
        const run = await start(inPerson(), { items: Array.from({ length: 300 }, (_, i) => ({ subject: `s${i}`, state: { text: 'z'.repeat(2000) } })) });
        expect((await ended(run.id)).counts).toMatchObject({ done: 300 });
        // Each write is one version of the record.
        const { version } = (await node.storage.getMemory(node.owner, `decide.runs.${run.id}`))!;
        expect(version).toBeGreaterThan(1);
        expect(version).toBeLessThanOrEqual(24);
    }, 60_000);

    it('KEPT: a run of the size people start today runs, and 0 is no limit', async () => {
        (node.config as { decideMaxRunKb?: number }).decideMaxRunKb = 0;
        const run = await start(inPerson(), { items: [{ subject: 'a', state: 'x'.repeat(60 * 1024) }, { subject: 'b', state: { text: 'short' } }] });
        expect((await ended(run.id)).counts).toMatchObject({ total: 2, done: 2 });
    });
});

describe('the agent that started a run', () => {
    it('DENIAL: removed while the run works, no further item is sent', async () => {
        await agentRecord();
        const g = gate();
        providerNet.answer = async (call) => { await g.wait; return answerOf(call); };
        const run = await start(byAgent(), {}, 4);
        await until(() => providerNet.sent.length === 1, 'the first item is sent');
        await node.storage.deleteAgent(byAgent().principal);
        g.open();
        const out = await ended(run.id);
        expect(providerNet.sent).toHaveLength(1);
        expect(out.state).toBe('stopped');
        expect(out.counts).toMatchObject({ total: 4, done: 1, pending: 3 });
    });

    it('DENIAL: an agent that lost ai:use sends no further item', async () => {
        await agentRecord();
        const g = gate();
        providerNet.answer = async (call) => { await g.wait; return answerOf(call); };
        const run = await start(byAgent(), {}, 3);
        await until(() => providerNet.sent.length === 1, 'the first item is sent');
        await node.storage.updateAgent(byAgent().principal, { defaultScopes: ['memory:read'] } as never);
        g.open();
        await ended(run.id);
        expect(providerNet.sent).toHaveLength(1);
    });

    it('DENIAL: an agent that lost memory:read-as-owner reads no private record after it', async () => {
        await agentRecord();
        for (const k of ['deals.a', 'deals.b']) await node.record(k, { text: k });
        const g = gate();
        providerNet.answer = async (call) => { await g.wait; return answerOf(call); };
        const run = await start(byAgent(), { keys: ['deals.a', 'deals.b'] });
        await until(() => providerNet.sent.length === 1, 'the first item is sent');
        await node.storage.updateAgent(byAgent().principal, { defaultScopes: ['ai:use', 'memory:read'] } as never);
        g.open();
        const out = await ended(run.id);
        expect(providerNet.sent).toHaveLength(1);
        expect(out.results['deals.b'].error?.code).toBe('NOT_FOUND');
    });

    it('DENIAL: a new agent of the same name does not see, resume or stop the runs of the removed one', async () => {
        const mine = { ...byAgent('scout', ['ai:use']) };
        await agentRecord('scout', ['ai:use']);
        await stored('run-1', { state: 'stopped', principal: mine.principal, results: {} }, new Date(Date.now() - 60_000).toISOString());
        await node.storage.deleteAgent(mine.principal);
        expect(await forgetRemovedAgent({ storage: node.storage, config: node.config }, { name: 'scout', gaii: mine.principal })).toEqual([]);
        await agentRecord('scout', ['ai:use']);
        const viewer = runViewerOf(mine);
        expect(await listDecideRuns(node.storage, node.owner, viewer)).toEqual({ runs: [], omitted: 1 });
        expect(await getDecideRun(node.storage, node.owner, 'run-1', viewer)).toBeNull();
        expect(await resumeDecideRun(node.storage, node.config, mine, 'run-1')).toBeNull();
        expect(await stopDecideRun(node.storage, node.owner, 'run-1', viewer)).toBeNull();
        expect(providerNet.sent).toHaveLength(0);
        // The owner still has it, with who asked.
        expect(await getDecideRun(node.storage, node.owner, 'run-1', runViewerOf(inPerson()))).toMatchObject({ principal: mine.principal, state: 'stopped' });
    });

    it('DENIAL: a save of the run at the moment of the removal does not lose the mark', async () => {
        await stored('r1', { principal: `scout#${node.owner}` });
        const run = structuredClone((await storedRuns())[0]!);
        const read = node.storage.getMemory.bind(node.storage);
        let removals = 0;
        // The removal comes after the save has read the record and before it writes.
        vi.spyOn(node.storage, 'getMemory').mockImplementation(async (owner, key) => {
            const rec = await read(owner, key);
            if (key === 'decide.runs.r1' && removals++ === 0) await forgetRunsOf(node.storage, node.owner, `scout#${node.owner}`);
            return rec;
        });
        await saveRun(node.storage, node.owner, run);
        expect(removals).toBeGreaterThan(0);
        expect((await storedRuns())[0]).toMatchObject({ id: 'r1', principal_removed: true });
    });

    it('KEPT: an agent that is there and holds ai:use runs to the end and sees its run', async () => {
        await agentRecord('scout', ['ai:use']);
        const mine = byAgent('scout', ['ai:use']);
        const run = await start(mine, {}, 3);
        expect((await ended(run.id)).counts).toMatchObject({ done: 3 });
        expect((await listDecideRuns(node.storage, node.owner, runViewerOf(mine))).runs.map(r => r.id)).toEqual([run.id]);
    });
});

describe('two resumes at the same moment', () => {
    it('DENIAL: each open item is asked once', async () => {
        await stored('run-1', { state: 'stopped', items: ['a', 'b', 'c'].map(subject => ({ subject, state: { text: subject } })), results: {} });
        const g = gate();
        providerNet.answer = async (call) => { await g.wait; return answerOf(call); };
        const both = await Promise.all([resumeDecideRun(node.storage, node.config, inPerson(), 'run-1'), resumeDecideRun(node.storage, node.config, inPerson(), 'run-1')]);
        expect(both.map(r => r?.id)).toEqual(['run-1', 'run-1']);
        await until(() => providerNet.sent.length > 0, 'the first item is sent');
        g.open();
        await ended('run-1');
        await new Promise(r => setTimeout(r, 50));
        expect(providerNet.sent).toHaveLength(3);
    });

    it('KEPT: a resume that is refused can be tried again', async () => {
        await stored('run-1', { state: 'stopped', results: {} });
        const broken = vi.spyOn(node.storage, 'setMemory').mockRejectedValueOnce(new Error('the disk is full'));
        await expect(resumeDecideRun(node.storage, node.config, inPerson(), 'run-1')).rejects.toThrow('the disk is full');
        broken.mockRestore();
        await resumeDecideRun(node.storage, node.config, inPerson(), 'run-1');
        expect((await ended('run-1')).counts).toMatchObject({ done: 1 });
    });
});

describe('the limit of 50 runs', () => {
    const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000).toISOString();

    it('DENIAL: the starts of one agent remove no run of another caller', async () => {
        await stored('of-alice', { state: 'interrupted', results: {} }, minutesAgo(500));
        for (let i = 0; i < 50; i++) await stored(`scout-${i}`, { principal: byAgent().principal }, minutesAgo(100 - i));
        const run = await start(byAgent(), {}, 1);
        await ended(run.id);
        expect(await getDecideRun(node.storage, node.owner, 'of-alice')).toMatchObject({ id: 'of-alice' });
        // Its own oldest run gives room to the new one.
        expect(await getDecideRun(node.storage, node.owner, 'scout-0')).toBeNull();
        expect(await getDecideRun(node.storage, node.owner, 'scout-1')).toMatchObject({ id: 'scout-1' });
    });

    it('KEPT: one caller keeps its newest 50', async () => {
        for (let i = 0; i < 55; i++) await stored(`r-${i}`, {}, minutesAgo(200 - i));
        await ended((await start(inPerson(), {}, 1)).id);
        expect(await storedRuns()).toHaveLength(50);
    });
});

describe('fields', () => {
    const sentStates = () => providerNet.sent.map(c => c.body.state);

    it('DENIAL: a list is narrowed row by row, and a text or a mixed list is that item\'s error and is not sent', async () => {
        await node.record('mail.rows', [{ title: 'Invoice', body: 'private words' }, { title: 'Lunch', body: 'more private words' }]);
        await node.record('mail.text', 'private words as one text');
        await node.record('mail.mixed', [{ title: 'Invoice' }, 'private words']);
        const run = await ended((await start(inPerson(), { keys: ['mail.rows', 'mail.text', 'mail.mixed'], fields: ['title'] })).id);
        expect(sentStates()).toEqual([[{ title: 'Invoice' }, { title: 'Lunch' }]]);
        expect(run.results['mail.text'].error).toMatchObject({ code: 'FIELDS_NOT_APPLICABLE' });
        expect(run.results['mail.mixed'].error).toMatchObject({ code: 'FIELDS_NOT_APPLICABLE' });
    });

    it('KEPT: one record is narrowed as before, and without fields every value goes whole', async () => {
        await node.record('mail.one', { title: 'Invoice', body: 'words' });
        await node.record('mail.text', 'one text');
        await ended((await start(inPerson(), { keys: ['mail.one'], fields: ['title', 'absent'] })).id);
        await ended((await start(inPerson(), { keys: ['mail.text'] })).id);
        expect(sentStates()).toEqual([{ title: 'Invoice' }, 'one text']);
    });
});

describe('a run an app starts over the stored records (F-a2e515a103)', () => {
    const byApp = (scopes: string[]): DecideCaller => ({
        gaii: node.owner, principal: node.owner, isOwner: false, readsAll: true, appRef: 'alice/tool.html',
        appActor: { principal: node.owner, roles: ['app'], scopes, app: 'alice/tool.html' },
    });
    const DENIED = { code: 'SCOPE_DENIED', status: 403, details: { required_scopes: ['memory:read'] } };

    it('ATTACK: with ai:use alone it names no record, at the start or by resuming a run that reads them', async () => {
        await node.record('mail.one', 'words of alice');
        for (const input of [{ keys: ['mail.one'] }, { prefix: 'mail.' }, { keys: ['mail.none'] }]) {
            expect(await start(byApp(['ai:use']), input).catch(refusal), JSON.stringify(input)).toMatchObject(DENIED);
        }
        await stored('of-keys', { state: 'stopped', source: 'keys', items: [{ subject: 'mail.one' }], results: {} });
        expect(await resumeDecideRun(node.storage, node.config, byApp(['ai:use']), 'of-keys').catch(refusal)).toMatchObject(DENIED);
        expect(providerNet.sent).toHaveLength(0);
    });

    it('KEPT: rows it sends itself, and every record with memory:read', async () => {
        await node.storage.createApp({
            ownerGaii: node.owner, ownerName: 'alice', filename: 'tool.html', versionNumber: 1, manifest: { name: 'Tool', description: 'An app.' } as never,
            access: 'public', mimeType: 'text/html', size: 4, data: Buffer.from('page'), createdAt: new Date().toISOString(),
        });
        await node.record(appDataMapKey('tool'), {
            spec: DATA_MAP_SPEC, what: 'Tool', usedFor: 'Sorting', form: 'one-person', arrangement: '', machinery: [], held: [], elsewhere: [],
            source: 'declared', at: '2026-12-24', leaves: [{ what: 'the scrubbed text', to: 'TypeSafe', recallable: false }],
        });
        // A run goes on only while the app that started it still has the owner's grant.
        await node.storage.createAppGrant({
            grantId: 'g-tool', app: 'alice/tool.html', appName: 'tool', appOrigin: 'https://x.node.test', owner: 'alice', gaii: node.owner,
            scopes: ['ai:use', 'memory:read'], refreshTokenHash: null, createdAt: new Date().toISOString(), lastUsedAt: null, revoked: false,
        } as never);
        await node.record('mail.one', 'words of alice');
        expect((await ended((await start(byApp(['ai:use']), {}, 1)).id)).counts).toMatchObject({ done: 1 });
        expect((await ended((await start(byApp(['ai:use', 'memory:read']), { keys: ['mail.one'] })).id)).counts).toMatchObject({ done: 1 });
        expect(providerNet.sent.map(c => c.body.state)).toEqual([{ text: 'item 0' }, 'words of alice']);
    });
});

describe('what a finished run keeps', () => {
    const daysAgo = (d: number) => new Date(Date.now() - d * 86_400_000).toISOString();

    it('DENIAL: the nightly prune takes the content and the names off a run that ended a day ago', async () => {
        await stored('old', {}, daysAgo(2));
        await runDecisionPrune(node.config, node.storage);
        const run = await getDecideRun(node.storage, node.owner, 'old');
        expect(JSON.stringify(run)).not.toMatch(/raw words of bob|Bob Smith/);
        // What was decided stays.
        expect(run).toMatchObject({ state: 'done', results: { a: { decision_id: 'd1' } }, items: [{ subject: 'a' }] });
    });

    it('KEPT: two days later the run still shows what was decided for each item, and its decision is read and reviewed', async () => {
        const { id } = await start(inPerson(), { names: ['Bob Smith'], gates: 'who answers', items: [{ subject: 'mail-1', state: { text: 'raw words of bob' } }] });
        const fresh = await ended(id);
        const rec = (await node.storage.getMemory(node.owner, `decide.runs.${id}`))!;
        await node.storage.setMemory({ ...rec, value: { ...fresh, updated_at: daysAgo(2) } as never, version: rec.version + 1, updatedAt: daysAgo(2) });
        await runDecisionPrune(node.config, node.storage);
        const later = (await getDecideRun(node.storage, node.owner, id))!;
        // Gone: the raw text of the item and the names that were given. Everything else is as it was.
        expect(later).toEqual({ ...fresh, items: [{ subject: 'mail-1' }], names: [], updated_at: later.updated_at });
        expect(later.results['mail-1']).toMatchObject({ values: { urgent: 0.9 }, decision_id: expect.any(String) });
        const decision = later.results['mail-1'].decision_id!;
        expect((await getDecision(node.storage, node.owner, decision))?.record).toMatchObject({
            subject: 'mail-1', gates: 'who answers', answers: { urgent: { value: 0.9 } }, questions: { urgent: { instructions: 'Is this urgent?' } },
        });
        const reviewed = await reviewDecision(node.storage, node.owner, { principal: node.owner, inPerson: true }, decision, { outcome: 'confirmed' });
        expect(reviewed?.record.review).toMatchObject({ outcome: 'confirmed', by: node.owner });
        // A finished run has nothing left to do: a resume answers it as it is and asks nothing again.
        expect(await resumeDecideRun(node.storage, node.config, inPerson(), id)).toMatchObject({ state: 'done', counts: { done: 1 } });
        expect(providerNet.sent).toHaveLength(1);
    });

    it('DENIAL: a run older than decide.retention_days is deleted, as its decisions are', async () => {
        await stored('ancient', { state: 'interrupted', results: {} }, daysAgo(400));
        await runDecisionPrune(node.config, node.storage);
        expect(await storedRuns()).toEqual([]);
    });

    it('KEPT: a run that ended today, and the open items of a stopped one, keep what a resume needs', async () => {
        await stored('today');
        await stored('stopped', {
            state: 'stopped', items: [{ subject: 'a', state: { text: 'first' } }, { subject: 'b', state: { text: 'second' } }],
        }, daysAgo(3));
        await runDecisionPrune(node.config, node.storage);
        expect(await getDecideRun(node.storage, node.owner, 'today')).toMatchObject({ names: ['Bob Smith'], items: [{ state: { text: 'raw words of bob' } }] });
        expect(await getDecideRun(node.storage, node.owner, 'stopped')).toMatchObject({ names: ['Bob Smith'], items: [{ subject: 'a' }, { subject: 'b', state: { text: 'second' } }] });
        await resumeDecideRun(node.storage, node.config, inPerson(), 'stopped');
        expect((await ended('stopped')).counts).toMatchObject({ done: 2 });
        expect(providerNet.sent.map(c => c.body.state)).toEqual([{ text: 'second' }]);
    });
});
