/**
 * @file test/e2e-federated-visitor-names.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A visitor signed in from another node keeps its own name on every road, and never
 *   becomes the LOCAL account that shares its local part.
 *
 *   WHY. Since 2026-09-24 the session itself names the visitor by its home GHII (`alice@home-node`),
 *   and test/e2e-federated-namesake.ts proves every door that reads the session. The doors here are
 *   the other half: code that took a whole identity and cut it to an account name at the '@', which
 *   turned `alice@home-node` back into `alice`, the local namesake. Each case asks the same thing of
 *   two visitors from the same home node, one named like the local account and one with a fresh name
 *   (the control): the namesake must get what the control gets, and the account holder in person
 *   must still pass.
 *
 *   The home node is served on loopback the way test/e2e-federated-namesake.ts serves it: an active
 *   peer registered through the real operator routes, answering the verify door with a SIGNED
 *   attestation. What a visitor may do here is the peer's scope list, set through the operator's
 *   peer door before the visitors sign in.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-federated-visitor-names
 * @version-history
 *   2026-12-25 — A role in an app given to a visitor's full identity is the visitor's, and one given to
 *     the bare name is the local account's (security review portion 55).
 *   2026-12-15 — Rule 2b: the organism record is read after the visitors' refused writes and the
 *     owner's write, and holds the owner's value.
 *   2026-11-06 — A visitor is refused DELETE /v1/workflows/:id as PUT refuses it (decision 13a of
 *     2026-11-05, verb parity).
 *   v1.2.1 — 2026-10-12 — The priced extension action carries its pacing amount as the action's own
 *     tollMorsels; node 4.0.0 refuses commercial.payMorsels in a manifest (MORSEL_PRICE_REMOVED), so
 *     the install failed and the test with it. 3.x charges tollMorsels the same way. The peer's visitor
 *     scopes include ext:invoke, which POST /v1/ext/:name/:action asks from 4.0.0, so each visitor
 *     is charged for the name and not refused for a missing scope (SCOPE_DENIED).
 *   v1.2.0 — 2026-09-26 — The code behind the doors: an owner-visibility read, the learned pitfalls, an
 *     organism write, an app found by its owner segment, a priced extension and its toll. The visitor
 *     named like the owner gets what the control gets (secaudit 2026-09, F-1 as a class).
 *   v1.1.0 — 2026-09-26 — A visitor saves and starts no workflow here, whatever its scopes (secaudit
 *     2026-09, A6-4).
 *   v1.0.0 — 2026-09-26 — Initial: a group's MCP server is attached and reached by its own members,
 *     never by a visitor named like one (secaudit 2026-09, a0ecb62eafb3).
 */
import { createServer, type Server, type IncomingMessage, type ServerResponse } from 'node:http';
import { AddressInfo } from 'node:net';
import { createHash } from 'node:crypto';
import * as ed from '@noble/ed25519';
import { registerOwner as registerWithPassword } from './helpers/owner-login.js';
import { homeSignIn } from './helpers/home-sign-in.js';

ed.hashes.sha512 = (m: Uint8Array) => new Uint8Array(createHash('sha512').update(m).digest());

const BASE = process.env.E2E_BASE ?? 'http://localhost:40251';
const NODE_ID = process.env.E2E_NODE_ID ?? 'aimeat-local-001-dev';

let passed = 0;
let failed = 0;

async function test(name: string, fn: () => Promise<void>) {
    try { await fn(); passed++; console.log(`  ✅ ${name}`); }
    catch (err) { failed++; console.error(`  ❌ ${name}: ${(err as Error).message}`); }
}
function assert(cond: boolean, msg: string) { if (!cond) throw new Error(msg); }

async function json(path: string, opts: RequestInit = {}): Promise<{ status: number; body: any }> {
    const res = await fetch(`${BASE}${path}`, { ...opts, headers: { 'Content-Type': 'application/json', ...opts.headers } });
    const ct = res.headers.get('content-type') ?? '';
    const body = res.status === 204 ? null : ct.includes('json') ? await res.json() as any : { _raw: await res.text() };
    return { status: res.status, body };
}
const as = (token: string, init: RequestInit = {}): RequestInit => ({ ...init, headers: { ...(init.headers ?? {}), Authorization: `Bearer ${token}` } });

