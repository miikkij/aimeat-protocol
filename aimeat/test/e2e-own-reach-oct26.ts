/**
 * @file test/e2e-own-reach-oct26.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description E2E for the round-8 fixes of group memory-b (secaudit2026oct26). Each section holds the
 *   attack, which a fix refuses or answers as the main route does, beside the legitimate use of the
 *   same path, which answers the same before and after:
 *     - ROWS: a row's classification label hides the row on the page read and in its kept revisions,
 *       as it does on the single read; a reader the label admits sees all three.
 *     - MEMBERS: a private organism's roster answers 404 to a caller who is not its member, as its
 *       detail does; members, the operator and a public organism's outsiders read as before.
 *     - CREDENTIALS: no word-start query on a credential record's stored value finds it; the record is
 *       still found by its key, and an ordinary record by its value.
 *     - ANCHORS: personal-node anchors sent together leave an owner within personal_nodes.max_per_owner
 *       (the race shows on PostgreSQL); anchors one after another, a delete and a re-anchor work as before.
 *     - REVIEWS: an account that writes its own record at another account's package key does not read
 *       the operator's review of that package; the owner, the owner's agent and the operator do.
 *     - ORGANISM META: a copy of the organism manifest or the workspace registry written by an admin
 *       who has since been demoted decides neither the gate policy nor who decides an access request;
 *       the creator's copies decide as before.
 *     - LABELS: an agent without memory:read-as-owner neither changes nor learns the label of a record
 *       of its owner it may not read: its write waits as a suggestion for the person, and the answer
 *       is the label read's default; with the permission, and on records it may read, it labels as before.
 *     - THREADS: a message naming another pair's conversation lands in the sender's own pair thread, so
 *       no account writes into a thread between others and no agent reads its owner's thread through
 *       one row of its own; the agent's own thread keeps its owner's word in it, replies stay in their
 *       thread, and an agent with messages:read-as-owner reads the owner's thread.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-own-reach-oct26
 * @version-history
 *   2026-12-24 — Security review, item 50.5d: the refused review of a raise answers SCOPE_DENIED for an
 *     agent without classification:decide; it was PERSON_REQUIRED.
 *   2026-12-15 — Rule 2b: the workspace roster is read after the refused and the accepted access
 *     decision, bob reads carol's subject thread, and the import's stored and refused keys are read.
 *   v1.4.0 — 2026-12-12 — ENCODED KEYS: an organism key encoded twice meets the organism rule on GET
 *     /v1/memory/:key (F-ea48329c9c; the PUT stays refused, as it was). FILE TAGS: a tag change answers
 *     a file the classification hides from the caller as absent and changes nothing (F-75ee43c7d7).
 *     IMPORT QUOTA: an import counts the identity's memory quota (F-c3b15990c3).
 *   v1.3.0 — 2026-12-12 — THREADS: a sender who first sent the thread's id to a third person still
 *     lands in the pair thread; a subject thread continued by id stays one thread (F-ee85392514).
 *   v1.2.0 — 2026-10-27 — LABELS: an agent without the tick relays the person's rejection of a waiting
 *     lowering, which applies as before, with an answer that names no label.
 *   v1.1.0 — 2026-10-27 — LABELS: the write on a hidden record waits as a suggestion (PERSON_REVIEWS)
 *     instead of a 403, as test/unit/classification-explorer-deleted.test.ts requires.
 *   v1.0.0 — 2026-10-27 — Initial (secaudit2026oct26, round 8, group memory-b).
 */
import { createHash, randomBytes } from 'node:crypto';
import { registerOwner, type RegisteredOwner } from './helpers/owner-login.js';
import { takeOffAudienceCaps } from './helpers/classification-caps.js';
import { makeAgent, type McpAgent } from './helpers/mcp-session.js';
import { conversationIdFor } from '../src/utils/messaging.js';

const BASE = process.env.E2E_BASE ?? 'http://localhost:40251';
const stamp = Date.now() % 1_000_000;

let passed = 0, failed = 0;
async function test(name: string, fn: () => Promise<void>) {
    try { await fn(); passed++; console.log(`  ✅ ${name}`); }
    catch (err) { failed++; console.error(`  ❌ ${name}: ${(err as Error).message}`); }
}
function assert(cond: unknown, msg: string): asserts cond { if (!cond) throw new Error(msg); }

// Runtime assertions below check the HTTP contract at this untyped JSON boundary.
type Body = Record<string, any>;
async function call(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, token?: string, body?: unknown): Promise<{ status: number; body: Body }> {
    const res = await fetch(BASE + path, {
        method,
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(60_000),
    });
    const text = await res.text();
    let parsed: Body;
    try { parsed = JSON.parse(text) as Body; } catch { parsed = { _raw: text }; }
    return { status: res.status, body: parsed };
}

/** An app-grant bearer of `owner` holding `scopes`, through the real flow (as e2e-mcp-proxy.ts does). */
async function appGrant(owner: RegisteredOwner, scopes: string[]): Promise<string> {
    const filename = `reach-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.html`;
    const redirect = 'http://localhost:9933/callback';
    const verifier = randomBytes(32).toString('base64url');
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const pub = await call('POST', '/v1/apps', owner.token, {
        filename, name: 'Reach probe', description: 'app-grant probe', category: 'tool',
        content: Buffer.from('<!DOCTYPE html><html><body>probe</body></html>', 'utf8').toString('base64'),
    });
    assert(pub.status === 201, `publish probe app: ${pub.status} ${JSON.stringify(pub.body?.error)}`);
    const q = new URLSearchParams({
        app: `${owner.name}/${filename}`, response_type: 'code', scope: scopes.join(' '),
        redirect_uri: redirect, state: 'x', code_challenge: challenge, code_challenge_method: 'S256',
    });
    const authorize = await fetch(`${BASE}/v1/app-grants/authorize?${q}`, { redirect: 'manual' });
    assert(authorize.status === 302, `authorize: ${authorize.status}`);
    const requestId = decodeURIComponent(/req=([^&]+)/.exec(authorize.headers.get('location') ?? '')?.[1] ?? '');
    const consent = await call('POST', '/v1/app-grants/authorize-consent', owner.token, { request_id: requestId });
    assert(consent.status === 200, `consent: ${consent.status} ${JSON.stringify(consent.body?.error)}`);
    const code = new URL(consent.body.data.redirect_url as string).searchParams.get('code') ?? '';
    const tok = await call('POST', '/v1/app-grants/token', undefined, { grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: redirect });
    assert(tok.status === 200, `app token: ${tok.status} ${JSON.stringify(tok.body?.error)}`);
    return tok.body.data.access_token as string;
}

let op!: RegisteredOwner, alice!: RegisteredOwner, bob!: RegisteredOwner, carol!: RegisteredOwner;
let orgId = '', ws = '';

console.log('\n=== Round 8, group memory-b: the side routes answer what the main route answers ===\n');

