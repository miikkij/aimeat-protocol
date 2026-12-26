/**
 * @file test/e2e-refusals-apps-3.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Refusal tests for the package routes that no suite refused before: the packages tab,
 *   composing a set, proposing a template, the upstream check, a version's status, archiving a group,
 *   a node's entitlement, the author's sellers, the selling node's operator routes (catalogue, claim
 *   codes, redeeming a claim), automatic renewal, an install request and an installed copy's
 *   migration prompt.
 *
 *   WHY. Each of these routes is authenticated, and check:denial-coverage listed each as a route no
 *   registered suite asserts a refusal from (aimeat/security/route-refusal-exemptions.json). Every
 *   test here holds three things for its route (testing-requirements.md, Rule 2b): the second
 *   principal the route's own check is about is refused with the route's exact status and code
 *   (another owner, an agent of the owner without the scope or the owner role, or an owner who is not
 *   the operator), the rightful caller's same call answers 2xx in the same test, and a refused write
 *   leaves the stored state as it was. Where the rightful call needs an outside node (a package
 *   repository, a sale), the test says so in a comment and shows the call passing the gates instead.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-refusals-apps-3
 * @version-history
 *   2026-12-26 — Another account's install is a missing one to a stranger: 404, was 403 (consumer accounts phase 3).
 *   2026-12-15 — Rule 2b: the package is read after the author's archive.
 *   v1.0.0 — 2026-12-15 — Initial
 */
import { BASE, assert, expectHiddenFromOther, finish, json, test } from './helpers/harness.js';
import { registerOwner, setupOperator, type RegisteredOwner } from './helpers/owner-login.js';
import { makeAgent, type McpAgent } from './helpers/mcp-session.js';

const ADMIN_PW = process.env.AIMEAT_ADMIN_PASSWORD ?? 'test-admin-pw';
const STAMP = Date.now().toString(36).slice(-6);
const APP = `refpkg${STAMP}.html`;
const CUSTOMER_NODE = `aimeat-customer-${STAMP}`;

const bearer = (t: string): Record<string, string> => ({ Authorization: `Bearer ${t}` });
const b64 = (s: string): string => Buffer.from(s, 'utf8').toString('base64');
const short = (v: unknown): string => JSON.stringify(v ?? null).slice(0, 300);
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

let operator: RegisteredOwner; // the node's operator
let alice: RegisteredOwner;    // the package author
let bob: RegisteredOwner;      // another owner on the same node
let narrow: McpAgent;          // alice's agent holding none of the package words
let installer: McpAgent;       // alice's agent holding packages:write and no memory write
let group = '';                // alice's package group, URI-encoded
let version = '';
let instanceId = '';
let requestId = '';

const memoryPart = (prefix: string) => JSON.stringify({ entries: [{ key: `${prefix}.index`, value: { items: ['a'] }, visibility: 'private' }] });

console.log('\n=== Refusals: package routes ===\n');

