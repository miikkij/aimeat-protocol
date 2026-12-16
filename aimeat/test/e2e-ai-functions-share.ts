/**
 * @file test/e2e-ai-functions-share.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description AI functions, phase 3, end to end: sharing and paying (design spec doc-mxjp18xajruw
 *   section 28, row 3). Done when a second owner uses the first owner's CLOSED function through the
 *   first owner's app, cannot see it or call it directly, and the first owner's quota stops the second
 *   owner at its limit.
 *
 *   NOTHING INSIDE THE NODE IS MOCKED. A local OpenAI-compatible stub stands in for the provider
 *   (test/helpers/fake-ai-provider.ts). Each owner's AI settings name their own model (`stub/<name>`),
 *   so whose AI paid is read off the wire.
 *
 *   WHAT IS PROVEN, by area:
 *     1  the contract is checked at save: a closed function without a floor, a quota nobody else pays
 *        for, the node as payer for a non-operator, a binding to another's or a missing app, a grant to
 *        another node
 *     2  the done criterion: the closed function bound to alice's app, used by bob through the app on
 *        alice's AI, hidden from bob and refused to bob directly, stopped by its quota
 *     3  a grant with directCall false: the card and its floor are readable, the run is bound only
 *     4  the levels: adjustable offers its models only, closed refuses a choice, caller-pays overflow
 *     5  the data owner's policy is read first when someone else pays
 *     6  running in the owner's name: a workflow body runs in alice's account for bob
 *     7  a workspace workflow bound to the function runs it on the AI of the member its step names
 * @usage cd aimeat && pnpm exec node --import tsx test/e2e-ai-functions-share.ts
 * @version-history
 *   2026-12-16 — Values compared as JSON go through sameJson, so the key order PostgreSQL gives a JSONB value no longer counts (check:json-text-compare).
 *   v1.0.0 — 2026-12-12 — Initial (AI functions phase 3).
 */
import { appConsent } from './helpers/purpose-kit.js';
import { startAiStubNode, stopAiStubNode } from './helpers/ai-provider-stub-node.js';
import { startFakeAiProvider, chatJson, type FakeAiProvider } from './helpers/fake-ai-provider.js';
import { ownerSignIn } from './helpers/owner-login.js';
import { test, assert, json as harnessJson, finish } from './helpers/harness.js';
import { sameJson } from './helpers/same-json.js';

// 28474/28475 are this suite's own pair (scripts/check-suite-ports.ts).
const PORT = process.env.E2E_AI_FUNCTIONS_SHARE_PORT ?? '28474';
const BASE = `http://localhost:${PORT}`;
const STUB_PORT = parseInt(process.env.E2E_AI_FUNCTIONS_SHARE_UPSTREAM_PORT ?? '28475', 10);
const NODE_ID = process.env.AIMEAT_NODE_ID ?? 'aimeat-local-001-dev';

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const json = (path: string, opts: RequestInit = {}) => harnessJson(`${BASE}${path}`, opts);
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
const err = (r: { status: number; body: any }) => `${r.status} ${JSON.stringify(r.body?.error ?? r.body?.data ?? r.body)}`.slice(0, 600);
const q = (s: string) => encodeURIComponent(s);
const post = (token: string, path: string, body: unknown = {}) => json(path, { method: 'POST', headers: auth(token), body: JSON.stringify(body) });

interface Owner { name: string; ghii: string; token: string }

async function setupOwner(label: string): Promise<Owner> {
    const name = `aifs${label}${Date.now()}`.toLowerCase();
    const reg = await json('/v1/ghii', { method: 'POST', body: JSON.stringify({ username: name, display_name: 'AI fn share', password: 'AiFnTest1234' }) });
    assert(reg.status === 201, `ghii ${err(reg)}`);
    const tok = await ownerSignIn(BASE, name, 'AiFnTest1234');
    assert(tok.status === 200 && tok.body?.data?.token, `token ${tok.status}`);
    return { name, ghii: `${name}@${NODE_ID}`, token: tok.body.data.token as string };
}