await test('Setup: the operator turns classification on; alice keeps a private organism with a row space; bob is its contributor', async () => {
    op = await registerOwner(BASE, `orop${stamp}`);
    alice = await registerOwner(BASE, `oralice${stamp}`);
    bob = await registerOwner(BASE, `orbob${stamp}`);
    carol = await registerOwner(BASE, `orcarol${stamp}`);
    const on = await call('PUT', '/v1/admin/config', op.token, { changes: [{ path: 'classification.mode', value: 'all' }] });
    assert(on.status === 200, `classification on: ${on.status} ${JSON.stringify(on.body?.error)}`);
    await takeOffAudienceCaps(BASE, op.token);
    const o = await call('POST', '/v1/organisms', alice.token, { name: `Own reach ${stamp}`, type: 'project', join_policy: 'invite_only', visibility: 'private' });
    assert(o.status === 201, `organism: ${o.status} ${JSON.stringify(o.body?.error)}`);
    orgId = o.body.data.organism.id;
    const w = await call('POST', `/v1/organisms/${orgId}/workspaces`, alice.token, { name: 'Log', manifest: { objectTypes: [
        { name: 'log', schemaRef: 'schema:log@1', namespace: 'ops.log', backing: 'rows', writeRole: 'member', mode: 'records', indexOn: ['stream'] },
    ] } });
    assert(w.status === 201, `workspace: ${w.status} ${JSON.stringify(w.body?.error)}`);
    ws = w.body.data.ws;
    const add = await call('POST', `/v1/organisms/${orgId}/members`, alice.token, { ghii: bob.name });
    assert(add.status === 201, `add bob: ${add.status} ${JSON.stringify(add.body?.error)}`);
    const g = await call('POST', `/v1/organisms/${orgId}/workspace-access/grant`, alice.token, { ws, grantee: bob.name, role: 'contributor' });
    assert(g.status === 200, `contributor grant: ${g.status} ${JSON.stringify(g.body?.error)}`);
});

// ─── ROWS (row-service.ts:revision-label-address-surrogate-id) ───
console.log('\nROWS: a row\'s own label hides it on every read of the row');

const rows = (suffix = '') => `/v1/organisms/${orgId}/workspace/rows/log${suffix}?ws=${ws}`;
const rowIds = async (token: string): Promise<string[]> => {
    const r = await call('GET', rows(), token);
    assert(r.status === 200, `page read: ${r.status} ${JSON.stringify(r.body?.error)}`);
    return (r.body.data.rows as Body[]).map(x => x.rowId as string);
};
const revisionBodies = async (token: string, rowId: string): Promise<string[]> => {
    const r = await call('GET', rows(`/${rowId}/revisions`), token);
    assert(r.status === 200, `revisions: ${r.status} ${JSON.stringify(r.body?.error)}`);
    return (r.body.data.revisions as Body[]).map(v => String(v.body?.msg));
};

await test('Setup: alice writes row r1 and labels it for herself only; bob writes over it, so alice\'s content is a kept revision', async () => {
    const policy = await call('PUT', '/v1/classification/policy', alice.token, { level: 'organism', organism_id: orgId, policy: {
        enabled: true,
        labels: [{ id: 'johto', rank: 25, name: { en: 'Board only', fi: 'Hallitus', es: 'Junta' }, aiVisibility: 'hidden', audience: { people: [alice.name] } }],
    } });
    assert(policy.status === 200 && policy.body.data.applied === true, `organism policy: ${policy.status} ${JSON.stringify(policy.body?.error ?? policy.body?.data)}`);
    const a = await call('POST', rows(), alice.token, { row_id: 'r1', body: { stream: 's', msg: 'alice original' } });
    assert(a.status === 200, `alice appends: ${a.status} ${JSON.stringify(a.body?.error)}`);
    const b2 = await call('POST', rows(), alice.token, { row_id: 'r2', body: { stream: 's', msg: 'unlabelled' } });
    assert(b2.status === 200, `alice appends r2: ${b2.status}`);
    // POSITIVE CONTROL: before the label bob reads both rows.
    const before = await rowIds(bob.token);
    assert(before.includes('r1') && before.includes('r2'), `bob reads before the label: ${JSON.stringify(before)}`);
    const set = await call('PUT', '/v1/classification/label', alice.token, { kind: 'row', organism_id: orgId, ws, space: 'log', row_id: 'r1', label: 'johto' });
    assert(set.status === 200 && set.body.data.applied === true, `row label: ${set.status} ${JSON.stringify(set.body?.error ?? set.body?.data)}`);
    const over = await call('POST', rows(), bob.token, { row_id: 'r1', body: { stream: 's', msg: 'bob replaced' } });
    assert(over.status === 200, `bob writes over r1: ${over.status} ${JSON.stringify(over.body?.error)}`);
});

await test('the single read hides the labelled row from bob (the control the other reads must match)', async () => {
    const r = await call('GET', rows('/r1'), bob.token);
    assert(r.status === 404, `bob read the labelled row: ${r.status}`);
});

await test('ATTACK: the page read leaves the labelled row out for bob', async () => {
    const ids = await rowIds(bob.token);
    assert(!ids.includes('r1'), `bob's page read listed the labelled row: ${JSON.stringify(ids)}`);
    assert(ids.includes('r2'), `bob lost the unlabelled row: ${JSON.stringify(ids)}`);
});

await test('ATTACK: the kept revisions of the labelled row are not shown to bob', async () => {
    const bodies = await revisionBodies(bob.token, 'r1');
    assert(!bodies.includes('alice original'), `bob read alice's earlier content through the revisions: ${JSON.stringify(bodies)}`);
});

await test('USE: alice, whom the label admits, reads the row on the single read, the page read and its revisions', async () => {
    const one = await call('GET', rows('/r1'), alice.token);
    assert(one.status === 200 && one.body.data.row.body.msg === 'bob replaced', `alice single read: ${one.status} ${JSON.stringify(one.body?.data?.row?.body)}`);
    const ids = await rowIds(alice.token);
    assert(ids.includes('r1') && ids.includes('r2'), `alice page read: ${JSON.stringify(ids)}`);
    const bodies = await revisionBodies(alice.token, 'r1');
    assert(bodies.includes('alice original'), `alice revisions: ${JSON.stringify(bodies)}`);
});

// ─── MEMBERS (organisms/membership.ts:GET-members:private-organism-without-visibility-gate) ───
console.log('\nMEMBERS: a private organism\'s roster answers as its detail does');

await test('the detail of the private organism is 404 to carol and to a caller with no token (the control)', async () => {
    assert((await call('GET', `/v1/organisms/${orgId}`, carol.token)).status === 404, 'carol read the detail');
    assert((await call('GET', `/v1/organisms/${orgId}`)).status === 404, 'no token read the detail');
});

