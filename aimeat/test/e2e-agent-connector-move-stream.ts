/**
 * @file test/e2e-agent-connector-move-stream.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A move of an agent to another connector ends the agent's open MCP streams, and the
 *   agent connects again with the key the new connector made (coherence C4; routes/agents-v2 move,
 *   auth/credential-revoked.ts).
 *
 *   WHAT THIS PROVES. Before the fix a move detached the old connector's socket and left the agent's
 *   open `subscriptions/listen` stream, which verified the old credential once and went on hearing its
 *   change events. Here the stream opened with a token from the agent's key before the move ends
 *   within three seconds of the move; after moving back, the key the connector made mints a token and
 *   a stream opened with it stays open.
 *
 *   THE REFUSALS. A move is the owner in person: an agent carrying her name is refused 403, another
 *   owner is answered as if the agent did not exist, and the agent stays where it was. The key from
 *   before the move is refused as a key the node does not pin, and the owner's connector list still
 *   places the agent on the connector it was moved to.
 *
 *   THIS SUITE OPENS REAL TUNNELS, like e2e-agent-connectors: the test is the daemon, on a WebSocket to
 *   /v1/connect/tunnel, answering the node's enrolment offer with signed cards.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=agent-connector-move-stream
 * @version-history
 *   2026-12-26 — The waits that prove nothing comes, or how soon it does, keep their time (helpers/whole-wait.ts).
 *   2026-12-15 — Initial, moved out of e2e-agent-connectors.ts (written the same day), which stays
 *     under the 800-line limit.
 */
import { WebSocket } from 'ws';
import { CompactSign, importJWK, exportJWK, generateKeyPair, calculateJwkThumbprint } from 'jose';
import { randomUUID } from 'node:crypto';
import { registerOwner } from './helpers/owner-login.js';
import { makeAgent } from './helpers/mcp-session.js';
import { openListenStream } from './helpers/mcp-listen.js';
import { BASE, assert, expectHiddenFromOther, expectRefusal, finish, json, test } from './helpers/harness.js';
import { wholeWait } from './helpers/whole-wait.js';

const NODE_ID = process.env.E2E_NODE_ID ?? 'aimeat-local-001-dev';
const ENROL_CAPABILITY = 'aimeat.agents.enrol';
const KEY_GRANT = 'urn:aimeat:params:oauth:grant-type:agent-key';
const ALWAYS = 'mmm-always';
const SPAWN_ONLY = 'sss-spawn-only';

interface TestKey { privateKey: string; publicKey: string; kid: string }

async function makeKey(): Promise<TestKey> {
    const pair = await generateKeyPair('EdDSA', { crv: 'Ed25519', extractable: true });
    const priv = await exportJWK(pair.privateKey);
    const pub = await exportJWK(pair.publicKey);
    const kid = await calculateJwkThumbprint({ kty: 'OKP', crv: 'Ed25519', x: pub.x! }, 'sha256');
    return { privateKey: priv.d!, publicKey: pub.x!, kid };
}

async function signWith(payload: unknown, key: TestKey): Promise<string> {
    const jwk = await importJWK({ kty: 'OKP', crv: 'Ed25519', d: key.privateKey, x: key.publicKey }, 'EdDSA');
    return new CompactSign(new TextEncoder().encode(JSON.stringify(payload))).setProtectedHeader({ alg: 'EdDSA', kid: key.kid }).sign(jwk);
}

async function signAssertion(gaii: string, key: TestKey) {
    const now = Math.floor(Date.now() / 1000);
    return signWith({ sub: gaii, aud: NODE_ID, iat: now, exp: now + 60, jti: randomUUID() }, key);
}

/** POST /v1/agents/v2/token with an assertion signed by `key`. */
const mintWith = async (gaii: string, key: TestKey) =>
    json('/v1/agents/v2/token', { method: 'POST', body: JSON.stringify({ grant_type: KEY_GRANT, assertion: await signAssertion(gaii, key) }) });
const tokenOf = (r: { body: any }): string | undefined => r.body?.access_token ?? r.body?.data?.access_token;

/** The key each agent holds after its latest enrolment, as the machine that enrolled it would. */
const keysByAgent = new Map<string, TestKey>();

/**
 * A connector as a socket: presents its install id and run modes, and answers the node's enrolment
 * offer with a signed card per offered agent, the way the connector does.
 */
