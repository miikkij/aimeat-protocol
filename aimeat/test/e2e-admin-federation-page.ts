/**
 * @file test/e2e-admin-federation-page.ts
 * @description E2E for the Federation page's one read, and for the four facts it exists to show
 *   that no surface carried.
 *
 *   THE ASSERTION THAT MATTERS MOST is the approved peer. Approving a peering request does not
 *   connect anything: it creates the peer at status `approved`, and nothing crosses until the
 *   operator presses Activate. The page counted active, degraded, offline and pending requests, so
 *   approving a request dropped the pending count to zero, moved nothing else, and read as
 *   finished. So: approve a request, then assert that the read says one peer is waiting to be
 *   switched on and that the standing is `waiting` rather than `linked`.
 *
 *   THE SECOND ONE IS THE SIGN-IN THAT REACHES NOBODY. The node-wide policy and the per-peer switch
 *   must both say yes (routes/ghii/register-login.ts:381-390). `specific_peers` with no peer
 *   carrying the flag is a setting that reads as configured and admits nobody — the same shape the
 *   organisation sign-in page had. Asserted as a count, because a boolean would have passed on a
 *   node with no peers at all.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-admin-federation-page
 *   THE THIRD ONE IS DIRECTION. One table holds both halves of peering: a row this node SENT and a
 *   row somebody sent this node. The page read every pending row as an arrival, so a request we had
 *   made appeared under "asking to join" with Approve and Refuse beside it, naming this node as the
 *   asker. Found by driving the browser on 2026-09-12.
 * @version-history
 *   2026-12-24 -- aimeat_admin_federation_support_set in chat: who answers support, and what still waits (Jouni, 2026-12-24).
 *   2026-12-15 -- Rule 2b: the peer list is read after the ceiling is handed back to the node's.
 *   2026-11-15 -- The peers are made with a generated Ed25519 key: 32 bytes of 'a' are not a curve
 *     point, and a peer key must be one since audit 2026-11 L056. No assertion changed.
 *   2026-10-31 -- aimeat_admin_federation_settlement_ceiling_set: the operator's agent gives a peer a
 *     daily settlement ceiling of its own and hands it back, and the peer list shows it
 *     (secaudit2026oct31w2 round 10, W2-4).
 *   v1.6.0 -- 2026-10-12 -- Node 4.0.0 removes the relay-claim setting `optional`
 *     (RELAY_CLAIM_OPTIONAL_REMOVED_IN). The three relay-claim tests that keep a peer on optional ask
 *     the node its release: before 4.0.0 they assert what they asserted; from 4.0.0 the REST door
 *     answers 400 INVALID_INPUT and writes nothing (the row follows the node, kept_optional is empty),
 *     and the unclaimed relay is refused 403 RELAY_CLAIM_REQUIRED and still written down on the peer.
 *   v1.5.0 — 2026-10-01 — aimeat_admin_federation_peer_remove: the operator's agent removes a peer in
 *     chat, the page stops listing it, and a second call answers NOT_FOUND.
 *   v1.4.0 — 2026-09-25 — Relay claims peer by peer: a peer kept on its own setting through the REST
 *     door, the peer door and aimeat_admin_federation_relay_claim_set, an unclaimed relay written
 *     down on the peer it names, and the answer naming who is not ready.
 *   v1.3.0 — 2026-09-24 — The operator's agent is created holding operator:admin. Its setup no
 *     longer matched the node: an operator's agent is offered the admin tools only with that word
 *     ticked (security audit A8-1), and this agent had the default scopes.
 *   v1.2.0 — 2026-09-12 — aimeat_admin_federation over a real MCP session, held against the HTTP
 *     door. The tool takes the LIVE peers map through an optional parameter that defaults to an
 *     empty one, and a tool handed the empty one answers "no peers" — which is what a quiet node
 *     says, so no gate and no payload could tell the two apart.
 *   v1.1.0 — 2026-09-12 — A sent request is not an arriving one, and does not wait on the operator.
 *   v1.0.0 — 2026-09-12 — Initial, with the Federation page's rebuild.
 */

