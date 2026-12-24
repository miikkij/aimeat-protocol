/**
 * @file test/unit/decide-app-name.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Under which app name a decision is allowed, capped, counted and listed, on real SQLite: the
 *   app the grant names, as a completion has it, and the name a caller states only when no grant names one.
 *   Each setting is asked of both services with the same app, over the real decide routes and the
 *   completion path, and the answers must be the same (coherence review of portion 42, C1).
 * @structure the harness · one answer from both services · the register · a decision run · a refinery batch ·
 *   KEPT: the owner's own app and a stated name
 * @usage cd aimeat && pnpm exec vitest run test/unit/decide-app-name.test.ts
 * @version-history
 *   2026-12-24 — The outside app of the suite has a data map, which it now needs; what an outside app without
 *     one gets, and who may state it (services/data-map/outside-app-map.ts).
 *   v1.0.0 — 2026-12-23 — Initial, with the fix.
 */
import { Router } from 'express';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../../src/utils/url-validator.js', async (importOriginal) => {
    const { providerNet } = await import('../helpers/ai-unit-node.js');
    return { ...await importOriginal<object>(), safeFetch: (url: string, init?: RequestInit) => providerNet.fetch(url, init) };
});
/** The mailbox of the refinery batch: one message. */
vi.mock('../../src/services/connections/read.js', async (original) => ({
    ...(await original<object>()),
    readResource: async (_ctx: unknown, _id: string, resource: string) => (resource === 'messages'
        ? { ok: true, data: { messages: [{ id: 'm1' }], nextPageToken: 'p2' } }
        : { ok: true, data: {
            id: 'm1', internalDate: String(Date.UTC(2026, 11, 20)),
            payload: { mimeType: 'text/plain', headers: [{ name: 'From', value: 'carol <carol@news.example>' }, { name: 'Subject', value: 'Letter' }], body: { data: Buffer.from('Hello.').toString('base64url') } },
        } }),
}));
vi.mock('../../src/services/connections/access.js', async (original) => ({ ...(await original<object>()), requireOwnConnection: async () => true }));
/** The batch's workspace: no row there yet, and each one is taken. */
vi.mock('../../src/services/workspace-rows/row-service.js', async (original) => {
    const { WorkspaceRowError } = await import('../../src/services/workspace-rows/row-space.js');
    return { ...(await original<object>()), readRow: async () => { throw new WorkspaceRowError('NOT_FOUND', 404, 'no such row'); }, appendRows: async () => ({ namespace: 'mail.items' }) };
});
vi.mock('../../src/services/content/risk-intake.js', async (original) => ({ ...(await original<object>()), contentRiskAfterWrite: () => {} }));

import { aiUnitNode, chatAnswer, jsonAnswer, onNodeKey, providerNet, type AiUnitNode, type SentCall } from '../helpers/ai-unit-node.js';
import { decideRouter } from '../../src/routes/ai-decide.js';
import { completeForOwner } from '../../src/services/ai/completion.js';
import { aiCallerFromCredential } from '../../src/services/ai/caller-context.js';
import { startRun } from '../../src/services/refinery/runs.js';
import { appDataMapKey, DATA_MAP_SPEC } from '../../src/services/data-map/data-map-types.js';
import { OUTSIDE_APP_MAP_KEY } from '../../src/services/data-map/outside-app-map.js';
import { readProgramMap, stateProgramMap, type DataMapCaller } from '../../src/services/data-map/data-map-access.js';
import { listOwnerEcosystemApps, revokeOwnerEcosystemApp } from '../../src/services/ecosystem/owner-apps.js';

type Auth = Record<string, unknown>;
type Reply = { status: number; data: Record<string, unknown>; error?: { code: string; message: string } };

const NODE = 'aimeat-decide-app-name';
const ALICE = `alice@${NODE}`;
const BOB = `bob@${NODE}`;
const IN_PERSON: Auth = { sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [] };
/** A hosted app under alice's grant. `ref` is what the grant names. */
const app = (ref: string): Auth => ({ sub: ALICE, owner: 'alice', roles: ['app'], scopes: ['ai:use'], app: ref, app_grant: `grant-${ref}` });
/** An app outside the node that alice connected. */
const eco = (name: string): Auth => ({ sub: `eco:${name}#${ALICE}`, owner: 'alice', roles: ['ecosystem'], scopes: ['ai:use'] });
const BOBS = 'bob/notes.html';