function openDaemon(token: string, owner: string, installId: string, installName: string, runModes: string): Promise<{ close(): void }> {
    return new Promise((resolve, reject) => {
        const ws = new WebSocket(BASE.replace(/^http/, 'ws') + '/v1/connect/tunnel', {
            headers: { Authorization: `Bearer ${token}`, 'X-AIMEAT-Install': installId, 'X-AIMEAT-Install-Name': encodeURIComponent(installName), 'X-AIMEAT-Run-Modes': runModes },
        });
        const close = () => { try { ws.close(); } catch { /* already gone */ } };
        const timer = setTimeout(() => reject(new Error('tunnel did not welcome in time')), 10_000);
        const enrol = async (offer: any) => {
            const cards: string[] = [];
            const made = new Map<string, TestKey>();
            for (const offered of offer.agents) {
                const key = await makeKey();
                made.set(offered.name, key);
                cards.push(await signWith({
                    spec: 'aimeat.agent-card/v1', gaii: offered.gaii, name: offered.name, owner, node: NODE_ID,
                    displayName: offered.display_name ?? offered.name, description: offered.description ?? '',
                    runtime: { platform: 'e2e-daemon', version: '1.0.0' }, runMode: offered.run_mode ?? 'spawn',
                    skills: [], modalities: ['text'], requestedScopes: offered.scopes ?? [],
                    publicKey: { kty: 'OKP', crv: 'Ed25519', x: key.publicKey, kid: key.kid },
                    jwksUri: offered.jwks_url, cardUri: offered.card_url, issuedAt: new Date().toISOString(),
                }, key));
            }
            const res = await json('/v1/agents/v2/enrol', { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: JSON.stringify({ grant_id: offer.grant_id, cards }) });
            if (res.status !== 200) return { ok: false, result: res.body?.error ?? null };
            for (const [name, key] of made) keysByAgent.set(name, key);
            return { ok: true, result: { attached: (res.body.data.enrolled as any[]).map(e => e.name) } };
        };
        ws.on('message', (data) => {
            let frame: any;
            try { frame = JSON.parse(data.toString()); } catch { return; }
            if (frame.type === 'welcome') { clearTimeout(timer); resolve({ close }); return; }
            if (frame.type !== 'invoke') return;
            const answer = frame.capability === ENROL_CAPABILITY ? enrol(frame.input)
                : Promise.resolve({ ok: false, result: { code: 'NO_HANDLER', message: 'nothing listening' } });
            void answer.then(r => ws.send(JSON.stringify({ type: 'invoke_result', id: frame.id, ok: r.ok, result: r.result })));
        });
        ws.on('error', (e) => { clearTimeout(timer); reject(e); });
    });
}

async function until(what: string, cond: () => Promise<boolean>, ms = 25_000) {
    const end = Date.now() + ms;
    while (Date.now() < end) { if (await cond()) return; await new Promise(r => setTimeout(r, 300)); }
    throw new Error(`timed out waiting for ${what}`);
}

const DEF = {
    agent_name: 'placeholder',
    agents: [{ role: 'Watcher', goal: 'watch', backstory: 'You watch.', allow_delegation: false, tools: ['memory'] }],
    tasks: [{ id: 'watch', description: 'Watch this: {{ctx.prompt}}', expected_output: 'notes', agent: 'Watcher' }],
};

console.log('\n=== A move ends the agent\'s open MCP stream, and the new key connects ===\n');

const daemons: { close(): void }[] = [];
let alice!: { name: string; token: string };
/** The token of alice's agent whose socket holds the connector that keeps agents running. */
let seatAlwaysToken = '';
/** stay-up's key before the first move, for the refusal that follows it. */
let keyBeforeMove: TestKey | null = null;
const authA = () => ({ Authorization: `Bearer ${alice.token}` });
const gaiiOf = (name: string) => `${name}#${alice.name}@${NODE_ID}`;
const move = (name: string, installId: string) => json(`/v1/agents/v2/agents/${name}/move`, { method: 'POST', headers: authA(), body: JSON.stringify({ install_id: installId }) });
const connectorOf = async (id: string) => ((await json('/v1/agents/v2/connectors', { headers: authA() })).body?.data?.connectors as any[] ?? []).find(c => c.id === id);