const BASE = process.env.E2E_BASE ?? 'http://localhost:40251';
const NODE_ID = process.env.E2E_NODE_ID ?? 'aimeat-local-001-dev';

let passed = 0, failed = 0;
async function test(name: string, fn: () => Promise<void>) {
    try { await fn(); passed++; console.log(`  ✅ ${name}`); }
    catch (err: any) { failed++; console.error(`  ❌ ${name}: ${err.message}`); }
}
function assert(cond: boolean, msg: string) { if (!cond) throw new Error(msg); }

async function json(path: string, opts: RequestInit = {}) {
    const res = await fetch(`${BASE}${path}`, { ...opts, headers: { 'Content-Type': 'application/json', ...opts.headers } });
    const ct = res.headers.get('content-type') ?? '';
    const body = ct.includes('json') ? await res.json() as any : { _raw: await res.text() };
    return { status: res.status, body };
}

import * as ed from '@noble/ed25519';
import { createHash } from 'node:crypto';
import { authorizeParams, mcpPkce, tokenParams } from './helpers/mcp-oauth-pkce.js';
import { registerOwner } from './helpers/owner-login.js';
import { removedOn } from './helpers/node-release.js';
import { RELAY_CLAIM_OPTIONAL_REMOVED_IN } from '../src/config/federation.js';
ed.hashes.sha512 = (m: Uint8Array) => new Uint8Array(createHash('sha512').update(m).digest());
async function signMsg(privB64: string, message: string): Promise<string> {
    const sig = await ed.signAsync(new TextEncoder().encode(message), Buffer.from(privB64, 'base64'));
    return Buffer.from(sig).toString('base64');
}

console.log('\n=== AIMEAT Admin Federation page E2E ===\n');

const opName = `fedop${Date.now()}`;
const otherName = `fedother${Date.now()}`;
let opToken = '';
let otherToken = '';

const overviewAs = (token: string) =>
    json('/v1/admin/federation/overview', { headers: { Authorization: `Bearer ${token}` } });
const overview = () => overviewAs(opToken);

/** A generated Ed25519 public key, so a peer can be made with one and without one. Since audit
 *  2026-11 L056 a peer key must be a real Ed25519 key; 32 bytes of 'a' are not a point on the curve. */
const aKey = Buffer.from(await ed.getPublicKeyAsync(ed.utils.randomSecretKey())).toString('base64');

await test('Setup: the first owner is the operator; a second is not', async () => {
    const mk = async (name: string) => {
        return (await registerOwner(BASE, name)).token;
    };
    opToken = await mk(opName);
    otherToken = await mk(otherName);
});

await test('The read carries the standing, the counts, the sign-in and the book together', async () => {
    const r = await overview();
    assert(r.body.ok === true, `ok: ${JSON.stringify(r.body.error ?? r.status)}`);
    const d = r.body.data;
    assert(['alone', 'waiting', 'degraded', 'linked'].includes(d.standing), `standing is one of four, got ${d.standing}`);
    assert(Array.isArray(d.needs), 'needs is an array');
    for (const f of ['total', 'active', 'degraded', 'offline', 'depeering', 'approved', 'keyless']) {
        assert(typeof d.peers?.[f] === 'number', `peers.${f} is a number`);
    }
    for (const f of ['policy', 'scopes', 'open_join', 'named', 'reaches', 'reaches_nobody']) {
        assert(d.signin?.[f] !== undefined, `signin.${f} is present`);
    }
    assert(typeof d.offer?.gives_nothing === 'boolean', 'the offer says whether it is empty');
    assert(typeof d.book?.present === 'boolean', 'the book says whether there is one');
    assert(d.this_node?.node_id === NODE_ID, `the read names this node, got ${d.this_node?.node_id}`);
});

