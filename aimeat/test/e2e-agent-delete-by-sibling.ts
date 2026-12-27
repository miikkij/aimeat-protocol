/**
 * @file test/e2e-agent-delete-by-sibling.ts
 * @description An agent ending an agent it created, and every way that must be refused.
 *
 *   The case is a fleet concierge: a hatchery instance registers agents on its owner's behalf
 *   through same-owner auto-approval, and when its container is deprovisioned it has to clear those
 *   agents away. Until now it could not — DELETE /v1/agents/:name was owner-only — so the credential
 *   that could create an agent could never end one, and a deprovisioned instance left its whole
 *   fleet behind.
 *
 *   Three conditions, and the suite exists to prove each one is load-bearing on its own: same owner,
 *   `agent:delete`, and `registeredBy` naming the caller. Same-owner alone would let every agent an
 *   owner has kill every sibling it never made; the scope alone would hand one approved agent the
 *   whole fleet. The pair is the narrow thing.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=agent-delete-by-sibling
 * @version-history
 *   2026-12-26 — The welcome page an agent published stays open under the account (security review U9).
 *   2026-12-22 — A new agent of a removed one's name has neither the agent it proposed nor its goal
 *     (security review portion 31).
 *   2026-12-15 — Rule 2b: the owner's agent list is read after the owner's delete.
 *   v1.0.0 — 2026-08-13 — Initial, with the route.
 */

import * as ed from '@noble/ed25519';
import { createHash } from 'node:crypto';
import { ownerSignIn } from './helpers/owner-login.js';
import { assert, BASE, finish, json, test } from './helpers/harness.js';
ed.hashes.sha512 = (m: Uint8Array) => new Uint8Array(createHash('sha512').update(m).digest());
async function sign(privB64: string, message: string): Promise<string> {
    return Buffer.from(await ed.signAsync(new TextEncoder().encode(message), Buffer.from(privB64, 'base64'))).toString('base64');
}

async function setupOwner(label: string) {
    const owner = `adel${label}${Date.now()}`;
    const body = JSON.stringify({ username: owner, display_name: 'T', password: 'DeleteMe1234567' });
    let r = await json('/v1/ghii', { method: 'POST', body });
    for (let i = 0; r.status === 429 && i < 8; i++) {
        await new Promise(res => setTimeout(res, 1500));
        r = await json('/v1/ghii', { method: 'POST', body });
    }
    assert(r.status === 201, `ghii ${r.status}: ${JSON.stringify(r.body?.error)}`);
    const tok = await ownerSignIn(BASE, owner, 'DeleteMe1234567');
    return { owner, ownerToken: tok.body.data.token as string };
}

/** An agent the OWNER registers directly, with the scopes given. */
async function ownerRegisters(owner: string, ownerToken: string, name: string, scopes: string[]) {
    const ag = await json('/v1/agents', {
        method: 'POST', headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ name, owner, capabilities: [], mode: 'interactive', scopes }),
    });
    assert(ag.status === 201, `agent ${name}: ${ag.status} ${JSON.stringify(ag.body?.error)}`);
    const gaii = ag.body.data.agent.gaii as string;
    const ts = new Date().toISOString();
    const tok = await json('/v1/auth/token', {
        method: 'POST',
        body: JSON.stringify({ gaii, timestamp: ts, signature: await sign(ag.body.data.private_key, gaii + ts) }),
    });
    return { name, gaii, token: tok.body.data.token as string };
}

/** An agent registered BY another agent, through same-owner auto-approval. */
async function siblingRegisters(creatorToken: string, owner: string, name: string, scopes?: string[]) {
    const start = await json('/v1/agents/device-authorize', {
        method: 'POST', headers: { Authorization: `Bearer ${creatorToken}` },
        body: JSON.stringify({ owner, agent_name: name, ...(scopes ? { scopes } : {}) }),
    });
    assert(start.status === 200, `device-authorize ${name}: ${start.status} ${JSON.stringify(start.body?.error)}`);
    assert(start.body.data.auto_approved === true, `${name} should be auto-approved by its sibling`);
    const poll = await json('/v1/agents/device-token', {
        method: 'POST',
        body: JSON.stringify({ device_code: start.body.data.device_code, grant_type: 'urn:ietf:params:oauth:grant-type:device_code' }),
    });
    assert(poll.status === 200, `device-token ${name}: ${poll.status}`);
    return { name, gaii: poll.body.gaii as string, token: poll.body.access_token as string };
}

