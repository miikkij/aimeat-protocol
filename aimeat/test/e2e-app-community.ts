/**
 * @file e2e-app-community.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description E2E tests for an app's three listings (listed, community, unlisted). A community app
 *   is listed to people signed in to this node and to their agents, and to nobody else: the
 *   anonymous catalogue leaves it out, as it leaves out an unlisted one. Covers PATCH `listing`, the
 *   older `parked` boolean mapping onto it, a body where the two disagree, an unknown value, a
 *   re-publish keeping the listing, and another owner or a signed-out caller unable to change it.
 * @usage
 *   cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx \
 *     test/run-e2e-ci.ts --test=e2e-app-community
 * @version-history
 *   v1.1.0 — 2026-12-25 — An unlisted app opens to two strangers who know its address, the tool and the
 *     answers say so, and the two choices they name close it (consumer accounts phase 1, row 12).
 *   v1.0.0 — 2026-10-12 — Initial (wish-appcat-sovelluksen-n-kyvyys-listed-community-unlisted).
 */

import * as ed from '@noble/ed25519';
import { createHash } from 'node:crypto';
import { registerOwner } from './helpers/owner-login.js';
import { assert, BASE, expectHiddenFromOther, finish, json, test } from './helpers/harness.js';
import { callTool, makeAgent, openSession } from './helpers/mcp-session.js';
import { toolsOf } from './helpers/stranger-pairs.js';
ed.hashes.sha512 = (m: Uint8Array) =>
    new Uint8Array(createHash('sha512').update(m).digest());

const stamp = Date.now() % 100000;
const ownerA = `commowner${stamp}`;
const ownerB = `commmember${stamp}`;
const FILE = 'community-demo.html';

async function signMsg(privateKeyB64: string, message: string): Promise<string> {
    const sig = await ed.signAsync(new TextEncoder().encode(message), Buffer.from(privateKeyB64, 'base64'));
    return Buffer.from(sig).toString('base64');
}

const as = (token: string, opts: RequestInit = {}): RequestInit =>
    ({ ...opts, headers: { ...((opts.headers ?? {}) as Record<string, string>), Authorization: `Bearer ${token}` } });

const b64 = (html: string) => Buffer.from(html, 'utf8').toString('base64');

/** The row for the test app in a listing, or undefined. */
async function rowIn(token?: string) {
    const { body } = await json('/v1/apps?limit=200', token ? as(token) : {});
    return (body.data?.apps ?? []).find((a: any) => a.filename === FILE && a.owner === ownerA);
}

let tokenA = '';
let tokenB = '';
let agentTokenB = '';

console.log('\n=== App listings: listed, community, unlisted ===\n');

await test('Setup: two owners, an agent of the second, and one listed app', async () => {
    tokenA = (await registerOwner(BASE, ownerA)).token;
    tokenB = (await registerOwner(BASE, ownerB)).token;
    const agent = await json('/v1/agents', as(tokenB, {
        method: 'POST',
        body: JSON.stringify({ name: 'commagent', owner: ownerB, capabilities: ['actions'], scopes: ['*'], model: 'test-model' }),
    }));
    assert(agent.status === 201, `agent: ${agent.status} ${JSON.stringify(agent.body)}`);
    const timestamp = new Date().toISOString();
    const signature = await signMsg(agent.body.data.private_key, agent.body.data.agent.gaii + timestamp);
    const tok = await json('/v1/auth/token', { method: 'POST', body: JSON.stringify({ gaii: agent.body.data.agent.gaii, timestamp, signature }) });
    assert(tok.body.ok === true, `agent token: ${JSON.stringify(tok.body.error)}`);
    agentTokenB = tok.body.data.token;
    const pub = await json('/v1/apps', as(tokenA, {
        method: 'POST',
        body: JSON.stringify({ filename: FILE, content: b64('<h1>community</h1>'), name: 'Community Demo', description: 'for members', category: 'utility', tags: [] }),
    }));
    assert(pub.status === 201, `publish: ${pub.status} ${JSON.stringify(pub.body)}`);
    const row = await rowIn();
    assert(row?.listing === 'listed', `a new app reads listing "listed", got ${row?.listing}`);
});

