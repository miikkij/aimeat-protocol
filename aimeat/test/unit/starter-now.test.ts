/**
 * @file test/unit/starter-now.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Whether background work goes on for the agent or the app that started it
 *   (services/workflow-authority/starter-now.ts), driven through its two callers on real SQLite: a refinery batch and
 *   a decision run. The owner removes the agent, takes a permission from it, revokes the app, or connects a
 *   new agent of the same name while the first item is with the decision model; what follows is not sent
 *   (coherence review of portion 42, C3).
 *
 *   WHAT IS A STAND-IN. The mailbox and the row store, as in refinery-batch-page.test.ts, and the decision
 *   model, which answers when the test lets it. The kind is always NONE, so no text model is asked.
 * @structure the harness · a refinery batch · a decision run
 * @usage cd aimeat && pnpm exec vitest run test/unit/starter-now.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial, with the fix.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { WorkspaceRowError } from '../../src/services/place/row-space.js';

type Json = Record<string, unknown>;
const box = vi.hoisted(() => ({ rows: new Map<string, Record<string, unknown>>(), down: new Set<string>() }));

vi.mock('../../src/utils/url-validator.js', async (importOriginal) => {
    const { providerNet } = await import('../helpers/ai-unit-node.js');
    return { ...await importOriginal<object>(), safeFetch: (url: string, init?: RequestInit) => providerNet.fetch(url, init) };
});
vi.mock('../../src/services/connections/read.js', async (original) => ({
    ...(await original<object>()),
    readResource: async (_ctx: unknown, _id: string, resource: string, params: Json) => {
        if (resource === 'messages') return { ok: true, data: { messages: params.page_token ? [] : ['m1', 'm2', 'm3'].map(id => ({ id })), nextPageToken: params.page_token ? '' : 'p2' } };
        const id = String(params.id);
        if (box.down.has(id)) return { ok: false, code: 'UNREACHABLE', message: 'The mailbox could not be reached.' };
        return { ok: true, data: {
            id, internalDate: String(Date.UTC(2026, 11, 20)),
            payload: { mimeType: 'text/plain', headers: [{ name: 'From', value: 'bob <bob@news.example>' }, { name: 'Subject', value: `Letter ${id}` }], body: { data: Buffer.from(`Hello ${id}.`).toString('base64url') } },
        } };
    },
}));
vi.mock('../../src/services/connections/access.js', async (original) => ({ ...(await original<object>()), requireOwnConnection: async () => true }));
vi.mock('../../src/services/workspace-rows/row-service.js', async (original) => ({
    ...(await original<object>()),
    readRow: async (_d: unknown, _c: unknown, _o: string, _w: string, _s: string, rowId: string) => {
        const row = box.rows.get(rowId);
        if (!row) throw new WorkspaceRowError('NOT_FOUND', 404, 'no such row');
        return { row: { body: row } };
    },
    appendRows: async (_d: unknown, _c: unknown, input: { space: string; rows: Array<{ rowId?: string; body: Json }> }) => {
        for (const row of input.rows) if (input.space === 'viesti') box.rows.set(String(row.rowId), row.body);
        return { namespace: 'mail.items' };
    },
}));
vi.mock('../../src/services/content/risk-intake.js', async (original) => ({ ...(await original<object>()), contentRiskAfterWrite: () => {} }));

import { aiUnitNode, gate, jsonAnswer, onNodeKey, providerNet, type AiUnitNode, type SentCall } from '../helpers/ai-unit-node.js';
import { startRun } from '../../src/services/refinery/runs.js';
import type { RefineryCaller } from '../../src/services/refinery/pipeline.js';
import { getDecideRun, listDecideRuns, resumeDecideRun, runViewerOf, startDecideRun, type DecideRun, type StartRunInput } from '../../src/services/decide/runs.js';
import type { DecideCaller } from '../../src/services/decide/service.js';
import { appDataMapKey, DATA_MAP_SPEC } from '../../src/services/data-map-record/data-map-types.js';

const WORDS = ['connections:read-through', 'ai:use', 'organism:rows', 'memory:write'];
const APP = 'alice/mail.html';
let node: AiUnitNode;
let turn = 0;

function answerOf(call: SentCall): Response {
    const answers = Object.fromEntries(Object.entries(call.body.questions as Record<string, { type: string }>).map(([id, q]) => (
        [id, q.type === 'choice' ? { type: 'choice', choice: 'NONE', probabilities: { NONE: 0.9 }, confidence: 0.9 } : { type: 'noul', noul: 0.9 }])));
    return jsonAnswer({ model: 'jev', answers, usage: { input_tokens: 10, output_tokens: 1 }, request_id: 'r1' });
}
beforeEach(async () => {
    box.rows.clear(); box.down.clear();
    providerNet.reset();
    providerNet.answer = answerOf;
    node = await aiUnitNode({ nodeId: `aimeat-starter-now-${turn++}`, settings: null, config: onNodeKey(50, {
        encryptionKey: 'ab'.repeat(32), decideEnabled: true, decideInstanceKey: 'ts-node', decideProviderId: 'typesafe', decideProviderKind: 'hosted',
        decidePricePerMtok: 1, decideConcurrency: 1, decideCacheHours: 0, decideRequestsPerMinute: 1000,
    } as never) });
    await node.record('openrouter.settings', { daily_budget_usd: 50 });
    await node.record('mail.config', { connectionId: 'c1', provider: 'google-mail', since: '2026-12-01', query: '', organismId: 'org-1', workspaceId: 'ws-1', batchSize: 3, classes: ['newsletter'] });
});
afterEach(() => node.close());

const scout = () => `scout#${node.owner}`;
const connect = (scopes = WORDS) => node.storage.createAgent({
    name: 'scout', owner: 'alice', gaii: scout(), publicKey: 'pk-scout', trustScore: 50, capabilities: [], morselBalance: 0,
    defaultScopes: scopes, createdAt: new Date().toISOString(), lastSeen: new Date().toISOString(), registeredBy: 'alice',
} as never);
/** The agent is removed and the owner connects another one of the same name, with the same permissions. */
async function replaceAgent(scopes = WORDS): Promise<void> {
    await node.storage.deleteAgent(scout());
    await new Promise(r => setTimeout(r, 5));
    await connect(scopes);
}
async function until(done: () => boolean, what: string): Promise<void> {
    for (let i = 0; i < 400; i++) { if (done()) return; await new Promise(r => setTimeout(r, 10)); }
    throw new Error(`never happened: ${what}`);
}
/** Start the work, do `meanwhile` while its first item is with the decision model, and let it go on. */
async function during<T>(start: () => T | Promise<T>, meanwhile: () => Promise<unknown>): Promise<T> {
    const g = gate();
    providerNet.answer = async (call) => { await g.wait; return answerOf(call); };
    const started = await start();
    await until(() => providerNet.sent.length === 1, 'the first item is sent');
    await meanwhile();
    g.open();
    return started;
}