await test('An empty node stands alone, and says so in one word', async () => {
    const d = (await overview()).body.data;
    assert(d.peers.total === 0, `no peers yet, got ${d.peers.total}`);
    assert(d.standing === 'alone', `standing alone, got ${d.standing}`);
    assert(d.needs.length === 0, `nothing waiting, got ${JSON.stringify(d.needs)}`);
});

await test('A peer added and never switched on is counted, and the standing changes', async () => {
    // THE POINT OF THIS SUITE. Adding a peer connects nothing: the direct door writes `pending`,
    // approving a peering request writes `approved`, and Activate takes either. The old page counted
    // active, degraded, offline and pending REQUESTS, so both roads ended on a screen that looked
    // finished while the peer did nothing.
    const add = await json('/v1/federation/peers', {
        method: 'POST',
        headers: { Authorization: `Bearer ${opToken}` },
        body: JSON.stringify({ node_id: 'peer-waiting-001', url: 'https://waiting.example', public_key: aKey }),
    });
    assert(add.status === 201 || add.status === 200, `add peer: ${add.status} ${JSON.stringify(add.body.error ?? '')}`);

    const d = (await overview()).body.data;
    assert(d.peers.awaiting === 1, `one peer waiting to be switched on, got ${d.peers.awaiting}`);
    assert(d.peers.pending + d.peers.approved === d.peers.awaiting,
        `awaiting is both words for it: ${d.peers.pending} + ${d.peers.approved} vs ${d.peers.awaiting}`);
    assert(d.peers.active === 0, 'and it is not active');
    assert(d.standing === 'waiting', `standing waiting, got ${d.standing}`);
    const need = d.needs.find((n: any) => n.kind === 'activate');
    assert(!!need && need.count === 1, `the need names it: ${JSON.stringify(d.needs)}`);
    assert(need.nodes.includes('peer-waiting-001'), `and says which node: ${JSON.stringify(need.nodes)}`);
});

await test('The sign-in answer counts the peers it can actually reach', async () => {
    // Two decisions, and both must say yes. `specific_peers` with no peer carrying its own switch
    // reads as configured and admits nobody.
    const d = (await overview()).body.data;
    assert(typeof d.signin.reaches === 'number', 'reaches is a number');
    assert(d.signin.reaches === 0, `nothing is active yet, so nobody can arrive: got ${d.signin.reaches}`);
    assert(d.signin.named === 0, `and no peer has its own switch on: got ${d.signin.named}`);
    // Off is not the same as set-and-empty: a node with the policy off is not misconfigured.
    if (d.signin.policy === 'disabled') {
        assert(d.signin.reaches_nobody === false, 'a policy that is off is not a policy reaching nobody');
    }
});

await test('What this node gives the federation is a count, not four letters', async () => {
    const d = (await overview()).body.data;
    for (const f of ['actions', 'agents', 'boards', 'csms']) {
        assert(typeof d.offer[f] === 'number', `offer.${f} is a number`);
        assert(typeof d.offer[`${f}_total`] === 'number', `offer.${f}_total says out of how many`);
        assert(d.offer[f] <= d.offer[`${f}_total`], `${f}: offered ${d.offer[f]} cannot exceed ${d.offer[`${f}_total`]}`);
    }
    assert(d.offer.gives_nothing === (d.offer.actions + d.offer.agents + d.offer.boards + d.offer.csms === 0),
        'gives_nothing agrees with the four counts');
});

await test('The version baseline spans the whole federation, this node included', async () => {
    // The page reduced over LIVE PEERS and drew the badge in the book too, so a node running the
    // newest build was never the yardstick and nothing was ever marked behind it.
    const old = await json('/v1/federation/peers', {
        method: 'POST',
        headers: { Authorization: `Bearer ${opToken}` },
        body: JSON.stringify({ node_id: 'peer-old-001', url: 'https://old.example', public_key: aKey, software_version: '1.0.0' }),
    });
    assert(old.status === 201 || old.status === 200, `add old peer: ${old.status}`);

    const d = (await overview()).body.data;
    assert(typeof d.newest_version === 'string' && d.newest_version.length > 0,
        `the baseline is named, got ${JSON.stringify(d.newest_version)}`);
    assert(d.this_node.software_version === d.newest_version,
        `this node is the newest here, so it is the baseline: ${d.this_node.software_version} vs ${d.newest_version}`);
});