await test('setup: an operator, two owners, two agents, an app, a published package, an installed copy and an install request', async () => {
    // The first account on a fresh node is its operator; the setup route takes that role, so the
    // owners below hold no operator override.
    operator = await setupOperator(BASE, ADMIN_PW, `refop3${STAMP}`);
    alice = await registerOwner(BASE, `alice${STAMP}`);
    bob = await registerOwner(BASE, `bob${STAMP}`);
    for (const o of [alice, bob]) assert(!o.roles.includes('operator'), `${o.name} must not be the operator`);
    narrow = await makeAgent(BASE, alice, ['memory:read'], `narrow${STAMP}`);
    installer = await makeAgent(BASE, alice, ['packages:write', 'memory:read'], `installer${STAMP}`);

    const pub = await json('/v1/apps', { method: 'POST', headers: bearer(alice.token), body: JSON.stringify({ filename: APP, name: APP, description: 'refusal fixture', category: 'utility', content: b64('<!doctype html><title>pkg</title><p>pkg') }) });
    assert(pub.status === 201, `publish the app: ${pub.status} ${short(pub.body?.error)}`);

    const made = await json('/v1/packages', {
        method: 'POST', headers: bearer(alice.token),
        body: JSON.stringify({ name: `errands${STAMP}`, description: 'refusal fixture', category: 'utility', visibility: 'public', components: [
            { id: 'seed', type: 'memory', label: 'Seed records', content: memoryPart(`errands${STAMP}`), dependencies: [] },
        ] }),
    });
    assert(made.status === 201, `create the package: ${made.status} ${short(made.body?.error)}`);
    assert(made.body.data.status === 'published', `published: ${made.body.data.status}`);
    group = encodeURIComponent(made.body.data.packageGroupId as string);
    version = made.body.data.version as string;

    const inst = await json(`/v1/packages/${group}/install`, { method: 'POST', headers: bearer(alice.token), body: JSON.stringify({ label: 'mine' }) });
    assert(inst.status === 201, `owner installs: ${inst.status} ${short(inst.body?.error)}`);
    instanceId = inst.body.data.id as string;

    const asked = await json(`/v1/packages/${group}/install`, { method: 'POST', headers: bearer(installer.token), body: JSON.stringify({ label: 'asked' }) });
    assert(asked.status === 202 && typeof asked.body.data?.request_id === 'string', `agent install becomes a request: ${asked.status} ${short(asked.body?.error ?? asked.body?.data)}`);
    requestId = asked.body.data.request_id as string;

    await sleep(1100);   // a version is named by its time, to the second
    const v2 = await json(`/v1/packages/${group}/versions`, {
        method: 'POST', headers: bearer(alice.token),
        body: JSON.stringify({ changelog: 'more seed', status: 'published', components: [
            { id: 'seed', type: 'memory', label: 'Seed records', content: memoryPart(`errands${STAMP}.v2`), dependencies: [] },
        ] }),
    });
    assert(v2.status === 201, `second version: ${v2.status} ${short(v2.body?.error)}`);
});

// ── /v1/packages/tab, /v1/packages/compose-set ──────────────────────────────────────────────────

await test('tab and compose-set: an agent is refused the owner\'s tab and composing without packages:publish', async () => {
    const tab = await json('/v1/packages/tab', { headers: bearer(narrow.token) });
    assert(tab.status === 403 && tab.body?.error?.code === 'ACCESS_DENIED', `agent reads the tab: ${tab.status} ${short(tab.body?.error)}`);
    const ownTab = await json('/v1/packages/tab', { headers: bearer(alice.token) });
    assert(ownTab.status === 200, `owner reads the tab: ${ownTab.status} ${short(ownTab.body?.error)}`);

    const body = JSON.stringify({ name: `set${STAMP}`, apps: [APP], dry_run: true });
    const set = await json('/v1/packages/compose-set', { method: 'POST', headers: bearer(narrow.token), body });
    assert(set.status === 403 && set.body?.error?.code === 'SCOPE_DENIED', `agent composes: ${set.status} ${short(set.body?.error)}`);
    const ownSet = await json('/v1/packages/compose-set', { method: 'POST', headers: bearer(alice.token), body });
    assert(ownSet.status === 200 && ownSet.body.data.dry_run === true, `owner composes a dry run: ${ownSet.status} ${short(ownSet.body?.error ?? ownSet.body?.data)}`);
});

// ── /v1/packages/:groupId ───────────────────────────────────────────────────────────────────────

