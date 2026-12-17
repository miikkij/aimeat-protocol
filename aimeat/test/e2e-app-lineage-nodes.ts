/**
 * @file test/e2e-app-lineage-nodes.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The forks list and the lineage tree of an app anyone may read name only the forks the
 *   reader may open (security review portion 22, the rest of F-8436852617). A fork the operator hid,
 *   or one whose audience does not admit the reader, is one placeholder node with no owner, file or
 *   status, and the tree keeps its shape and its counts.
 *     - Attack: a visitor with no account reads the public root's lineage and forks list and learns
 *       neither the name of a fork open only to signed-in people nor that of a fork the operator hid;
 *       another owner's agent over MCP (aimeat_app_manage action lineage) does not learn the hidden one;
 *       the hidden fork's owner, who is not the operator, cannot lift the hide.
 *     - Usage kept: each fork's owner sees their own fork named, a signed-in account sees the fork for
 *       signed-in people named, the operator sees every fork named, and a public grandchild under a
 *       restricted fork is still named, under its placeholder parent.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-app-lineage-nodes
 * @version-history
 *   2026-12-16 — The hidden fork's owner's attempt to lift the hide is refused, then read back.
 *   2026-12-16 — Initial (security review portion 22).
 */
import { BASE, assert, finish, json as harnessJson, test, type JsonResponse } from './helpers/harness.js';
import { registerOwner, type RegisteredOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool, type McpSession } from './helpers/mcp-session.js';

/** The harness request, with the caller's bearer token when one is given. */
function json(path: string, opts: RequestInit & { token?: string } = {}): Promise<JsonResponse> {
    const { token, ...rest } = opts;
    return harnessJson(path, { ...rest, headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(rest.headers as Record<string, string> | undefined) } });
}

const short = (v: unknown) => String(JSON.stringify(v)).slice(0, 300);
const stamp = Date.now().toString(36).slice(-5);
const ROOT = `lin-root-${stamp}.html`;
const SIGNED = `lin-signed-${stamp}.html`;   // bob's fork, open to signed-in people
const HIDDEN = `lin-hidden-${stamp}.html`;   // carol's fork, hidden by the operator
const GRAND = `lin-grand-${stamp}.html`;     // dave's public fork of bob's fork

let operator: RegisteredOwner;
let alice: RegisteredOwner;
let bob: RegisteredOwner;
let carol: RegisteredOwner;
let dave: RegisteredOwner;
let daveAgent: McpSession;

async function publish(owner: RegisteredOwner, file: string): Promise<void> {
    const html = `<!DOCTYPE html><html><head><title>${file}</title></head><body>${file}</body></html>`;
    const r = await json('/v1/apps', { method: 'POST', token: owner.token, body: JSON.stringify({ filename: file, content: Buffer.from(html).toString('base64'), description: 'A lineage fixture.' }) });
    assert(r.status === 201, `publish ${file}: ${r.status} ${short(r.body?.error)}`);
}
async function fork(who: RegisteredOwner, from: RegisteredOwner, file: string, to: string): Promise<void> {
    const r = await json(`/v1/apps/${from.name}/${file}/fork`, { method: 'POST', token: who.token, body: JSON.stringify({ new_filename: to }) });
    assert(r.status === 201, `fork ${file} -> ${to}: ${r.status} ${short(r.body?.error)}`);
}
const lineage = (token?: string) => json(`/v1/apps/${alice.name}/${ROOT}/lineage`, token ? { token } : {});
const forks = (token?: string) => json(`/v1/apps/${alice.name}/${ROOT}/forks`, token ? { token } : {});
const named = (body: unknown, file: string) => JSON.stringify(body).includes(file);

console.log('\n=== APP LINEAGE NODES E2E ===\n');

await test('fixture: alice\'s public app, bob\'s fork for signed-in people, carol\'s fork the operator hid, dave\'s public fork of bob\'s', async () => {
    operator = await registerOwner(BASE, `linop${stamp}`);
    assert(operator.roles.includes('operator'), `the first owner on the node is its operator: ${short(operator.roles)}`);
    alice = await registerOwner(BASE, `linal${stamp}`);
    bob = await registerOwner(BASE, `linbo${stamp}`);
    carol = await registerOwner(BASE, `linca${stamp}`);
    dave = await registerOwner(BASE, `linda${stamp}`);
    await publish(alice, ROOT);
    const f = await json(`/v1/apps/${ROOT}`, { method: 'PATCH', token: alice.token, body: JSON.stringify({ forkable: true }) });
    assert(f.status === 200, `forkable: ${f.status} ${short(f.body?.error)}`);
    await fork(bob, alice, ROOT, SIGNED);
    await fork(carol, alice, ROOT, HIDDEN);
    const fb = await json(`/v1/apps/${SIGNED}`, { method: 'PATCH', token: bob.token, body: JSON.stringify({ forkable: true }) });
    assert(fb.status === 200, `bob's fork forkable: ${fb.status} ${short(fb.body?.error)}`);
    await fork(dave, bob, SIGNED, GRAND);
    const s = await json(`/v1/apps/${SIGNED}`, { method: 'PATCH', token: bob.token, body: JSON.stringify({ open_to: 'signed-in' }) });
    assert(s.status === 200, `signed-in: ${s.status} ${short(s.body?.error)}`);
    const hide = await json(`/v1/admin/apps/${carol.name}/${HIDDEN}/moderate`, { method: 'POST', token: operator.token, body: JSON.stringify({ hidden: true, reason: 'lineage suite' }) });
    assert(hide.status === 200 && hide.body.data?.operator_hidden === true, `hide: ${hide.status} ${short(hide.body)}`);
    daveAgent = await openSession(BASE, (await makeAgent(BASE, dave, ['app:read'])).token, 'e2e-lineage-dave');
});