describe('a refinery batch', () => {
    const byAgent = (scopes = WORDS): RefineryCaller => ({ ownerGhii: node.owner, owner: 'alice', principal: scout(), roles: ['agent'], scopes, isOwner: false });
    const byApp = (): RefineryCaller => ({ ownerGhii: node.owner, owner: 'alice', principal: node.owner, roles: ['app'], scopes: WORDS, isOwner: false, appRef: APP });
    const inPerson = (): RefineryCaller => ({ ownerGhii: node.owner, owner: 'alice', principal: node.owner, roles: ['owner'], scopes: [], isOwner: true });
    const batch = (caller: RefineryCaller, messageIds?: string[]) => startRun({ storage: node.storage, config: node.config }, caller, 'mail', { messageIds });
    const filed = () => [...box.rows.keys()];
    const cursorPage = async (): Promise<unknown> => ((await node.storage.getMemory(node.owner, 'mail.cursor'))?.value as Json | undefined)?.page;
    const history = async (): Promise<Json[]> => ((await node.storage.getMemory(node.owner, 'mail.runs'))?.value ?? []) as Json[];
    const grantId = 'grant-1';
    /** The app as alice approved it, with the data map an app needs to ask the decision model. */
    const grant = async () => {
        const now = new Date().toISOString();
        await node.storage.createAppGrant({
            grantId, app: APP, appName: 'Mail', appOrigin: 'https://mail.test', owner: 'alice', gaii: node.owner, scopes: WORDS, createdAt: now, revoked: false,
        } as never);
        await node.storage.createApp({
            ownerGaii: node.owner, ownerName: 'alice', filename: 'mail.html', versionNumber: 1, manifest: { name: 'Mail', description: 'An app.' } as never,
            access: 'public', mimeType: 'text/html', size: 4, data: Buffer.from('page'), createdAt: now,
        });
        await node.record(appDataMapKey('mail'), {
            spec: DATA_MAP_SPEC, what: 'Mail', usedFor: 'Sorting mail', form: 'one-person', arrangement: 'In the account.', machinery: [], held: [],
            elsewhere: [], source: 'declared', at: '2026-12-23', leaves: [{ what: 'the scrubbed text', to: 'TypeSafe (decision model)', recallable: false }],
        });
    };

    /** What every stop leaves: the first message filed, the rest unread, the reason in the run and in the history. */
    async function stoppedAfterFirst(run: Awaited<ReturnType<typeof startRun>['done']>, reason: RegExp): Promise<void> {
        expect(providerNet.sent).toHaveLength(1);
        expect(filed()).toEqual(['google-mail:m1']);
        expect(run).toMatchObject({ status: 'failed', counts: { seen: 1 } });
        expect(run.error).toMatch(reason);
        const [entry] = await history();
        expect(entry).toMatchObject({ id: run.id, count: 1, by: run.by });
        expect(String(entry.error)).toMatch(reason);
        // The page is read again: the owner's next batch files the rest, and the first message once.
        expect(await cursorPage()).toBe('');
        const next = await batch(inPerson()).done;
        expect(next).toMatchObject({ status: 'done', counts: { seen: 2, skipped_seen: 1 } });
        expect(filed()).toEqual(['google-mail:m1', 'google-mail:m2', 'google-mail:m3']);
        expect(await cursorPage()).toBe('p2');
    }

    it('DENIAL: stops when the owner removes the agent that started it', async () => {
        await connect();
        const { done } = await during(() => batch(byAgent()), () => node.storage.deleteAgent(scout()));
        await stoppedAfterFirst(await done, /This run was started by scout, which is no longer connected to this account, so nothing more was sent\./);
    });

    it.each([['ai:use', 'to use AI ("ai:use")'], ['connections:read-through', '"connections:read-through"'], ['organism:rows', '"organism:rows"'], ['memory:write', '"memory:write"']])(
        'DENIAL: stops when the owner takes %s from the agent', async (word, said) => {
            await connect();
            const { done } = await during(() => batch(byAgent()), () => node.storage.updateAgent(scout(), { defaultScopes: WORDS.filter(w => w !== word) } as never));
            const run = await done;
            expect(run.error).toContain(said);
            await stoppedAfterFirst(run, /This run was started by scout, which no longer has your permission .*so nothing more was sent\./);
        });

    it('DENIAL: does not go on for a new agent that got the name of the removed one', async () => {
        await connect();
        const { done } = await during(() => batch(byAgent()), () => replaceAgent());
        await stoppedAfterFirst(await done, /This run was started by scout, which was removed\. .*so nothing more was sent\./);
    });

    it('DENIAL: stops when the owner revokes the app that started it', async () => {
        await grant();
        const { done } = await during(() => batch(byApp()), () => node.storage.updateAppGrant(grantId, { revoked: true }));
        await stoppedAfterFirst(await done, /This run was started by .*, which is no longer connected to this account/);
    });

    it('DENIAL: stops when the account is deactivated', async () => {
        const { done } = await during(() => batch(inPerson()), () => node.storage.updateOwner('alice', { disabledAt: new Date().toISOString() } as never));
        const run = await done;
        expect(run.error).toContain('The account was deactivated, so nothing more was sent.');
        expect(filed()).toEqual(['google-mail:m1']);
        expect(await cursorPage()).toBe('');
    });

    it('DENIAL: a message that failed before the stop is not filed as failed, and is read again', async () => {
        await connect();
        box.down.add('m1');
        const { done } = await during(() => batch(byAgent()), () => node.storage.deleteAgent(scout()));
        expect((await done).status).toBe('failed');
        expect(filed()).toEqual(['google-mail:m2']);
        box.down.clear();
        expect((await batch(inPerson()).done).counts).toMatchObject({ seen: 2, skipped_seen: 1 });
    });

    it('DENIAL: messages an agent named are left when it is removed', async () => {
        await connect();
        const { done } = await during(() => batch(byAgent(), ['m2', 'm3']), () => node.storage.deleteAgent(scout()));
        expect((await done).error).toMatch(/no longer connected/);
        expect(filed()).toEqual(['google-mail:m2']);
        expect(await cursorPage()).toBeUndefined();
    });

    it('KEPT: a batch the owner started goes on when an agent is removed', async () => {
        await connect();
        const { done } = await during(() => batch(inPerson()), () => node.storage.deleteAgent(scout()));
        expect(await done).toMatchObject({ status: 'done', counts: { seen: 3 } });
    });

    it('KEPT: an agent and an app that stand run to the end, also when a permission the batch does not use is taken', async () => {
        await connect([...WORDS, 'board:post']);
        const first = await during(() => batch(byAgent([...WORDS, 'board:post'])), () => node.storage.updateAgent(scout(), { defaultScopes: WORDS } as never));
        expect(await first.done).toMatchObject({ status: 'done', counts: { seen: 3 } });
        expect((await history())[0]).not.toHaveProperty('error');
        await grant();
        expect(await batch(byApp(), ['m1', 'm2']).done).toMatchObject({ status: 'done', counts: { seen: 2 } });
    });

    it('KEPT: a read of the agent that fails does not stop the batch', async () => {
        await connect();
        vi.spyOn(node.storage, 'getAgent').mockRejectedValue(new Error('the disk is slow'));
        const run = await batch(byAgent()).done;
        vi.restoreAllMocks();
        expect(run).toMatchObject({ status: 'done', counts: { seen: 3 } });
    });
});

