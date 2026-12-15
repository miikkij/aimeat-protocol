/**
 * @file e2e-package-repository.ts
 * @description A package repository and a customer node, both real, in one process (install packages,
 *   phase 3). The repository serves a PRIVATE package only to the node it is entitled to, on that
 *   node's signed request; the customer pulls it, installs it managed, and the update check brings
 *   a newer version in by itself; when the entitlement's updates end, the install stays and gets
 *   nothing newer.
 * @structure
 *   - Setup: boot R (repository) and C (customer), an owner each, each the other's active peer
 *   - Phase 1: before the entitlement: not listed, not served, not pulled
 *   - Phase 2: the entitlement: listed, pulled, installed managed with auto-update on
 *   - Phase 3: refusals: a forged signature, an unsigned read, the repository role off
 *   - Phase 3b: a grant is bound to the node's key: a grant without a key for a node that is not a
 *     peer is refused; an id another author registers later (c1) or after a peer removal (c2) gets
 *     nothing; a rebind and a signed key rotation keep the right node served
 *   - Phase 4: a newer version arrives and is applied by the update check
 *   - Phase 5: auto-update off reports instead of updating; the updates end
 *   - Phase 8: aimeat_package_repository and aimeat_package_pull over C's node MCP
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=package-repository
 * @version-history
 *   2026-12-15 — Rule 2b: C's version list of its copy is read before and after the pull refused with the
 *     repository role off and the refused beta pull on the stable channel.
 *   2026-12-14 — Phase 8: C's agent lists R's entitled package with aimeat_package_repository and pulls it with
 *     aimeat_package_pull; C's owner reads it on C's versions route; an agent without packages:write is refused
 *     both and nothing lands (Rule 2b, stub scan batch A).
 *   v1.2.0 — 2026-11-28 — Phase 3b: a grant is bound to the node's key; c1 and c2 of the secaudit2026nov26
 *     check are refused (GRANT_KEY_MISMATCH), a grant without a key to a node that is not a peer is
 *     refused (NODE_KEY_REQUIRED), and a rebind and a key rotation move the grants.
 *   v1.1.1 — 2026-10-23 — setupOwner uses setupOperator (a password and the password sign-in); POST
 *     /v1/admin/setup/token answers 410 from 4.0.0 (secaudit2026oct22).
 *   2026-10-16 —The node(s) this suite starts follow the run's backend (test/helpers/own-node-db.ts); they were SQLite on both runs (QA audit P1-02).
 *   v1.1.0 — 2026-10-02 — A note-only grant keeps the date; Phase 7: the author quota counts package
 *     groups that are not archived (package sale design, phase 1).
 *   v1.0.0 — 2026-09-28 — Initial (install packages, phase 3).
 */

import * as ed from '@noble/ed25519';
import { createHash, randomBytes } from 'node:crypto';
import { createServer as createHttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createServer } from '../src/server.js';
import { loadConfig } from '../src/config.js';
import { generateKeyPair, sign } from '../src/auth/keypair.js';
import type { AimeatConfig } from '../src/config.js';
import type { Server } from 'node:http';
import { ownNodeDb } from './helpers/own-node-db.js';
import { setupOperator, registerOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool } from './helpers/mcp-session.js';

ed.hashes.sha512 = (m: Uint8Array) => new Uint8Array(createHash('sha512').update(m).digest());

let passed = 0;
let failed = 0;

async function test(name: string, fn: () => Promise<void>) {
    try { await fn(); passed++; console.log(`  ✅ ${name}`); }
    catch (err: any) { failed++; console.error(`  ❌ ${name}: ${err.message}`); }
}
function assert(cond: boolean, msg: string) { if (!cond) throw new Error(msg); }

interface NodeState {
    server: Server; config: AimeatConfig; baseUrl: string; nodeId: string; adminPw: string;
    ownerName: string; ownerToken: string;
    json: (p: string, o?: RequestInit) => Promise<{ status: number; body: any }>;
}

function makeJson(baseUrl: string) {
    return async (path: string, opts: RequestInit = {}) => {
        const res = await fetch(`${baseUrl}${path}`, { ...opts, headers: { 'Content-Type': 'application/json', ...opts.headers } });
        const ct = res.headers.get('content-type') ?? '';
        const body = ct.includes('json') ? await res.json() as any : { _raw: await res.text() };
        return { status: res.status, body };
    };
}

async function bootNode(port: number, nodeId: string, repository: boolean): Promise<NodeState> {
    const adminPw = randomBytes(16).toString('base64url');
    process.env.AIMEAT_PORT = String(port);
    process.env.AIMEAT_DEV_MODE = 'true';
    process.env.AIMEAT_TEST_MODE = 'true';
    process.env.AIMEAT_ADMIN_PASSWORD = adminPw;
    process.env.AIMEAT_NODE_ID = nodeId;
    process.env.AIMEAT_BASE_URL = `http://127.0.0.1:${port}`;

    const { config } = loadConfig({});
    config.port = port;
    config.nodeId = nodeId;
    config.baseUrl = `http://127.0.0.1:${port}`;
    config.devMode = true;
    config.testMode = true;
    config.adminPassword = adminPw;
    Object.assign(config, (await ownNodeDb(String(port), { memory: true })).config);
    config.packagesEnabled = true;
    config.packageFederationEnabled = true;
    config.packageCreateRole = 'owner';
    config.packageRepository = repository;

    const { app } = await createServer(config);
    const server = await new Promise<Server>((resolve) => { const s = app.listen(port, '127.0.0.1', () => resolve(s)); });
    return { server, config, baseUrl: `http://127.0.0.1:${port}`, nodeId, adminPw, ownerName: '', ownerToken: '', json: makeJson(`http://127.0.0.1:${port}`) };
}