await test('ATTACK: the roster of the private organism is 404 to carol and to a caller with no token', async () => {
    const c = await call('GET', `/v1/organisms/${orgId}/members`, carol.token);
    assert(c.status === 404, `carol read the roster: ${c.status} ${JSON.stringify(c.body?.data?.members?.map?.((m: Body) => m.ghii))}`);
    const n = await call('GET', `/v1/organisms/${orgId}/members`);
    assert(n.status === 404, `no token read the roster: ${n.status} ${JSON.stringify(n.body?.data?.members?.map?.((m: Body) => m.ghii))}`);
});

await test('USE: alice, bob and the operator read the roster as before', async () => {
    for (const [who, token] of [['alice', alice.token], ['bob', bob.token], ['the operator', op.token]] as const) {
        const r = await call('GET', `/v1/organisms/${orgId}/members`, token);
        const names = (r.body?.data?.members as Body[] | undefined)?.map(m => m.ghii) ?? [];
        assert(r.status === 200 && names.includes(alice.name) && names.includes(bob.name), `${who}: ${r.status} ${JSON.stringify(names)}`);
    }
});

await test('USE: a public organism shows its creator and admins to an outsider with no token, as before', async () => {
    const o = await call('POST', '/v1/organisms', alice.token, { name: `Own reach public ${stamp}`, type: 'project', join_policy: 'open', visibility: 'public' });
    assert(o.status === 201, `public organism: ${o.status}`);
    const r = await call('GET', `/v1/organisms/${o.body.data.organism.id}/members`);
    const names = (r.body?.data?.members as Body[] | undefined)?.map(m => m.ghii) ?? [];
    assert(r.status === 200 && names.includes(alice.name), `outsider on a public organism: ${r.status} ${JSON.stringify(names)}`);
});

// ─── CREDENTIALS (search-text.ts:searchableValue:secret-record-values-indexed) ───
console.log('\nCREDENTIALS: a credential record is found by its key, never by its value');

/** A one-character word-start query: hex digits that start no word of the record's key or tags. */
const PROBES = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9', 'b', 'c', 'd', 'e', 'f'];
let reader = '';
const discoverKeys = async (token: string, q: string): Promise<string> => {
    const r = await call('GET', `/v1/discover?q=${encodeURIComponent(q)}&scope=own&per_page=100`, token);
    assert(r.status === 200, `discover ${q}: ${r.status} ${JSON.stringify(r.body?.error)}`);
    return JSON.stringify(r.body.data.entries);
};

await test('Setup: alice stores an AI provider key in person; an app of hers holds memory:read', async () => {
    const p = await call('PUT', '/v1/ai/providers/mykeyholder', alice.token, { title: 'Mine', type: 'anthropic', capabilities: { text: { enabled: true, model: 'claude-opus-5-5' } } });
    assert(p.status === 200 || p.status === 201, `provider: ${p.status} ${JSON.stringify(p.body?.error)}`);
    const k = await call('PUT', '/v1/ai/providers/mykeyholder/key', alice.token, { api_key: 'sk-ant-own-reach-key' });
    assert(k.status === 200, `key: ${k.status} ${JSON.stringify(k.body?.error)}`);
    const n = await call('POST', '/v1/memory', alice.token, { key: 'notes.reach', value: { text: 'zucchini harvest' }, visibility: 'private' });
    assert(n.status === 201 || n.status === 200, `note: ${n.status} ${JSON.stringify(n.body?.error)}`);
    reader = await appGrant(alice, ['memory:read']);
});

await test('ATTACK: no word-start query on the stored value finds the credential record', async () => {
    const hits: string[] = [];
    // The provider's own settings record carries the same id in its key; only the key record is the credential.
    for (const q of PROBES) if ((await discoverKeys(reader, q)).includes('apikey.provider.mykeyholder')) hits.push(q);
    assert(hits.length === 0, `the credential record answered value probes ${JSON.stringify(hits)}`);
});

await test('USE: the credential record is found by its key, and an ordinary record by its value', async () => {
    assert((await discoverKeys(reader, 'mykeyholder')).includes('apikey.provider.mykeyholder'), 'the credential record is not found by its key');
    assert((await discoverKeys(reader, 'zucchini')).includes('notes.reach'), 'the ordinary record is not found by its value');
});

// ─── ANCHORS (personal-anchor-per-owner-cap-check-then-create-race) ───
console.log('\nANCHORS: anchors sent together hold the per-owner limit');

const anchor = (owner: RegisteredOwner, id: string) => call('POST', '/v1/personal/anchor', owner.token, {
    node_id: id, owner_name: owner.name, public_key: 'test-key-base64', agent_gaiis: [], visibility: 'private',
});
const anchoredBy = async (name: string): Promise<string[]> => {
    const r = await call('GET', '/v1/personal/nodes', op.token);
    assert(r.status === 200, `node list: ${r.status} ${JSON.stringify(r.body?.error)}`);
    const nodes = (r.body.data.nodes ?? r.body.data.personal_nodes ?? r.body.data) as Body[];
    return nodes.filter(n => n.owner_name === name).map(n => n.node_id as string);
};

await test('ATTACK: six anchors sent together leave carol with no more than the limit of three', async () => {
    const answers = await Promise.all([1, 2, 3, 4, 5, 6].map(i => anchor(carol, `personal-race${stamp}-${i}`)));
    const mine = await anchoredBy(carol.name);
    assert(mine.length <= 3, `carol holds ${mine.length} anchors: ${JSON.stringify(answers.map(a => a.status))}`);
    const refused = answers.filter(a => a.status === 409);
    assert(refused.every(a => a.body?.error?.code === 'PERSONAL_NODE_LIMIT'), `refusals: ${JSON.stringify(refused.map(a => a.body?.error?.code))}`);
    for (const id of mine) await call('DELETE', `/v1/personal/anchor/${id}`, carol.token);
});

await test('USE: anchors one after another up to the limit, then a delete frees a slot for the next', async () => {
    for (const i of [1, 2, 3]) {
        const r = await anchor(bob, `personal-seq${stamp}-${i}`);
        assert(r.status === 201, `anchor ${i}: ${r.status} ${JSON.stringify(r.body?.error)}`);
    }
    const fourth = await anchor(bob, `personal-seq${stamp}-4`);
    assert(fourth.status === 409 && fourth.body?.error?.code === 'PERSONAL_NODE_LIMIT', `the fourth: ${fourth.status}`);
    const del = await call('DELETE', `/v1/personal/anchor/personal-seq${stamp}-1`, bob.token);
    assert(del.status === 200, `delete: ${del.status} ${JSON.stringify(del.body?.error)}`);
    const again = await anchor(bob, `personal-seq${stamp}-4`);
    assert(again.status === 201, `after the delete: ${again.status} ${JSON.stringify(again.body?.error)}`);
    assert((await anchoredBy(bob.name)).length === 3, 'bob holds three');
});

// ─── REVIEWS (knowledge/admin.ts:GET-reviews:mine-by-global-manifest-key) ───
console.log('\nREVIEWS: an operator\'s review of a package is read by the package\'s owner, not by whoever writes its key');