let node: AiUnitNode;
let auth: Auth;
beforeEach(async () => {
    providerNet.reset();
    providerNet.answer = answerOf;
    node = await aiUnitNode({
        nodeId: NODE, settings: null,
        config: onNodeKey(50, {
            encryptionKey: 'ab'.repeat(32), decideEnabled: true, decideInstanceKey: 'ts-node', decideProviderId: 'typesafe', decideProviderKind: 'hosted',
            decidePricePerMtok: 1, decideCacheHours: 0, decideRequestsPerMinute: 1000,
        } as never),
        routers: (config, storage) => {
            const signIn = Router();
            signIn.use((req, _res, next) => { req.auth = auth as never; next(); });
            return [signIn, decideRouter(config, storage)];
        },
    });
    await published(BOB, 'notes.html');
    await published(`carol@${NODE}`, 'notes.html');
    await node.storage.createAppGrant({
        grantId: `grant-${BOBS}`, app: BOBS, appName: 'Notes', appOrigin: 'https://notes.test', owner: 'alice', gaii: ALICE,
        scopes: ['connections:read-through', 'ai:use', 'organism:rows', 'memory:write'], createdAt: new Date().toISOString(), revoked: false,
    } as never);
    await connected('drum-news');
    await node.record(OUTSIDE_APP_MAP_KEY, { ...MAP, source: 'declared', at: '2026-12-24' }, geaiOf('drum-news'));
    await settings({});
});
afterEach(() => node.close());

const isDecision = (call: SentCall): boolean => !!call.body.questions;
/** The decision model's answer, or a chat model's. */
function answerOf(call: SentCall): Response {
    if (!isDecision(call)) return chatAnswer('Hello.', { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 }, 'openai/gpt-4o');
    const answers = Object.fromEntries(Object.entries(call.body.questions as Record<string, { type: string; criteria?: object }>).map(([id, q]) => (
        [id, q.type === 'choice' ? { type: 'choice', choice: 'NONE', probabilities: { NONE: 0.9 }, confidence: 0.9 } : { type: 'noul', noul: 0.9 }])));
    return jsonAnswer({ model: 'jev', answers, usage: { input_tokens: 10, output_tokens: 1 }, request_id: 'r1' });
}
const geaiOf = (name: string): string => `eco:${name}#${ALICE}`;
const MAP = {
    spec: DATA_MAP_SPEC, what: 'News', usedFor: 'A digest', form: 'private' as const, arrangement: 'Outside.', machinery: [], held: [], elsewhere: [],
    leaves: [{ what: 'the scrubbed text', to: 'TypeSafe (decision model)', recallable: false }],
};
/** alice approved this outside app. */
async function connected(name: string): Promise<void> {
    const at = new Date().toISOString();
    await node.storage.createEcosystemApp({
        app: name, owner: 'alice', geai: geaiOf(name), displayName: name, publicKey: `pk-${name}`, scopes: ['ai:use'], status: 'active', morselBalance: 0,
        createdAt: at, lastSeen: at,
    } as never);
}
const settings = (over: Record<string, unknown>) => node.record('openrouter.settings', { daily_budget_usd: 50, ...over });

/** The app with a data map that names the provider, as an app that asks the decision model must have. */
async function published(ownerGhii: string, file: string): Promise<void> {
    const now = new Date().toISOString();
    await node.storage.createApp({
        ownerGaii: ownerGhii, ownerName: ownerGhii.split('@')[0]!, filename: file, versionNumber: 1, manifest: { name: file, description: 'An app.' } as never,
        access: 'public', mimeType: 'text/html', size: 4, data: Buffer.from('page'), createdAt: now,
    });
    await node.record(appDataMapKey(file.replace(/\.html$/, '')), {
        spec: DATA_MAP_SPEC, what: 'Notes', usedFor: 'Sorting notes', form: 'one-person', arrangement: 'In the account.', machinery: [], held: [],
        elsewhere: [], source: 'declared', at: '2026-12-23',
        leaves: [{ what: 'the scrubbed text', to: 'TypeSafe (decision model)', recallable: false }],
    }, ownerGhii);
}

