/**
 * @file test/e2e-ai-decide-apps.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What an app states and holds before the decision model works for it (security review
 *   portion 33). On a node this suite boots, with a stand-in for the provider that records what it got.
 *
 *   Designed use: an outside app states its data map with its own token and is served with no approval by
 *   a person; its owner reads the map with the app. A hosted app with ai:use alone runs the rows it sends,
 *   and one with memory:read too runs over stored records.
 *   Failure modes: an outside app that named no provider is served; another account, another outside app or
 *   an agent without memory:write states the map; the map outlives the app; an app with ai:use alone reads
 *   the owner's records through a run (F-a2e515a103).
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-ai-decide-apps
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { createServer } from 'node:http';
import { BASE, assert, expectHiddenFromOther, expectRefusal, finish, test } from './helpers/harness.js';
import { bootNode } from './helpers/boot-node.js';
import { suitePort } from './helpers/free-port.js';
import { registerOwner, type RegisteredOwner } from './helpers/owner-login.js';
import { makeAgent, type McpAgent } from './helpers/mcp-session.js';
import { appGrantToken, auth, json, sleep } from './helpers/purpose-kit.js';

type Body = Record<string, any>;
const stamp = Date.now().toString(36).slice(-5);

console.log('\n=== What an app names before the decision model serves it E2E ===\n');

// ── the provider's stand-in: every yes/no is 0.91 ──
const seen: Body[] = [];
const stub = createServer((req, res) => {
    let raw = '';
    req.on('data', (c: Buffer) => { raw += c.toString('utf8'); });
    req.on('end', () => {
        const asked = JSON.parse(raw || '{}') as Body;
        seen.push(asked);
        const answers = Object.fromEntries(Object.keys(asked.questions ?? {}).map(id => [id, { type: 'noul', noul: 0.91 }]));
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ model: asked.model, answers, usage: { input_tokens: 100, output_tokens: 5 } }));
    });
});
await new Promise<void>((resolve) => { stub.listen(0, '127.0.0.1', () => resolve()); });
const stubPort = (stub.address() as { port: number }).port;

process.env.AIMEAT_ALLOW_PRIVATE_EGRESS = 'true';
// The block of e2e-ai-decide-register.ts: a lane runs one suite at a time (helpers/free-port.ts).
const node = await bootNode({
    port: suitePort(30700, BASE), nodeId: 'aimeat-decideapp-001-e2e',
    configure: (c) => {
        c.allowPrivateEgress = true;
        c.decideEnabled = true;
        c.decideBaseUrl = `http://127.0.0.1:${stubPort}/v1/systemone`;
        c.decideInstanceKey = 'ts-node-key';
        c.chatFreeAllowanceUsd = 5;
    },
});
const N = node.baseUrl;
const call = (method: string, path: string, token: string, body?: unknown) =>
    json(path, { method, headers: auth(token), ...(body === undefined ? {} : { body: JSON.stringify(body) }) }, N);
const said = (r: { status: number; body: Body }) => `${r.status} ${JSON.stringify(r.body?.error ?? r.body?.data ?? r.body)}`.slice(0, 300);

const YES_NO = { urgent: { type: 'noul', instructions: 'The sender needs an answer today.' } };
const mapOf = (what: string, leaves: Body[]) => ({ spec: 'aimeat.datamap/2', what, usedFor: 'Answering customers', form: 'private', leaves });
const TO_PROVIDER = [{ what: 'scrubbed text of the message', to: 'TypeSafe (decision model, USA)', recallable: false }];

let alice: RegisteredOwner;
let bob: RegisteredOwner;
let agent: McpAgent;   // ai:use and memory:read

/** Hello, the owner's approval with these scopes, and the token: an outside app's session. */
async function connectOutsideApp(app: string, scopes: string[]): Promise<string> {
    const hello = await json('/v1/ecosystem-apps/hello', { method: 'POST', body: JSON.stringify({ owner: alice.name, app, public_key: Buffer.from(`vk-${app}`).toString('base64'), scopes }) }, N);
    const { user_code, device_code } = hello.body.data ?? {};
    const ok = await call('POST', `/v1/ecosystem-apps/${user_code}/approve`, alice.token, { action: 'approve', scopes });
    assert(ok.body.data?.status === 'approved', `approve ${app}: ${said(ok)}`);
    const tok = await json('/v1/ecosystem-apps/token', { method: 'POST', body: JSON.stringify({ device_code, grant_type: 'urn:ietf:params:oauth:grant-type:device_code' }) }, N);
    assert(typeof tok.body.access_token === 'string', `token ${app}: ${JSON.stringify(tok.body)}`);
    return tok.body.access_token;
}

await test('Seed: two owners and an agent of the first', async () => {
    await registerOwner(N, `op${stamp}`);   // the node's operator, so the others are plain owners
    alice = await registerOwner(N, `alice${stamp}`);
    bob = await registerOwner(N, `bob${stamp}`);
    agent = await makeAgent(N, alice, ['ai:use', 'memory:read'], 'helper');
});

// ── 1. An outside app's data map ─────────────────────────────────────────────

const APP = 'shop-desk';
const mapPath = () => `/v1/datamap/apps/${alice.name}/eco:${APP}`;
const asks = (token: string) => call('POST', '/v1/ai/decide', token, { state: 'An outside note.', questions: YES_NO, cache: false });