async function pointAtStub(owner: Owner, provider: FakeAiProvider): Promise<void> {
    const r = await post(owner.token, '/v1/memory', { key: 'openrouter.settings', visibility: 'private', value: { provider: 'custom', baseUrl: provider.baseUrl, model: `stub/${owner.name}`, daily_budget_usd: 50 } });
    assert(r.status === 201, `settings ${err(r)}`);
}

async function publishApp(owner: Owner, filename: string): Promise<void> {
    const html = `<!DOCTYPE html><html><head><meta name="aimeat-scopes" content="ai:use work:request"></head><body><script>AIMEAT.ai.fn('x', {})</script></body></html>`;
    const pub = await post(owner.token, '/v1/apps', { filename, content: Buffer.from(html).toString('base64'), name: `Fn ${filename}`, description: 'ai functions share probe', category: 'utility' });
    assert(pub.status === 201, `publish ${filename} ${err(pub)}`);
}

/** `user`'s app-grant token for `appOwner`'s app, through the sign-in the SDK makes (helpers/purpose-kit.ts). */
async function appGrantToken(user: Owner, appOwner: Owner, filename: string): Promise<string> {
    const r = await appConsent(`${appOwner.name}/${filename}`, user.token, 'ai:use work:request', BASE);
    assert(r.status === 200 && !!r.token, `app token ${r.status}: ${JSON.stringify(r.error)}`);
    return r.token;
}

const IO = {
    input: { type: 'object', required: ['text'], additionalProperties: false, properties: { text: { type: 'string', maxLength: 500 } } },
    output: { type: 'object', required: ['upper'], properties: { upper: { type: 'string' } } },
};
const FLOOR = { recipients: 'an AI provider in the EU', countries: ['EU'], training: false, retention: 'none', personalData: [] };
const create = (token: string, fn: Record<string, unknown>) => post(token, '/v1/capabilities', { name: String(fn.title ?? fn.name), summary: 'x', visibility: 'private', function: fn });
const invoke = (token: string, id: string, body: Record<string, unknown>) => post(token, `/v1/capabilities/${q(id)}/invoke`, body);
const fnOf = (name: string, extra: Record<string, unknown>) => ({ name, version: '1.0.0', title: 'Huuda', summary: 'Capital letters.', prompt: 'MARK-SECRET Write the text in capital letters.', ...IO, ...extra });
const modelsSent = (p: FakeAiProvider, from: number) => p.requestsFor('chat').slice(from).map(r => { try { return JSON.parse(r.body).model as string; } catch { return '?'; } });