let pkgId = '';
let pkgAgent!: McpAgent;
const MARKER = `review-note-${stamp}`;

await test('Setup: alice\'s agent imports a package; the operator reviews it with a note', async () => {
    pkgAgent = await makeAgent(BASE, alice, ['memory:read', 'memory:write']);
    const imp = await call('POST', '/v1/knowledge/import', pkgAgent.token, { package: {
        type: 'knowledge-package', name: `Reach Pkg ${stamp}`, version: '1.0.0', author: alice.name, content_type: 'research',
        tags: ['reach'], language: 'en', maturity: 'published', synthesis: { level: 'assisted', description: 'x' }, references: [],
        entries: [{ key: 'e1', title: 'E1', visibility: 'public' }], links: [],
        sharing: { catalog_listed: true, allow_clone: false, morsel_price: 0 },
    }, entry_data: { e1: { title: 'E1', body: 'x' } } });
    assert(imp.status === 201, `import: ${imp.status} ${JSON.stringify(imp.body?.error)}`);
    pkgId = imp.body.data.package_id;
    const rev = await call('POST', `/v1/admin/knowledge/${pkgId}/review`, op.token, { reason: 'custom', custom_text: MARKER, action: 'note' });
    assert(rev.status === 200, `review: ${rev.status} ${JSON.stringify(rev.body?.error)}`);
});

await test('ATTACK: carol writes her own record at the package\'s key and still does not read the review', async () => {
    const w = await call('POST', '/v1/memory', carol.token, { key: `packages/${pkgId}/manifest`, value: { note: 'mine' }, visibility: 'private' });
    assert(w.status === 201 || w.status === 200, `carol's record: ${w.status} ${JSON.stringify(w.body?.error)}`);
    const r = await call('GET', `/v1/knowledge/${pkgId}/reviews`, carol.token);
    assert(r.status === 404 && !JSON.stringify(r.body).includes(MARKER), `carol read the operator's review: ${r.status} ${JSON.stringify(r.body?.data)}`);
    const rep = await call('GET', `/v1/knowledge/${pkgId}/reputation`, carol.token);
    assert(rep.body?.data?.last_review == null, `carol read the last review: ${JSON.stringify(rep.body?.data?.last_review)}`);
});

await test('USE: alice in person, her agent and the operator read the review', async () => {
    for (const [who, token] of [['alice', alice.token], ['her agent', pkgAgent.token], ['the operator', op.token]] as const) {
        const r = await call('GET', `/v1/knowledge/${pkgId}/reviews`, token);
        assert(r.status === 200 && JSON.stringify(r.body.data.reviews).includes(MARKER), `${who}: ${r.status} ${JSON.stringify(r.body?.error ?? r.body?.data)}`);
    }
    const rep = await call('GET', `/v1/knowledge/${pkgId}/reputation`, alice.token);
    assert(rep.status === 200 && rep.body.data.last_review?.action === 'note', `alice's last review: ${rep.status} ${JSON.stringify(rep.body?.data?.last_review)}`);
});

// ─── ORGANISM META (organisms/shared.ts:organism-meta-first-store-order-copy) ───
console.log('\nORGANISM META: a copy written by a demoted admin decides nothing');

let zorg!: RegisteredOwner, aadm!: RegisteredOwner, dan!: RegisteredOwner;
let zOrg = '', zWs = '';
let zAgent!: McpAgent;
const orgManifest = (autonomy: string, alwaysGate?: string[]) => ({
    manifestVersion: '1', id: zOrg, name: 'Meta copies', kind: 'project', status: 'active',
    objectTypes: [{ name: 'item', namespace: 'shared.items', mode: 'records', backing: 'memory', writeRole: 'member', schemaRef: 'schema:item@1' }],
    policy: { agentAutonomy: autonomy, ...(alwaysGate ? { alwaysGate } : {}) },
});
const askApproval = () => call('POST', `/v1/organisms/${zOrg}/approvals`, zAgent.token, { action: `publish-notes-${Date.now()}`, risk: 'low' });
// The owners on zWs's access roster, as its creator reads it (Rule 2b read after an access decision).
const wsMembers = async (): Promise<string[]> =>
    (((await call('GET', `/v1/organisms/${zOrg}/workspace-access?ws=${zWs}`, zorg.token)).body?.data?.members ?? []) as Body[]).map(m => String(m.owner));

await test('Setup: zorg\'s organism, aadm its admin who writes a looser manifest and a registry copy, then is demoted', async () => {
    // aadm's name sorts before zorg's, so a reader that takes the first copy by owner takes aadm's.
    zorg = await registerOwner(BASE, `zorg${stamp}`);
    aadm = await registerOwner(BASE, `aadm${stamp}`);
    dan = await registerOwner(BASE, `ordan${stamp}`);
    const o = await call('POST', '/v1/organisms', zorg.token, { name: `Meta ${stamp}`, type: 'project', join_policy: 'invite_only', visibility: 'private' });
    assert(o.status === 201, `organism: ${o.status} ${JSON.stringify(o.body?.error)}`);
    zOrg = o.body.data.organism.id;
    const w = await call('POST', `/v1/organisms/${zOrg}/workspaces`, zorg.token, { name: 'Notes', manifest: orgManifest('L3') });
    assert(w.status === 201, `workspace: ${w.status} ${JSON.stringify(w.body?.error)}`);
    zWs = w.body.data.ws;
    for (const who of [aadm, dan]) {
        const add = await call('POST', `/v1/organisms/${zOrg}/members`, zorg.token, { ghii: who.name });
        assert(add.status === 201, `add ${who.name}: ${add.status} ${JSON.stringify(add.body?.error)}`);
    }
    const promote = await call('POST', `/v1/organisms/${zOrg}/admins`, zorg.token, { target_ghii: aadm.name });
    assert(promote.status === 200 || promote.status === 201, `promote: ${promote.status} ${JSON.stringify(promote.body?.error)}`);
    // While admin, aadm writes a manifest that gates nothing and a registry copy naming himself.
    const m = await call('POST', '/v1/memory', aadm.token, { key: `organism.${zOrg}.meta.manifest`, value: orgManifest('L5', []), visibility: 'private' });
    assert(m.status === 201 || m.status === 200, `aadm's manifest: ${m.status} ${JSON.stringify(m.body?.error)}`);
    const reg = await call('POST', '/v1/memory', aadm.token, { key: `organism.${zOrg}.meta.workspaces`, value: { workspaces: [{ id: zWs, name: 'Notes', createdBy: aadm.name }] }, visibility: 'private' });
    assert(reg.status === 201 || reg.status === 200, `aadm's registry copy: ${reg.status} ${JSON.stringify(reg.body?.error)}`);
    const own = await call('POST', '/v1/memory', zorg.token, { key: `organism.${zOrg}.meta.manifest`, value: orgManifest('L1'), visibility: 'private' });
    assert(own.status === 201 || own.status === 200, `zorg's manifest: ${own.status} ${JSON.stringify(own.body?.error)}`);
    const demote = await call('DELETE', `/v1/organisms/${zOrg}/admins/${aadm.name}`, zorg.token);
    assert(demote.status === 200, `demote: ${demote.status} ${JSON.stringify(demote.body?.error)}`);
    zAgent = await makeAgent(BASE, zorg, ['organism:read', 'organism:write']);
});