await test('1a. An outside app is refused until its own token has named TypeSafe in its data map, and then served', async () => {
    const token = await connectOutsideApp(APP, ['ai:use']);
    const before = seen.length;
    const no = await asks(token);
    expectRefusal(no, 403, 'DATAMAP_REQUIRED');
    assert(String(no.body.error.message).includes(mapPath()), `the refusal names the address: ${no.body.error.message}`);
    assert(seen.length === before, 'nothing was sent');
    const w = await call('PUT', mapPath(), token, mapOf('Shop desk', TO_PROVIDER));
    assert(w.status === 200, `the app states its map: ${said(w)}`);
    const yes = await asks(token);
    assert(yes.status === 200, `served: ${said(yes)}`);
    assert(seen.length === before + 1, 'sent once');
    const list = await call('GET', '/v1/ecosystem-apps', alice.token);
    const row = (list.body.data.ecosystem_apps as Body[]).find(a => a.app === APP);
    assert(row?.data_map?.leaves?.[0]?.to.includes('TypeSafe'), `the owner reads it with the app: ${JSON.stringify(row?.data_map)}`);
});

await test('1b. REFUSED: another account, another outside app and an agent without memory:write do not state the map', async () => {
    const changed = mapOf('Changed', []);
    const second = await connectOutsideApp('other-desk', ['ai:use', 'memory:write']);
    expectRefusal(await call('PUT', mapPath(), bob.token, changed), 403);
    expectHiddenFromOther(await call('GET', mapPath(), bob.token), 'another account reading the map');
    expectRefusal(await call('PUT', mapPath(), second, changed), 403);
    expectRefusal(await call('PUT', mapPath(), agent.token, changed), 403, 'SCOPE_DENIED');
    const mine = await call('GET', mapPath(), alice.token);
    assert(mine.body.data?.data_map?.what === 'Shop desk', `the map is as the app wrote it: ${said(mine)}`);
});

await test('1c. The map goes with the app: a new app of the name states its own', async () => {
    const del = await call('DELETE', `/v1/ecosystem-apps/${APP}`, alice.token);
    assert(del.status === 200, `remove ${said(del)}`);
    const again = await connectOutsideApp(APP, ['ai:use']);
    expectRefusal(await asks(again), 403, 'DATAMAP_REQUIRED');
});

// ── 2. A hosted app's run over stored records ────────────────────────────────

const SECRET = 'notes.boat';
const SECRET_TEXT = 'sell-the-boat';

/** Publishes a hosted app of alice whose map names the provider, and answers its token with `scope`. */
async function hostedApp(file: string, scope: string): Promise<string> {
    const token = await appGrantToken(alice, file, scope, '<!DOCTYPE html><html><body>app</body></html>', N);
    const map = await call('PUT', `/v1/datamap/apps/${alice.name}/${file}`, alice.token, { ...mapOf('Sorting', TO_PROVIDER), form: 'one-person' });
    assert(map.status === 200, `data map ${said(map)}`);
    return token;
}
const startRun = (token: string, input: Body) => call('POST', '/v1/ai/decide/runs', token, { questions: YES_NO, ...input });
async function finished(token: string, started: { status: number; body: Body }): Promise<Body> {
    assert(started.status === 202, `start ${said(started)}`);
    let run: Body = {};
    for (let i = 0; i < 100 && run.state !== 'done'; i++) {
        await sleep(100);
        run = (await call('GET', `/v1/ai/decide/runs/${started.body.data.id}`, token)).body.data;
    }
    assert(run.state === 'done', `the run ends: ${run.state}`);
    return run;
}

await test('2a. REFUSED (F-a2e515a103): an app with ai:use alone starts no run over stored records, and runs the rows it sends', async () => {
    const put = await call('POST', '/v1/memory', alice.token, { key: SECRET, value: { plan: SECRET_TEXT }, visibility: 'private' });
    assert(put.status === 201, `record ${said(put)}`);
    const token = await hostedApp('rows-only.html', 'ai:use');
    const before = seen.length;
    for (const input of [{ keys: [SECRET] }, { prefix: 'notes.' }, { keys: ['notes.never.was'] }]) {
        const r = await startRun(token, input);
        expectRefusal(r, 403, 'SCOPE_DENIED');
        assert(JSON.stringify(r.body.error.details?.required_scopes) === '["memory:read"]', `names the scope: ${said(r)}`);
    }
    assert(seen.length === before, 'nothing was sent');
    const run = await finished(token, await startRun(token, { items: [{ subject: 'own.row', state: 'Pay the rent today.' }] }));
    assert(typeof run.results?.['own.row']?.decision_id === 'string', `its own row: ${JSON.stringify(run.results)}`);
});

await test('2b. An app with memory:read runs over the record, and nobody approves the run', async () => {
    const token = await hostedApp('reads-notes.html', 'ai:use memory:read');
    const run = await finished(token, await startRun(token, { keys: [SECRET] }));
    assert(typeof run.results?.[SECRET]?.decision_id === 'string', `the record: ${JSON.stringify(run.results)}`);
    assert(JSON.stringify(seen.at(-1)).includes(SECRET_TEXT), 'the model read the record');
});

node.server.close();
stub.close();
finish();