async function signMsg(privateKeyB64: string, message: string): Promise<string> {
    const sig = await ed.signAsync(new TextEncoder().encode(message), Buffer.from(privateKeyB64, 'base64'));
    return Buffer.from(sig).toString('base64');
}
async function newKeyPair(): Promise<{ publicKey: string; privateKey: string }> {
    const priv = ed.utils.randomSecretKey();
    const pub = await ed.getPublicKeyAsync(priv);
    return { publicKey: Buffer.from(pub).toString('base64'), privateKey: Buffer.from(priv).toString('base64') };
}
function claims(token: string): Record<string, any> {
    return JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString());
}

const stamp = Date.now().toString(36);
const operatorName = `fedvnop${stamp}`;
const namesake = `fedvnalice${stamp}`;       // a LOCAL account, and the visitor's name on its home node
const strangerName = `fedvnstranger${stamp}`; // the control: a visitor no local account shares a name with
const homeNodeId = `aimeat-fake-home-vn-${stamp}`;

/** What the peer lets its visitors do here: the production visitor set, plus the words the cases below
 *  need so that each case is refused for the name and not for a missing scope. */
const VISITOR_SCOPES = [
    'memory:read', 'memory:write', 'catalogue:read', 'social:read', 'work:request', 'boards:read', 'social:write', 'boards:write',
    'mcp:read', 'mcp:manage', 'workflow:read', 'workflow:write', 'app:write',
    // POST /v1/ext/:name/:action asks ext:invoke from 4.0.0 (REST_SCOPE_GATES_ENFORCED_IN).
    'ext:invoke',
];

let homeKeys = { publicKey: '', privateKey: '' };
let homeUrl = '';
let home: Server | null = null;

function readBody(req: IncomingMessage): Promise<string> {
    return new Promise((resolve) => { let raw = ''; req.on('data', c => { raw += c.toString(); }); req.on('end', () => resolve(raw)); });
}
function send(res: ServerResponse, status: number, payload: unknown): void {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(payload));
}