async function setupOwner(node: NodeState, ownerName: string): Promise<void> {
    const op = await setupOperator(node.baseUrl, node.adminPw, ownerName);
    node.ownerName = ownerName;
    node.ownerToken = op.token;
}

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

async function peer(from: NodeState, to: NodeState): Promise<void> {
    const card = await to.json('/.well-known/aimeat');
    const key = card.body.data?.public_key;
    assert(typeof key === 'string' && key.length > 0, `${to.nodeId} publishes a key`);
    const add = await from.json('/v1/federation/peers', {
        method: 'POST', headers: auth(from.ownerToken), body: JSON.stringify({ node_id: to.nodeId, url: to.baseUrl, public_key: key }),
    });
    assert(add.status === 201, `add peer: ${add.status} ${JSON.stringify(add.body)}`);
    const act = await from.json(`/v1/federation/peers/${encodeURIComponent(to.nodeId)}`, {
        method: 'PUT', headers: auth(from.ownerToken), body: JSON.stringify({ status: 'active', share_catalogue: true }),
    });
    assert(act.status === 200, `activate: ${act.status} ${JSON.stringify(act.body)}`);
}

console.log('\n=== AIMEAT Package Repository E2E ===\n');

let R: NodeState;
let C: NodeState;
const ts = Date.now() % 1000000;
const PKG = `repopack${ts}`;
let groupOnR = '';
let localGroup = '';
let instanceId = '';

const component = (v: string) => ({ id: 'csm-core', type: 'csm', label: 'Core', content: JSON.stringify({ fields: ['a'], v }), dependencies: [] });

async function publishVersion(v: string, status = 'published'): Promise<string> {
    await new Promise((r) => setTimeout(r, 1100));
    const r = await R.json(`/v1/packages/${encodeURIComponent(groupOnR)}/versions`, {
        method: 'POST', headers: auth(R.ownerToken),
        body: JSON.stringify({ changelog: v, status, visibility: 'private', components: [component(v)] }),
    });
    assert(r.status === 201, `version ${v}: ${r.status} ${JSON.stringify(r.body)}`);
    return r.body.data.version as string;
}

console.log('Setup');

await test('Boot R (repository) and C (customer), an owner each, each the other\'s active peer', async () => {
    // 28731-28732: clear of the 4025x-4029x band thirty-odd suites hardcode, and of 28701/28702.
    R = await bootNode(28731, `aimeat-test-001-repo${ts}`, true);
    C = await bootNode(28732, `aimeat-test-001-cust${ts}`, false);
    await setupOwner(R, `repo${ts}`);
    await setupOwner(C, `cust${ts}`);
    await peer(C, R);
    await peer(R, C);
    assert(R.config.packageRepository === true && C.config.packageRepository === false, 'R holds the repository role and C does not');
});

await test('R publishes a private package', async () => {
    const r = await R.json('/v1/packages', {
        method: 'POST', headers: auth(R.ownerToken),
        body: JSON.stringify({ name: PKG, description: 'Sold to customers', category: 'utility', visibility: 'private', components: [component('v1')] }),
    });
    assert(r.status === 201 && r.body.data.status === 'published' && r.body.data.visibility === 'private', `publish: ${r.status} ${JSON.stringify(r.body)}`);
    groupOnR = r.body.data.packageGroupId;
    localGroup = `${PKG}::${C.ownerName}`;
});

console.log('\nPhase 1 — Before the entitlement');

await test('C\'s listing of R does not carry the private package', async () => {
    const r = await C.json(`/v1/federation/peers/${encodeURIComponent(R.nodeId)}/packages`, { headers: auth(C.ownerToken) });
    assert(r.status === 200, `listing: ${r.status} ${JSON.stringify(r.body)}`);
    assert(!(r.body.data.packages as any[]).some((p) => p.group_id === groupOnR), 'not listed');
});

await test('C cannot pull it', async () => {
    const r = await C.json('/v1/federation/packages/pull', {
        method: 'POST', headers: auth(C.ownerToken), body: JSON.stringify({ group_id: groupOnR, node_id: R.nodeId }),
    });
    assert(r.status === 404, `expected 404, got ${r.status} ${JSON.stringify(r.body)}`);
});

console.log('\nPhase 2 — The entitlement');