await test('ATTACK: the creator\'s L1 gates an agent\'s action; the demoted admin\'s L5 copy does not decide', async () => {
    const r = await askApproval();
    assert(r.status === 201 && r.body.data.gated === true, `the action was not gated: ${r.status} ${JSON.stringify(r.body?.data ?? r.body?.error)}`);
});

await test('ATTACK: the demoted admin does not decide an access request to zorg\'s workspace', async () => {
    const ask = await call('POST', `/v1/organisms/${zOrg}/workspace-access`, dan.token, { ws: zWs, message: 'may I' });
    assert(ask.status === 201, `dan asks: ${ask.status} ${JSON.stringify(ask.body?.error)}`);
    assert(ask.body.data.workspace_creator === zorg.name, `the request went to ${ask.body.data.workspace_creator}`);
    const d = await call('POST', `/v1/organisms/${zOrg}/workspace-access/decision`, aadm.token, { ws: zWs, requester: dan.name, decision: 'approve' });
    assert(d.status === 403, `aadm decided: ${d.status} ${JSON.stringify(d.body?.data ?? d.body?.error)}`);
    assert(!(await wsMembers()).includes(dan.name), 'the refused decision gave dan the workspace');
});

await test('USE: the workspace creator decides the request, and a current admin\'s newer manifest decides the gate', async () => {
    const d = await call('POST', `/v1/organisms/${zOrg}/workspace-access/decision`, zorg.token, { ws: zWs, requester: dan.name, decision: 'approve' });
    assert(d.status === 200, `zorg decides: ${d.status} ${JSON.stringify(d.body?.error)}`);
    assert((await wsMembers()).includes(dan.name), 'the approval is not on the workspace roster');
    const looser = await call('POST', '/v1/memory', zorg.token, { key: `organism.${zOrg}.meta.manifest`, value: orgManifest('L5', []), visibility: 'private' });
    assert(looser.status === 200 || looser.status === 201, `zorg's L5: ${looser.status} ${JSON.stringify(looser.body?.error)}`);
    const r = await askApproval();
    assert(r.status === 201 && r.body.data.gated === false, `the creator's own L5 did not decide: ${r.status} ${JSON.stringify(r.body?.data ?? r.body?.error)}`);
});

// ─── LABELS (classification-labels:label-write-ignores-read-as-owner) ───
console.log('\nLABELS: the label write answers what the label read answers for an agent without memory:read-as-owner');

let plainBot!: McpAgent, ownerReader!: McpAgent;
const MEM = (key: string, owner?: string) => ({ kind: 'memory', key, ...(owner ? { owner } : {}) });

await test('Setup: alice keeps a private record and labels it in person; two agents, one with memory:read-as-owner', async () => {
    for (const [key, visibility] of [['probe.private', 'private'], ['probe.shared', 'owner']] as const) {
        const w = await call('POST', '/v1/memory', alice.token, { key, value: { text: 'dummy' }, visibility });
        assert(w.status === 201 || w.status === 200, `${key}: ${w.status} ${JSON.stringify(w.body?.error)}`);
    }
    const set = await call('PUT', '/v1/classification/label', alice.token, { ...MEM('probe.private'), label: 'luottamuksellinen' });
    assert(set.status === 200 && set.body.data.applied === true, `alice's label: ${set.status} ${JSON.stringify(set.body?.error ?? set.body?.data)}`);
    plainBot = await makeAgent(BASE, alice, ['memory:read', 'memory:write']);
    ownerReader = await makeAgent(BASE, alice, ['memory:read', 'memory:write', 'memory:read-as-owner']);
});

await test('the label read hides the private record\'s label from the plain agent (the control)', async () => {
    const r = await call('GET', `/v1/classification/label?kind=memory&key=probe.private`, plainBot.token);
    assert(r.status === 200 && r.body.data.source === 'default' && r.body.data.locked === false, `read: ${r.status} ${JSON.stringify(r.body?.data ?? r.body?.error)}`);
});

await test('ATTACK: the plain agent\'s label write neither changes nor describes the private record; it waits for the person', async () => {
    const w = await call('PUT', '/v1/classification/label', plainBot.token, { ...MEM('probe.private'), label: 'erittain-luottamuksellinen' });
    assert(w.status === 200 && w.body.data.applied === false && w.body.data.pending === 'PERSON_REVIEWS', `write: ${w.status} ${JSON.stringify(w.body?.data ?? w.body?.error)}`);
    // The answer is the one the label read gives for a record the agent may not read: no stored label.
    assert(w.body.data.source === 'default' && w.body.data.locked === false && w.body.data.from !== 'luottamuksellinen',
        `the answer described the person's label: ${JSON.stringify(w.body.data)}`);
    const still = await call('GET', `/v1/classification/label?kind=memory&key=probe.private`, alice.token);
    assert(still.body.data.label === 'luottamuksellinen', `alice's label changed: ${JSON.stringify(still.body.data.label)}`);
    assert(still.body.data.suggestion?.label === 'erittain-luottamuksellinen' && still.body.data.suggestion?.why === 'PERSON_REVIEWS',
        `no suggestion waits for alice: ${JSON.stringify(still.body.data.suggestion)}`);
    // Rejecting a raise needs classification:decide, which this agent does not hold; the refusal names no label.
    const rev = await call('POST', '/v1/classification/label/review', plainBot.token, { ...MEM('probe.private'), decision: 'reject', humanSaid: 'no' });
    assert(rev.status === 403 && rev.body?.error?.code === 'SCOPE_DENIED' && !JSON.stringify(rev.body).includes('luottamuksellinen'),
        `review of a raise: ${rev.status} ${JSON.stringify(rev.body?.error)}`);
});

await test('USE: the plain agent relays the person\'s rejection of a waiting lowering; it applies as before, and the answer names no label', async () => {
    const low = await call('PUT', '/v1/classification/label', plainBot.token, { ...MEM('probe.private'), label: 'julkinen' });
    assert(low.status === 200 && low.body.data.pending === 'PERSON_REVIEWS', `the lowering waits: ${low.status} ${JSON.stringify(low.body?.data ?? low.body?.error)}`);
    const rev = await call('POST', '/v1/classification/label/review', plainBot.token, { ...MEM('probe.private'), decision: 'reject', humanSaid: 'Alice said: keep it confidential.' });
    assert(rev.status === 200 && rev.body.data.applied === false, `the relayed rejection: ${rev.status} ${JSON.stringify(rev.body?.data ?? rev.body?.error)}`);
    assert(rev.body.data.source === 'default' && rev.body.data.locked === false && !JSON.stringify(rev.body.data).includes('luottamuksellinen'),
        `the review answer described the person's label: ${JSON.stringify(rev.body.data)}`);
    const after = await call('GET', `/v1/classification/label?kind=memory&key=probe.private`, alice.token);
    assert(after.body.data.label === 'luottamuksellinen' && after.body.data.suggestion === null,
        `the rejection did not apply: ${JSON.stringify({ label: after.body.data.label, suggestion: after.body.data.suggestion })}`);
});