const del = (name: string, token: string) =>
    json(`/v1/agents/${name}`, { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } });

console.log('\n=== An agent deletes what it created ===\n');

async function run() {
    const o = await setupOwner('a');
    const auth = { Authorization: `Bearer ${o.ownerToken}` };

    // The concierge holds agent:delete. `plain` holds everything else a wildcard carries, which is
    // how the suite shows the scope is doing work rather than the wildcard.
    const concierge = await ownerRegisters(o.owner, o.ownerToken, 'concierge', ['*']);
    const plain = await ownerRegisters(o.owner, o.ownerToken, 'plain', ['memory:read', 'memory:write', 'agent:write']);

    const built = await siblingRegisters(concierge.token, o.owner, 'newsbot');
    const alsoBuilt = await siblingRegisters(concierge.token, o.owner, 'trendbot');

    await test('the node records who asked for the agent', async () => {
        const { body } = await json('/v1/agents', { headers: auth });
        const rec = (body.data.agents ?? []).find((a: any) => a.name === 'newsbot');
        assert(!!rec, 'newsbot is listed');
        assert(rec.registered_by === concierge.gaii,
            `expected registered_by=${concierge.gaii}, got ${rec.registered_by}`);
        const own = (body.data.agents ?? []).find((a: any) => a.name === 'concierge');
        assert(own.registered_by === o.owner, `an owner-registered agent names the owner, got ${own.registered_by}`);
    });

    await test('an agent without the permission cannot delete what IT created', async () => {
        // Explicit scopes, and narrow ones: an agent approver may only pass on what it already
        // holds, and `plain` does not hold the node defaults in full. That guard is not what this
        // test is about, so it is stepped around rather than tripped.
        const mine = await siblingRegisters(plain.token, o.owner, 'plainschild', ['memory:read']);
        const r = await del(mine.name, plain.token);
        assert(r.status === 403, `expected 403, got ${r.status}`);
        // requireRoleOrScope refuses with ACCESS_DENIED, and names the word it wanted — which is
        // what makes the refusal actionable: the owner has a box to tick.
        assert(r.body.error?.code === 'ACCESS_DENIED', `expected ACCESS_DENIED, got ${r.body.error?.code}`);
        assert(String(r.body.error?.message).includes('agent:delete'),
            `the refusal must name the missing permission: ${r.body.error?.message}`);
        // Cleanup through the owner, so the rest of the suite starts clean.
        await del(mine.name, o.ownerToken);
    });

    await test('the concierge cannot delete an agent it did not create', async () => {
        const r = await del(plain.name, concierge.token);
        assert(r.status === 403, `expected 403, got ${r.status}`);
        assert(r.body.error?.code === 'ACCESS_DENIED', `expected ACCESS_DENIED, got ${r.body.error?.code}`);
        const list = await json('/v1/agents', { headers: auth });
        assert((list.body.data.agents ?? []).some((a: any) => a.name === 'plain'), 'plain still exists');
    });

    await test('nor one a SIBLING created — which is the case the header is about', async () => {
        // The test above points the concierge at `plain`, whom the OWNER registered, so
        // registered_by is the bare owner name. Change the guard in routes/agents/management.ts from
        // `agent.registeredBy !== req.auth!.sub` to `agent.registeredBy === ownerName` — protect only
        // what the human registered directly — and every case in this file still passes: plain is
        // owner-registered, the self-delete is still refused, the concierge still deletes its own,
        // the cross-owner case is still 404. Nine green, while any agent holding agent:delete
        // destroys every agent any sibling ever created under that owner, live sessions included.
        //
        // So: an agent registered by a DIFFERENT agent, offered to the concierge.
        const theirs = await siblingRegisters(plain.token, o.owner, 'plainsward', ['memory:read']);
        const listed = await json('/v1/agents', { headers: auth });
        const rec = (listed.body.data.agents ?? []).find((a: any) => a.name === 'plainsward');
        assert(rec?.registered_by === plain.gaii,
            `the fixture has to be sibling-registered, got ${rec?.registered_by}`);

        const r = await del(theirs.name, concierge.token);
        assert(r.status === 403, `the concierge deleted a sibling's agent: ${r.status} ${JSON.stringify(r.body?.error)}`);
        assert(r.body.error?.code === 'ACCESS_DENIED', `expected ACCESS_DENIED, got ${r.body.error?.code}`);

        const after = await json('/v1/agents', { headers: auth });
        assert((after.body.data.agents ?? []).some((a: any) => a.name === 'plainsward'),
            'the refused delete removed it anyway');

        // Cleanup through the owner, so the rest of the suite starts clean. `plain` is not offered
        // the delete here: it lacks agent:delete, which the test two above already proves, and a
        // refusal for the wrong reason would say nothing about ownership.
        await del(theirs.name, o.ownerToken);
    });

    await test('the concierge cannot delete itself', async () => {
        const r = await del(concierge.name, concierge.token);
        assert(r.status === 403, `expected 403, got ${r.status}`);
    });

    await test('the concierge DELETES the agent it created, and the sessions go with it', async () => {
        const r = await del(built.name, concierge.token);
        assert(r.status === 200, `expected 200, got ${r.status}: ${JSON.stringify(r.body?.error)}`);
        assert(r.body.data.sessions_revoked >= 1, `expected at least one session ended, got ${r.body.data.sessions_revoked}`);

        const still = await json('/v1/memory?limit=1', { headers: { Authorization: `Bearer ${built.token}` } });
        assert(still.status === 401, `the deleted agent's own token must be dead, got ${still.status}`);

        const list = await json('/v1/agents', { headers: auth });
        const names = (list.body.data.agents ?? []).map((a: any) => a.name);
        assert(!names.includes('newsbot'), 'newsbot is gone');
        assert(names.includes('trendbot'), 'its sibling is untouched');
    });

    await test('a different owner\'s agent cannot reach it at all', async () => {
        const o2 = await setupOwner('b');
        const stranger = await ownerRegisters(o2.owner, o2.ownerToken, 'stranger', ['*']);
        const r = await del(alsoBuilt.name, stranger.token);
        assert(r.status === 404, `a foreign name resolves under the caller's own owner, so 404; got ${r.status}`);
        const list = await json('/v1/agents', { headers: auth });
        assert((list.body.data.agents ?? []).some((a: any) => a.name === 'trendbot'), 'trendbot survives');
        await json(`/v1/owners/${encodeURIComponent(o2.owner)}`, { method: 'DELETE', headers: { Authorization: `Bearer ${o2.ownerToken}` } });
    });

    await test('the owner can still delete anything of theirs', async () => {
        const r = await del(alsoBuilt.name, o.ownerToken);
        assert(r.status === 200, `owner delete ${r.status}`);
        const list = await json('/v1/agents', { headers: { Authorization: `Bearer ${o.ownerToken}` } });
        assert(!(list.body.data.agents ?? []).some((a: any) => a.name === alsoBuilt.name), 'the deleted agent is not on the owner\'s list');
    });

    await test('a device authorization now waits two hours', async () => {
        const start = await json('/v1/agents/device-authorize', {
            method: 'POST',
            body: JSON.stringify({ owner: o.owner, agent_name: 'patientbot' }),
        });
        assert(start.status === 200, `device-authorize ${start.status}`);
        assert(start.body.data.expires_in === 7200, `expected 7200, got ${start.body.data.expires_in}`);
        assert(start.body.data.status === 'pending', 'an unauthenticated call still needs the human');
    });

    // secaudit2026oct26, saverAuthority:deleted-agent-authority-revived-by-same-name-agent. A schedule
    // whose agent is gone says "Approve it again": a new agent under the same name runs it, and that
    // stays (the owner's approval, or an agent the owner let approve, is the approval). The owner is
    // told at both ends: what stops at the delete, and what the new agent takes over.
    await test('the standing work of a removed agent: the owner is told what stops, and what a new agent of the same name takes over', async () => {
        const keeper = await ownerRegisters(o.owner, o.ownerToken, 'keeper', ['*']);
        const s = await json('/v1/schedules', {
            method: 'POST', headers: { Authorization: `Bearer ${keeper.token}` },
            body: JSON.stringify({ kind: 'ai', cron: '0 8 * * *', display_name: 'Keeper digest', prompt: 'Summarise the news.' }),
        });
        assert(s.status === 201, `the agent's schedule: ${s.status} ${JSON.stringify(s.body?.error)}`);
        const d = await del('keeper', o.ownerToken);
        assert(d.status === 200 && d.body.data.standing_work?.schedules === 1, `the delete says what stops: ${JSON.stringify(d.body?.data)}`);
        const notices = async () => ((await json('/v1/notifications', { headers: auth })).body?.data?.notifications ?? []) as any[];
        const stopped = (await notices()).find(n => n.i18n?.key === 'agent_standing_work_stopped' && n.i18n?.vars?.agent === 'keeper');
        assert(!!stopped && String(stopped.i18n.vars.schedules) === '1', `the owner is told what stops: ${JSON.stringify(stopped)}`);
        await siblingRegisters(concierge.token, o.owner, 'keeper');
        const resumed = (await notices()).find(n => n.i18n?.key === 'agent_standing_work_resumed' && n.i18n?.vars?.agent === 'keeper');
        assert(!!resumed && String(resumed.i18n.vars.schedules) === '1', `the owner is told what the new agent takes over: ${JSON.stringify(resumed)}`);
    });

    // A GAII is rebuilt from the name, so what a record gave the removed agent by name was the next
    // agent's of that name (services/agent/internal/forget-agent-grants.ts; security review portion 31).
    await test('a new agent of a removed one\'s name may not delete the agent the removed one proposed', async () => {
        const scout = await ownerRegisters(o.owner, o.ownerToken, 'scout', ['memory:read', 'memory:write', 'agent:delete']);
        const p = await json('/v1/agents/v2/agent-proposals', {
            method: 'POST', headers: { Authorization: `Bearer ${scout.token}` },
            body: JSON.stringify({ name: 'scouthelper', purpose: 'Reads the sources and reports what changed.', scopes: ['memory:read'] }),
        });
        assert(p.status === 201, `propose: ${p.status} ${JSON.stringify(p.body?.error)}`);
        const gone = await del('scout', o.ownerToken);
        assert(gone.status === 200, `remove the proposer: ${gone.status} ${JSON.stringify(gone.body?.error)}`);
        // The proposal still waits for the owner, who sees who asked, and the owner can approve it.
        const waiting = await json('/v1/agents/v2/agent-proposals', { headers: auth });
        const kept = (waiting.body.data.proposals ?? []).find((x: any) => x.id === p.body.data.proposal.id);
        assert(kept?.state === 'proposed' && kept.proposed_by === scout.gaii, `the proposal: ${JSON.stringify({ state: kept?.state, by: kept?.proposed_by })}`);
        const ok = await json(`/v1/agents/v2/agent-proposals/${p.body.data.proposal.id}/approve`, { method: 'POST', headers: auth, body: '{}' });
        assert(ok.status === 200, `approve: ${ok.status} ${JSON.stringify(ok.body?.error)}`);

        const next = await ownerRegisters(o.owner, o.ownerToken, 'scout', ['memory:read', 'memory:write', 'agent:delete']);
        const r = await del('scouthelper', next.token);
        assert(r.status === 403 && r.body.error?.code === 'ACCESS_DENIED', `the new scout deletes it: ${r.status} ${JSON.stringify(r.body?.error)}`);
        const list = await json('/v1/agents', { headers: auth });
        assert((list.body.data.agents ?? []).some((a: any) => a.name === 'scouthelper'), 'the proposed agent is still there');
    });

    await test('a new agent of a removed one\'s name does not carry the goal the removed one coordinated', async () => {
        const g = await json('/v1/goals', {
            method: 'POST', headers: auth,
            body: JSON.stringify({ statement: 'Summarise the week.', mode: 'coordinator', coordinator: 'scout', agents: ['scout', 'concierge'], works: [{ title: 'Collect the notes' }] }),
        });
        assert(g.status === 201, `goal: ${g.status} ${JSON.stringify(g.body?.error)}`);
        const id = g.body.data.goal.id as string;
        const read = async () => (await json(`/v1/goals/${id}`, { headers: auth })).body.data.goal;
        assert((await read()).coordinator === 'scout', 'the goal names its coordinator');
        assert((await del('scout', o.ownerToken)).status === 200, 'remove the coordinator');
        await ownerRegisters(o.owner, o.ownerToken, 'scout', ['*']);
        const now = await read();
        assert(now.coordinator === null, `the coordinator after the removal: ${now.coordinator}`);
        assert(JSON.stringify(now.participants.agents) === JSON.stringify(['concierge']), `who takes the works: ${JSON.stringify(now.participants.agents)}`);
        // The owner goes on with the goal: a change that is not about the coordinator is taken, and a new one is named.
        const title = await json(`/v1/goals/${id}`, { method: 'PATCH', headers: auth, body: JSON.stringify({ title: 'The week' }) });
        assert(title.status === 200, `change the title: ${title.status} ${JSON.stringify(title.body?.error)}`);
        const named = await json(`/v1/goals/${id}`, { method: 'PATCH', headers: auth, body: JSON.stringify({ mode: 'coordinator', coordinator: 'concierge' }) });
        assert(named.status === 200, `name a new coordinator: ${named.status} ${JSON.stringify(named.body?.error)}`);
        const after = await read();
        assert(after.coordinator === 'concierge' && after.title === 'The week', `the goal: ${JSON.stringify({ c: after.coordinator, t: after.title })}`);
    });

    await test('the welcome page an agent published stays open under the account when the agent is removed', async () => {
        const p = await setupOwner('p');
        const own = { Authorization: `Bearer ${p.ownerToken}` };
        const page = (word: string) => `<!doctype html><html><head><title>P</title></head><body><h1>${word}</h1></body></html>`;
        const publish = (token: string, word: string) => json('/v1/portfolio/upload', {
            method: 'PUT', headers: { Authorization: `Bearer ${token}` }, body: JSON.stringify({ html: page(word) }),
        });
        const visitor = () => json(`/v1/portfolio/data/${p.owner}`);
        const first = await publish(p.ownerToken, 'before the agent');
        assert(first.status === 200, `the owner's page: ${first.status} ${JSON.stringify(first.body?.error)}`);
        const on = await json('/v1/portfolio/config', { method: 'PUT', headers: own, body: JSON.stringify({ enabled: true }) });
        assert(on.status === 200, `switch the page on: ${on.status}`);
        const agent = await ownerRegisters(p.owner, p.ownerToken, 'writer', ['memory:read', 'memory:write', 'storage:write', 'publish:public']);
        const up = await publish(agent.token, 'the present page');
        assert(up.status === 200, `the agent's page: ${up.status} ${JSON.stringify(up.body?.error)}`);
        const gone = await json('/v1/agents/writer', { method: 'DELETE', headers: own });
        assert(gone.status === 200, `remove the agent: ${gone.status} ${JSON.stringify(gone.body?.error)}`);
        const seen = await visitor();
        assert(seen.status === 200 && seen.body.data.portfolio_html?.includes('the present page'), `after the removal: ${seen.status} ${JSON.stringify(seen.body?.data?.portfolio_html ?? seen.body?.error)}`);
        // The switch is the account's now: off is off for everybody.
        const off = await json('/v1/portfolio/config', { method: 'PUT', headers: own, body: JSON.stringify({ enabled: false }) });
        assert(off.status === 200, `switch the page off: ${off.status}`);
        const set = await json('/v1/portfolio/config', { headers: own });
        assert(set.status === 200 && set.body.data?.config?.enabled === false, `the setting is off: ${set.status} ${JSON.stringify(set.body?.data?.config ?? set.body?.error)}`);
        const closed = await json(`/v1/portfolio/data/${p.owner}`);
        assert(closed.status === 404, `the page is off: ${closed.status}`);
        await json(`/v1/owners/${encodeURIComponent(p.owner)}`, { method: 'DELETE', headers: own });
    });

    console.log('\nCleanup');
    await test('cascade-delete the owner', async () => {
        const { status } = await json(`/v1/owners/${encodeURIComponent(o.owner)}`, { method: 'DELETE', headers: auth });
        assert(status === 200, `delete owner ${status}`);
    });
}

await run();

finish();