await test('A stranger cannot grant entitlements to R\'s package; R\'s author can', async () => {
    const other = await C.json(`/v1/packages/${encodeURIComponent(groupOnR)}/entitlements/${C.nodeId}`, {
        method: 'PUT', headers: auth(C.ownerToken), body: JSON.stringify({}),
    });
    assert(other.status === 404, `on C there is no such package: ${other.status}`);
    const g = await R.json(`/v1/packages/${encodeURIComponent(groupOnR)}/entitlements/${C.nodeId}`, {
        method: 'PUT', headers: auth(R.ownerToken), body: JSON.stringify({ note: 'order 1' }),
    });
    assert(g.status === 200 && g.body.data.entitlement.updatesUntil === null && g.body.data.repository_role === true, `grant: ${g.status} ${JSON.stringify(g.body)}`);
    const list = await R.json(`/v1/packages/${encodeURIComponent(groupOnR)}/entitlements`, { headers: auth(R.ownerToken) });
    assert(list.body.data.entitlements.length === 1 && list.body.data.entitlements[0].nodeId === C.nodeId, `list: ${JSON.stringify(list.body)}`);
});

await test('C\'s listing now carries it, with updates running', async () => {
    const r = await C.json(`/v1/federation/peers/${encodeURIComponent(R.nodeId)}/packages`, { headers: auth(C.ownerToken) });
    const row = (r.body.data.packages as any[]).find((p) => p.group_id === groupOnR);
    assert(!!row && row.visibility === 'private' && row.updates_until === null, `row: ${JSON.stringify(row)}`);
});

await test('C pulls it and installs it managed, with auto-update on', async () => {
    const pull = await C.json('/v1/federation/packages/pull', {
        method: 'POST', headers: auth(C.ownerToken), body: JSON.stringify({ group_id: groupOnR, node_id: R.nodeId }),
    });
    assert(pull.status === 201 && pull.body.data.applied === true, `pull: ${pull.status} ${JSON.stringify(pull.body)}`);
    const inst = await C.json(`/v1/packages/${encodeURIComponent(localGroup)}/install`, {
        method: 'POST', headers: auth(C.ownerToken), body: JSON.stringify({ label: 'Bought', mode: 'managed' }),
    });
    assert(inst.status === 201 && inst.body.data.mode === 'managed' && inst.body.data.autoUpdate === true, `install: ${inst.status} ${JSON.stringify(inst.body)}`);
    instanceId = inst.body.data.id;
});

/** C's own copy of the package, as C's owner reads its version list: a refused pull leaves it as it was. */
const localVersions = async () => JSON.stringify((await C.json(`/v1/packages/${encodeURIComponent(localGroup)}/versions`, { headers: auth(C.ownerToken) })).body.data?.versions);

console.log('\nPhase 3 — Refusals');

await test('An unsigned read of the private package answers 404', async () => {
    const res = await fetch(`${R.baseUrl}/v1/packages/${encodeURIComponent(groupOnR)}/export`);
    assert(res.status === 404, `expected 404, got ${res.status}`);
});

await test('A request naming C but signed with another key answers 401', async () => {
    const forged = await generateKeyPair();
    const timestamp = new Date().toISOString();
    const nonce = randomBytes(16).toString('hex');
    const signature = await sign(forged.privateKey, JSON.stringify({ source_node: C.nodeId, timestamp, purpose: 'package', group_id: groupOnR, audience: R.nodeId, nonce }));
    const res = await fetch(`${R.baseUrl}/v1/packages/${encodeURIComponent(groupOnR)}/export`, {
        headers: { 'x-source-node': C.nodeId, 'x-timestamp': timestamp, 'x-audience': R.nodeId, 'x-nonce': nonce, 'x-signature': signature },
    });
    assert(res.status === 401, `expected 401, got ${res.status}`);
});

await test('With the repository role off, even the entitled node is not served', async () => {
    R.config.packageRepository = false;
    try {
        const before = await localVersions();
        const r = await C.json('/v1/federation/packages/pull', {
            method: 'POST', headers: auth(C.ownerToken), body: JSON.stringify({ group_id: groupOnR, node_id: R.nodeId }),
        });
        assert(r.status === 404, `expected 404, got ${r.status} ${JSON.stringify(r.body)}`);
        assert(await localVersions() === before, 'the refused pull changed C\'s copy');
    } finally {
        R.config.packageRepository = true;
    }
});

console.log('\nPhase 3b — A grant is bound to the node\'s key (secaudit2026nov26)');

// A node someone else runs: a card at a local address that says it is `card.nodeId` with
// `card.publicKey`, or answers 503 while `card` is null. The key pairs are the test's, so it signs.
let card: { nodeId: string; publicKey: string } | null = null;
const cardServer = createHttpServer((req, res) => {
    if (req.url === '/.well-known/aimeat' && card) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, data: { node_id: card.nodeId, protocol: 'aimeat', public_key: card.publicKey } }));
        return;
    }
    res.writeHead(503); res.end();
});
const cardUrl = await new Promise<string>(r => cardServer.listen(0, '127.0.0.1', () => r(`http://127.0.0.1:${(cardServer.address() as AddressInfo).port}`)));