await test('PATCH { listing: "community" } answers listing community and parked true', async () => {
    const { status, body } = await json(`/v1/apps/${FILE}`, as(tokenA, { method: 'PATCH', body: JSON.stringify({ listing: 'community' }) }));
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    assert(body.data?.listing === 'community', `listing community, got ${body.data?.listing}`);
    assert(body.data?.parked === true, `parked true (off every public surface), got ${body.data?.parked}`);
});

await test('A community app is NOT in the anonymous catalogue', async () => {
    assert(!(await rowIn()), 'the anonymous listing must not carry a community app');
});

await test('A community app IS in the listing of another signed-in member', async () => {
    const row = await rowIn(tokenB);
    assert(!!row, 'owner B, signed in, sees owner A\'s community app');
    assert(row.listing === 'community', `B reads listing community, got ${row.listing}`);
});

await test("A community app IS in the listing of a member's agent", async () => {
    assert(!!(await rowIn(agentTokenB)), 'owner B\'s agent sees owner A\'s community app');
});

await test('A community app is in its owner\'s own listing', async () => {
    const row = await rowIn(tokenA);
    assert(row?.listing === 'community', `owner reads listing community, got ${row?.listing}`);
});

await test('Re-publishing a community app keeps it community', async () => {
    const pub = await json('/v1/apps', as(tokenA, {
        method: 'POST',
        body: JSON.stringify({ filename: FILE, content: b64('<h1>community v2</h1>'), name: 'Community Demo', category: 'utility', tags: [] }),
    }));
    assert(pub.status === 201, `re-publish: ${pub.status}`);
    assert(!(await rowIn()), 'still out of the anonymous listing');
    assert((await rowIn(tokenB))?.listing === 'community', 'B still sees it as community');
});

await test('The link still opens a community app for anyone', async () => {
    const res = await fetch(`${BASE}/v1/apps/${ownerA}/${FILE}`);
    assert(res.status === 200, `direct download, got ${res.status}`);
    assert((await res.text()) === '<h1>community v2</h1>', 'serves the latest version');
});

await test('PATCH { listing: "unlisted" } takes it out of the member listing', async () => {
    const { status, body } = await json(`/v1/apps/${FILE}`, as(tokenA, { method: 'PATCH', body: JSON.stringify({ listing: 'unlisted' }) }));
    assert(status === 200 && body.data?.listing === 'unlisted', `status ${status}, listing ${body.data?.listing}`);
    assert(!(await rowIn(tokenB)), 'B no longer sees an unlisted app');
    assert((await rowIn(tokenA))?.listing === 'unlisted', 'the owner still does');
});

await test('An unlisted app opens to two strangers who know the address, and the owner is told so, over MCP and REST', async () => {
    const open = async () => {
        const signedOut = await fetch(`${BASE}/v1/apps/${ownerA}/${FILE}`);
        const member = await fetch(`${BASE}/v1/apps/${ownerA}/${FILE}`, as(tokenB));
        return [signedOut.status, member.status].join();
    };
    assert((await open()) === '200,200', `both strangers open it: ${await open()}`);

    const told = /anyone who knows the address opens it, unless open_to or an access code limits who may/;
    const agentA = await makeAgent(BASE, { name: ownerA, token: tokenA }, ['app:write', 'app:read', 'memory:read']);
    const mcp = await openSession(BASE, agentA.token);
    const tool = (await toolsOf(mcp)).find((t) => t.name === 'aimeat_app_manage');
    const described: string = tool?.inputSchema.properties?.listing?.description ?? '';
    assert(/there is no private listing: anyone who knows the address opens it/.test(described), `the tool says it where the choice is described: ${described}`);
    const set = await callTool(mcp, 'aimeat_app_manage', { action: 'settings', filename: FILE, listing: 'unlisted' });
    assert(!set.isError && told.test(set.text), `the tool's answer says it: ${set.text.slice(0, 400)}`);
    const rest = await json(`/v1/apps/${FILE}`, as(tokenA, { method: 'PATCH', body: JSON.stringify({ listing: 'unlisted' }) }));
    assert(told.test(JSON.stringify(rest.body.data)), `the route's answer says it: ${JSON.stringify(rest.body.data).slice(0, 400)}`);

    // Each of the two choices the sentence names closes it, and taking it back opens it again.
    const patch = async (body: object) => {
        const r = await json(`/v1/apps/${FILE}`, as(tokenA, { method: 'PATCH', body: JSON.stringify(body) }));
        assert(r.status === 200, `PATCH ${JSON.stringify(body)}: ${r.status} ${JSON.stringify(r.body.error)}`);
    };
    await patch({ access_code: 'closed-42' });
    assert(!(await open()).includes('200'), `an access code closes it to both: ${await open()}`);
    await patch({ access_code: null, open_to: 'signed-in' });
    const [signedOut, member] = (await open()).split(',');
    assert(signedOut !== '200' && member === '200', `open_to signed-in closes it to a caller signed out: ${signedOut}, ${member}`);
    await patch({ open_to: 'anyone' });
    assert((await open()) === '200,200', 'and it opens to both again');
});