async function call(as: Auth, method: string, path: string, body?: unknown): Promise<Reply> {
    auth = as;
    const res = await fetch(`${node.base}/v1/ai${path}`, {
        method, headers: { 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const json = await res.json() as { data?: Record<string, unknown>; error?: { code: string; message: string } };
    return { status: res.status, data: json.data ?? {}, ...(json.error ? { error: json.error } : {}) };
}
const QUESTIONS = { sky: { type: 'noul', instructions: 'The sky was clear.' } };
/** What the decision service answers this caller, who states `appId`. */
async function decided(as: Auth, appId?: string): Promise<string> {
    const r = await call(as, 'POST', '/decide', { state: 'The sky.', questions: QUESTIONS, ...(appId ? { app_id: appId } : {}) });
    return r.status === 200 ? 'ran' : `${r.status} ${r.error?.code}`;
}
/** What the completion service answers the same caller. */
async function completed(as: Auth, appId?: string): Promise<string> {
    const who = aiCallerFromCredential({ roles: as.roles as string[], app: as.app as string | undefined }, as.sub as string);
    return completeForOwner(node.storage, node.config, ALICE, { prompt: 'Hello', ...(appId ? { appId } : {}), ...who })
        .then(() => 'ran', (e: { status?: number; code?: string }) => `${e.status} ${e.code}`);
}
const both = async (as: Auth, appId?: string) => ({ completion: await completed(as, appId), decision: await decided(as, appId) });
const same = (answer: string) => ({ completion: answer, decision: answer });
const perApp = async (): Promise<Record<string, { calls: number }>> => ((await node.usage())?.per_app ?? {}) as Record<string, { calls: number }>;

describe('an outside app names the decision service in its data map', () => {
    const REF = 'alice/eco:shop-desk';
    const as = (principal: string, roles: string[], scopes: string[], ownerName = 'alice'): DataMapCaller => ({ principal, ownerName, roles, scopes, member: true });
    const itself = as(`eco:shop-desk#${ALICE}`, ['ecosystem'], ['ai:use']);
    const owner = as(ALICE, ['owner'], []);
    const state = (caller: DataMapCaller, body: object = MAP) => stateProgramMap(node.storage, node.config, caller, REF, body, '2026-12-24T10:00:00.000Z');
    const read = (caller: DataMapCaller | null) => readProgramMap(node.storage, node.config, caller, REF, '2026-12-24T10:00:00.000Z');
    const code = (r: object) => (r as { refusal?: { status: number } }).refusal?.status ?? 'ok';
    beforeEach(() => connected('shop-desk'));

    it('DENIAL: without the row nothing is sent, and the refusal names the address to write', async () => {
        const r = await call(eco('shop-desk'), 'POST', '/decide', { state: 'The sky.', questions: QUESTIONS });
        expect([r.status, r.error?.code]).toEqual([403, 'DATAMAP_REQUIRED']);
        expect(r.error?.message).toContain('PUT /v1/datamap/apps/alice/eco:shop-desk');
        expect(await state(itself, { ...MAP, leaves: [{ what: 'mail', to: 'a mail service', recallable: false }] }).then(code)).toBe('ok');
        expect(await decided(eco('shop-desk'))).toBe('403 DATAMAP_REQUIRED');
    });

    it('USE: the app states its map with its own ai:use, no person acts, and it is served; a chat answer needs no map', async () => {
        expect(await completed(eco('shop-desk'))).toBe('ran');
        expect(await state(itself).then(code)).toBe('ok');
        expect(await decided(eco('shop-desk'))).toBe('ran');
    });

    it('USE: the owner and the owner\'s agent with memory:write state it, and the owner reads it with the app', async () => {
        expect(await state(owner).then(code)).toBe('ok');
        expect(await state(as(`scout#${ALICE}`, ['agent'], ['memory:write']), { ...MAP, what: 'By scout' }).then(code)).toBe('ok');
        const listed = (await listOwnerEcosystemApps(node.storage, 'alice')).find(a => a.app === 'shop-desk') as { data_map: { what: string; leaves: { to: string }[] } };
        expect([listed.data_map.what, listed.data_map.leaves[0]!.to]).toEqual(['By scout', 'TypeSafe (decision model)']);
        expect((await read(owner) as { dataMap: { what: string } }).dataMap.what).toBe('By scout');
        expect(await decided(eco('shop-desk'))).toBe('ran');
    });

    it('DENIAL: another account, another outside app and a hosted app neither state nor read it', async () => {
        await state(itself);
        const bob = as(BOB, ['owner'], [], 'bob');
        const other = as(`eco:drum-news#${ALICE}`, ['ecosystem'], ['ai:use', 'memory:write']);
        expect([await state(bob).then(code), await state(other).then(code), await state(as(ALICE, ['app'], ['memory:write'])).then(code)]).toEqual([403, 403, 403]);
        expect([await read(bob).then(code), await read(other).then(code), await read(null).then(code)]).toEqual([404, 404, 404]);
        expect(await state(as(`scout#${ALICE}`, ['agent'], ['memory:read'])).then(code)).toBe(403);
    });

    it('removing the app removes what it said, so an app of the same name states its own', async () => {
        await state(itself);
        await revokeOwnerEcosystemApp({ storage: node.storage, config: node.config }, 'alice', 'shop-desk');
        await connected('shop-desk');
        expect(await decided(eco('shop-desk'))).toBe('403 DATAMAP_REQUIRED');
    });
});

describe('one app, one answer from the completion and the decision model', () => {
    it.each(['bob/notes', 'bob/notes.html'])('DENIAL: the allowlist entry %s lets the app in on both', async (entry) => {
        await settings({ app_allowlist: [entry] });
        expect(await both(app(BOBS), 'notes')).toEqual(same('ran'));
        // The app of the same file name that is not in the list, and the stated name is no way round it.
        expect(await both(app('carol/notes.html'), 'bob/notes')).toEqual(same('403 APP_NOT_ALLOWED'));
    });

    it.each(['bob/notes', 'bob/notes.html'])('DENIAL: a cap saved under %s stops the app on both', async (entry) => {
        await settings({ app_quotas: { [entry]: { daily_usd: 0 } } });
        expect(await both(app(BOBS), 'other')).toEqual(same('402 APP_QUOTA_EXHAUSTED'));
        expect(providerNet.sent).toHaveLength(0);
    });

    it('DENIAL: both count under the app the grant names, and the owner\'s own app of that file name stays apart', async () => {
        await settings({ app_quotas: { 'bob/notes': { daily_usd: 5 }, notes: { daily_usd: 5 } } });
        expect(await both(app(BOBS), 'notes')).toEqual(same('ran'));
        const day = await perApp();
        expect(day['bob/notes']?.calls).toBe(2);
        expect(day.notes).toBeUndefined();
    });

    it('DENIAL: an app outside the node is the app that alice connected, whatever name it states', async () => {
        await settings({ app_allowlist: ['eco:drum-news'] });
        expect(await both(eco('drum-news'), 'notes')).toEqual(same('ran'));
        await settings({ app_quotas: { 'eco:drum-news': { daily_usd: 0 } } });
        expect(await both(eco('drum-news'), 'notes')).toEqual(same('402 APP_QUOTA_EXHAUSTED'));
    });
});

describe('the register and the runs', () => {
    const listed = async (as: Auth, appId: string): Promise<string[]> =>
        ((await call(as, 'GET', `/decisions?app_id=${encodeURIComponent(appId)}`)).data.decisions as Array<{ appId: string }>).map(d => d.appId);

    it('DENIAL: a decision and a run carry the name the grant gives, and both written forms find it', async () => {
        expect(await decided(app(BOBS), 'notes')).toBe('ran');
        for (const name of ['bob/notes', 'bob/notes.html']) expect(await listed(IN_PERSON, name)).toEqual(['bob/notes']);
        const run = await call(app(BOBS), 'POST', '/decide/runs', { questions: QUESTIONS, items: [{ subject: 'a', state: 'One.' }], app_id: 'other' });
        expect(run.status).toBe(202);
        expect(run.data.app_id).toBe('bob/notes');
        for (let i = 0; i < 400; i++) {
            if ((await call(IN_PERSON, 'GET', `/decide/runs/${String(run.data.id)}`)).data.state !== 'running') break;
            await new Promise(r => setTimeout(r, 10));
        }
        expect(await listed(IN_PERSON, 'bob/notes')).toEqual(['bob/notes', 'bob/notes']);
    });

    it('KEPT: the app finds its decisions under the name it calls itself, the ones made before this change too', async () => {
        // Before 2026-12-23 a decision of another author's app was kept under its bare file name.
        expect(await decided(IN_PERSON, 'notes')).toBe('ran');
        await new Promise(r => setTimeout(r, 5)); // the list is ordered by the millisecond
        expect(await decided(app(BOBS))).toBe('ran');
        for (const name of ['notes', 'notes.html', 'bob/notes.html']) {
            const r = await call(app(BOBS), 'GET', `/decisions?app_id=${encodeURIComponent(name)}`);
            expect((r.data.decisions as Array<{ appId: string }>).map(d => d.appId), name).toEqual(['bob/notes', 'notes']);
            expect(r.data.total).toBe(2);
        }
        expect((await call(app(BOBS), 'GET', '/decisions?app_id=notes&limit=1')).data.decisions).toHaveLength(1);
        // Alice reads each app by its own name.
        expect(await listed(IN_PERSON, 'notes')).toEqual(['notes']);
        // Another app that asks for the name is not bob's.
        expect(await listed(app('alice/other.html'), 'notes')).toEqual(['notes']);
    });
});

describe('a refinery batch an app starts', () => {
    const batch = async (as: string | undefined) => startRun({ storage: node.storage, config: node.config }, {
        ownerGhii: ALICE, owner: 'alice', principal: ALICE, roles: [as ? 'app' : 'owner'], scopes: ['*'], isOwner: !as, ...(as ? { appRef: as } : {}),
    }, 'mail', {}).done;
    beforeEach(async () => {
        await node.record('mail.config', { connectionId: 'c1', provider: 'google-mail', since: '2026-12-01', query: '', organismId: 'org-1', workspaceId: 'ws-1', classes: ['newsletter'], app: 'other' });
    });

    it('DENIAL: the app at its cap asks no decision, whatever name the definition states', async () => {
        await settings({ app_quotas: { 'bob/notes': { daily_usd: 0 } } });
        const run = await batch(BOBS);
        expect(run.status).toBe('failed');
        expect(run.error).toContain('Daily AI quota');
        expect(providerNet.sent).toHaveLength(0);
    });

    it('KEPT: a batch the owner starts counts under the name of the definition', async () => {
        await settings({ app_quotas: { other: { daily_usd: 5 } } });
        await batch(undefined);
        expect(providerNet.sent.filter(isDecision)).toHaveLength(1);
        expect((await perApp()).other?.calls).toBe(1);
    });
});

describe('KEPT: what no grant of another author names', () => {
    it('the owner\'s own app keeps its one name, and its cap and entry under any form', async () => {
        await published(ALICE, 'journal.html');
        await settings({ app_allowlist: ['journal'], app_quotas: { 'alice/journal.html': { daily_usd: 5 } } });
        expect(await both(app('alice/journal.html'))).toEqual(same('ran'));
        expect(Object.keys(await perApp())).toEqual(['journal']);
    });

    it('the owner in person counts under the name stated, and with none under none', async () => {
        await settings({ app_quotas: { triage: { daily_usd: 5 } } });
        expect(await both(IN_PERSON, 'triage.html')).toEqual(same('ran'));
        expect((await perApp()).triage?.calls).toBe(2);
        await settings({ app_allowlist: ['triage'] });
        expect(await both(IN_PERSON)).toEqual(same('403 APP_ID_REQUIRED'));
    });

    it('a cap and an entry that alice saved under the app\'s bare file name still hold for it', async () => {
        await settings({ app_allowlist: ['notes'] });
        expect(await both(app(BOBS))).toEqual(same('ran'));
        await settings({ app_quotas: { notes: { daily_usd: 0 } } });
        expect(await both(app(BOBS))).toEqual(same('402 APP_QUOTA_EXHAUSTED'));
    });
});