/** Headers that sign a package request for `groupId` as `nodeId` with `keys`, to R. */
async function signedAs(nodeId: string, keys: { privateKey: string }, groupId: string): Promise<Record<string, string>> {
    const timestamp = new Date().toISOString();
    const nonce = randomBytes(16).toString('hex');
    const signature = await sign(keys.privateKey, JSON.stringify({ source_node: nodeId, timestamp, purpose: 'package', group_id: groupId, audience: R.nodeId, nonce }));
    return { 'x-source-node': nodeId, 'x-timestamp': timestamp, 'x-audience': R.nodeId, 'x-nonce': nonce, 'x-signature': signature };
}
const pullAs = async (nodeId: string, keys: { privateKey: string }) => {
    const res = await fetch(`${R.baseUrl}/v1/packages/${encodeURIComponent(groupOnR)}/export`, { headers: await signedAs(nodeId, keys, groupOnR) });
    const body = res.headers.get('content-type')?.includes('json') ? await res.json() as any : null;
    return { status: res.status, code: body?.error?.code as string | undefined };
};
const grantOn = (groupId: string, nodeId: string, token: string, body: Record<string, unknown>) =>
    R.json(`/v1/packages/${encodeURIComponent(groupId)}/entitlements/${nodeId}`, { method: 'PUT', headers: auth(token), body: JSON.stringify(body) });
const rowOf = async (nodeId: string) => {
    const list = await R.json(`/v1/packages/${encodeURIComponent(groupOnR)}/entitlements`, { headers: auth(R.ownerToken) });
    return (list.body.data.entitlements as any[]).find(e => e.nodeId === nodeId);
};

let bob = { name: '', token: '' };
let bobGroup = '';
const N1 = `aimeat-test-001-stand1${ts}`;
const N2 = `aimeat-test-001-stand2${ts}`;
let keyA2: { publicKey: string; privateKey: string };
let keyC: { publicKey: string; privateKey: string };
let keyB: { publicKey: string; privateKey: string };

await test('Setup: another plain owner of R has a private package of their own', async () => {
    const o = await registerOwner(R.baseUrl, `bob${ts}`);
    bob = { name: o.name, token: o.token };
    const r = await R.json('/v1/packages', {
        method: 'POST', headers: auth(bob.token),
        body: JSON.stringify({ name: `${PKG}bob`, description: 'Another author\'s package', category: 'utility', visibility: 'private', components: [component('bob1')] }),
    });
    assert(r.status === 201, `bob's package: ${r.status} ${JSON.stringify(r.body)}`);
    bobGroup = r.body.data.packageGroupId;
    keyC = await generateKeyPair();
});

await test('A grant to a node id that is not a peer, without its key, is refused NODE_KEY_REQUIRED', async () => {
    const g = await grantOn(groupOnR, N1, R.ownerToken, { note: 'before the node registered' });
    assert(g.status === 400 && g.body.error?.code === 'NODE_KEY_REQUIRED' && String(g.body.error?.message).includes('public_key'),
        `a grant bound to no key: ${g.status} ${JSON.stringify(g.body)}`);
    assert(!await rowOf(N1), 'nothing was granted');
});

await test('c1: an id another author registers under its own key after the grant gets nothing of the first author\'s package', async () => {
    const keyA = await generateKeyPair();
    card = null;   // the node is not up yet: the registration waits
    const g = await grantOn(groupOnR, N1, R.ownerToken, { note: 'order 9', node: { url: cardUrl, public_key: keyA.publicKey } });
    assert(g.status === 200 && g.body.data.peer_pending === true && g.body.data.entitlement.nodeKey === keyA.publicKey, `grant with the key: ${g.status} ${JSON.stringify(g.body)}`);
    // The waiting registration is cleared (it expires, or the operator deletes it), and another author
    // registers the id under key C at a card it controls, granting its own package.
    const del = await R.json(`/v1/federation/peers/${N1}`, { method: 'DELETE', headers: auth(R.ownerToken) });
    assert(del.status === 200 && del.body.data.pending_deleted === true, `clear the waiting registration: ${del.status} ${JSON.stringify(del.body)}`);
    card = { nodeId: N1, publicKey: keyC.publicKey };
    const other = await grantOn(bobGroup, N1, bob.token, { node: { url: cardUrl, public_key: keyC.publicKey } });
    assert(other.status === 200 && other.body.data.peer_registered === true, `bob registers the id: ${other.status} ${JSON.stringify(other.body)}`);
    const pull = await pullAs(N1, keyC);
    assert(pull.status === 403 && pull.code === 'GRANT_KEY_MISMATCH', `the first author's package went to key C: ${JSON.stringify(pull)}`);
    const listing = await fetch(`${R.baseUrl}/v1/federation/packages`, { headers: await signedAs(N1, keyC, '*') }).then(r => r.json()) as any;
    const groups = (listing.data?.packages ?? []).map((p: any) => p.group_id);
    assert(!groups.includes(groupOnR) && groups.includes(bobGroup), `the listing under key C: ${JSON.stringify(groups)}`);
    const row = await rowOf(N1);
    assert(row?.keyState === 'needs_rebind' && row?.needsRebind === true, `the author sees the grant needs a rebind: ${JSON.stringify(row)}`);
});