describe('a decision run', () => {
    const SCOPES = ['ai:use'];
    const byAgent = (): DecideCaller => ({ gaii: node.owner, principal: scout(), isOwner: false, readsAll: false, readerAs: { roles: ['agent'], scopes: SCOPES } });
    const start = () => startDecideRun(node.storage, node.config, byAgent(), {
        questions: { urgent: { type: 'noul', instructions: 'Is this urgent?' } } as StartRunInput['questions'], items: ['a', 'b', 'c'].map(subject => ({ subject, state: { text: subject } })),
    });
    async function ended(id: string): Promise<DecideRun> {
        for (let i = 0; i < 400; i++) {
            const run = await getDecideRun(node.storage, node.owner, id);
            if (run && run.state !== 'running') return run;
            await new Promise(r => setTimeout(r, 10));
        }
        throw new Error('the run did not end');
    }

    it('DENIAL: does not go on for a new agent that got the name of the removed one, which does not see it', async () => {
        await connect(SCOPES);
        const { id } = await during(start, () => replaceAgent(SCOPES));
        const run = await ended(id);
        expect(providerNet.sent).toHaveLength(1);
        expect(run).toMatchObject({ state: 'stopped', counts: { done: 1, pending: 2 }, principal_removed: true });
        expect(run.stop_reason).toMatch(/This run was started by scout, which was removed\./);
        expect(await listDecideRuns(node.storage, node.owner, runViewerOf(byAgent()))).toEqual({ runs: [], omitted: 1 });
    });

    it('KEPT: the owner resumes it, and it goes on to the end', async () => {
        await connect(SCOPES);
        const { id } = await during(start, () => replaceAgent(SCOPES));
        await ended(id);
        await resumeDecideRun(node.storage, node.config, { gaii: node.owner, principal: node.owner, isOwner: true }, id);
        expect(await ended(id)).toMatchObject({ state: 'done', counts: { done: 3 } });
    });

    it('KEPT: an agent resumes its own older run, made before the agent was connected again', async () => {
        await connect(SCOPES);
        const { id } = await during(start, () => node.storage.updateAgent(scout(), { defaultScopes: ['memory:read'] } as never));
        expect((await ended(id)).stop_reason).toBe('This run was started by scout, which no longer has your permission to use AI ("ai:use"), so nothing more was sent. Give the permission again and resume the run, or resume it yourself.');
        await node.storage.updateAgent(scout(), { defaultScopes: SCOPES } as never);
        await resumeDecideRun(node.storage, node.config, byAgent(), id);
        expect(await ended(id)).toMatchObject({ state: 'done', counts: { done: 3 } });
    });
});