await test('USE: the agent with memory:read-as-owner labels the private record; the plain agent labels its own record and one marked owner', async () => {
    const r = await call('PUT', '/v1/classification/label', ownerReader.token, { ...MEM('probe.private'), label: 'erittain-luottamuksellinen' });
    assert(r.status === 200, `with the word: ${r.status} ${JSON.stringify(r.body?.error)}`);
    const own = await call('POST', '/v1/memory', plainBot.token, { key: 'probe.bot', value: { text: 'mine' }, visibility: 'private' });
    assert(own.status === 201 || own.status === 200, `bot record: ${own.status}`);
    const o = await call('PUT', '/v1/classification/label', plainBot.token, { ...MEM('probe.bot', plainBot.gaii), label: 'luottamuksellinen' });
    assert(o.status === 200, `own record: ${o.status} ${JSON.stringify(o.body?.error)}`);
    const s = await call('PUT', '/v1/classification/label', plainBot.token, { ...MEM('probe.shared'), label: 'luottamuksellinen' });
    assert(s.status === 200, `record marked owner: ${s.status} ${JSON.stringify(s.body?.error)}`);
});

// ─── THREADS (agent-dm-reads.ts:readOneToOneWithOwner:caller-chosen-conversation-id-merges-owner-mailbox) ───
console.log('\nTHREADS: a named conversation id is the sender\'s own thread, and an agent reads its owner\'s rows only with the tick');

const NODE = process.env.E2E_NODE_ID ?? 'aimeat-local-001-dev';
let dmBot!: McpAgent;
let ownerThread = '';
const send = (token: string, to: string, body: string, conversation_id?: string) =>
    call('POST', '/v1/messages', token, { to, body, ...(conversation_id ? { conversation_id } : {}) });
const threadBodies = async (token: string, path: string): Promise<string[]> => {
    const r = await call('GET', path, token);
    assert(r.status === 200, `${path}: ${r.status} ${JSON.stringify(r.body?.error)}`);
    return (r.body.data.messages as Body[]).map(m => String(m.body));
};

await test('Setup: alice writes to dan; alice\'s agent holds messages:send and messages:read only', async () => {
    const s = await send(alice.token, `${dan.name}@${NODE}`, `alice to dan ${stamp}`);
    assert(s.status === 201, `alice to dan: ${s.status} ${JSON.stringify(s.body?.error)}`);
    ownerThread = s.body.data.message.conversationId;
    assert(ownerThread === conversationIdFor(`${alice.name}@${NODE}`, `${dan.name}@${NODE}`), 'not the pair thread');
    dmBot = await makeAgent(BASE, alice, ['messages:send', 'messages:read']);
});

await test('ATTACK: the agent names its owner\'s thread with dan on a send and then reads no row of it', async () => {
    const s = await send(dmBot.token, `ghost@nowhere-node-${stamp}`, 'probe', ownerThread);
    assert(s.status === 201 || s.status === 202, `the send: ${s.status} ${JSON.stringify(s.body?.error)}`);
    const bodies = await threadBodies(dmBot.token, `/v1/messages/agent-thread/${ownerThread}`);
    assert(!bodies.includes(`alice to dan ${stamp}`), `the agent read its owner's message to dan: ${JSON.stringify(bodies)}`);
});

await test('ATTACK: carol names the thread between alice and dan, and her message lands in her own thread with dan', async () => {
    const s = await send(carol.token, `${dan.name}@${NODE}`, `carol inside ${stamp}`, ownerThread);
    assert(s.status === 201, `carol's send: ${s.status} ${JSON.stringify(s.body?.error)}`);
    assert(s.body.data.message.conversationId !== ownerThread, `carol's message is in the thread of alice and dan: ${s.body.data.message.conversationId}`);
    const danView = await threadBodies(dan.token, `/v1/messages/conversations/${ownerThread}`);
    assert(danView.includes(`alice to dan ${stamp}`) && !danView.includes(`carol inside ${stamp}`), `dan's thread with alice: ${JSON.stringify(danView)}`);
});

// F-ee85392514 (unit review 2026-12-10): one send to anybody else with the id gave carol a row under
// it, and the binding asked her own rows before dan's mailbox, so the next send landed inside.
await test('ATTACK: carol first sends the thread of alice and dan to bob, and her next message to dan still lands in her own thread', async () => {
    const seed = await send(carol.token, `${bob.name}@${NODE}`, `carol seeds ${stamp}`, ownerThread);
    assert(seed.status === 201, `carol to bob: ${seed.status} ${JSON.stringify(seed.body?.error)}`);
    const s = await send(carol.token, `${dan.name}@${NODE}`, `carol inside again ${stamp}`, ownerThread);
    assert(s.status === 201, `carol to dan: ${s.status} ${JSON.stringify(s.body?.error)}`);
    assert(s.body.data.message.conversationId !== ownerThread, `carol's message is in the thread of alice and dan: ${s.body.data.message.conversationId}`);
    const danView = await threadBodies(dan.token, `/v1/messages/conversations/${ownerThread}`);
    assert(!danView.includes(`carol inside again ${stamp}`), `dan's thread with alice holds carol's message: ${JSON.stringify(danView)}`);
});

await test('USE: carol continues her own subject thread with bob by its id, as before', async () => {
    const opened = await call('POST', '/v1/messages', carol.token, { to: `${bob.name}@${NODE}`, subject: `plans ${stamp}`, body: `carol opens ${stamp}` });
    assert(opened.status === 201, `carol opens: ${opened.status} ${JSON.stringify(opened.body?.error)}`);
    const topic = opened.body.data.message.conversationId;
    const reply = await send(bob.token, `${carol.name}@${NODE}`, `bob answers ${stamp}`, topic);
    assert(reply.status === 201 && reply.body.data.message.conversationId === topic, `bob's reply: ${reply.status} ${reply.body?.data?.message?.conversationId}`);
    const more = await send(carol.token, `${bob.name}@${NODE}`, `carol again ${stamp}`, topic);
    assert(more.status === 201 && more.body.data.message.conversationId === topic, `carol's next: ${more.status} ${more.body?.data?.message?.conversationId}`);
    const bobView = await threadBodies(bob.token, `/v1/messages/conversations/${topic}`);
    assert([`carol opens ${stamp}`, `bob answers ${stamp}`, `carol again ${stamp}`].every(b => bobView.includes(b)), `bob's thread: ${JSON.stringify(bobView)}`);
});