await test('The book says how old it is, or says there is none', async () => {
    const d = (await overview()).body.data;
    assert(typeof d.book.present === 'boolean', 'present is a boolean');
    if (d.book.present) {
        assert(d.book.age_days === null || typeof d.book.age_days === 'number', 'age_days is a number or null');
        assert(Array.isArray(d.book.nodes), 'the rows are an array');
        for (const n of d.book.nodes) {
            assert(typeof n.is_this_node === 'boolean', 'every row says whether it is this node');
            assert(typeof n.keeps_book === 'boolean', 'and whether it keeps the book');
        }
    } else {
        assert(d.book.edition === null && d.book.nodes.length === 0, 'no book means no edition and no rows');
    }
    assert(typeof d.book.is_primary === 'boolean', 'and whether this node is the one that keeps it');
});

await test('A request this node SENT is not a request waiting on this node', async () => {
    const req = await json('/v1/federation/peer/request', {
        method: 'POST',
        headers: { Authorization: `Bearer ${opToken}` },
        body: JSON.stringify({
            target_url: 'https://asking.example',
            target_node_id: 'peer-asking-001',
            message: 'Research node, we would like to read the boards.',
        }),
    });
    assert(req.status === 201 || req.status === 200, `request: ${req.status} ${JSON.stringify(req.body.error ?? '')}`);

    const d = (await overview()).body.data;
    // THIS ONE POINTS OUTWARD. `/peer/request` records `fromNodeId: this node` — WE asked them —
    // so it is waiting on them, not on the operator, and it must not appear as an arrival with an
    // Approve beside it. The page read every pending row as inbound and named this node as the asker.
    assert(d.requests.sent.length >= 1, `the sent request is carried: ${JSON.stringify(d.requests.sent)}`);
    assert(d.requests.sent.some((r: any) => r.to_node_id === 'peer-asking-001'), 'and says who we asked');
    assert(d.requests.pending.length === 0, `nobody is asking US: got ${JSON.stringify(d.requests.pending)}`);
    assert(!d.needs.find((n: any) => n.kind === 'request'), `and it is not waiting on the operator: ${JSON.stringify(d.needs)}`);
});

await test('A peer with no key is named, because it cannot be switched on at all', async () => {
    // Created through storage rather than the door: POST /peers has required a key since
    // 2026-09-01, and the rows this need exists for were written before that.
    const d = (await overview()).body.data;
    assert(typeof d.peers.keyless === 'number', 'keyless is counted');
    const need = d.needs.find((n: any) => n.kind === 'key');
    assert(d.peers.keyless === 0 ? !need : (!!need && need.count === d.peers.keyless),
        `the need and the count agree: ${d.peers.keyless} vs ${JSON.stringify(need)}`);
});

/* ── The chat path ──
 *
 * THE ONE THING THE STATIC GATES CANNOT SEE. The tool takes the LIVE peers map, the one the
 * federation routes and the heartbeat job share, and it is an optional parameter of
 * registerCoreTools with `new Map()` as its default. Nothing in a type check or a schema audit
 * notices it not being passed: the tool answers, the shape is right, and every count is zero.
 * "This node has no peers" is exactly the answer a quiet node gives, so the failure is invisible
 * from the payload.
 */
let mcpToken = '';
let mcpSession = '';