await test('a package group: only its author checks upstream, changes a version\'s status, proposes it or archives it', async () => {
    const up = await json(`/v1/packages/${group}/upstream-check`, { headers: bearer(bob.token) });
    assert(up.status === 403 && up.body?.error?.code === 'FORBIDDEN', `another owner checks upstream: ${up.status} ${short(up.body?.error)}`);
    const upAgent = await json(`/v1/packages/${group}/upstream-check`, { headers: bearer(narrow.token) });
    assert(upAgent.status === 403 && upAgent.body?.error?.code === 'SCOPE_DENIED', `agent checks upstream: ${upAgent.status} ${short(upAgent.body?.error)}`);
    const ownUp = await json(`/v1/packages/${group}/upstream-check`, { headers: bearer(alice.token) });
    assert(ownUp.status === 200 && ownUp.body.data.hasUpstream === false, `author checks upstream: ${ownUp.status} ${short(ownUp.body?.error ?? ownUp.body?.data)}`);

    const statusOf = async () => (await json(`/v1/packages/${group}/versions/${version}`)).body?.data?.status;
    const patch = await json(`/v1/packages/${group}/versions/${version}`, { method: 'PATCH', headers: bearer(bob.token), body: JSON.stringify({ status: 'archived' }) });
    assert(patch.status === 403 && patch.body?.error?.code === 'FORBIDDEN', `another owner changes the status: ${patch.status} ${short(patch.body?.error)}`);
    const patchAgent = await json(`/v1/packages/${group}/versions/${version}`, { method: 'PATCH', headers: bearer(narrow.token), body: JSON.stringify({ status: 'archived' }) });
    assert(patchAgent.status === 403 && patchAgent.body?.error?.code === 'SCOPE_DENIED', `agent changes the status: ${patchAgent.status} ${short(patchAgent.body?.error)}`);
    assert(await statusOf() === 'published', 'the refused changes left the version published');
    const ownPatch = await json(`/v1/packages/${group}/versions/${version}`, { method: 'PATCH', headers: bearer(alice.token), body: JSON.stringify({ status: 'published' }) });
    assert(ownPatch.status === 200, `author sets the status: ${ownPatch.status} ${short(ownPatch.body?.error)}`);

    const prop = await json(`/v1/packages/${group}/propose`, { method: 'POST', headers: bearer(bob.token) });
    assert(prop.status === 403 && prop.body?.error?.code === 'FORBIDDEN', `another owner proposes: ${prop.status} ${short(prop.body?.error)}`);
    const propAgent = await json(`/v1/packages/${group}/propose`, { method: 'POST', headers: bearer(narrow.token) });
    assert(propAgent.status === 403 && propAgent.body?.error?.code === 'ACCESS_DENIED', `agent proposes: ${propAgent.status} ${short(propAgent.body?.error)}`);
    // 201 is a new listing; 200 would be a listing the refused calls had made.
    const ownProp = await json(`/v1/packages/${group}/propose`, { method: 'POST', headers: bearer(alice.token) });
    assert(ownProp.status === 201 && ownProp.body.data.status === 'pending_review', `author proposes: ${ownProp.status} ${short(ownProp.body?.error ?? ownProp.body?.data)}`);
});

await test('entitlements: another owner cannot revoke a node\'s grant, an agent without packages:write cannot either', async () => {
    // A grant is bound to the node key of a peer, and the test node has no peer and is not a package
    // repository that could register one, so no grant exists to revoke. The author check runs before
    // the grant is looked up, so the refusals below are the route's own; the author's call passes the
    // gates and finds no grant.
    const count = async () => ((await json(`/v1/packages/${group}/entitlements`, { headers: bearer(alice.token) })).body?.data?.entitlements ?? []).length as number;
    const before = await count();

    const theirs = await json(`/v1/packages/${group}/entitlements/${CUSTOMER_NODE}`, { method: 'DELETE', headers: bearer(bob.token) });
    assert(theirs.status === 403 && theirs.body?.error?.code === 'FORBIDDEN', `another owner revokes: ${theirs.status} ${short(theirs.body?.error)}`);
    const agent = await json(`/v1/packages/${group}/entitlements/${CUSTOMER_NODE}`, { method: 'DELETE', headers: bearer(narrow.token) });
    assert(agent.status === 403 && agent.body?.error?.code === 'SCOPE_DENIED', `agent revokes: ${agent.status} ${short(agent.body?.error)}`);
    assert(await count() === before, 'the refused revokes changed no grant');
    const ok = await json(`/v1/packages/${group}/entitlements/${CUSTOMER_NODE}`, { method: 'DELETE', headers: bearer(alice.token) });
    assert(ok.status === 404 && ok.body?.error?.code === 'NOT_FOUND', `author revokes: ${ok.status} ${short(ok.body?.error)}`);
});

// ── /v1/package-sellers ─────────────────────────────────────────────────────────────────────────