/** The home node: one door, the signed attestation the login verifies. It vouches for any name. */
function startHomeNode(): Promise<{ server: Server; url: string }> {
    const server = createServer((req, res) => {
        void (async () => {
            if (req.method === 'POST' && req.url === '/v1/federation/auth/verify') {
                const who = /"username"\s*:\s*"([^"]+)"/.exec(await readBody(req))?.[1] ?? namesake;
                const payload = {
                    verified: true,
                    ghii: `${who}@${homeNodeId}`,
                    display_name: 'A visitor',
                    home_node: homeNodeId,
                    home_url: homeUrl,
                    scopes: ['memory:read'],
                };
                send(res, 200, { ok: true, data: { ...payload, signature: await signMsg(homeKeys.privateKey, JSON.stringify(payload)) } });
                return;
            }
            send(res, 404, { ok: false, error: { code: 'NOT_FOUND' } });
        })();
    });
    return new Promise((resolve) => {
        server.listen(0, '127.0.0.1', () => resolve({ server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` }));
    });
}

async function registerOwner(name: string): Promise<{ ghii: string; token: string }> {
    const owner = await registerWithPassword(BASE, name);
    return { ghii: `${name}@${NODE_ID}`, token: owner.token };
}

async function visitorLogin(name: string): Promise<string> {
    // The home node signs the attestation; the password relay closes in 4.9.0.
    const r = await homeSignIn(BASE, { name, homeNodeId, homeUrl, privateKey: homeKeys.privateKey, audience: NODE_ID });
    assert(r.status === 200, `federated login of ${name}: ${r.status} ${JSON.stringify(r.body?.error)}`);
    return r.body.data.token as string;
}

console.log('\n=== A visitor keeps its own name on every road ===\n');

let operator = { ghii: '', token: '' };
let alice = { ghii: '', token: '' };   // the local namesake
let visitorToken = '';                 // alice@home-node
let strangerToken = '';                // the control
let organismId = '';

async function run() {
    await test('Setup: an operator, the local namesake, a home node on loopback and its two visitors', async () => {
        operator = await registerOwner(operatorName);
        assert((claims(operator.token).roles ?? []).includes('operator'), 'this suite needs to be the first owner on a freshly deleted database');
        alice = await registerOwner(namesake);

        homeKeys = await newKeyPair();
        const started = await startHomeNode();
        home = started.server;
        homeUrl = started.url;
        const reg = await json('/v1/federation/peers', as(operator.token, { method: 'POST', body: JSON.stringify({ node_id: homeNodeId, url: homeUrl, public_key: homeKeys.publicKey }) }));
        assert(reg.status === 201, `peer register: ${reg.status} ${JSON.stringify(reg.body)}`);
        const act = await json(`/v1/federation/peers/${homeNodeId}`, as(operator.token, { method: 'PUT', body: JSON.stringify({ status: 'active', federation_auth_scopes: VISITOR_SCOPES }) }));
        assert(act.status === 200, `peer activate: ${act.status} ${JSON.stringify(act.body)}`);

        visitorToken = await visitorLogin(namesake);
        strangerToken = await visitorLogin(strangerName);
        const c = claims(visitorToken);
        assert(c.federated === true && c.owner === `${namesake}@${homeNodeId}` && JSON.stringify(c.roles) === '["federated"]',
            `the session this suite is about: ${JSON.stringify({ federated: c.federated, owner: c.owner, roles: c.roles })}`);
        for (const scope of ['memory:write', 'mcp:manage', 'workflow:write', 'app:write', 'ext:invoke']) {
            assert((c.scopes ?? []).includes(scope), `the visitor needs ${scope} for the cases below: ${JSON.stringify(c.scopes)}`);
        }

        const org = await json('/v1/organisms', as(alice.token, { method: 'POST', body: JSON.stringify({
            name: `The namesake's group ${stamp}`, description: 'Owned by the local account',
            type: 'team', visibility: 'private', join_policy: 'invite_only',
        }) }));
        assert(org.status === 201, `setup: the namesake's organism: ${org.status} ${JSON.stringify(org.body?.error)}`);
        organismId = org.body.data.organism?.id as string;
        assert(!!organismId, `no organism id in ${JSON.stringify(org.body.data).slice(0, 200)}`);
    });

    // ── A group's MCP server (secaudit 2026-09, a0ecb62eafb3) ──
    // The door handed the service the caller's owner NAME and the service cut every name on the
    // group's rolls at the '@', so a visitor named like the group's owner attached a server to her
    // group, and one named like a member listed and used the group's servers.
    await test('A visitor named like the group\'s owner cannot attach an MCP server to her group; she can', async () => {
        const attach = (token: string, name: string) => json('/v1/mcp-servers/organism', as(token, {
            method: 'POST',
            // `auth: 'oauth'` defers the credential, so the answer is the authority alone and no
            // server has to be reachable.
            body: JSON.stringify({ organism_id: organismId, name, url: 'https://wiki.example/mcp', auth: 'oauth' }),
        }));
        const byNamesake = await attach(visitorToken, `vnwiki${stamp}`.slice(0, 32));
        assert(byNamesake.status === 403 && byNamesake.body?.error?.code === 'NOT_ALLOWED',
            `the visitor named like the owner attached a server to her group: ${byNamesake.status} ${JSON.stringify(byNamesake.body?.error ?? byNamesake.body?.data).slice(0, 200)}`);
        const byStranger = await attach(strangerToken, `vnwiki2${stamp}`.slice(0, 32));
        assert(byStranger.status === 403 && byStranger.body?.error?.code === 'NOT_ALLOWED',
            `the control visitor: ${byStranger.status} ${JSON.stringify(byStranger.body?.error)}`);

        const byOwner = await attach(alice.token, 'teamwiki');
        assert(byOwner.status === 201, `positive control: the group's owner in person attaches it: ${byOwner.status} ${JSON.stringify(byOwner.body?.error)}`);
    });

    await test('A visitor named like the group\'s owner does not see the group\'s server; she does', async () => {
        const seen = await json('/v1/mcp-servers', as(visitorToken));
        assert(seen.status === 200, `the visitor's own list answers: ${seen.status} ${JSON.stringify(seen.body?.error)}`);
        assert(!JSON.stringify(seen.body.data ?? '').includes('teamwiki'),
            `the visitor named like the owner was shown the group's server: ${JSON.stringify(seen.body.data).slice(0, 300)}`);
        const hers = await json('/v1/mcp-servers', as(alice.token));
        assert(hers.status === 200 && JSON.stringify(hers.body.data ?? '').includes('teamwiki'),
            `positive control: the owner sees her group's server: ${hers.status} ${JSON.stringify(hers.body?.data ?? hers.body?.error).slice(0, 300)}`);
    });

    // ── Workflows (secaudit 2026-09, A6-4) ──
    // A workflow is this node's own automation, stored and run under an account of this node. A
    // visitor has no account here, so saving or starting one is refused at the door, whatever words
    // the peer granted, before the body is read.
    await test('A visitor cannot save or start a workflow here, whatever its scopes; the owner reaches the door', async () => {
        const id = `vn-wf-${stamp}`;
        for (const [who, token] of [['the visitor named like the owner', visitorToken], ['the control visitor', strangerToken]] as const) {
            const save = await json(`/v1/workflows/${id}`, as(token, { method: 'PUT', body: JSON.stringify({}) }));
            assert(save.status === 403 && save.body?.error?.code === 'FORBIDDEN',
                `${who} reached the workflow save door: ${save.status} ${JSON.stringify(save.body?.error ?? save.body?.data).slice(0, 200)}`);
            const start = await json(`/v1/workflows/${id}/run`, as(token, { method: 'POST', body: JSON.stringify({}) }));
            assert(start.status === 403 && start.body?.error?.code === 'FORBIDDEN',
                `${who} reached the workflow start door: ${start.status} ${JSON.stringify(start.body?.error ?? start.body?.data).slice(0, 200)}`);
        }
        // Positive control: the owner in person passes the door, and meets the body check behind it.
        const own = await json(`/v1/workflows/${id}`, as(alice.token, { method: 'PUT', body: JSON.stringify({}) }));
        assert(own.status === 400, `positive control: the owner's empty save is refused for its body, not at the door: ${own.status} ${JSON.stringify(own.body?.error).slice(0, 200)}`);
    });

    // Decision 13a of 2026-11-05 (verb parity): DELETE takes the same refusal as PUT. A visitor's
    // owner is not an account here, so the delete named the account `<visitor>@<this node>`.
    await test('A visitor cannot delete a workflow here either; the owner reaches the delete', async () => {
        const id = `vn-wf-del-${stamp}`;
        for (const [who, token] of [['the visitor named like the owner', visitorToken], ['the control visitor', strangerToken]] as const) {
            const del = await json(`/v1/workflows/${id}`, as(token, { method: 'DELETE' }));
            assert(del.status === 403 && del.body?.error?.code === 'FORBIDDEN',
                `${who} reached the workflow delete: ${del.status} ${JSON.stringify(del.body?.error ?? del.body?.data).slice(0, 200)}`);
        }
        // Positive control: the owner in person passes, and is told there is no such workflow.
        const own = await json(`/v1/workflows/${id}`, as(alice.token, { method: 'DELETE' }));
        assert(own.status === 404, `positive control: the owner's delete of a missing workflow answers 404: ${own.status} ${JSON.stringify(own.body?.error).slice(0, 200)}`);
    });

    // ── An identity cut to an account name (secaudit 2026-09, F-1 as a class) ──
    // Each case below reaches code that took a whole identity and cut it at the '@'. The session names
    // the visitor correctly; these ask whether anything behind the door turns that name back into
    // the local namesake's.

    await test('An owner-visibility record: the owner\'s agent reads it, a visitor named like her does not', async () => {
        const key = `vn.ownervis.${stamp}`;
        const w = await json('/v1/memory', as(alice.token, { method: 'POST', body: JSON.stringify({ key, value: { note: `alice-ownervis-${stamp}` }, visibility: 'owner' }) }));
        assert(w.status === 201, `setup: the namesake's owner-visibility record: ${w.status} ${JSON.stringify(w.body?.error)}`);
        const path = `/v1/memory/${encodeURIComponent(alice.ghii)}/${key}`;
        for (const [who, token] of [['the visitor named like the owner', visitorToken], ['the control visitor', strangerToken]] as const) {
            const r = await json(path, as(token));
            // 2026-12-11: was 403; a refused read is the 404 of a missing key (f-2026-11-26-public-memory-read-private-record-existence).
            assert(r.status === 404 && !JSON.stringify(r.body ?? '').includes(`alice-ownervis-${stamp}`),
                `${who} read the owner's owner-visibility record: ${r.status} ${JSON.stringify(r.body?.data ?? r.body?.error).slice(0, 200)}`);
        }
        // Positive control: an agent of the same owner is who owner visibility is for.
        const made = await json('/v1/agents', as(alice.token, { method: 'POST', body: JSON.stringify({ name: `vnagent${stamp}`.slice(0, 40), owner: namesake, capabilities: ['memory'] }) }));
        assert(made.status === 201, `setup: the namesake's agent: ${made.status} ${JSON.stringify(made.body?.error)}`);
        const gaii = made.body.data.agent.gaii as string;
        const ts = new Date().toISOString();
        const tok = await json('/v1/auth/token', { method: 'POST', body: JSON.stringify({ gaii, timestamp: ts, signature: await signMsg(made.body.data.private_key, gaii + ts) }) });
        assert(tok.status === 200, `setup: the agent's token: ${tok.status} ${JSON.stringify(tok.body?.error)}`);
        const byAgent = await json(path, as(tok.body.data.token as string));
        assert(byAgent.status === 200 && JSON.stringify(byAgent.body.data ?? '').includes(`alice-ownervis-${stamp}`),
            `positive control: the owner's own agent reads it: ${byAgent.status} ${JSON.stringify(byAgent.body?.error)}`);
    });

    await test('The owner\'s private learned pitfalls are hers: a visitor named like her lists its own, not hers', async () => {
        const title = `vn pitfall ${stamp}`;
        const w = await json('/v1/appdev/pitfalls/learned', as(alice.token, { method: 'POST', body: JSON.stringify({
            model: 'e2e-model', category: 'visitors', title, symptom: 'A symptom only she knows.', resolution: 'A resolution only she knows.',
        }) }));
        assert(w.status === 201, `setup: the namesake's private learned pitfall: ${w.status} ${JSON.stringify(w.body?.error)}`);
        for (const [who, token] of [['the visitor named like the owner', visitorToken], ['the control visitor', strangerToken]] as const) {
            const r = await json('/v1/appdev/pitfalls/learned', as(token));
            assert(r.status === 200, `${who}'s own list answers: ${r.status} ${JSON.stringify(r.body?.error)}`);
            assert(!JSON.stringify(r.body.data ?? '').includes(title), `${who} was shown the owner's private pitfall: ${JSON.stringify(r.body.data).slice(0, 300)}`);
        }
        const hers = await json('/v1/appdev/pitfalls/learned', as(alice.token));
        assert(hers.status === 200 && JSON.stringify(hers.body.data ?? '').includes(title), `positive control: the owner lists her own: ${hers.status}`);
    });

    await test('A visitor named like the organism\'s owner cannot write into it; she can', async () => {
        const key = `organism.${organismId}.shared.vn-${stamp}`;
        for (const [who, token] of [['the visitor named like the owner', visitorToken], ['the control visitor', strangerToken]] as const) {
            const r = await json('/v1/memory', as(token, { method: 'POST', body: JSON.stringify({ key, value: { by: who }, visibility: 'private' }) }));
            assert(r.status === 403, `${who} wrote into the owner's organism: ${r.status} ${JSON.stringify(r.body?.error ?? r.body?.data).slice(0, 200)}`);
        }
        const own = await json('/v1/memory', as(alice.token, { method: 'POST', body: JSON.stringify({ key, value: { by: 'the owner' }, visibility: 'private' }) }));
        assert(own.status === 201, `positive control: the owner writes into her organism: ${own.status} ${JSON.stringify(own.body?.error)}`);
        // Rule 2b: the record holds the owner's write and neither refused visitor's.
        const read = await json(`/v1/memory/${encodeURIComponent(key)}`, as(alice.token, {}));
        assert(read.status === 200 && read.body.data?.value?.by === 'the owner', `the owner reads her record: ${read.status} ${JSON.stringify(read.body?.data?.value ?? read.body?.error)}`);
    });

    await test('An app segment named like a visitor finds no app of the local namesake', async () => {
        const filename = `vn-${stamp}.html`;
        const app = await json('/v1/apps', as(alice.token, { method: 'POST', body: JSON.stringify({
            filename, name: 'The namesake\'s app', description: 'For the app doors', category: 'utility',
            content: Buffer.from('<!DOCTYPE html><html><body>the local alice</body></html>').toString('base64'),
        }) }));
        assert(app.status === 201, `setup: the namesake's app: ${app.status} ${JSON.stringify(app.body?.error)}`);
        for (const [name, token] of [[namesake, visitorToken], [strangerName, strangerToken]] as const) {
            const r = await json(`/v1/apps/${encodeURIComponent(`${name}@${homeNodeId}`)}/${filename}/screenshot`, as(token, { method: 'POST', body: JSON.stringify({}) }));
            assert(r.status === 404, `the segment ${name}@<home> reached the namesake's app: ${r.status} ${JSON.stringify(r.body?.error).slice(0, 200)}`);
        }
        const own = await json(`/v1/apps/${namesake}/${filename}/screenshot`, as(alice.token, { method: 'POST', body: JSON.stringify({}) }));
        assert(own.status === 400, `positive control: the owner reaches her own app and meets the body check: ${own.status} ${JSON.stringify(own.body?.error).slice(0, 200)}`);
    });

    // The member screens of the served libraries offer a person of another node by the full identity
    // and one of this node by the bare name; the roster keeps the two apart.
    await test('A role in an app reaches the person it names: the full identity is the visitor, the bare name the local account', async () => {
        const filename = `vn-roster-${stamp}.html`;
        const app = await json('/v1/apps', as(operator.token, { method: 'POST', body: JSON.stringify({
            filename, name: 'An app with members', description: 'For the roster', category: 'utility',
            content: Buffer.from('<!DOCTYPE html><html><body>roster</body></html>').toString('base64'),
        }) }));
        assert(app.status === 201, `setup: the operator's app: ${app.status} ${JSON.stringify(app.body?.error)}`);
        const roster = `/v1/apps/${operatorName}/${filename}/members`;
        const roleOf = async (token: string) => {
            const r = await json(`${roster}/me`, as(token));
            assert(r.status === 200, `me: ${r.status} ${JSON.stringify(r.body?.error)}`);
            return r.body.data.member?.role ?? null;
        };
        const visitor = `${namesake}@${homeNodeId}`;
        const give = await json(roster, as(operator.token, { method: 'POST', body: JSON.stringify({ account: visitor, role: 'editor' }) }));
        assert(give.status === 201 && give.body.data.member.owner === visitor, `approve the visitor: ${give.status} ${JSON.stringify(give.body?.data?.member ?? give.body?.error)}`);
        assert(await roleOf(visitorToken) === 'editor', 'the visitor holds the role');
        assert(await roleOf(alice.token) === null, 'the local account with the same name holds no role');
        const local = await json(roster, as(operator.token, { method: 'POST', body: JSON.stringify({ account: namesake, role: 'reader' }) }));
        assert(local.status === 201 && local.body.data.member.owner === namesake, `approve the local account: ${local.status} ${JSON.stringify(local.body?.error)}`);
        assert(await roleOf(alice.token) === 'reader' && await roleOf(visitorToken) === 'editor', 'each holds their own role');
    });

    await test('The owner\'s priced extension is free to her, and charged to a visitor named like her', async () => {
        const ext = `vnpaid${stamp}`.slice(0, 40);
        const manifest = JSON.stringify({
            metadata: { name: ext, version: '1.0.0', description: 'visitor names e2e', author: 'e2e' },
            actions: [
                { id: 'paidcall', method: 'POST', path: '/paidcall', script: 'echo', tollMorsels: 5 },
                { id: 'tollcall', method: 'POST', path: '/tollcall', script: 'echo', tollMorsels: 2 },
            ],
            config: { public_access: { default: true } },
            limits: { timeout_ms: 5000, max_api_calls: 1 },
        });
        const scripts = { echo: 'export default async function(ctx, input){ return { echo: input }; }' };
        const inst = await json('/v1/extensions', as(alice.token, { method: 'POST', body: JSON.stringify({ manifest, scripts }) }));
        assert(inst.status === 201, `setup: install ${inst.status}: ${JSON.stringify(inst.body?.error)}`);
        const act = await json(`/v1/extensions/${ext}/activate`, as(alice.token, { method: 'POST' }));
        assert(act.status === 200, `setup: activate ${act.status}: ${JSON.stringify(act.body?.error)}`);

        const said = (r: { body: any }) => String(JSON.stringify(r.body?.error ?? r.body?.data ?? r.body)).slice(0, 200);
        for (const action of ['paidcall', 'tollcall']) {
            const call = (token: string) => json(`/v1/ext/${ext}/${action}`, as(token, { method: 'POST', body: JSON.stringify({ hi: 1 }) }));
            const control = await call(strangerToken);
            assert(control.status === 402, `the control visitor pays for ${action}: ${control.status} ${said(control)}`);
            const namesakeVisitor = await call(visitorToken);
            assert(namesakeVisitor.status === control.status,
                `${action} answered the visitor named like the owner ${namesakeVisitor.status} ${said(namesakeVisitor)}, and the control ${control.status}`);
            const own = await call(alice.token);
            assert(own.status === 200, `positive control: the owner calls her own ${action} free: ${own.status} ${said(own)}`);
        }
    });
}

try {
    await run();
} finally {
    if (home) await new Promise<void>(r => home!.close(() => r()));
}
console.log(`\n${passed} passed, ${failed} failed, ${passed + failed} total\n`);
if (failed > 0) process.exit(1);