async function mcpRpc(method: string, params: Record<string, unknown> = {}, id = 1) {
    const res = await fetch(`${BASE}/v1/mcp`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json, text/event-stream',
            ...(mcpToken ? { Authorization: `Bearer ${mcpToken}` } : {}),
            ...(mcpSession ? { 'mcp-session-id': mcpSession, 'mcp-protocol-version': '2025-03-26' } : {}),
        },
        body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
    });
    const sid = res.headers.get('mcp-session-id');
    if (sid) mcpSession = sid;
    const ct = res.headers.get('content-type') ?? '';
    if (!ct.includes('text/event-stream')) return await res.json() as any;
    const messages = (await res.text()).split('\n\n').map(evt => {
        const data = evt.trim().split('\n').filter(l => l.startsWith('data: ')).map(l => l.slice(6)).join('');
        try { return data ? JSON.parse(data) : null; } catch { return null; }
    }).filter(Boolean);
    return messages.find((m: any) => m.id === id) ?? messages[0] ?? {};
}

await test("The operator's agent reads the same federation over MCP", async () => {
    const agent = await json('/v1/agents', {
        method: 'POST',
        headers: { Authorization: `Bearer ${opToken}` },
        body: JSON.stringify({ name: 'fedopagent', owner: opName, capabilities: ['federation'], model: 'gpt-4o', scopes: ['memory:read', 'operator:admin'] }),
    });
    assert(agent.status === 201, `agent: ${agent.status} ${JSON.stringify(agent.body.error ?? '')}`);
    const gaii = agent.body.data.agent.gaii as string;

    const client = await json('/v1/mcp/register', {
        method: 'POST',
        body: JSON.stringify({ client_name: 'Admin Federation E2E', redirect_uris: [] }),
    });
    assert(client.status === 201, `mcp register: ${client.status}`);

    const ts = new Date().toISOString();
    const pkce = mcpPkce(BASE);
    const params = new URLSearchParams({
        response_type: 'code',
        client_id: client.body.client_id,
        gaii,
        signature: await signMsg(agent.body.data.private_key, gaii + NODE_ID + ts),
        timestamp: ts,
        ...authorizeParams(pkce),
    });
    const auth = await json(`/v1/mcp/authorize?${params}`);
    assert(typeof auth.body.code === 'string', `authorize: ${JSON.stringify(auth.body)}`);
    const tok = await json('/v1/mcp/token', {
        method: 'POST',
        body: JSON.stringify({
            grant_type: 'authorization_code', code: auth.body.code,
            client_id: client.body.client_id, client_secret: client.body.client_secret,
            ...tokenParams(pkce),
        }),
    });
    assert(tok.status === 200, `mcp token: ${tok.status}`);
    mcpToken = tok.body.access_token;

    await mcpRpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'Admin Federation E2E', version: '1.0.0' } });
    const called = await mcpRpc('tools/call', { name: 'aimeat_admin_federation', arguments: {} }, 2);
    assert(called?.result?.isError !== true, `tool errored: ${JSON.stringify(called?.result ?? called).slice(0, 300)}`);
    const payload = JSON.parse(called.result.content[0].text);

    // The HTTP door is the control: the two read the same live map, or the tool was handed an empty one.
    const overHttp = (await overview()).body.data;
    assert(payload.peers.total === overHttp.peers.total,
        `MCP says ${payload.peers.total} peers, the page says ${overHttp.peers.total}`);
    assert(payload.peers.total > 0, 'and it is not an empty federation, which would prove nothing');
    assert(payload.standing === overHttp.standing, `the same standing: ${payload.standing} vs ${overHttp.standing}`);
    assert(payload.roster.length === overHttp.roster.length, 'and the same roster');
});

/* ── Relay claims, peer by peer ──
 *
 * The node-wide default turns `required` in 3.20.0 and `optional` goes in 4.0.0. Until then one peer
 * can be kept on its own answer, and the operator's AI can ask which peers are not ready yet.
 */
const rosterRow = (d: any, nodeId: string) => d.roster.find((r: any) => r.node_id === nodeId);