await test('USE: a third person carol put in her subject thread answers her in that thread, as before', async () => {
    const opened = await call('POST', '/v1/messages', carol.token, { to: `${bob.name}@${NODE}`, subject: `shared ${stamp}`, body: `carol shares ${stamp}` });
    assert(opened.status === 201, `carol opens: ${opened.status} ${JSON.stringify(opened.body?.error)}`);
    const topic = opened.body.data.message.conversationId;
    const toDan = await send(carol.token, `${dan.name}@${NODE}`, `carol adds dan ${stamp}`, topic);
    assert(toDan.status === 201 && toDan.body.data.message.conversationId === topic, `carol to dan: ${toDan.status} ${toDan.body?.data?.message?.conversationId}`);
    const answer = await send(dan.token, `${carol.name}@${NODE}`, `dan answers carol ${stamp}`, topic);
    assert(answer.status === 201 && answer.body.data.message.conversationId === topic, `dan's answer: ${answer.status} ${answer.body?.data?.message?.conversationId}`);
});

await test('USE: the agent\'s own thread with dan holds dan\'s reply and alice\'s word in it, and dan answers alice in hers', async () => {
    const first = await send(dmBot.token, `${dan.name}@${NODE}`, `bot asks ${stamp}`);
    assert(first.status === 201, `bot to dan: ${first.status} ${JSON.stringify(first.body?.error)}`);
    const botThread = first.body.data.message.conversationId;
    const reply = await send(dan.token, dmBot.gaii, `dan answers bot ${stamp}`, botThread);
    assert(reply.status === 201 && reply.body.data.message.conversationId === botThread, `dan's reply: ${reply.status} ${reply.body?.data?.message?.conversationId}`);
    const word = await send(alice.token, `${dan.name}@${NODE}`, `alice adds ${stamp}`, botThread);
    assert(word.status === 201 && word.body.data.message.conversationId === botThread, `alice's word: ${word.status} ${word.body?.data?.message?.conversationId}`);
    const bodies = await threadBodies(dmBot.token, `/v1/messages/agent-thread/${botThread}`);
    for (const b of [`bot asks ${stamp}`, `dan answers bot ${stamp}`, `alice adds ${stamp}`]) assert(bodies.includes(b), `the agent's thread lacks "${b}": ${JSON.stringify(bodies)}`);
    const back = await send(dan.token, `${alice.name}@${NODE}`, `dan to alice ${stamp}`, ownerThread);
    assert(back.status === 201 && back.body.data.message.conversationId === ownerThread, `dan's answer: ${back.body?.data?.message?.conversationId}`);
});

await test('USE: an agent with messages:read-as-owner reads its owner\'s thread with dan', async () => {
    const reader = await makeAgent(BASE, alice, ['messages:send', 'messages:read', 'messages:read-as-owner']);
    const bodies = await threadBodies(reader.token, `/v1/messages/conversations/${ownerThread}`);
    assert(bodies.includes(`alice to dan ${stamp}`), `the agent with the word: ${JSON.stringify(bodies)}`);
});

// ─── ENCODED KEYS (F-ea48329c9c, unit review 2026-12-10) ───
// Express decodes the path once and GET/PUT /v1/memory/:key decode the key again, so an `organism.`
// prefix encoded twice passed the organism rule and was read and written as organism data.
console.log('\nENCODED KEYS: a key encoded twice meets the organism rule the plain key meets');

let encOrg = '';
let encBot!: McpAgent;
const encKey = () => `organism.${encOrg}.shared.encsecret`;
const twiceEncoded = (key: string) => `organism%252E${encodeURIComponent(key.slice('organism.'.length))}`;

await test('Setup: alice keeps a record in an organism, readable by her agents, and then admits only listed agents', async () => {
    const o = await call('POST', '/v1/organisms', alice.token, { name: `Encoded ${stamp}`, type: 'project', join_policy: 'invite_only', visibility: 'private' });
    assert(o.status === 201, `organism: ${o.status} ${JSON.stringify(o.body?.error)}`);
    encOrg = (o.body.data.organism?.id ?? o.body.data.id) as string;
    const w = await call('POST', '/v1/memory', alice.token, { key: encKey(), value: { salary: 9999 }, visibility: 'owner' });
    assert(w.status === 201, `alice writes: ${w.status} ${JSON.stringify(w.body?.error)}`);
    encBot = await makeAgent(BASE, alice, ['memory:read', 'memory:write', 'memory:read-as-owner']);
    // The agent's own record in the organism, written while the organism admits every member's agent.
    const own = await call('POST', '/v1/memory', encBot.token, { key: `organism.${encOrg}.shared.botnote`, value: { note: 'first' }, visibility: 'owner' });
    assert(own.status === 201, `the agent writes its own record: ${own.status} ${JSON.stringify(own.body?.error)}`);
    // POSITIVE CONTROL: before the organism narrows its agents, the agent reads its owner's record.
    const before = await call('GET', `/v1/memory/${encodeURIComponent(encKey())}?owner_scope=true`, encBot.token);
    assert(before.status === 200 && before.body.data?.value?.salary === 9999, `before: ${before.status} ${JSON.stringify(before.body?.error)}`);
    const lim = await call('PUT', `/v1/organisms/${encOrg}`, alice.token, { agent_access: 'listed' });
    assert(lim.status === 200, `agent_access listed: ${lim.status} ${JSON.stringify(lim.body?.error)}`);
    const plain = await call('GET', `/v1/memory/${encodeURIComponent(encKey())}?owner_scope=true`, encBot.token);
    assert(plain.status === 403, `the plain key is refused (the control): ${plain.status}`);
});

await test('ATTACK: the agent reads the record with the organism prefix encoded twice, and is refused', async () => {
    const r = await call('GET', `/v1/memory/${twiceEncoded(encKey())}?owner_scope=true`, encBot.token);
    assert(r.status === 403 && r.body.data?.value === undefined, `double-encoded read: ${r.status} ${JSON.stringify(r.body?.data?.value ?? r.body?.error?.code)}`);
});

// Green before the fix as well: the write path asks the organism rule again on the decoded key. Kept
// so the write stays refused whichever check changes.
await test('the agent\'s change of its own organism record by the key encoded twice stays refused', async () => {
    const key = `organism.${encOrg}.shared.botnote`;
    const plain = await call('PUT', `/v1/memory/${encodeURIComponent(key)}`, encBot.token, { value: { note: 'changed' }, version: 1 });
    assert(plain.status === 403, `the plain key is refused (the control): ${plain.status} ${JSON.stringify(plain.body?.error?.code)}`);
    const r = await call('PUT', `/v1/memory/${twiceEncoded(key)}`, encBot.token, { value: { note: 'changed' }, version: 1 });
    assert(r.status === 403, `double-encoded write: ${r.status} ${JSON.stringify(r.body?.error ?? r.body?.data).slice(0, 200)}`);
    const there = await call('GET', `/v1/memory/${encodeURIComponent(key)}?agent=${encodeURIComponent(encBot.gaii)}`, alice.token);
    assert(there.status === 200 && there.body.data?.value?.note === 'first', `the record: ${there.status} ${JSON.stringify(there.body?.data?.value ?? there.body?.error)}`);
});

