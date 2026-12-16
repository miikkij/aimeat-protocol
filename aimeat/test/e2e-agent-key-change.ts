/**
 * @file test/e2e-agent-key-change.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description When an agent's key changes, what the node publishes about it follows the new key, the
 *   old holder's post-quantum pin goes, and a new holder's delivery targets are its own
 *   (services/agent/credential-cut.ts, services/agent/card.ts cardFollowsKey).
 *
 *   WHAT THIS PROVES (security review portion 18, coherence C1, C2, C3).
 *   - C1: after the owner's rekey, and after a new device takes the agent over, GET jwks.json and GET
 *     card answer 404 until the holder of the new key issues the card again. Before the fix both went
 *     on naming the old key, signed by the node, and another node pinned it on first sight.
 *   - C2: a new device taking over an agent that pinned an ML-DSA-65 key signs in with its new key
 *     alone. Before, the old holder's pin stayed and the new holder was refused PQ_SIGNATURE_REQUIRED,
 *     with the owner's "sign the agent out everywhere else" and without it.
 *   - C3: a device takeover that signs the agent out everywhere else, and the end of an approval a
 *     revoked access token gave, end the delivery targets the old holder registered. A takeover that
 *     keeps the other sessions keeps them, as the owner chose.
 *   USE KEPT. The new key mints at once, the new holder publishes its card with POST
 *   /v1/agents/:gaii/card and the node serves it, pins its own post-quantum key, and registers a
 *   delivery target of its own; an agent approved again after its approval ended works.
 *
 *   suite-hygiene: tests the device flow (the takeover is a device-authorize request without proof).
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=agent-key-change
 * @version-history
 *   2026-12-16 — Initial (security review portion 18, coherence C1, C2, C3).
 */
import { registerOwner } from './helpers/owner-login.js';
import { makeAgent } from './helpers/mcp-session.js';
import { connectAgentByDevice } from './helpers/agent-device.js';
import { BASE, assert, expectRefusal, finish, json, test } from './helpers/harness.js';
import {
    openDaemon, keysByAgent, mintWith, tokenOf, until, keyFromBase64, signWith, cardFor, assertionFor, type TestKey, type TestDaemon,
} from './helpers/enrol-daemon.js';
import { generateKeyPair } from '../src/auth/keypair.js';
import { deriveNodeMlDsaKey, mlDsaJws } from '../src/auth/node-pq-key.js';

const NODE_ID = process.env.E2E_NODE_ID ?? 'aimeat-local-001-dev';
const INSTALL = 'kc-always';
const SCOPES = ['memory:read', 'agent:write', 'messages:read'];
const DEF = {
    agent_name: 'placeholder',
    agents: [{ role: 'Keeper', goal: 'keep', backstory: 'You keep notes.', allow_delegation: false, tools: ['memory'] }],
    tasks: [{ id: 'keep', description: 'Keep this: {{ctx.prompt}}', expected_output: 'notes', agent: 'Keeper' }],
};

console.log('\n=== A key change: the published card, the post-quantum pin and the delivery targets follow the new holder ===\n');

const daemons: { close(): void }[] = [];
let daemon!: TestDaemon;
let alice!: { name: string; token: string };
const authA = () => ({ Authorization: `Bearer ${alice.token}` });
const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
const gaiiOf = (name: string) => `${name}#${alice.name}@${NODE_ID}`;
const enc = encodeURIComponent;
const targetsOf = async (gaii: string) => (await json(`/v1/agents/v2/push-config?principal=${enc(gaii)}`, { headers: authA() })).body?.data?.push_configs as any[] ?? [];
const addTarget = (token: string, label: string) => json('/v1/agents/v2/push-config', { method: 'PUT', headers: bearer(token), body: JSON.stringify({ url: 'http://127.0.0.1:9/hook', token: label }) });
const credentialOf = async (name: string) => ((await json('/v1/agents?include=credentials', { headers: authA() })).body.data.agents as any[]).find(x => x.name === name)?.credential;
/** Where the node serves the agent's card and key set, as its card info names them. */
const addressesOf = async (gaii: string) => {
    const info = await json(`/v1/agents/${enc(gaii)}/card/info`, { headers: authA() });
    assert(info.status === 200, `card info ${info.status}`);
    return { card_url: info.body.data.card_url as string, jwks_url: info.body.data.jwks_url as string };
};