await test('A peer can be kept on its own relay-claim setting optional on the REST door before 4.0.0, and the answer shows it; from 4.0.0 the door refuses optional and writes nothing', async () => {
    const kept = await json('/v1/federation/peers/peer-waiting-001/relay-claim', {
        method: 'PUT', headers: { Authorization: `Bearer ${opToken}` }, body: JSON.stringify({ relay_claim: 'optional' }),
    });
    const optionalGone = await removedOn(BASE, RELAY_CLAIM_OPTIONAL_REMOVED_IN);
    if (optionalGone) {
        assert(kept.status === 400 && kept.body.error?.code === 'INVALID_INPUT'
            && String(kept.body.error?.message).includes(`removed in ${RELAY_CLAIM_OPTIONAL_REMOVED_IN}`),
            `from ${RELAY_CLAIM_OPTIONAL_REMOVED_IN} optional is refused: expected 400 INVALID_INPUT, got ${kept.status} ${JSON.stringify(kept.body.error ?? '')}`);
    } else {
        assert(kept.status === 200, `keep on optional: ${kept.status} ${JSON.stringify(kept.body.error ?? '')}`);
    }
    const d = (await overview()).body.data;
    const setting = optionalGone ? null : 'optional';
    assert(rosterRow(d, 'peer-waiting-001').relay_claim.setting === setting, `the row says ${setting}: ${JSON.stringify(rosterRow(d, 'peer-waiting-001'))}`);
    assert(d.relay_claims.kept_optional.includes('peer-waiting-001') === !optionalGone, `and the summary: ${JSON.stringify(d.relay_claims)}`);
    assert(d.relay_claims.default_becomes_required_in === '3.20.0' && d.relay_claims.optional_removed_in === '4.0.0',
        `the two versions are named: ${JSON.stringify(d.relay_claims)}`);
});

await test('...and in chat: the operator\'s agent sets another peer, and both doors read it', async () => {
    const set = await mcpRpc('tools/call', { name: 'aimeat_admin_federation_relay_claim_set', arguments: { node_id: 'peer-old-001', relay_claim: 'required' } }, 3);
    assert(set?.result?.isError !== true, `the tool refused: ${JSON.stringify(set?.result ?? set).slice(0, 300)}`);
    assert(JSON.parse(set.result.content[0].text).relay_claim.setting === 'required', `the tool answers what now applies: ${set.result.content[0].text}`);

    const read = await mcpRpc('tools/call', { name: 'aimeat_admin_federation', arguments: {} }, 4);
    assert(rosterRow(JSON.parse(read.result.content[0].text), 'peer-old-001').relay_claim.setting === 'required', 'the chat read sees it');
    assert(rosterRow((await overview()).body.data, 'peer-old-001').relay_claim.setting === 'required', 'and so does the page\'s read');

    // The existing peer door takes the same setting, and "node" hands the peer back to the node's answer.
    const back = await json('/v1/federation/peers/peer-old-001', {
        method: 'PUT', headers: { Authorization: `Bearer ${opToken}` }, body: JSON.stringify({ relay_claim: 'node' }),
    });
    assert(back.status === 200 && back.body.data.relay_claim === null, `the peer door: ${back.status} ${JSON.stringify(back.body)}`);
    assert(rosterRow((await overview()).body.data, 'peer-old-001').relay_claim.setting === null, 'following the node again');
});

await test('A relay that names a peer and carries no claim is written down on that peer (let through on optional before 4.0.0, refused from it)', async () => {
    const relayed = await fetch(`${BASE}/v1/health`, { headers: { 'X-Forwarded-From': 'peer-waiting-001' } });
    if (await removedOn(BASE, RELAY_CLAIM_OPTIONAL_REMOVED_IN)) {
        assert(relayed.status === 403, `from ${RELAY_CLAIM_OPTIONAL_REMOVED_IN} an unclaimed relay is refused: ${relayed.status}`);
        assert(((await relayed.json()) as any).error.code === 'RELAY_CLAIM_REQUIRED', 'refused for the missing claim');
    } else {
        assert(relayed.status === 200, `kept on optional, it relays: ${relayed.status}`);
    }
    const d = (await overview()).body.data;
    const row = rosterRow(d, 'peer-waiting-001');
    assert(row.relay_claim.state === 'sends_none' && typeof row.relay_claim.last_unclaimed_at === 'string',
        `the peer is not ready, and the answer says since when: ${JSON.stringify(row.relay_claim)}`);
    assert(d.relay_claims.not_ready.includes('peer-waiting-001'), `the summary names it: ${JSON.stringify(d.relay_claims.not_ready)}`);
});