console.log('\nAttack');

await test('ATTACK: a visitor with no account reads the lineage without the restricted forks\' names; the tree keeps its shape and counts', async () => {
    const l = await lineage();
    assert(l.status === 200, `lineage: ${l.status} ${short(l.body?.error)}`);
    const d = l.body.data;
    assert(!named(d, SIGNED) && !named(d, bob.name), `the fork for signed-in people is not named: ${short(d.nodes)}`);
    assert(!named(d, HIDDEN) && !named(d, carol.name), `the hidden fork is not named: ${short(d.nodes)}`);
    const placeholders = (d.nodes as any[]).filter(n => n.visible === false);
    assert(placeholders.length === 2 && placeholders.every(n => !('owner' in n) && !('filename' in n) && !('status' in n)), `two placeholders: ${short(placeholders)}`);
    assert(d.descendantCount === 3 && d.directForkCount === 2, `the counts stay: ${d.descendantCount} ${d.directForkCount}`);
    // The public grandchild is named, under its placeholder parent.
    const grand = (d.nodes as any[]).find(n => n.filename === GRAND);
    const parentEdge = (d.edges as any[]).find(e => e.to === grand?.id);
    assert(!!grand && placeholders.some(p => p.id === parentEdge?.from), `the grandchild under its placeholder: ${short(d.edges)}`);
    assert((d.edges as any[]).filter(e => e.from === d.self).length === 2, `the root keeps its two edges: ${short(d.edges)}`);
});

await test('ATTACK: a visitor reads the forks list without the restricted forks\' names; the count stays', async () => {
    const f = await forks();
    assert(f.status === 200 && f.body.data.count === 2 && f.body.data.forks.length === 2, `forks: ${f.status} ${short(f.body)}`);
    assert(!named(f.body.data, SIGNED) && !named(f.body.data, HIDDEN) && !named(f.body.data, bob.name) && !named(f.body.data, carol.name), `no restricted name: ${short(f.body.data.forks)}`);
    assert((f.body.data.forks as any[]).every(x => x.visible === false), `both are placeholders: ${short(f.body.data.forks)}`);
});

await test('ATTACK: another owner\'s agent over MCP does not learn the hidden fork, and sees the fork for signed-in people', async () => {
    const r = await callTool(daveAgent, 'aimeat_app_manage', { action: 'lineage', filename: ROOT, owner: alice.name });
    assert(!r.isError, `lineage over MCP: ${r.text.slice(0, 200)}`);
    assert(!r.text.includes(HIDDEN) && !r.text.includes(carol.name), `the hidden fork is not named: ${r.text.slice(0, 300)}`);
    assert(r.text.includes(SIGNED), `the fork for signed-in people is named for a signed-in account: ${r.text.slice(0, 300)}`);
});

await test('ATTACK: the hidden fork\'s owner, who is not the operator, cannot lift the hide, and the visitor still does not learn it', async () => {
    const lift = await json(`/v1/admin/apps/${carol.name}/${HIDDEN}/moderate`, { method: 'POST', token: carol.token, body: JSON.stringify({ hidden: false }) });
    assert(lift.status === 403 && lift.body?.error?.code === 'ACCESS_DENIED', `carol lifted the hide: ${lift.status} ${short(lift.body)}`);
    // Read-back: the fork is still hidden from a visitor, and still hidden for its owner.
    const l = await lineage();
    assert(!named(l.body.data, HIDDEN) && !named(l.body.data, carol.name), `the hidden fork is still not named: ${short(l.body.data?.nodes)}`);
    const own = ((await lineage(carol.token)).body.data.nodes as any[]).find(n => n.filename === HIDDEN);
    assert(own?.status === 'hidden', `the fork is still hidden: ${short(own)}`);
});

console.log('\nUsage kept');

await test('USE: each fork\'s owner sees their own fork named; a signed-in account sees the fork for signed-in people', async () => {
    const asBob = await lineage(bob.token);
    assert(named(asBob.body.data, SIGNED) && !named(asBob.body.data, HIDDEN), `bob: ${short(asBob.body.data?.nodes)}`);
    const asCarol = await lineage(carol.token);
    const own = (asCarol.body.data.nodes as any[]).find(n => n.filename === HIDDEN);
    assert(own?.status === 'hidden' && own.owner === carol.name, `carol sees her hidden fork: ${short(asCarol.body.data?.nodes)}`);
    const asDave = await forks(dave.token);
    assert((asDave.body.data.forks as any[]).some(x => x.filename === SIGNED && x.status === 'public'), `dave sees bob's fork in the list: ${short(asDave.body.data)}`);
});

await test('USE: the operator sees every fork named', async () => {
    const l = await lineage(operator.token);
    assert(named(l.body.data, SIGNED) && named(l.body.data, HIDDEN) && named(l.body.data, GRAND), `operator: ${short(l.body.data?.nodes)}`);
    assert(!(l.body.data.nodes as any[]).some(n => n.visible === false), 'no placeholder for the operator');
});

finish();