await test('c2: after a peer removal, another author registers the id under its key and gets nothing', async () => {
    keyA2 = await generateKeyPair();
    card = { nodeId: N2, publicKey: keyA2.publicKey };
    const g = await grantOn(groupOnR, N2, R.ownerToken, { note: 'order 10', node: { url: cardUrl, public_key: keyA2.publicKey } });
    assert(g.status === 200 && g.body.data.peer_registered === true, `grant: ${g.status} ${JSON.stringify(g.body)}`);
    const own = await pullAs(N2, keyA2);
    assert(own.status === 200, `the granted node pulls: ${JSON.stringify(own)}`);
    const del = await R.json(`/v1/federation/peers/${N2}?emergency=true&reason=e2e`, { method: 'DELETE', headers: auth(R.ownerToken) });
    assert(del.status === 200 && del.body.data.deleted === true, `remove the peer: ${del.status} ${JSON.stringify(del.body)}`);
    card = { nodeId: N2, publicKey: keyC.publicKey };
    const other = await grantOn(bobGroup, N2, bob.token, { node: { url: cardUrl, public_key: keyC.publicKey } });
    assert(other.status === 200 && other.body.data.peer_registered === true, `bob registers the freed id: ${other.status} ${JSON.stringify(other.body)}`);
    const pull = await pullAs(N2, keyC);
    assert(pull.status === 403 && pull.code === 'GRANT_KEY_MISMATCH', `the first author's package went to key C: ${JSON.stringify(pull)}`);
    const row = await rowOf(N2);
    assert(row?.nodeKey === keyA2.publicKey && row?.needsRebind === true, `the grant keeps its key and says so: ${JSON.stringify(row)}`);
});

await test('A rebind binds a rebuilt node\'s grants to its new key in one call, and registers it', async () => {
    // N2 was rebuilt with key B. The operator removes the registration under C, then the author rebinds.
    keyB = await generateKeyPair();
    const del = await R.json(`/v1/federation/peers/${N2}?emergency=true&reason=e2e`, { method: 'DELETE', headers: auth(R.ownerToken) });
    assert(del.status === 200, `remove C's registration: ${del.status}`);
    card = { nodeId: N2, publicKey: keyB.publicKey };
    // An owner who holds no grant of the node rebinds nothing.
    const carol = await registerOwner(R.baseUrl, `carol${ts}`);
    const stranger = await R.json(`/v1/package-entitlements/${N2}/rebind`, { method: 'POST', headers: auth(carol.token), body: JSON.stringify({ public_key: keyB.publicKey }) });
    assert(stranger.status === 404 && stranger.body.error?.code === 'NOT_FOUND', `a stranger rebinds nothing: ${stranger.status} ${JSON.stringify(stranger.body)}`);
    const r = await R.json(`/v1/package-entitlements/${N2}/rebind`, { method: 'POST', headers: auth(R.ownerToken), body: JSON.stringify({ public_key: keyB.publicKey, url: cardUrl }) });
    assert(r.status === 200 && (r.body.data.rebound as string[]).includes(groupOnR) && r.body.data.peer_registered === true && r.body.data.peer_key === 'matches',
        `rebind: ${r.status} ${JSON.stringify(r.body)}`);
    const pull = await pullAs(N2, keyB);
    assert(pull.status === 200, `the rebuilt node pulls with its new key: ${JSON.stringify(pull)}`);
    const old = await pullAs(N2, keyA2);
    assert(old.status === 401, `the old key is not heard: ${JSON.stringify(old)}`);
});

await test('A key rotation signed with the old key moves the node\'s grants to the new key', async () => {
    const keyD = await generateKeyPair();
    const timestamp = new Date().toISOString();
    const signature = await sign(keyB.privateKey, `${N2}:${keyD.publicKey}:${timestamp}`);
    const ex = await R.json('/v1/federation/key-exchange', { method: 'POST', body: JSON.stringify({ node_id: N2, node_public_key: keyD.publicKey, timestamp, signature }) });
    assert(ex.status === 200 && ex.body.data.accepted === true, `rotation: ${ex.status} ${JSON.stringify(ex.body)}`);
    const pull = await pullAs(N2, keyD);
    assert(pull.status === 200, `the rotated node pulls: ${JSON.stringify(pull)}`);
    const row = await rowOf(N2);
    assert(row?.nodeKey === keyD.publicKey && row?.keyState === 'bound', `the grant moved: ${JSON.stringify(row)}`);
    cardServer.close();
});

console.log('\nPhase 4 — A newer version');

let v2 = '';
await test('R publishes v2; C\'s update check pulls it and updates the managed install', async () => {
    v2 = await publishVersion('v2');
    const r = await C.json('/v1/instances/check-updates', { method: 'POST', headers: auth(C.ownerToken), body: '{}' });
    assert(r.status === 200, `check: ${r.status} ${JSON.stringify(r.body)}`);
    const o = (r.body.data.outcomes as any[]).find((x) => x.instance_id === instanceId);
    assert(o?.pulled === true && o?.result === 'updated', `outcome: ${JSON.stringify(o)}`);
    const inst = await C.json(`/v1/instances/${instanceId}`, { headers: auth(C.ownerToken) });
    assert(inst.body.data.packageVersion === o.latest, `the install is on the newest local version: ${inst.body.data.packageVersion} vs ${o.latest}`);
});