await test('sellers: an agent without packages:write cannot list or remove the author\'s sellers', async () => {
    const list = await json('/v1/package-sellers', { headers: bearer(narrow.token) });
    assert(list.status === 403 && list.body?.error?.code === 'SCOPE_DENIED', `agent lists sellers: ${list.status} ${short(list.body?.error)}`);
    const own = await json('/v1/package-sellers', { headers: bearer(alice.token) });
    assert(own.status === 200 && Array.isArray(own.body.data.sellers), `author lists sellers: ${own.status} ${short(own.body?.error ?? own.body?.data)}`);

    const del = await json(`/v1/package-sellers/${CUSTOMER_NODE}`, { method: 'DELETE', headers: bearer(narrow.token) });
    assert(del.status === 403 && del.body?.error?.code === 'SCOPE_DENIED', `agent removes a seller: ${del.status} ${short(del.body?.error)}`);
    // Positive control without a 2xx: a seller is added only on a node in the package repository
    // role, which the test node is not, so the author's call is shown to pass the gates and reach the
    // service, which finds no such seller.
    const ownDel = await json(`/v1/package-sellers/${CUSTOMER_NODE}`, { method: 'DELETE', headers: bearer(alice.token) });
    assert(ownDel.status === 404 && ownDel.body?.error?.code === 'NOT_FOUND', `author removes a seller: ${ownDel.status} ${short(ownDel.body?.error)}`);
});

// ── The selling node's operator routes, and the buyer's automatic renewal ───────────────────────

await test('package sales: an owner who is not the operator is refused the catalogue, claim codes and redeeming a claim', async () => {
    const cat = await json('/v1/package-sales/catalogue', { headers: bearer(alice.token) });
    assert(cat.status === 403 && cat.body?.error?.code === 'ACCESS_DENIED', `owner reads the sale catalogue: ${cat.status} ${short(cat.body?.error)}`);
    const opCat = await json('/v1/package-sales/catalogue', { headers: bearer(operator.token) });
    assert(opCat.status === 200 && Array.isArray(opCat.body.data.entries), `operator reads the sale catalogue: ${opCat.status} ${short(opCat.body?.error)}`);

    const claimBody = JSON.stringify({ repository: 'aimeat-repository-001', group_id: decodeURIComponent(group) });
    const claims = await json('/v1/package-sales/claims', { method: 'PUT', headers: bearer(alice.token), body: claimBody });
    assert(claims.status === 403 && claims.body?.error?.code === 'ACCESS_DENIED', `owner makes a claim code: ${claims.status} ${short(claims.body?.error)}`);
    const redeem = await json('/v1/package-claims', { method: 'POST', headers: bearer(alice.token), body: JSON.stringify({ repository: 'aimeat-repository-001', group_id: decodeURIComponent(group), code: 'X' }) });
    assert(redeem.status === 403 && redeem.body?.error?.code === 'ACCESS_DENIED', `owner redeems a claim: ${redeem.status} ${short(redeem.body?.error)}`);
    // Positive control without a 2xx: both calls are sent to a package repository, which the test
    // node has none of, so the operator's calls are shown to pass the operator gate and be answered
    // by the service, which finds the repository is no peer.
    const opClaims = await json('/v1/package-sales/claims', { method: 'PUT', headers: bearer(operator.token), body: claimBody });
    assert(opClaims.status === 409 && opClaims.body?.error?.code === 'PEER_UNKNOWN', `operator makes a claim code: ${opClaims.status} ${short(opClaims.body?.error)}`);
    const opRedeem = await json('/v1/package-claims', { method: 'POST', headers: bearer(operator.token), body: JSON.stringify({ repository: 'aimeat-repository-001', group_id: decodeURIComponent(group), code: 'X' }) });
    assert(opRedeem.status === 409 && opRedeem.body?.error?.code === 'PEER_UNKNOWN', `operator redeems a claim: ${opRedeem.status} ${short(opRedeem.body?.error)}`);
});