await test('The older { parked: false } lists the app everywhere again', async () => {
    await json(`/v1/apps/${FILE}`, as(tokenA, { method: 'PATCH', body: JSON.stringify({ listing: 'community' }) }));
    const { status, body } = await json(`/v1/apps/${FILE}`, as(tokenA, { method: 'PATCH', body: JSON.stringify({ parked: false }) }));
    assert(status === 200 && body.data?.listing === 'listed', `status ${status}, listing ${body.data?.listing}`);
    assert((await rowIn())?.listing === 'listed', 'back in the anonymous listing');
});

await test('The older { parked: true } means unlisted, not community', async () => {
    const { body } = await json(`/v1/apps/${FILE}`, as(tokenA, { method: 'PATCH', body: JSON.stringify({ parked: true }) }));
    assert(body.data?.listing === 'unlisted', `listing unlisted, got ${body.data?.listing}`);
    assert(!(await rowIn(tokenB)), 'B does not see it');
});

await test('An unknown listing is refused 400 and changes nothing', async () => {
    const { status, body } = await json(`/v1/apps/${FILE}`, as(tokenA, { method: 'PATCH', body: JSON.stringify({ listing: 'members' }) }));
    assert(status === 400, `status ${status}: ${JSON.stringify(body)}`);
    assert(body.error?.code === 'INVALID_INPUT', `code INVALID_INPUT, got ${body.error?.code}`);
    assert((await rowIn(tokenA))?.listing === 'unlisted', 'still unlisted');
});

await test('listing and parked that disagree are refused 400 and change nothing', async () => {
    const { status, body } = await json(`/v1/apps/${FILE}`, as(tokenA, { method: 'PATCH', body: JSON.stringify({ listing: 'community', parked: false }) }));
    assert(status === 400, `status ${status}: ${JSON.stringify(body)}`);
    assert((await rowIn(tokenA))?.listing === 'unlisted', 'still unlisted');
});

await test("Another owner cannot change A's listing (PATCH → 404)", async () => {
    const { status } = await json(`/v1/apps/${FILE}`, as(tokenB, { method: 'PATCH', body: JSON.stringify({ listing: 'listed' }) }));
    expectHiddenFromOther({ status }, 'a cross-owner PATCH');
    assert((await rowIn(tokenA))?.listing === 'unlisted', 'still unlisted');
});

await test('Signed out, a listing change is refused (401) and changes nothing', async () => {
    const { status } = await json(`/v1/apps/${FILE}`, { method: 'PATCH', body: JSON.stringify({ listing: 'listed' }) });
    assert(status === 401, `a signed-out PATCH must be refused, got ${status}`);
    assert((await rowIn(tokenA))?.listing === 'unlisted', 'still unlisted');
});

await test('Cleanup: delete the test app', async () => {
    const { status } = await json(`/v1/apps/${FILE}`, as(tokenA, { method: 'DELETE' }));
    assert(status === 200, `delete: ${status}`);
});

finish();