await test('USE: alice in person reads her organism record by the plain key and by the key encoded twice', async () => {
    for (const path of [encodeURIComponent(encKey()), twiceEncoded(encKey())]) {
        const r = await call('GET', `/v1/memory/${path}`, alice.token);
        assert(r.status === 200 && r.body.data?.value?.salary === 9999, `${path}: ${r.status} ${JSON.stringify(r.body?.error)}`);
    }
});

// ─── FILE TAGS (F-75ee43c7d7, unit review 2026-12-10) ───
console.log('\nFILE TAGS: a tag change answers a file the classification hides from the caller as an absent one');

let labFile = '';
let plainFile = '';
let fileBot!: McpAgent;

await test('Setup: alice\'s agent keeps two files; alice labels one hidden from AI, so the agent\'s download answers it as absent', async () => {
    const pol = await call('PUT', '/v1/classification/policy', alice.token, { level: 'owner', policy: { enabled: true, labels: [
        { id: 'terveys', rank: 25, name: { en: 'Health', fi: 'Terveys', es: 'Salud' }, aiVisibility: 'hidden', audience: { people: [alice.name] } },
    ] } });
    assert(pol.status === 200, `personal policy: ${pol.status} ${JSON.stringify(pol.body?.error)}`);
    fileBot = await makeAgent(BASE, alice, ['storage:read', 'storage:write']);
    labFile = `files/lab-${stamp}.pdf`;
    plainFile = `files/plain-${stamp}.txt`;
    for (const key of [labFile, plainFile]) {
        const up = await call('POST', '/v1/memory/files', fileBot.token, { key, content: Buffer.from(`content of ${key}`).toString('base64'), mime_type: 'application/pdf', visibility: 'private', tags: ['original'] });
        assert(up.status === 201, `upload ${key}: ${up.status} ${JSON.stringify(up.body?.error)}`);
    }
    const lab = await call('PUT', '/v1/classification/label', alice.token, { kind: 'file', key: labFile, owner: fileBot.gaii, label: 'terveys' });
    assert(lab.status === 200 && lab.body.data.applied === true, `label: ${lab.status} ${JSON.stringify(lab.body?.error ?? lab.body?.data)}`);
    const get = await call('GET', `/v1/memory/files/${encodeURIComponent(labFile)}`, fileBot.token);
    assert(get.status === 404, `the download answers the labelled file as absent (the control): ${get.status}`);
});

await test('ATTACK: the agent\'s tag change on the labelled file answers 404, names nothing of it and changes no tag', async () => {
    const r = await call('PATCH', `/v1/memory/files/${encodeURIComponent(labFile)}`, fileBot.token, { tags: ['changed-by-agent'] });
    assert(r.status === 404 && r.body.data === undefined, `tag change: ${r.status} ${JSON.stringify(r.body?.data ?? r.body?.error?.code)}`);
    const list = await call('GET', '/v1/memory/files', alice.token);
    const file = (list.body.data?.files as Body[] | undefined)?.find(f => f.key === labFile);
    assert(!!file && JSON.stringify(file.tags) === '["original"]', `the file's tags as alice lists them: ${JSON.stringify(file?.tags)}`);
});

await test('USE: the agent changes the tags of a file it sees', async () => {
    const r = await call('PATCH', `/v1/memory/files/${encodeURIComponent(plainFile)}`, fileBot.token, { tags: ['by-agent'] });
    assert(r.status === 200 && JSON.stringify(r.body.data.tags) === '["by-agent"]', `agent on the plain file: ${r.status} ${JSON.stringify(r.body?.error ?? r.body?.data?.tags)}`);
});

// ─── IMPORT QUOTA (F-c3b15990c3, unit review 2026-12-10) ───
console.log('\nIMPORT QUOTA: an import counts the identity\'s memory quota as a bulk write does');

await test('ATTACK: with a 1 MB quota, an agent\'s import of two 600 kB values stores one and names the setting for the other', async () => {
    const cfg = await call('GET', '/v1/admin/config', op.token);
    const before = cfg.body.data?.schema?.['quota.memory_mb']?.value;
    assert(typeof before === 'number', `the quota now: ${JSON.stringify(before)}`);
    const set = await call('PUT', '/v1/admin/config', op.token, { changes: [{ path: 'quota.memory_mb', value: 1 }] });
    assert(set.status === 200, `quota 1 MB: ${set.status} ${JSON.stringify(set.body?.error)}`);
    try {
        // Two agents, because the quota is counted per identity.
        const bulker = await makeAgent(BASE, alice, ['memory:read', 'memory:write']);
        const importer = await makeAgent(BASE, alice, ['memory:read', 'memory:write']);
        const big = 'x'.repeat(600 * 1024);
        const entries = (p: string) => [0, 1].map(i => ({ key: `quota.${p}.${stamp}.${i}`, value: { blob: big }, visibility: 'private' }));
        // POSITIVE CONTROL: the bulk write beside it holds the quota.
        const bulk = await call('POST', '/v1/memory/bulk', bulker.token, { entries: entries('bulk'), mode: 'overwrite' });
        assert(bulk.status === 200 && bulk.body.data.created === 1 && bulk.body.data.failed?.length === 1, `bulk: ${bulk.status} ${JSON.stringify(bulk.body?.data ?? bulk.body?.error).slice(0, 200)}`);
        const imp = await call('POST', '/v1/memory/import', importer.token, { entries: entries('import'), mode: 'overwrite' });
        assert(imp.status === 200 && imp.body.data.created === 1, `import created: ${imp.status} ${JSON.stringify(imp.body?.data ?? imp.body?.error).slice(0, 200)}`);
        const reason = String((imp.body.data.failed as Body[])[0]?.reason ?? '');
        assert(reason.includes('quota.memory_mb'), `the refusal names the setting: ${reason}`);
        const stored = await Promise.all([0, 1].map(i => call('GET', `/v1/memory/quota.import.${stamp}.${i}`, importer.token)));
        assert(stored.filter(r => r.status === 200 && r.body.data?.value?.blob?.length === big.length).length === 1 && stored.some(r => r.status === 404),
            `the import's keys read back: ${stored.map(r => r.status).join(', ')}`);
    } finally {
        const back = await call('PUT', '/v1/admin/config', op.token, { changes: [{ path: 'quota.memory_mb', value: before }] });
        assert(back.status === 200, `quota back: ${back.status}`);
    }
});

await test('Cleanup: the operator turns classification off', async () => {
    const r = await call('PUT', '/v1/admin/config', op.token, { changes: [{ path: 'classification.mode', value: 'off' }] });
    assert(r.status === 200, `classification off: ${r.status} ${JSON.stringify(r.body?.error)}`);
});

console.log(`\n${passed} passed, ${failed} failed\n`);
process.exit(failed > 0 ? 1 : 0);