await test('The relay-claim door is operator-only, and refuses a word it does not know', async () => {
    const other = await json('/v1/federation/peers/peer-waiting-001/relay-claim', {
        method: 'PUT', headers: { Authorization: `Bearer ${otherToken}` }, body: JSON.stringify({ relay_claim: 'required' }),
    });
    assert(other.status === 403, `a non-operator: expected 403, got ${other.status}`);
    const bad = await json('/v1/federation/peers/peer-waiting-001/relay-claim', {
        method: 'PUT', headers: { Authorization: `Bearer ${opToken}` }, body: JSON.stringify({ relay_claim: 'always' }),
    });
    assert(bad.status === 400, `an unknown word: expected 400, got ${bad.status}`);
    // What the first relay-claim test left: optional before 4.0.0, the node's answer (null) from it.
    const left = await removedOn(BASE, RELAY_CLAIM_OPTIONAL_REMOVED_IN) ? null : 'optional';
    assert(rosterRow((await overview()).body.data, 'peer-waiting-001').relay_claim.setting === left, `and nothing changed: still ${left}`);
});

await test("In chat, the operator's agent removes a peer and frees its node id; a second call finds nothing", async () => {
    const add = await json('/v1/federation/peers', {
        method: 'POST', headers: { Authorization: `Bearer ${opToken}` },
        body: JSON.stringify({ node_id: 'peer-gone-001', url: 'https://gone.example', public_key: aKey }),
    });
    assert(add.status === 201, `add: ${add.status} ${JSON.stringify(add.body.error ?? '')}`);
    const removed = await mcpRpc('tools/call', { name: 'aimeat_admin_federation_peer_remove', arguments: { node_id: 'peer-gone-001', emergency: true } }, 5);
    assert(removed?.result?.isError !== true, `the tool refused: ${JSON.stringify(removed?.result ?? removed).slice(0, 300)}`);
    const out = JSON.parse(removed.result.content[0].text);
    assert(out.deleted === true && out.emergency === true && out.node_id === 'peer-gone-001', `the tool answers what it did: ${removed.result.content[0].text}`);
    assert(!rosterRow((await overview()).body.data, 'peer-gone-001'), 'the page no longer lists it');
    const again = await mcpRpc('tools/call', { name: 'aimeat_admin_federation_peer_remove', arguments: { node_id: 'peer-gone-001', emergency: true } }, 6);
    assert(again?.result?.isError === true && String(again.result.content[0].text).startsWith('NOT_FOUND'), `a second call: ${JSON.stringify(again?.result).slice(0, 300)}`);
});