/** A key-and-card agent made by the owner's approval of a proposal, enrolled by the test connector. */
async function v2Agent(name: string): Promise<string> {
    const p = await json('/v1/agents/v2/agent-proposals', {
        method: 'POST', headers: authA(),
        body: JSON.stringify({ name, purpose: 'Keeps notes for the person.', scopes: SCOPES, crew_def: DEF, connector: INSTALL, run_mode: 'spawn' }),
    });
    assert(p.status === 201, `propose ${name} ${p.status}: ${JSON.stringify(p.body?.error)}`);
    const r = await json(`/v1/agents/v2/agent-proposals/${p.body.data.proposal.id}/approve`, { method: 'POST', headers: authA(), body: '{}' });
    assert(r.status === 200 && r.body.data.attached === true, `approve ${name} ${r.status}: ${JSON.stringify(r.body?.error ?? r.body?.data)}`);
    assert(keysByAgent.has(name), `${name} has a key of its own`);
    return gaiiOf(name);
}

/** Pin an ML-DSA-65 key for the agent at its token exchange; answers the post-quantum key. */
async function pinPq(gaii: string, key: TestKey) {
    const pq = deriveNodeMlDsaKey((await generateKeyPair()).privateKey);
    const a = await assertionFor(NODE_ID, gaii, key);
    const r = await json('/v1/agents/v2/token', { method: 'POST', body: JSON.stringify({ grant_type: 'urn:aimeat:params:oauth:grant-type:agent-key', assertion: a, assertion_pq: mlDsaJws(pq, { pub: pq.publicJwk.pub }, a.split('.')[1]) }) });
    assert(r.status === 200, `the hybrid exchange pins: ${r.status} ${JSON.stringify(r.body?.error)}`);
    expectRefusal(await mintWith(BASE, NODE_ID, gaii, key), 401, 'PQ_SIGNATURE_REQUIRED');
    return tokenOf(r)!;
}

/** A new device asks to be the agent, without the proof of its key; the owner approves it. */
async function takeOver(name: string, endOthers: boolean): Promise<{ token: string; key: TestKey }> {
    const start = await json('/v1/agents/device-authorize', { method: 'POST', body: JSON.stringify({ agent_name: name, owner: alice.name }) });
    assert(start.status === 200, `device-authorize ${start.status}: ${JSON.stringify(start.body?.error)}`);
    const ok = await json('/v1/agents/verify', {
        method: 'POST', body: JSON.stringify({ user_code: start.body.data.user_code, action: 'approve', owner_token: alice.token, ...(endOthers ? { end_other_sessions: true } : {}) }),
    });
    assert(ok.status === 200 && ok.body.data.takeover === true, `approve ${ok.status}: ${JSON.stringify(ok.body?.data ?? ok.body?.error)}`);
    const poll = await json('/v1/agents/device-token', { method: 'POST', body: JSON.stringify({ device_code: start.body.data.device_code, grant_type: 'urn:ietf:params:oauth:grant-type:device_code' }) });
    assert(poll.status === 200, `device-token ${poll.status}: ${JSON.stringify(poll.body)}`);
    return { token: (poll.body.access_token ?? poll.body.token) as string, key: await keyFromBase64(poll.body.privateKey, poll.body.publicKey) };
}

/** The holder of `key` issues the agent's card again with POST /v1/agents/:gaii/card, on `minted` or a token its key mints. */
async function reissue(name: string, key: TestKey, addresses: { card_url: string; jwks_url: string }, minted?: string) {
    const gaii = gaiiOf(name);
    const token = minted ?? tokenOf(await mintWith(BASE, NODE_ID, gaii, key));
    assert(typeof token === 'string', 'the new key mints a token');
    const card = await signWith(cardFor({ name, gaii, scopes: SCOPES, ...addresses }, alice.name, NODE_ID, key), key);
    return json(`/v1/agents/${enc(gaii)}/card`, { method: 'POST', headers: bearer(token!), body: JSON.stringify({ card }) });
}