await test('A second check finds nothing new', async () => {
    const r = await C.json('/v1/instances/check-updates', { method: 'POST', headers: auth(C.ownerToken), body: '{}' });
    const o = (r.body.data.outcomes as any[]).find((x) => x.instance_id === instanceId);
    assert(o?.pulled === false && o?.result === 'current', `outcome: ${JSON.stringify(o)}`);
});

console.log('\nPhase 5 — Auto-update off, then the updates end');

await test('With auto-update off, a newer version is reported ready and the install stays', async () => {
    const off = await C.json(`/v1/instances/${instanceId}`, { method: 'PATCH', headers: auth(C.ownerToken), body: JSON.stringify({ auto_update: false }) });
    assert(off.status === 200 && off.body.data.autoUpdate === false, `patch: ${off.status} ${JSON.stringify(off.body)}`);
    const before = (await C.json(`/v1/instances/${instanceId}`, { headers: auth(C.ownerToken) })).body.data.packageVersion;
    await publishVersion('v3');
    const r = await C.json('/v1/instances/check-updates', { method: 'POST', headers: auth(C.ownerToken), body: '{}' });
    const o = (r.body.data.outcomes as any[]).find((x) => x.instance_id === instanceId);
    assert(o?.pulled === true && o?.result === 'current' && o?.version === before && o?.latest !== before, `outcome: ${JSON.stringify(o)}`);
});

await test('When the updates end, a version made after it is not served, and the install stays', async () => {
    const until = new Date().toISOString();
    const g = await R.json(`/v1/packages/${encodeURIComponent(groupOnR)}/entitlements/${C.nodeId}`, {
        method: 'PUT', headers: auth(R.ownerToken), body: JSON.stringify({ updates_until: until }),
    });
    assert(g.status === 200 && g.body.data.entitlement.updatesUntil === until, `end: ${g.status} ${JSON.stringify(g.body)}`);
    // A grant that changes only its note keeps the date. It used to reset it to null, which turned an
    // ending subscription into updates forever (package sale design, D).
    const noteOnly = await R.json(`/v1/packages/${encodeURIComponent(groupOnR)}/entitlements/${C.nodeId}`, {
        method: 'PUT', headers: auth(R.ownerToken), body: JSON.stringify({ note: 'order 1, renamed' }),
    });
    assert(noteOnly.status === 200 && noteOnly.body.data.entitlement.updatesUntil === until, `the date stays: ${noteOnly.status} ${JSON.stringify(noteOnly.body)}`);
    await publishVersion('v4');
    // Secaudit 2026-10, PKG-12: automatic updates install later versions with nobody watching, so an
    // agent turns them on only with packages:install-code; the owner in person always may.
    const reg = await C.json('/v1/agents', { method: 'POST', headers: auth(C.ownerToken),
        body: JSON.stringify({ name: `pkgbot${Date.now() % 100000}`, owner: C.ownerName, capabilities: ['memory'], mode: 'interactive', scopes: ['packages:write', 'packages:read'] }) });
    assert(reg.status === 201, `agent: ${reg.status} ${JSON.stringify(reg.body)}`);
    const at = new Date().toISOString();
    const agentTok = await C.json('/v1/auth/token', { method: 'POST', body: JSON.stringify({ gaii: reg.body.data.agent.gaii, timestamp: at, signature: await sign(reg.body.data.private_key, reg.body.data.agent.gaii + at) }) });
    const byAgent = await C.json(`/v1/instances/${instanceId}`, { method: 'PATCH', headers: auth(agentTok.body.data.token), body: JSON.stringify({ auto_update: true }) });
    assert(byAgent.status === 403 && byAgent.body.error?.code === 'SCOPE_DENIED', `an agent without packages:install-code: ${byAgent.status} ${JSON.stringify(byAgent.body?.error)}`);
    const on = await C.json(`/v1/instances/${instanceId}`, { method: 'PATCH', headers: auth(C.ownerToken), body: JSON.stringify({ auto_update: true }) });
    assert(on.status === 200, `patch: ${on.status}`);
    const r = await C.json('/v1/instances/check-updates', { method: 'POST', headers: auth(C.ownerToken), body: '{}' });
    const o = (r.body.data.outcomes as any[]).find((x) => x.instance_id === instanceId);
    // v4 is past the end, so nothing new is pulled; the v3 that C already holds from before the end
    // is still its own, and auto-update applies it.
    assert(o?.pulled === false, `nothing past the end is pulled: ${JSON.stringify(o)}`);
    const listing = await C.json(`/v1/federation/peers/${encodeURIComponent(R.nodeId)}/packages`, { headers: auth(C.ownerToken) });
    const row = (listing.body.data.packages as any[]).find((p) => p.group_id === groupOnR);
    assert(row.updates_until === until && row.version !== undefined, `the listing shows the end: ${JSON.stringify(row)}`);
    const direct = await C.json('/v1/federation/packages/pull', {
        method: 'POST', headers: auth(C.ownerToken), body: JSON.stringify({ group_id: groupOnR, node_id: R.nodeId, version: '' }),
    });
    assert(direct.status === 200 && direct.body.data.applied === false, `a pull after the end brings nothing newer: ${direct.status} ${JSON.stringify(direct.body)}`);
    void v2;
});

console.log('\nPhase 6 — Release channels');

