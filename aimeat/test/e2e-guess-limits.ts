/**
 * @file test/e2e-guess-limits.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The limits on guessing and on one request's work protect the rightful user and never
 *   keep them out (unit review 2026-12-10, round 9). On a node this suite boots, trusting the loopback
 *   proxy, so each request names its own address in X-Forwarded-For and the suite can be many guessers.
 *
 *   Designed use: the right share password opens a password share after many wrong ones from many
 *   addresses; the right pickup code opens a secret share after ten wrong ones from another address;
 *   the portal's comment batch of the threads on screen is answered; a member's access request
 *   notifies the workspace's creator, and again after a decision.
 *   Failure modes: wrong share passwords from many addresses slow every check on the share
 *   (F-02eef408e1); wrong codes from one address still stop that address, and the share's count slows
 *   its checks instead of refusing the right code (X-407c1294ba); a comment batch over 500 targets or
 *   50 workspaces is 400 (F-189411f890); a repeated access request while one waits sends no second
 *   notice, and the message is kept to 1000 characters (F-1906e6efa9).
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-guess-limits
 * @version-history
 *   v1.0.0 — 2026-12-12 — Initial (unit review 2026-12-10, round 9).
 */
import { BASE, assert, finish, test } from './helpers/harness.js';
import { bootNode } from './helpers/boot-node.js';
import { suitePort } from './helpers/free-port.js';
import { registerOwner, type RegisteredOwner } from './helpers/owner-login.js';
import { makeAgent } from './helpers/mcp-session.js';

type Body = Record<string, any>;
const stamp = Date.now().toString(36).slice(-5);

console.log('\n=== Guessing limits and request bounds E2E ===\n');

const PORT = suitePort(30600, BASE);
const node = await bootNode({
    port: PORT, nodeId: 'aimeat-guess-001-e2e',
    configure: (c) => { c.trustProxy = 'loopback'; },
});
const N = node.baseUrl;

let addressSeq = 0;
/** A new client address for each guesser: the node reads it from X-Forwarded-For. */
const nextAddress = (): string => { addressSeq++; return `198.51.${Math.floor(addressSeq / 250)}.${(addressSeq % 250) + 1}`; };

async function call(method: string, path: string, opts: { token?: string; body?: unknown; from?: string } = {}): Promise<{ status: number; body: Body; ms: number }> {
    const t0 = Date.now();
    const res = await fetch(`${N}${path}`, {
        method,
        headers: {
            'Content-Type': 'application/json',
            ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}),
            ...(opts.from ? { 'X-Forwarded-For': opts.from } : {}),
        },
        ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }),
    });
    const text = await res.text();
    let body: Body; try { body = JSON.parse(text); } catch { body = { _raw: text }; }
    return { status: res.status, body, ms: Date.now() - t0 };
}
const err = (r: { status: number; body: Body }) => `${r.status} ${JSON.stringify(r.body?.error ?? r.body?.data ?? r.body)}`.slice(0, 300);

let alice: RegisteredOwner;
let bob: RegisteredOwner;
let orgId = '';
const WS = 'ws1';
const WS_NAME = `Asiakas ${stamp}`;

await test('Seed: two owners, an open organism with one workspace and a published page, bob a member', async () => {
    alice = await registerOwner(N, `alice${stamp}`);
    bob = await registerOwner(N, `bob${stamp}`);
    const o = await call('POST', '/v1/organisms', { token: alice.token, body: { name: `Guess ${stamp}`, description: 'x', type: 'project', join_policy: 'open', visibility: 'public' } });
    assert(o.status === 201, `organism ${err(o)}`);
    orgId = o.body.data.organism.id;
    const root = `organism.${orgId}.w.${WS}`;
    await call('POST', '/v1/memory', { token: alice.token, body: { key: `organism.${orgId}.meta.workspaces`, value: { workspaces: [{ id: WS, name: WS_NAME, createdAt: new Date().toISOString(), createdBy: alice.name }] }, visibility: 'private' } });
    const m = await call('POST', '/v1/memory', { token: alice.token, body: { key: `${root}.meta.manifest`, value: { manifestVersion: '1.0', id: orgId, name: WS_NAME, kind: 'project', status: 'active', objectTypes: [{ name: 'page', schemaRef: 'schema:page@1', namespace: 'shared.pages', backing: 'memory', writeRole: 'member', cardinality: 'many', mode: 'document' }] }, visibility: 'private' } });
    assert(m.status === 201 || m.status === 200, `manifest ${err(m)}`);
    await call('POST', '/v1/memory', { token: alice.token, body: { key: `${root}.shared.pages.intro.latest`, value: { id: 'intro', title: 'Sopimus', markdown: '# Sopimus' }, visibility: 'private' } });
    const j = await call('POST', `/v1/organisms/${orgId}/join`, { token: bob.token, body: {} });
    assert(j.status === 201 || j.status === 200, `bob joins ${err(j)}`);
});