try {
    await test('setup: alice, her connector, and three key-and-card agents', async () => {
        const a = await registerOwner(BASE, `alicekc${Date.now().toString(36)}`);
        alice = { name: a.name, token: a.token };
        const seat = await makeAgent(BASE, alice, ['*'], 'kc-seat');
        daemon = await openDaemon(BASE, seat.token, { owner: alice.name, nodeId: NODE_ID, installId: INSTALL, installName: 'Kone', runModes: 'spawn,resident' });
        daemons.push(daemon);
        await until('the connector to be listed', async () => ((await json('/v1/agents/v2/connectors', { headers: authA() })).body?.data?.connectors as any[] ?? []).some(c => c.id === INSTALL));
        await v2Agent('kc-keeper');
        await v2Agent('kc-pqbot');
        await v2Agent('kc-pqkeep');
    });

    // ── One rule for a card's identity and addresses, at enrolment as at re-issue ──
    await test('an enrolment card whose key set address is not this node\'s is refused, and nothing is published', async () => {
        const p = await json('/v1/agents/v2/agent-proposals', {
            method: 'POST', headers: authA(),
            body: JSON.stringify({ name: 'kc-forged', purpose: 'Keeps notes for the person.', scopes: SCOPES, crew_def: DEF, connector: INSTALL, run_mode: 'spawn' }),
        });
        assert(p.status === 201, `propose ${p.status}: ${JSON.stringify(p.body?.error)}`);
        daemon.cardPatch = { jwksUri: 'https://attacker.example/jwks.json' };
        const r = await json(`/v1/agents/v2/agent-proposals/${p.body.data.proposal.id}/approve`, { method: 'POST', headers: authA(), body: '{}' })
            .finally(() => { daemon.cardPatch = {}; });
        assert(r.status === 200 && r.body.data.attached === false, `the approval answers that the connector did not take it on: ${JSON.stringify(r.body?.data ?? r.body?.error)}`);
        const fields = (daemon.lastRefusal?.details?.rejected?.[0]?.defects ?? []).map((d: any) => d.field);
        assert(fields.includes('jwksUri'), `the refusal names jwksUri: ${JSON.stringify(daemon.lastRefusal)}`);
        // Read: no card is published for it, and it waits for its key.
        expectRefusal(await json(`/v1/agents/${enc(gaiiOf('kc-forged'))}/card`), 404, 'NOT_FOUND');
        assert((await credentialOf('kc-forged'))?.state === 'never', 'the agent is not enrolled');
    });

    // ── C1: the owner's rekey ──
    let keeperAddresses!: { card_url: string; jwks_url: string };
    await test('C1: after a rekey the node no longer publishes the card and key set naming the old key', async () => {
        const gaii = gaiiOf('kc-keeper');
        keeperAddresses = await addressesOf(gaii);
        const before = await json(`/v1/agents/${enc(gaii)}/jwks.json`);
        assert(before.status === 200 && before.body.keys[0].x === keysByAgent.get('kc-keeper')!.publicKey, 'before: the key set names the enrolled key');
        const r = await json(`/v1/agents/${enc(gaii)}/rekey`, { method: 'POST', headers: authA(), body: '{}' });
        assert(r.status === 200, `rekey ${r.status}: ${JSON.stringify(r.body?.error)}`);
        keysByAgent.set('kc-keeper', await keyFromBase64(r.body.data.private_key, r.body.data.public_key));
        const jwks = await json(`/v1/agents/${enc(gaii)}/jwks.json`);
        expectRefusal(jwks, 404, 'NOT_FOUND');
        expectRefusal(await json(`/v1/agents/${enc(gaii)}/card`), 404, 'NOT_FOUND');
        // Read: the owner's list says the card waits for the agent, and the agent can still sign in.
        const cred = await credentialOf('kc-keeper');
        assert(cred?.state === 'ok' && cred.card_published === false, `the credential reads ok, card not published: ${JSON.stringify(cred)}`);
    });

    await test('C1 use kept: the holder of the new key issues the card again, and the node publishes it', async () => {
        const gaii = gaiiOf('kc-keeper');
        const r = await reissue('kc-keeper', keysByAgent.get('kc-keeper')!, keeperAddresses);
        assert(r.status === 200, `re-issue ${r.status}: ${JSON.stringify(r.body?.error)}`);
        const jwks = await json(`/v1/agents/${enc(gaii)}/jwks.json`);
        assert(jwks.status === 200 && jwks.body.keys[0].x === keysByAgent.get('kc-keeper')!.publicKey, `the key set names the new key: ${jwks.status}`);
        assert((await json(`/v1/agents/${enc(gaii)}/card`)).status === 200, 'the public card is served again');
        assert((await credentialOf('kc-keeper'))?.card_published === true, 'and the owner\'s list says so');
    });

    await test('another owner cannot rekey alice\'s agent, and its published key set stays as it is', async () => {
        const gaii = gaiiOf('kc-keeper');
        const b = await registerOwner(BASE, `bobkc${Date.now().toString(36)}`);
        const r = await json(`/v1/agents/${enc(gaii)}/rekey`, { method: 'POST', headers: bearer(b.token), body: '{}' });
        expectRefusal(r, 403, 'ACCESS_DENIED');
        // Read: the key set still names the key alice's agent holds, and the card is still served.
        const jwks = await json(`/v1/agents/${enc(gaii)}/jwks.json`);
        assert(jwks.status === 200 && jwks.body.keys[0].x === keysByAgent.get('kc-keeper')!.publicKey, `the key set is unchanged: ${jwks.status}`);
        assert((await credentialOf('kc-keeper'))?.card_published === true, 'the card is still published');
    });

    // ── C2, C3, C1: a new device takes an agent over and signs it out everywhere else ──
    let pqOldToken = '';
    let pqAddresses!: { card_url: string; jwks_url: string };
    let newHolder!: { token: string; key: TestKey };
    await test('C2: a device takeover drops the old holder\'s post-quantum pin, so the new key signs in alone', async () => {
        const gaii = gaiiOf('kc-pqbot');
        pqAddresses = await addressesOf(gaii);
        pqOldToken = await pinPq(gaii, keysByAgent.get('kc-pqbot')!);
        assert((await addTarget(pqOldToken, 'pq-old')).status === 201, 'the old holder registers a delivery target');
        assert((await targetsOf(gaii)).length === 1, 'the owner sees it');
        newHolder = await takeOver('kc-pqbot', true);
        const minted = await mintWith(BASE, NODE_ID, gaii, newHolder.key);
        assert(minted.status === 200, `the new holder's key alone must mint, got ${minted.status} ${JSON.stringify(minted.body?.error)}`);
    });

    await test('C3: the takeover that signs the agent out ends the old holder\'s delivery targets', async () => {
        const gaii = gaiiOf('kc-pqbot');
        assert((await targetsOf(gaii)).length === 0, `no target of the old holder is left, got ${JSON.stringify(await targetsOf(gaii))}`);
        expectRefusal(await json('/v1/memory?limit=1', { headers: bearer(pqOldToken) }), 401);
    });

    await test('C1: after the takeover the node no longer publishes the card naming the old key', async () => {
        const gaii = gaiiOf('kc-pqbot');
        expectRefusal(await json(`/v1/agents/${enc(gaii)}/jwks.json`), 404, 'NOT_FOUND');
        expectRefusal(await json(`/v1/agents/${enc(gaii)}/card`), 404, 'NOT_FOUND');
        assert((await json('/v1/memory?limit=1', { headers: bearer(newHolder.token) })).status === 200, 'the new holder\'s device token works');
    });

    await test('use kept: the new holder registers its own target, pins its own post-quantum key and publishes its card', async () => {
        const gaii = gaiiOf('kc-pqbot');
        assert((await addTarget(newHolder.token, 'pq-new')).status === 201, 'the new holder registers a delivery target');
        const listed = await targetsOf(gaii);
        assert(listed.length === 1 && listed[0].token === 'pq-new', `the owner sees the new holder's target: ${JSON.stringify(listed)}`);
        // The new holder's own pin; from now on its tokens come from the hybrid exchange.
        const hybridToken = await pinPq(gaii, newHolder.key);
        const r = await reissue('kc-pqbot', newHolder.key, pqAddresses, hybridToken);
        assert(r.status === 200, `re-issue ${r.status}: ${JSON.stringify(r.body?.error)}`);
        const jwks = await json(`/v1/agents/${enc(gaii)}/jwks.json`);
        assert(jwks.status === 200 && jwks.body.keys[0].x === newHolder.key.publicKey, `the key set names the new holder's key: ${jwks.status}`);
        assert(jwks.body.keys.some((k: any) => k.kty === 'AKP'), 'and its own post-quantum key');
    });

    // ── C2 without signing the old holder out: the owner's choice keeps the rest ──
    await test('C2: a takeover that keeps the other sessions still drops the pin; the old token and target stay, as the owner chose', async () => {
        const gaii = gaiiOf('kc-pqkeep');
        const oldToken = await pinPq(gaii, keysByAgent.get('kc-pqkeep')!);
        assert((await addTarget(oldToken, 'keep-old')).status === 201, 'the old holder registers a delivery target');
        const taken = await takeOver('kc-pqkeep', false);
        const minted = await mintWith(BASE, NODE_ID, gaii, taken.key);
        assert(minted.status === 200, `the new holder's key alone must mint, got ${minted.status} ${JSON.stringify(minted.body?.error)}`);
        assert((await json('/v1/memory?limit=1', { headers: bearer(oldToken) })).status === 200, 'the old token still works, as the owner chose');
        assert((await targetsOf(gaii)).length === 1, 'and the old holder\'s target stays');
    });

    // ── C3: the end of an approval a revoked access token gave ──
    await test('C3: revoking the access token whose session approved an agent ends the agent\'s delivery targets', async () => {
        const pat = await json('/v1/access/tokens', { method: 'POST', headers: authA(), body: JSON.stringify({ label: 'kc-approver', grant_owner: true, expires_in: 3600 }) });
        assert(pat.status === 201, `mint a token: ${pat.status}`);
        const x = await json('/v1/auth/token/exchange', { method: 'POST', headers: bearer(pat.body.data.token), body: '{}' });
        assert(x.status === 200, `exchange: ${x.status}`);
        const agent = await connectAgentByDevice(BASE, { owner: alice.name, ownerToken: x.body.data.access_token, name: 'kc-patbot', scopes: SCOPES });
        const gaii = gaiiOf('kc-patbot');
        assert((await addTarget(agent.token, 'pat-old')).status === 201, 'the agent registers a delivery target');
        assert((await targetsOf(gaii)).length === 1, 'the owner sees it');
        const del = await json(`/v1/access/tokens/${pat.body.data.id}`, { method: 'DELETE', headers: authA() });
        assert(del.status === 200, `revoke the token: ${del.status}`);
        expectRefusal(await json('/v1/memory?limit=1', { headers: bearer(agent.token) }), 401);
        assert((await targetsOf(gaii)).length === 0, `no target of the ended holder is left, got ${JSON.stringify(await targetsOf(gaii))}`);
    });

    await test('use kept: the owner approves the agent again, and it registers a target of its own', async () => {
        const again = await connectAgentByDevice(BASE, { owner: alice.name, ownerToken: alice.token, name: 'kc-patbot', scopes: SCOPES });
        assert((await json('/v1/memory?limit=1', { headers: bearer(again.token) })).status === 200, 'the agent approved again works');
        assert((await addTarget(again.token, 'pat-new')).status === 201, 'and registers a target');
        const listed = await targetsOf(gaiiOf('kc-patbot'));
        assert(listed.length === 1 && listed[0].token === 'pat-new', `the owner sees the new target: ${JSON.stringify(listed)}`);
    });
} finally {
    for (const d of daemons) d.close();
}

finish();