let v4 = '';
let v5 = '';
await test('A new grant runs the updates again; the stable channel takes the newest published version', async () => {
    const g = await R.json(`/v1/packages/${encodeURIComponent(groupOnR)}/entitlements/${C.nodeId}`, {
        method: 'PUT', headers: auth(R.ownerToken), body: JSON.stringify({ note: 'order 2', updates_until: null }),
    });
    assert(g.status === 200 && g.body.data.entitlement.updatesUntil === null && g.body.data.entitlement.channel === 'stable', `regrant: ${g.status} ${JSON.stringify(g.body)}`);
    const versions = await R.json(`/v1/packages/${encodeURIComponent(groupOnR)}/versions`, { headers: auth(R.ownerToken) });
    v4 = (versions.body.data.versions as any[]).find((x) => x.changelog === 'v4')?.version;
    assert(!!v4, `v4 on R: ${JSON.stringify(versions.body)}`);
    const r = await C.json('/v1/instances/check-updates', { method: 'POST', headers: auth(C.ownerToken), body: '{}' });
    const o = (r.body.data.outcomes as any[]).find((x) => x.instance_id === instanceId);
    assert(o?.pulled === true && o?.result === 'updated', `v4 arrives: ${JSON.stringify(o)}`);
});

await test('A beta version is not served on the stable channel, and naming it answers not found', async () => {
    v5 = await publishVersion('v5', 'beta');
    const before = await localVersions();
    const listing = await C.json(`/v1/federation/peers/${encodeURIComponent(R.nodeId)}/packages`, { headers: auth(C.ownerToken) });
    const row = (listing.body.data.packages as any[]).find((p) => p.group_id === groupOnR);
    assert(row?.version === v4 && row?.channel === 'stable', `stable lists v4: ${JSON.stringify(row)}`);
    const direct = await C.json('/v1/federation/packages/pull', {
        method: 'POST', headers: auth(C.ownerToken), body: JSON.stringify({ group_id: groupOnR, node_id: R.nodeId, version: v5 }),
    });
    assert(direct.status === 404 && direct.body.error?.code === 'NOT_FOUND', `v5 on stable: ${direct.status} ${JSON.stringify(direct.body)}`);
    assert(await localVersions() === before, 'the refused beta pull changed C\'s copy');
});

await test('An unknown channel is refused', async () => {
    const g = await R.json(`/v1/packages/${encodeURIComponent(groupOnR)}/entitlements/${C.nodeId}`, {
        method: 'PUT', headers: auth(R.ownerToken), body: JSON.stringify({ channel: 'nightly' }),
    });
    assert(g.status === 400 && g.body.error?.code === 'INVALID_INPUT', `nightly: ${g.status} ${JSON.stringify(g.body)}`);
});

await test('On the beta channel, the beta version is listed, pulled and applied', async () => {
    const g = await R.json(`/v1/packages/${encodeURIComponent(groupOnR)}/entitlements/${C.nodeId}`, {
        method: 'PUT', headers: auth(R.ownerToken), body: JSON.stringify({ channel: 'beta' }),
    });
    assert(g.status === 200 && g.body.data.entitlement.channel === 'beta', `beta grant: ${g.status} ${JSON.stringify(g.body)}`);
    const listing = await C.json(`/v1/federation/peers/${encodeURIComponent(R.nodeId)}/packages`, { headers: auth(C.ownerToken) });
    const row = (listing.body.data.packages as any[]).find((p) => p.group_id === groupOnR);
    assert(row?.version === v5 && row?.channel === 'beta', `beta lists v5: ${JSON.stringify(row)}`);
    const r = await C.json('/v1/instances/check-updates', { method: 'POST', headers: auth(C.ownerToken), body: '{}' });
    const o = (r.body.data.outcomes as any[]).find((x) => x.instance_id === instanceId);
    assert(o?.pulled === true && o?.result === 'updated', `v5 arrives: ${JSON.stringify(o)}`);
});

await test('Revoking the entitlement stops the listing and the pull', async () => {
    const del = await R.json(`/v1/packages/${encodeURIComponent(groupOnR)}/entitlements/${C.nodeId}`, { method: 'DELETE', headers: auth(R.ownerToken) });
    assert(del.status === 200, `revoke: ${del.status} ${JSON.stringify(del.body)}`);
    const r = await C.json('/v1/instances/check-updates', { method: 'POST', headers: auth(C.ownerToken), body: '{}' });
    const o = (r.body.data.outcomes as any[]).find((x) => x.instance_id === instanceId);
    // A revoked node holds no entitlement at all, so the repository answers as for a stranger: 404.
    assert(o?.result === 'error' && String(o?.detail).startsWith('NOT_FOUND'), `a revoked node gets nothing: ${JSON.stringify(o)}`);
    const inst = await C.json(`/v1/instances/${instanceId}`, { headers: auth(C.ownerToken) });
    assert(inst.status === 200 && inst.body.data.status === 'installed', 'and the install stays');
});

console.log('\nPhase 7 — The author quota counts packages, not versions');