// ── 28. A share password: wrong guesses from many addresses ──────────────────────────────────────
const SHARE_PW = 'kesa';
const unlock = (password: string, from: string) => call('POST', `/v1/organisms/${orgId}/workspace/share/unlock`, { body: { ws: WS, password }, from });

await test('28a. one address is still stopped after ten wrong passwords (429), as before', async () => {
    const put = await call('PUT', `/v1/organisms/${orgId}/workspace/share?ws=${WS}`, { token: alice.token, body: { spaces: { page: true }, access: 'password', password: SHARE_PW } });
    assert(put.status === 200, `share password ${err(put)}`);
    const one = nextAddress();
    const seen: number[] = [];
    for (let i = 0; i < 11; i++) seen.push((await unlock(`vaara-${i}`, one)).status);
    assert(seen.slice(0, 10).every(s => s === 401) && seen[10] === 429, `statuses from one address: ${seen.join(',')}`);
});

await test('28b. wrong passwords from 60 addresses slow every check on the share (F-02eef408e1)', async () => {
    for (let i = 0; i < 60; i++) {
        const r = await unlock(`arvaus-${i}`, nextAddress());
        assert(r.status === 401, `guess ${i}: ${err(r)}`);
    }
    // Past 50 wrong passwords on the share, a check waits before the comparison. Before the fix the
    // share had no count of its own and this answered in the time of one password hash.
    const slowed = await unlock('arvaus-viela', nextAddress());
    assert(slowed.status === 401, `the next guess ${err(slowed)}`);
    assert(slowed.ms >= 1500, `the next guess on the share waited ${slowed.ms} ms, expected at least 1500`);
});

await test('28c. USE: the right password still opens the share after the guessing, from a new address', async () => {
    const r = await unlock(SHARE_PW, nextAddress());
    assert(r.status === 200 && typeof r.body.data?.share_token === 'string', `right password ${err(r)}`);
    const docs = await fetch(`${N}/v1/organisms/${orgId}/workspace/public/documents?ws=${WS}`, { headers: { 'X-Share-Token': r.body.data.share_token } });
    assert(docs.status === 200, `the token opens the shared documents: ${docs.status}`);
});

// ── 29. A secret share's pickup code: wrong codes do not keep the recipient out ──────────────────
await test('29a. after ten wrong codes from Bob\'s address, the right code opens the share from Carol\'s (X-407c1294ba)', async () => {
    const c = await call('POST', '/v1/secret-shares', { token: alice.token, body: { name: `R9_${stamp}`, content: 'salasana-123', recipients: { code: true }, protection: 'open', retention: 'keep' } });
    assert(c.status === 201, `share ${err(c)}`);
    const id = c.body.data.share.id as string;
    const code = c.body.data.code as string;
    const wrong = code.startsWith('KUHA-') ? 'AHVEN-0000-KUHA-KUHA' : 'KUHA-0000-AHVEN-AHVEN';
    const bobAddress = nextAddress();
    for (let i = 1; i <= 10; i++) {
        const w = await call('POST', `/v1/secret-shares/${id}/pickup-with-code`, { body: { code: wrong }, from: bobAddress });
        assert(w.status === 403 && w.body.error?.code === 'WRONG_CODE', `wrong code #${i} ${err(w)}`);
    }
    // Before the fix the share's count answered 429 TOO_MANY_TRIES here, the right code included.
    const carol = await call('POST', `/v1/secret-shares/${id}/pickup-with-code`, { body: { code }, from: nextAddress() });
    assert(carol.status === 200 && carol.body.data?.content?.text === 'salasana-123', `Carol's right code ${err(carol)}`);
    assert(carol.ms >= 200, `a check on a share past its wrong codes waits; it took ${carol.ms} ms`);
    // The address's own limit is unchanged: Bob's address is stopped, the right code included.
    const bobAgain = await call('POST', `/v1/secret-shares/${id}/pickup-with-code`, { body: { code }, from: bobAddress });
    assert(bobAgain.status === 429 && bobAgain.body.error?.code === 'TOO_MANY_TRIES', `Bob's address after ten wrong codes ${err(bobAgain)}`);
});

// ── 30. The comment batch: one request's work is bounded ────────────────────────────────────────
const batch = (instances: unknown[]) => call('POST', `/v1/organisms/${orgId}/comments/batch`, { token: alice.token, body: { instances, countsOnly: true } });

await test('30a. a batch of more than 500 targets is 400 (F-189411f890)', async () => {
    const r = await batch(Array.from({ length: 501 }, (_, i) => ({ ws: `x${i % 40}`, space: 'page', instance_id: `p${i}` })));
    assert(r.status === 400, `501 targets ${err(r)}`);
});

await test('30b. a batch naming more than 50 workspaces is 400 INVALID_INPUT (F-189411f890)', async () => {
    const r = await batch(Array.from({ length: 51 }, (_, i) => ({ ws: `y${i}`, space: 'page', instance_id: 'intro' })));
    assert(r.status === 400 && r.body.error?.code === 'INVALID_INPUT', `51 workspaces ${err(r)}`);
});