try {
    await test('setup: alice with two connectors and a resident agent on the one that keeps agents running', async () => {
        const a = await registerOwner(BASE, `alicecms${Date.now().toString(36)}`);
        alice = { name: a.name, token: a.token };
        const seatAlways = await makeAgent(BASE, alice, ['*'], 'seat-always');
        seatAlwaysToken = seatAlways.token;
        const seatSpawn = await makeAgent(BASE, alice, ['*'], 'seat-spawn');
        daemons.push(await openDaemon(seatAlways.token, alice.name, ALWAYS, 'Aina päällä', 'spawn,resident'));
        daemons.push(await openDaemon(seatSpawn.token, alice.name, SPAWN_ONLY, 'Vain spawn', 'spawn'));
        await until('both connectors to be listed', async () => !!(await connectorOf(ALWAYS)) && !!(await connectorOf(SPAWN_ONLY)));
        const p = await json('/v1/agents/v2/agent-proposals', {
            method: 'POST', headers: authA(),
            body: JSON.stringify({ name: 'stay-up', purpose: 'Watches the sources and reports what changed.', scopes: ['memory:read'], crew_def: DEF, connector: ALWAYS, run_mode: 'resident' }),
        });
        assert(p.status === 201, `propose ${p.status}: ${JSON.stringify(p.body?.error)}`);
        const r = await json(`/v1/agents/v2/agent-proposals/${p.body.data.proposal.id}/approve`, { method: 'POST', headers: authA(), body: '{}' });
        assert(r.status === 200 && r.body.data.attached === true, `approve ${r.status}: ${JSON.stringify(r.body?.error ?? r.body?.data)}`);
        assert(keysByAgent.has('stay-up'), 'the connector enrolled stay-up with a key of its own');
        assert(((await connectorOf(ALWAYS))?.agents as string[] ?? []).includes('stay-up'), 'the connector that keeps agents running lists stay-up');
    });

    await test('a move is alice in person: her seat agent is refused, bob is told nothing exists, and stay-up stays put', async () => {
        const asAgent = await json('/v1/agents/v2/agents/stay-up/move', { method: 'POST', headers: { Authorization: `Bearer ${seatAlwaysToken}` }, body: JSON.stringify({ install_id: SPAWN_ONLY }) });
        expectRefusal(asAgent, 403);
        const bob = await registerOwner(BASE, `bobcms${Date.now().toString(36)}`);
        const asBob = await json('/v1/agents/v2/agents/stay-up/move', { method: 'POST', headers: { Authorization: `Bearer ${bob.token}` }, body: JSON.stringify({ install_id: SPAWN_ONLY }) });
        expectHiddenFromOther(asBob, 'bob\'s move of alice\'s agent');
        // Read: neither refusal moved it, and its key still mints.
        assert(((await connectorOf(ALWAYS))?.agents as string[] ?? []).includes('stay-up'), 'stay-up is still on the connector that keeps agents running');
        assert((await mintWith(gaiiOf('stay-up'), keysByAgent.get('stay-up')!)).status === 200, 'and its key still mints');
    });

    await test('a move closes the agent\'s open MCP stream, and the agent connects again with its new key', async () => {
        const oldKey = keysByAgent.get('stay-up')!;
        keyBeforeMove = oldKey;
        const minted = await mintWith(gaiiOf('stay-up'), oldKey);
        const oldToken = tokenOf(minted);
        assert(minted.status === 200 && typeof oldToken === 'string', `token with the key before the move ${minted.status}: ${JSON.stringify(minted.body?.error)}`);
        const stream = await openListenStream(BASE, oldToken);
        let moved = false;
        let backStatus = 0;
        try {
            assert(!(await wholeWait(() => stream.ended(300))), 'the stream is open before the move');
            const r = await move('stay-up', SPAWN_ONLY);
            moved = r.status === 200;
            assert(r.status === 200, `move ${r.status}: ${JSON.stringify(r.body?.error)}`);
            assert(await stream.ended(3000), 'the agent\'s MCP stream opened before the move is still open');
        } finally {
            await stream.cancel();
            if (moved) backStatus = (await move('stay-up', ALWAYS)).status;
        }
        assert(backStatus === 200, `move back ${backStatus}`);
        // Kept: the key the connector made for it mints a token, and a stream with it stays open.
        const newKey = keysByAgent.get('stay-up')!;
        assert(newKey.kid !== oldKey.kid, 'the connector made a key of its own');
        const fresh = await mintWith(gaiiOf('stay-up'), newKey);
        const freshToken = tokenOf(fresh);
        assert(fresh.status === 200 && typeof freshToken === 'string', `token with the new key ${fresh.status}: ${JSON.stringify(fresh.body?.error)}`);
        const again = await openListenStream(BASE, freshToken);
        try { assert(!(await wholeWait(() => again.ended(1000))), 'the stream the new key opened stays open'); } finally { await again.cancel(); }
    });

    await test('the key from before the move is refused, and the agent stays where it was moved', async () => {
        // Each move enrolled the agent again with a key the receiving connector made, so the key from
        // before the first move is pinned nowhere.
        assert(!!keyBeforeMove && keyBeforeMove.kid !== keysByAgent.get('stay-up')!.kid, 'the key from before the move is known and not the current one');
        const refused = await mintWith(gaiiOf('stay-up'), keyBeforeMove!);
        expectRefusal(refused, 401);
        assert(refused.body?.error?.details?.reason === 'key_not_pinned', `refused as a key the node does not pin: ${JSON.stringify(refused.body?.error)}`);
        // Read: the refusal moved nothing, and the agent's own key still mints.
        assert(((await connectorOf(ALWAYS))?.agents as string[] ?? []).includes('stay-up'), 'the connector it was moved back to lists stay-up');
        assert(!((await connectorOf(SPAWN_ONLY))?.agents as string[] ?? []).includes('stay-up'), 'and the other connector does not');
        assert((await mintWith(gaiiOf('stay-up'), keysByAgent.get('stay-up')!)).status === 200, 'the agent\'s own key still mints');
    });
} finally {
    for (const d of daemons) d.close();
}

finish();