await test('automatic renewal: an agent without commerce:buy is refused; the owner\'s call reaches the subscription check', async () => {
    const body = JSON.stringify({ repository: 'aimeat-repository-001', group_id: decodeURIComponent(group), node_id: CUSTOMER_NODE, auto_renew: false });
    const agent = await json('/v1/package-sales/subscriptions/auto-renew', { method: 'PUT', headers: bearer(narrow.token), body });
    assert(agent.status === 403 && agent.body?.error?.code === 'SCOPE_DENIED', `agent sets automatic renewal: ${agent.status} ${short(agent.body?.error)}`);
    // Positive control without a 2xx: a subscription is made by a sale through a package repository,
    // which the test node has none of; the owner's call passes the gates and finds no subscription.
    const own = await json('/v1/package-sales/subscriptions/auto-renew', { method: 'PUT', headers: bearer(alice.token), body });
    assert(own.status === 404 && own.body?.error?.code === 'NOT_FOUND', `owner sets automatic renewal: ${own.status} ${short(own.body?.error)}`);
});

// ── /v1/package-install-requests/:id, /v1/instances/:id/migration-prompt ────────────────────────

await test('install request: another owner finds none, an agent without packages:write is refused, the owner reads it', async () => {
    expectHiddenFromOther(await json(`/v1/package-install-requests/${requestId}`, { headers: bearer(bob.token) }), 'another owner reads the request');
    const agent = await json(`/v1/package-install-requests/${requestId}`, { headers: bearer(narrow.token) });
    assert(agent.status === 403 && agent.body?.error?.code === 'SCOPE_DENIED', `agent reads the request: ${agent.status} ${short(agent.body?.error)}`);
    const own = await json(`/v1/package-install-requests/${requestId}`, { headers: bearer(alice.token) });
    assert(own.status === 200 && own.body.data.request?.id === requestId, `owner reads the request: ${own.status} ${short(own.body?.error ?? own.body?.data)}`);
});

await test('migration prompt: another owner and an agent without packages:write are refused, the owner gets it', async () => {
    const body = JSON.stringify({ components: ['seed'] });
    const theirs = await json(`/v1/instances/${instanceId}/migration-prompt`, { method: 'POST', headers: bearer(bob.token), body });
    expectHiddenFromOther(theirs, 'another account');
    assert(theirs.body?.error?.code === 'NOT_FOUND', `another owner asks: ${theirs.status} ${short(theirs.body?.error)}`);
    const agent = await json(`/v1/instances/${instanceId}/migration-prompt`, { method: 'POST', headers: bearer(narrow.token), body });
    assert(agent.status === 403 && agent.body?.error?.code === 'SCOPE_DENIED', `agent asks: ${agent.status} ${short(agent.body?.error)}`);
    const own = await json(`/v1/instances/${instanceId}/migration-prompt`, { method: 'POST', headers: bearer(alice.token), body });
    assert(own.status === 200 && typeof own.body.data?.migratePrompt === 'string', `owner asks: ${own.status} ${short(own.body?.error ?? own.body?.data)}`);
});

await test('archiving a group: another owner and an agent without app:manage are refused, the author archives it', async () => {
    const theirs = await json(`/v1/packages/${group}`, { method: 'DELETE', headers: bearer(bob.token) });
    assert(theirs.status === 403 && theirs.body?.error?.code === 'FORBIDDEN', `another owner archives: ${theirs.status} ${short(theirs.body?.error)}`);
    const agent = await json(`/v1/packages/${group}`, { method: 'DELETE', headers: bearer(narrow.token) });
    assert(agent.status === 403 && agent.body?.error?.code === 'SCOPE_DENIED', `agent archives: ${agent.status} ${short(agent.body?.error)}`);
    const still = await json(`/v1/packages/${group}`, { headers: bearer(alice.token) });
    assert(still.status === 200 && still.body.data.status === 'published', `the refused archives left the package: ${still.status} ${short(still.body?.data?.status)}`);
    const ok = await json(`/v1/packages/${group}`, { method: 'DELETE', headers: bearer(alice.token) });
    assert(ok.status === 200 && ok.body.data.archived === true, `author archives: ${ok.status} ${short(ok.body?.error)}`);
    const after = await json(`/v1/packages/${group}`, { headers: bearer(alice.token) });
    assert(after.body?.data?.status !== 'published', `the archived package no longer reads published: ${after.status} ${short(after.body?.data?.status)}`);
});

finish();