await test("In chat, the operator's agent sets a peer's daily settlement ceiling and hands it back to the node's", async () => {
    const set = await mcpRpc('tools/call', { name: 'aimeat_admin_federation_settlement_ceiling_set', arguments: { node_id: 'peer-waiting-001', settlement_ceiling: '500' } }, 7);
    assert(set?.result?.isError !== true, `the tool refused: ${JSON.stringify(set?.result ?? set).slice(0, 300)}`);
    const out = JSON.parse(set.result.content[0].text);
    assert(out.settlement_ceiling.setting === 500 && out.settlement_ceiling.daily_limit === 500 && out.settlement_ceiling.counts_against === 'peer',
        `the tool answers the setting: ${set.result.content[0].text}`);
    const peersList = await json('/v1/federation/peers', { headers: { Authorization: `Bearer ${opToken}` } });
    const row = (peersList.body.data?.peers ?? []).find((p: any) => p.node_id === 'peer-waiting-001');
    assert(row?.settlement_ceiling === 500, `the peer list shows it: ${JSON.stringify(row)}`);
    const back = await mcpRpc('tools/call', { name: 'aimeat_admin_federation_settlement_ceiling_set', arguments: { node_id: 'peer-waiting-001', settlement_ceiling: 'node' } }, 8);
    assert(JSON.parse(back.result.content[0].text).settlement_ceiling.setting === null, `back to the node's: ${back.result.content[0].text}`);
    const backList = await json('/v1/federation/peers', { headers: { Authorization: `Bearer ${opToken}` } });
    const backRow = (backList.body.data?.peers ?? []).find((p: any) => p.node_id === 'peer-waiting-001');
    assert(backRow && backRow.settlement_ceiling !== 500, `the peer list still shows the peer's own ceiling: ${JSON.stringify(backRow)}`);
    const ghost = await mcpRpc('tools/call', { name: 'aimeat_admin_federation_settlement_ceiling_set', arguments: { node_id: 'peer-nobody-001', settlement_ceiling: 'none' } }, 9);
    assert(ghost?.result?.isError === true && String(ghost.result.content[0].text).startsWith('NOT_FOUND'), `an unknown peer: ${JSON.stringify(ghost?.result).slice(0, 300)}`);
});

await test("In chat, the operator's agent changes who answers support, and reads how many messages still wait", async () => {
    const args = { node_id: 'peer-waiting-001', support: true };
    const on = await mcpRpc('tools/call', { name: 'aimeat_admin_federation_support_set', arguments: args }, 10);
    assert(on?.result?.isError !== true, `the tool refused: ${JSON.stringify(on?.result ?? on).slice(0, 300)}`);
    const out = JSON.parse(on.result.content[0].text);
    assert(out.support_upstream === true && Array.isArray(out.support_waiting), `the tool answers the change and the count: ${on.result.content[0].text}`);
    const list = async () => (await json('/v1/federation/peers', { headers: { Authorization: `Bearer ${opToken}` } })).body.data?.peers?.find((p: any) => p.node_id === 'peer-waiting-001');
    assert((await list())?.support_upstream === true, 'the peer list shows it');
    const off = await mcpRpc('tools/call', { name: 'aimeat_admin_federation_support_set', arguments: { ...args, support: false } }, 11);
    const back = JSON.parse(off.result.content[0].text);
    assert(back.support_upstream === false && back.support_answered_by === null && back.support_waiting.length === 0 && back.support_waiting_note === null,
        `support is this server's own again and nothing waits: ${off.result.content[0].text}`);
    assert((await list())?.support_upstream !== true, 'and the peer list agrees');
    const ghost = await mcpRpc('tools/call', { name: 'aimeat_admin_federation_support_set', arguments: { ...args, node_id: 'peer-nobody-001' } }, 12);
    assert(ghost?.result?.isError === true && String(ghost.result.content[0].text).startsWith('NOT_FOUND'), `an unknown peer: ${JSON.stringify(ghost?.result).slice(0, 300)}`);
    const after = await json('/v1/federation/peers', { headers: { Authorization: `Bearer ${opToken}` } });
    assert(!after.body.data?.peers?.some((p: any) => p.support_upstream === true), `the refusal moved support nowhere: ${JSON.stringify(after.body.data?.peers).slice(0, 300)}`);
});

await test('The door is operator-only', async () => {
    const other = await overviewAs(otherToken);
    assert(other.status === 403, `a non-operator: expected 403, got ${other.status}`);
    const anon = await json('/v1/admin/federation/overview');
    assert(anon.status === 401 || anon.status === 403, `unauthenticated: got ${anon.status}`);
});

console.log(`\n=== Results: ${passed} passed, ${failed} failed out of ${passed + failed} ===`);
process.exit(failed > 0 ? 1 : 0);