await test('30c. USE: a batch of 500 targets in 50 workspaces is answered, the readable workspace in it', async () => {
    const targets = [
        ...Array.from({ length: 499 }, (_, i) => ({ ws: i % 49 === 0 ? WS : `z${i % 49}`, space: 'page', instance_id: `p${i}` })),
        { ws: WS, space: 'page', instance_id: 'intro' },
    ];
    const r = await batch(targets);
    assert(r.status === 200, `500 targets ${err(r)}`);
    assert(r.body.data.comments[`${WS}\u0000page\u0000intro`]?.total === 0, `the readable target is answered: ${JSON.stringify(Object.keys(r.body.data.comments).length)}`);
});

// ── 31. A workspace access request: one notice per waiting request ──────────────────────────────
async function accessNotices(): Promise<Body[]> {
    const r = await call('GET', '/v1/notifications?limit=200', { token: alice.token });
    const list: Body[] = r.body.data?.notifications ?? r.body.data?.items ?? [];
    return list.filter(n => n.type === 'workspace_access_request' && String(n.title ?? '').includes(WS_NAME));
}

await test('31a. a repeated request while one waits sends no second notice; the message is kept to 1000 characters (F-1906e6efa9)', async () => {
    const long = 'päästä minut sisään '.repeat(250);
    const first = await call('POST', `/v1/organisms/${orgId}/workspace-access`, { token: bob.token, body: { ws: WS, message: long } });
    assert(first.status === 201 && !first.body.data.already_pending, `first request ${err(first)}`);
    for (let i = 0; i < 3; i++) {
        const again = await call('POST', `/v1/organisms/${orgId}/workspace-access`, { token: bob.token, body: { ws: WS, message: long } });
        assert(again.status === 201 && again.body.data.already_pending === true, `repeat ${i} ${err(again)}`);
    }
    const notices = await accessNotices();
    assert(notices.length === 1, `notices to the creator: ${notices.length}, expected 1`);
    assert(String(notices[0].body ?? '').length === 1000, `notice body ${String(notices[0].body ?? '').length} characters`);
});

await test('31b. USE: after a decision, a new request notifies again', async () => {
    const d = await call('POST', `/v1/organisms/${orgId}/workspace-access/decision`, { token: alice.token, body: { ws: WS, requester: bob.name, decision: 'deny' } });
    assert(d.status === 200, `deny ${err(d)}`);
    const again = await call('POST', `/v1/organisms/${orgId}/workspace-access`, { token: bob.token, body: { ws: WS, message: 'uudestaan' } });
    assert(again.status === 201 && !again.body.data.already_pending, `request after the decision ${err(again)}`);
    const notices = await accessNotices();
    assert(notices.length === 2, `notices after a decision: ${notices.length}, expected 2`);
});

await test('31c. USE: when a person and their agent both asked, a decision covers both rows and the next request notifies again', async () => {
    const deny = () => call('POST', `/v1/organisms/${orgId}/workspace-access/decision`, { token: alice.token, body: { ws: WS, requester: bob.name, decision: 'deny' } });
    const d1 = await deny();
    assert(d1.status === 200, `deny ${err(d1)}`);
    const bobAgent = await makeAgent(N, bob, ['organism:invite', 'organism:read']);
    const byAgent = await call('POST', `/v1/organisms/${orgId}/workspace-access`, { token: bobAgent.token, body: { ws: WS, message: 'agentti kysyy' } });
    assert(byAgent.status === 201 && !byAgent.body.data.already_pending, `the agent's request ${err(byAgent)}`);
    const byPerson = await call('POST', `/v1/organisms/${orgId}/workspace-access`, { token: bob.token, body: { ws: WS, message: 'minä myös' } });
    assert(byPerson.status === 201 && byPerson.body.data.already_pending === true, `the person's request while the agent's waits ${err(byPerson)}`);
    assert((await accessNotices()).length === 3, 'one notice for the agent\'s request');
    const d2 = await deny();
    assert(d2.status === 200, `deny both ${err(d2)}`);
    const list = await call('GET', `/v1/organisms/${orgId}/workspace-access?ws=${WS}`, { token: alice.token });
    const rows: Body[] = list.body.data?.requests ?? [];
    assert(!rows.some(r => r.status === 'pending'), `no row of the decided request stays pending: ${JSON.stringify(rows.map(r => r.status))}`);
    // Before the fix the decision wrote only the first row, the other stayed pending, and every later
    // request answered already_pending with no notice (change-prover run 10).
    const again = await call('POST', `/v1/organisms/${orgId}/workspace-access`, { token: bob.token, body: { ws: WS, message: 'kolmas kerta' } });
    assert(again.status === 201 && !again.body.data.already_pending, `request after deciding both ${err(again)}`);
    assert((await accessNotices()).length === 4, `notices after deciding both: ${(await accessNotices()).length}, expected 4`);
});

await new Promise<void>((r) => node.server.close(() => r()));
finish();