(async () => {
    console.log('\n── AI functions, phase 3: sharing and paying ──');
    const provider = await startFakeAiProvider(STUB_PORT);
    provider.setDefault('chat', chatJson('{"upper":"HELLO WORLD"}', { usage: { prompt_tokens: 9, completion_tokens: 4, total_tokens: 13, cost: 0.0001 } }));
    const server = await startAiStubNode(PORT, BASE);
    try {
        const alice = await setupOwner('a');
        const bob = await setupOwner('b');
        await pointAtStub(alice, provider);
        await pointAtStub(bob, provider);
        const S = String(Date.now()).slice(-6);
        const APP = `fnapp${S}.html`;
        const CLOSED = `closed-${S}`; const cref = `aifn:${alice.name}/${CLOSED}`;
        await publishApp(alice, APP);
        await publishApp(bob, `bobapp${S}.html`);
        // The app by its name alone, as a person writes it: the node stores `<owner>/<file>.html`.
        const bound = { grants: [], bindings: [{ app: APP.replace(/\.html$/, '') }] };

        // ── 1. the contract at save ─────────────────────────────────────────────
        await test('1a. The contract is refused at save with the field it is about', async () => {
            const cases: Array<[Record<string, unknown>, string]> = [
                [{ openness: { level: 'closed' }, payers: { allowed: ['owner'] }, visibility: bound }, 'floor'],
                [{ quota: { perCaller: 2 } }, 'quota'],
                [{ visibility: { bindings: [{ app: `${bob.name}/bobapp${S}.html` }] } }, 'BINDING_NOT_YOURS'],
                [{ visibility: { bindings: [{ app: `${alice.name}/nothere${S}.html` }] } }, 'BINDING_APP_NOT_FOUND'],
                [{ visibility: { grants: ['carol@another-node'] } }, 'GRANT_NOT_LOCAL'],
                [{ runAs: { allowed: ['owner'] } }, 'ownerScopes'],
            ];
            for (const [i, [extra, what]] of cases.entries()) {
                const r = await create(alice.token, fnOf(`bad-${S}-${i}`, extra));
                assert(r.status === 400 && JSON.stringify(r.body?.error).includes(what), `${what}: ${err(r)}`);
            }
            // Alice is the first account of this node, so its operator; bob is not.
            const node = await create(bob.token, fnOf(`bad-${S}-node`, { payers: { allowed: ['node'] } }));
            assert(node.status === 403 && node.body?.error?.code === 'NODE_PAYER_OPERATOR_ONLY', `the node pays for bob: ${err(node)}`);
        });

        // ── 2. the done criterion ───────────────────────────────────────────────
        let appToken = '';
        await test('2a. A closed function, paid by its owner, with a floor, a quota and a binding to the owner\'s app, saves', async () => {
            const r = await create(alice.token, fnOf(CLOSED, {
                payers: { allowed: ['owner'] }, openness: { level: 'closed' }, floor: FLOOR, visibility: bound,
                quota: { perCaller: 2, period: 'day', overflow: 'refuse' },
            }));
            assert(r.status === 201, `create ${err(r)}`);
            const d = (await json(`/v1/capabilities/${q(cref)}`, { headers: auth(alice.token) })).body?.data?.function?.definition;
            assert(d?.openness?.level === 'closed' && d?.openness?.directCall === false, `a closed function with a binding is used through it: ${JSON.stringify(d?.openness)}`);
            assert(JSON.stringify(d?.body ?? {}).includes('MARK-SECRET'), `the owner sees the prompt: ${JSON.stringify(d?.body)}`);
            assert(d?.floor?.madeByAi === true && d?.floor?.countries?.[0] === 'EU', `the floor: ${JSON.stringify(d?.floor)}`);
            assert(d?.quota?.perCaller === 2 && d?.visibility?.bindings?.[0]?.app === `${alice.name}/${APP}`, `the owner sees the quota and the binding by its stored name: ${JSON.stringify(d?.visibility)}`);
        });

        await test('2b. Bob does not see it: no card, not in the list, and a direct call is no such capability', async () => {
            const g = await json(`/v1/capabilities/${q(cref)}`, { headers: auth(bob.token) });
            assert(g.status === 404, `card ${err(g)}`);
            const l = await json('/v1/capabilities?source_type=ai-function', { headers: auth(bob.token) });
            assert(!JSON.stringify(l.body?.data ?? {}).includes(CLOSED), 'listed to bob');
            const before = provider.requestsFor('chat').length;
            const i = await invoke(bob.token, cref, { input: { text: 'hello world' } });
            assert(i.status === 404, `direct call ${err(i)}`);
            assert(provider.requestsFor('chat').length === before, 'a model was called');
        });

        await test('2c. Bob uses it through alice\'s app: it runs on alice\'s AI, and the answer shows him no prompt', async () => {
            appToken = await appGrantToken(bob, alice, APP);
            const before = provider.requestsFor('chat').length;
            const i = await invoke(appToken, cref, { input: { text: 'hello world' } });
            assert(i.status === 200 && i.body.data.result?.upper === 'HELLO WORLD', `through the app ${err(i)}`);
            assert(JSON.stringify(modelsSent(provider, before)) === JSON.stringify([`stub/${alice.name}`]), `whose AI: ${JSON.stringify(modelsSent(provider, before))}`);
            assert(!JSON.stringify(i.body).includes('MARK-SECRET'), 'the prompt reached bob in the answer');
            assert(i.body.data.function?.model === 'hidden', `a closed function's model reached bob: ${JSON.stringify(i.body.data.function)}`);
            const card = await json(`/v1/capabilities/${q(cref)}`, { headers: auth(appToken) });
            assert(card.status === 404, `a binding runs the function and shows no card: ${err(card)}`);
        });

        await test('2d. A closed function takes no model and no payer from bob', async () => {
            const m = await invoke(appToken, cref, { input: { text: 'a' }, model: 'stub/other' });
            assert(m.status === 403 && m.body.error?.code === 'OPENNESS_CLOSED', `model ${err(m)}`);
            const p = await invoke(appToken, cref, { input: { text: 'a' }, pay: 'me' });
            assert(p.status === 403 && p.body.error?.code === 'OPENNESS_CLOSED', `pay ${err(p)}`);
        });

        await test('2e. Alice\'s quota stops bob at two runs a day; alice herself is not counted', async () => {
            const second = await invoke(appToken, cref, { input: { text: 'second' } });
            assert(second.status === 200, `second ${err(second)}`);
            const before = provider.requestsFor('chat').length;
            const third = await invoke(appToken, cref, { input: { text: 'third' } });
            assert(third.status === 429 && third.body.error?.code === 'FUNCTION_QUOTA', `third ${err(third)}`);
            assert(third.body.error?.details?.limit === 2 && /^\d{4}-\d{2}-\d{2}$/.test(String(third.body.error?.details?.period)), `details ${JSON.stringify(third.body.error?.details)}`);
            assert(provider.requestsFor('chat').length === before, 'the refused run called a model');
            const own = await invoke(alice.token, cref, { input: { text: 'own' } });
            assert(own.status === 200, `the owner ${err(own)}`);
        });

        // ── 3. a grant that only shows ──────────────────────────────────────────
        await test('3a. A grant with directCall false: bob reads the card and its floor, never the prompt, and runs it only bound', async () => {
            const name = `granted-${S}`; const ref = `aifn:${alice.name}/${name}`;
            const r = await create(alice.token, fnOf(name, { payers: { allowed: ['owner'] }, openness: { level: 'closed' }, floor: FLOOR, visibility: { grants: [bob.ghii], bindings: bound.bindings } }));
            assert(r.status === 201, `create ${err(r)}`);
            const card = await json(`/v1/capabilities/${q(ref)}`, { headers: auth(bob.token) });
            const cd = card.body?.data?.function?.definition;
            assert(card.status === 200 && cd?.floor?.recipients === FLOOR.recipients && cd?.floor?.madeByAi === true, `card ${err(card)}`);
            assert(!JSON.stringify(card.body).includes('MARK-SECRET') && card.body.data.function?.prompt_export === undefined, 'the prompt shows at closed');
            assert(cd?.visibility === undefined && sameJson(cd?.ai, JSON.parse('{}')), `who it is shared with, or the model, shows to someone not on the owner's side: ${JSON.stringify(cd)}`);
            const i = await invoke(bob.token, ref, { input: { text: 'x' } });
            assert(i.status === 403 && i.body.error?.code === 'FUNCTION_BOUND_USE_ONLY', `direct ${err(i)}`);
            // Through the app, a dry run's trace keeps the model and the body kind with the author.
            const dry = await invoke(appToken, ref, { input: { text: 'x' }, dry_run: true });
            assert(dry.status === 200, `dry run ${err(dry)}`);
            const trace = dry.body.data.function?.trace ?? [];
            assert(trace.length === 1 && trace[0].model === 'hidden' && trace[0].body === 'hidden' && !trace[0].sent, `the trace: ${JSON.stringify(trace)}`);
        });

        // ── 4. the levels and the overflow ──────────────────────────────────────
        await test('4a. Adjustable offers its own models only; the one picked goes to the model', async () => {
            const name = `adjust-${S}`; const ref = `aifn:${alice.name}/${name}`;
            assert((await create(alice.token, fnOf(name, { openness: { level: 'adjustable', models: ['stub/m1'] }, visibility: { grants: [bob.ghii] } }))).status === 201, 'create');
            const no = await invoke(bob.token, ref, { input: { text: 'x' }, model: 'stub/m2' });
            assert(no.status === 400 && no.body.error?.code === 'MODEL_NOT_OFFERED', `m2 ${err(no)}`);
            const before = provider.requestsFor('chat').length;
            const yes = await invoke(bob.token, ref, { input: { text: 'x' }, model: 'stub/m1' });
            assert(yes.status === 200, `m1 ${err(yes)}`);
            assert(modelsSent(provider, before)[0] === 'stub/m1', `sent ${JSON.stringify(modelsSent(provider, before))}`);
        });

        await test('4b. Past a caller-pays quota the run goes on the caller\'s own AI', async () => {
            const name = `overflow-${S}`; const ref = `aifn:${alice.name}/${name}`;
            assert((await create(alice.token, fnOf(name, { payers: { allowed: ['owner', 'caller'], default: 'owner' }, quota: { perCaller: 1, period: 'month', overflow: 'caller-pays' }, visibility: { grants: [bob.ghii] } }))).status === 201, 'create');
            const before = provider.requestsFor('chat').length;
            assert((await invoke(bob.token, ref, { input: { text: 'one' } })).status === 200, 'first');
            assert((await invoke(bob.token, ref, { input: { text: 'two' } })).status === 200, 'second');
            const sent = modelsSent(provider, before);
            assert(JSON.stringify(sent) === JSON.stringify([`stub/${alice.name}`, `stub/${bob.name}`]), `whose AI: ${JSON.stringify(sent)}`);
            const mine = await invoke(bob.token, ref, { input: { text: 'three' }, pay: 'me' });
            assert(mine.status === 200, `pay me ${err(mine)}`);
            // On alice's AI bob picks no model; on his own he does.
            const picked = await invoke(bob.token, ref, { input: { text: 'four' }, model: 'stub/costly' });
            assert(picked.status === 400 && picked.body.error?.code === 'MODEL_NOT_OFFERED', `a model on alice's AI: ${err(picked)}`);
            const before2 = provider.requestsFor('chat').length;
            assert((await invoke(bob.token, ref, { input: { text: 'five' }, model: 'stub/costly', pay: 'me' })).status === 200, 'a model on his own AI');
            assert(modelsSent(provider, before2)[0] === 'stub/costly', 'the picked model on his own AI');
        });

        // ── 5. the data owner's policy ──────────────────────────────────────────
        await test('5a. When alice pays, bob\'s own AI rules are read first: a model they do not allow is refused before a call', async () => {
            const name = `policy-${S}`; const ref = `aifn:${alice.name}/${name}`;
            assert((await create(alice.token, fnOf(name, { payers: { allowed: ['owner'] }, visibility: { grants: [bob.ghii] } }))).status === 201, 'create');
            const set = await json('/v1/ai/policy', { method: 'PUT', headers: auth(bob.token), body: JSON.stringify({ policy: { mode: 'custom', allow: ['openrouter:stub/allowed'] } }) });
            assert(set.status === 200, `policy ${err(set)}`);
            try {
                const before = provider.requestsFor('chat').length;
                const i = await invoke(bob.token, ref, { input: { text: 'x' } });
                assert(i.status === 409 && i.body.error?.code === 'DATA_OWNER_POLICY', `policy ${err(i)}`);
                assert(provider.requestsFor('chat').length === before, 'a model was called');
            } finally {
                await json('/v1/ai/policy', { method: 'PUT', headers: auth(bob.token), body: JSON.stringify({ policy: { mode: 'open' } }) });
            }
        });

        // ── 6. running in the owner's name ──────────────────────────────────────
        await test('6a. A workflow body that runs as its owner runs in alice\'s account for bob, with the words she listed', async () => {
            const inner = `inner-${S}`; const iref = `aifn:${alice.name}/${inner}`;
            assert((await create(alice.token, fnOf(inner, {}))).status === 201, 'inner');
            const body = `body-${S}`;
            const saved = await json(`/v1/workflows/${body}`, { method: 'PUT', headers: auth(alice.token), body: JSON.stringify({
                title: { en_US: 'b' }, description: { en_US: 'b' }, trigger: { kind: 'manual' }, on_step_fail: 'inspect',
                vars: [{ name: 'text', type: 'string', description: { en_US: 't' }, default: 'x' }],
                steps: [{ id: 'call', description: { en_US: 'call' }, required_to_function: 'none', timeout_min: 5,
                    action: { kind: 'function', function: iref, input: { text: '{text}' }, result_to_key: `fs.${body}.{run}.out` } }],
            }) });
            assert(saved.status === 200, `save ${err(saved)}`);
            const name = `asowner-${S}`; const ref = `aifn:${alice.name}/${name}`;
            const def = { ...fnOf(name, {}), prompt: undefined, body: { kind: 'workflow', workflow: body, version: saved.body.data.version, output_key: `fs.${body}.{run}.out` }, calls: [{ function: iref, version: '1.0.0' }], visibility: { grants: [bob.ghii] } };
            const asCaller = await create(alice.token, def);
            assert(asCaller.status === 201, `create ${err(asCaller)}`);
            const refused = await invoke(bob.token, ref, { input: { text: 'x' } });
            assert(refused.status === 403 && refused.body.error?.code === 'BODY_RUNS_IN_OWNER_ACCOUNT', `as caller ${err(refused)}`);
            // The words alice gave are all it holds: without memory:read-as-owner the step does not start.
            const few = await json(`/v1/capabilities/${q(ref)}`, { method: 'PUT', headers: auth(alice.token), body: JSON.stringify({ function: { ...def, version: '1.0.1', runAs: { allowed: ['owner'], ownerScopes: ['work:request', 'ai:use'] } } }) });
            assert(few.status === 200, `update ${err(few)}`);
            const short = await invoke(bob.token, ref, { input: { text: 'x' } });
            assert(short.status === 403 && short.body.error?.code === 'SCOPE_DENIED' && JSON.stringify(short.body.error).includes('memory:read-as-owner'), `narrowed ${err(short)}`);
            const up = await json(`/v1/capabilities/${q(ref)}`, { method: 'PUT', headers: auth(alice.token), body: JSON.stringify({ function: { ...def, version: '1.1.0', runAs: { allowed: ['owner'], ownerScopes: ['work:request', 'ai:use', 'memory:read', 'memory:read-as-owner', 'memory:write'] } } }) });
            assert(up.status === 200, `update ${err(up)}`);
            const ran = await invoke(bob.token, ref, { input: { text: 'x' } });
            assert(ran.status === 200 && ran.body.data.result?.upper === 'HELLO WORLD', `as owner ${err(ran)}`);
        });

        // ── 7. a workspace workflow ─────────────────────────────────────────────
        await test('7a. A workspace workflow bound to the function runs it on the AI of the member its step names', async () => {
            const org = await post(alice.token, '/v1/organisms', { name: `fs-${S}`, description: 'function share', type: 'team', visibility: 'private' });
            assert(org.status === 201, `organism ${err(org)}`);
            const orgId = org.body.data.organism.id as string;
            const w = await post(alice.token, `/v1/organisms/${orgId}/workspaces`, {
                name: 'Tulokset',
                manifest: { objectTypes: [{ name: 'tulos', schemaRef: 'schema:tulokset@1', namespace: 'tulokset', backing: 'memory', writeRole: 'member', mode: 'records' }] },
                schemas: { tulokset: { type: 'object', properties: { id: { type: 'string' }, upper: { type: 'string' } } } },
            });
            assert(w.status === 201, `workspace ${err(w)}`);
            const ws = w.body.data.ws as string;
            assert((await post(alice.token, `/v1/organisms/${orgId}/members`, { ghii: bob.name })).status === 201, 'member');
            assert((await post(alice.token, `/v1/organisms/${orgId}/workspace-access/grant`, { ws, grantee: bob.name, role: 'contributor' })).status === 200, 'contributor');
            const qs = `organism=${orgId}&ws=${ws}`;
            const wfId = `huuto-${S}`;
            const name = `teamfn-${S}`; const ref = `aifn:${alice.name}/${name}`;
            assert((await create(alice.token, fnOf(name, { visibility: { bindings: [{ workflow: { organism: orgId, ws, id: wfId } }] } }))).status === 201, 'create');
            const outKey = `organism.${orgId}.w.${ws}.tulokset.t-{run}`;
            const def = {
                title: { en_US: 'Shout' }, description: { en_US: 'A function in a workspace' }, trigger: { kind: 'manual' }, vars: [], on_step_fail: 'inspect', maxCostUsd: 0.5,
                steps: [{ id: 'huuda', by: { owner: bob.name }, description: { en_US: 'Shout' }, required_to_function: 'none', timeout_min: 5,
                    action: { kind: 'function', function: ref, input: { text: 'hello world' }, result_to_key: outKey } }],
            };
            const saved = await json(`/v1/workflows/${wfId}?${qs}`, { method: 'PUT', headers: auth(alice.token), body: JSON.stringify(def) });
            assert(saved.status === 200, `save ${err(saved)}`);
            assert((await post(alice.token, `/v1/workflows/${wfId}/publish?${qs}`)).status === 200, 'publish');
            const allow = await post(bob.token, `/v1/workflows/${wfId}/steps/huuda/consent?${qs}`, { decision: 'allow' });
            assert(allow.status === 200, `consent ${err(allow)}`);
            const before = provider.requestsFor('chat').length;
            const run = await post(alice.token, `/v1/workflows/${wfId}/run?${qs}`, { mode: 'full', target: 'live' });
            assert(run.status === 200, `run ${err(run)}`);
            let last: any;
            for (let i = 0; i < 80; i++) {
                last = (await json(`/v1/workflows/${wfId}/runs/${run.body.data.runId}?${qs}`, { headers: auth(alice.token) })).body?.data;
                const st = last?.steps?.huuda?.state;
                if (st === 'green' || st === 'red' || st === 'failed') break;
                await sleep(250);
            }
            assert(last?.steps?.huuda?.state === 'green', `the step: ${JSON.stringify(last?.steps?.huuda).slice(0, 1500)} log ${JSON.stringify(last?.log ?? last?.events ?? '').slice(0, 800)}`);
            assert(JSON.stringify(modelsSent(provider, before)) === JSON.stringify([`stub/${bob.name}`]), `whose AI: ${JSON.stringify(modelsSent(provider, before))}`);
            // Bob reaches the function there and nowhere else.
            const direct = await invoke(bob.token, ref, { input: { text: 'x' } });
            assert(direct.status === 404, `direct ${err(direct)}`);
            // Another workflow of the same workspace is not bound, so its step does not reach the function.
            const other = `${wfId}-b`;
            assert((await json(`/v1/workflows/${other}?${qs}`, { method: 'PUT', headers: auth(alice.token), body: JSON.stringify(def) })).status === 200, 'save the other');
            assert((await post(alice.token, `/v1/workflows/${other}/publish?${qs}`)).status === 200, 'publish the other');
            assert((await post(bob.token, `/v1/workflows/${other}/steps/huuda/consent?${qs}`, { decision: 'allow' })).status === 200, 'consent the other');
            const before2 = provider.requestsFor('chat').length;
            const run2 = await post(alice.token, `/v1/workflows/${other}/run?${qs}`, { mode: 'full', target: 'live' });
            let last2: any;
            for (let i = 0; i < 80; i++) {
                last2 = (await json(`/v1/workflows/${other}/runs/${run2.body.data.runId}?${qs}`, { headers: auth(alice.token) })).body?.data;
                const st = last2?.steps?.huuda?.state;
                if (st && st !== 'pending' && st !== 'running' && st !== 'waiting-doer') break;
                await sleep(250);
            }
            assert(last2?.steps?.huuda?.state !== 'green', `an unbound workflow ran the function: ${JSON.stringify(last2?.steps?.huuda).slice(0, 600)}`);
            assert(provider.requestsFor('chat').length === before2, 'an unbound workflow called a model');
        });
    } finally {
        await stopAiStubNode(server);
        await provider.close();
    }
    finish();
})().catch(e => { console.error(e); process.exit(1); });