await test('An author with one package of many versions may make a second package, and the limit counts packages', async () => {
    // R's author holds one package group with five versions. With a limit of two packages, the old
    // count of version rows refused the second package (package sale design, phase 1).
    const before = R.config.packageMaxPerAuthor;
    R.config.packageMaxPerAuthor = 2;
    try {
        const second = await R.json('/v1/packages', {
            method: 'POST', headers: auth(R.ownerToken),
            body: JSON.stringify({ name: `${PKG}b`, description: 'A second package', category: 'utility', visibility: 'private', components: [component('b1')] }),
        });
        assert(second.status === 201, `the second package: ${second.status} ${JSON.stringify(second.body)}`);
        const third = await R.json('/v1/packages', {
            method: 'POST', headers: auth(R.ownerToken),
            body: JSON.stringify({ name: `${PKG}c`, description: 'A third package', category: 'utility', visibility: 'private', components: [component('c1')] }),
        });
        assert(third.status === 413 && third.body.error?.code === 'QUOTA_EXCEEDED', `the third is over the limit: ${third.status} ${JSON.stringify(third.body)}`);
        const archive = await R.json(`/v1/packages/${encodeURIComponent(`${PKG}b::${R.ownerName}`)}`, { method: 'DELETE', headers: auth(R.ownerToken) });
        assert(archive.status === 200, `archive the second: ${archive.status} ${JSON.stringify(archive.body)}`);
        const again = await R.json('/v1/packages', {
            method: 'POST', headers: auth(R.ownerToken),
            body: JSON.stringify({ name: `${PKG}c`, description: 'A third package', category: 'utility', visibility: 'private', components: [component('c1')] }),
        });
        assert(again.status === 201, `an archived package frees its place: ${again.status} ${JSON.stringify(again.body)}`);
    } finally {
        R.config.packageMaxPerAuthor = before;
    }
});

console.log('\nPhase 8 — The same over the node MCP');

// Rule 2b, stub scan 2026-12-14: aimeat_package_repository and aimeat_package_pull run to their result on C's
// node MCP. The listing is checked against the package the test published on R; the pull is read back by C's
// owner on C's own versions route. An agent of C without packages:write is refused both, and nothing lands.
await test('Over MCP, C\'s agent lists R\'s entitled package and pulls it; C\'s owner reads it on C; an agent without packages:write is refused and nothing lands', async () => {
    const groupC = `${PKG}c::${R.ownerName}`;
    const pulledAs = `${PKG}c::${C.ownerName}`;
    const g = await R.json(`/v1/packages/${encodeURIComponent(groupC)}/entitlements/${C.nodeId}`, {
        method: 'PUT', headers: auth(R.ownerToken), body: JSON.stringify({ note: 'order 3' }),
    });
    assert(g.status === 200, `grant: ${g.status} ${JSON.stringify(g.body)}`);
    const owner = { name: C.ownerName, token: C.ownerToken };
    const localVersions = () => C.json(`/v1/packages/${encodeURIComponent(pulledAs)}/versions`, { headers: auth(C.ownerToken) });

    const reader = await makeAgent(C.baseUrl, owner, ['memory:read'], `repreader${ts}`);
    const rs = await openSession(C.baseUrl, reader.token, 'repo-reader');
    const noList = await callTool(rs, 'aimeat_package_repository', { node_id: R.nodeId });
    assert(noList.isError, `an agent without packages:write listed the repository: ${noList.text.slice(0, 200)}`);
    const noPull = await callTool(rs, 'aimeat_package_pull', { group_id: groupC, node_id: R.nodeId });
    assert(noPull.isError, `an agent without packages:write pulled: ${noPull.text.slice(0, 200)}`);
    const before = await localVersions();
    assert(before.status === 200 && before.body.data.versions.length === 0, `nothing landed on C: ${before.status} ${JSON.stringify(before.body?.data)}`);

    const buyer = await makeAgent(C.baseUrl, owner, ['packages:write', 'packages:read'], `repbuyer${ts}`);
    const bs = await openSession(C.baseUrl, buyer.token, 'repo-buyer');
    const listed = await callTool(bs, 'aimeat_package_repository', { node_id: R.nodeId });
    assert(!listed.isError, `listing: ${listed.text.slice(0, 300)}`);
    const row = (listed.data.packages as any[]).find((p) => p.group_id === groupC);
    assert(!!row && row.visibility === 'private', `the entitled package is listed as published on R: ${JSON.stringify(listed.data.packages).slice(0, 300)}`);

    const pulled = await callTool(bs, 'aimeat_package_pull', { group_id: groupC, node_id: R.nodeId });
    assert(!pulled.isError && pulled.data.applied === true, `pull: ${pulled.text.slice(0, 300)}`);
    const after = await localVersions();
    assert(after.status === 200 && (after.body.data.versions as any[]).length >= 1, `C's owner reads the pulled package on C: ${after.status} ${JSON.stringify(after.body?.data ?? after.body?.error).slice(0, 300)}`);
});

console.log('\nCleanup');
// Close and exit without awaiting: C fetched R over keep-alive (see e2e-federation-packages.ts).
try { R!.server.close(); C!.server.close(); } catch { /* the process is going away regardless */ }

console.log(`\n📊 Results: ${passed} passed, ${failed} failed`);
await new Promise<void>(r => process.stdout.write('', r));
process.exit(failed > 0 ? 1 : 0);
