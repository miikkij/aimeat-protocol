/**
 * @file test/e2e-federation-anchors.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Anchors that vouch for networks (federation phase 5.5, decisions V12 to V14, plan
 *   doc-mxnpsvws3tao section 6), between four real nodes, each its own process with its own database:
 *   K, the hub of a network whose role gives member links with routed work; H and B, its members; A, an
 *   anchor. H runs with `federation.unvouched_network_tier` at visiting, so a network no anchor it
 *   trusts vouches for gives at most visiting links there. Nothing is set up by writing to a database.
 *
 *   THE JOURNEY:
 *     1. K runs the network; H and B join it, and H connects to B. H trusts no anchor, so its link to B
 *        is held to visiting (no routed work), while B, on the default, keeps the member link.
 *     2. A vouches for K's network at member, and publishes the vouch signed with its keys.
 *     3. H trusts A: it reads A's publication, the network gets member there, and H's link to B is
 *        member with routed work again. Over MCP, H's operator agent lists the same.
 *     4. A takes the vouch back: at H's next round the network falls back to visiting, and so does the link.
 *     5. Refusals: a person who is not the operator reads nothing; A cannot vouch for a network it runs
 *        or for itself; H cannot stop trusting an anchor it does not trust; a vouch for an unknown tier is
 *        refused; and a vouch of a node H does not trust counts for nothing. A forged publication and the
 *        anchor set's rule are in test/unit/federation-anchors.test.ts.
 *     6. H stops trusting A, and the anchor's cache goes with it.
 *
 *   Follows the run's backend (test/helpers/own-node-db.ts).
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-federation-anchors
 * @version-history
 *   v1.0.0 — 2026-12-15 — Initial (federation phase 5.5).
 */
import { startNodeProcess, stopNodeProcess, type NodeProcess } from './helpers/federation-processes.js';
import { suitePort } from './helpers/free-port.js';
import { registerOwner } from './helpers/owner-login.js';
import { makeAgent, mcpRpc, openSession } from './helpers/mcp-session.js';
import { BASE as RUNNER_BASE, test, assert, finish } from './helpers/harness.js';

const stamp = Date.now().toString(36);
const K_ID = `aimeat-ank-${stamp}`;
const H_ID = `aimeat-anh-${stamp}`;
const B_ID = `aimeat-anb-${stamp}`;
const A_ID = `aimeat-ana-${stamp}`;
const NET = `an-${stamp}`.slice(0, 40);

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
const flags = { shareCatalogue: true, replicateMemory: false, allowRouting: true, allowMessaging: true, allowBroadcast: false, allowSettlement: true, allowFederatedAuth: false };

let K!: NodeProcess;
let H!: NodeProcess;
let B!: NodeProcess;
let A!: NodeProcess;

async function joinTo(node: NodeProcess): Promise<void> {
  const code = await K.json(`/v1/federation/networks/${NET}/invites`, { method: 'POST', headers: auth(K.operator.token), body: JSON.stringify({ role: 'tyo' }) });
  assert(code.status === 201, `invite: ${code.status} ${JSON.stringify(code.body).slice(0, 200)}`);
  const joined = await node.json('/v1/federation/network/join', { method: 'POST', headers: auth(node.operator.token), body: JSON.stringify({ hub_url: K.baseUrl, code: code.body.data.code }) });
  assert(joined.status === 201, `${node.nodeId} joins: ${joined.status} ${JSON.stringify(joined.body).slice(0, 200)}`);
}
/** The row `node` holds for `peer`, as the operator's Federation page reads it. */
const rowOf = async (node: NodeProcess, peer: string) =>
  ((await node.json('/v1/admin/federation/overview', { headers: auth(node.operator.token) })).body?.data?.roster ?? [])
    .find((r: { node_id: string }) => r.node_id === peer) as { tier?: string; state?: string } | undefined;
const peerFlagsOf = async (node: NodeProcess, peer: string) =>
  ((await node.json('/v1/federation/peers', { headers: auth(node.operator.token) })).body?.data?.peers ?? [])
    .find((p: { nodeId?: string; node_id?: string }) => (p.nodeId ?? p.node_id) === peer) as { allowRouting?: boolean; allow_routing?: boolean } | undefined;
const routes = (p: { allowRouting?: boolean; allow_routing?: boolean } | undefined) => p?.allowRouting ?? p?.allow_routing;
const anchorsOf = async (node: NodeProcess) => (await node.json('/v1/federation/anchors', { headers: auth(node.operator.token) })).body?.data;
const netOf = async (node: NodeProcess) => ((await anchorsOf(node))?.networks ?? []).find((n: { network: string }) => n.network === NET);

console.log('\n=== Anchors that vouch for networks: four real nodes ===\n');

try {
  await test('1. K runs the network; H and B join and connect; H, with no anchor and unvouched at visiting, holds the link to visiting', async () => {
    [K, H, B, A] = await Promise.all([
      startNodeProcess({ port: suitePort(32500, RUNNER_BASE), nodeId: K_ID, operatorName: `ankop${stamp}` }),
      startNodeProcess({ port: suitePort(31500, RUNNER_BASE), nodeId: H_ID, operatorName: `anhop${stamp}`, env: { AIMEAT_FEDERATION_UNVOUCHED_NETWORK_TIER: 'visiting' } }),
      startNodeProcess({ port: suitePort(31600, RUNNER_BASE), nodeId: B_ID, operatorName: `anbop${stamp}` }),
      startNodeProcess({ port: suitePort(31700, RUNNER_BASE), nodeId: A_ID, operatorName: `anaop${stamp}` }),
    ]);
    const made = await K.json('/v1/federation/networks', { method: 'POST', headers: auth(K.operator.token), body: JSON.stringify({ id: NET, name: NET, roles: [{ id: 'tyo', name: 'tyo', tier: 'member', ttl_days: 30, connects_to: '*', flags }] }) });
    assert(made.status === 201, `network: ${made.status} ${JSON.stringify(made.body).slice(0, 200)}`);
    await joinTo(H);
    await joinTo(B);
    const c = await H.json('/v1/federation/network/connect-to', { method: 'POST', headers: auth(H.operator.token), body: JSON.stringify({ network: NET, member_url: B.baseUrl }) });
    assert(c.status === 200, `connect: ${c.status} ${JSON.stringify(c.body).slice(0, 300)}`);
    assert(c.body.data.tier === 'visiting', `the connect answers the held tier: ${c.body.data.tier}`);
    assert((await rowOf(H, B_ID))?.tier === 'visiting', `H holds B at visiting: ${JSON.stringify(await rowOf(H, B_ID))}`);
    assert(routes(await peerFlagsOf(H, B_ID)) === false, 'H carries no routed work to B');
    assert((await rowOf(H, K_ID))?.tier === 'visiting', 'H holds the hub at visiting too');
    assert((await rowOf(B, H_ID))?.tier === 'member', 'B, on the default, keeps the member link');
    const n = await netOf(H);
    assert(n?.tier === 'visiting' && n?.vouched === null, `H's anchors page: ${JSON.stringify(n)}`);
  });

  let serial = '';
  await test('2. A vouches for K\'s network at member and publishes it, signed', async () => {
    const v = await A.json('/v1/federation/anchor/vouches', { method: 'POST', headers: auth(A.operator.token), body: JSON.stringify({ network: NET, hub_url: K.baseUrl, tier: 'member', days: 30 }) });
    assert(v.status === 201 && v.body.data.vouch.about === `${NET}@${K_ID}`, `vouch: ${v.status} ${JSON.stringify(v.body).slice(0, 300)}`);
    serial = v.body.data.vouch.serial;
    const pub = await A.json('/v1/federation/anchor');
    assert(pub.status === 200 && pub.body.data.node_id === A_ID && pub.body.data.vouches.length === 1, `publication: ${JSON.stringify(pub.body).slice(0, 300)}`);
    const doc = JSON.parse(pub.body.data.vouches[0].text);
    assert(doc.kind === 'aimeat.network-vouch/v1' && doc.network === NET && doc.hub === K_ID && doc.tier === 'member' && typeof pub.body.data.vouches[0].pq_signature === 'string', `the vouch: ${JSON.stringify(doc)}`);
    assert((await anchorsOf(A))?.issued?.some((x: { serial: string }) => x.serial === serial), 'A lists the vouch it signed');
  });

  await test('3. H trusts A: the network gets member there and H\'s link to B is member with routed work again; MCP lists the same', async () => {
    const t = await H.json('/v1/federation/anchors', { method: 'POST', headers: auth(H.operator.token), body: JSON.stringify({ url: A.baseUrl }) });
    assert(t.status === 201 && t.body.data.anchor.node_id === A_ID && t.body.data.anchor.source === 'operator', `trust: ${t.status} ${JSON.stringify(t.body).slice(0, 300)}`);
    const n = await netOf(H);
    assert(n?.tier === 'member' && n?.vouched?.tier === 'member' && n.vouched.by.includes(A_ID), `H's network: ${JSON.stringify(n)}`);
    assert((await rowOf(H, B_ID))?.tier === 'member', `H holds B at member: ${JSON.stringify(await rowOf(H, B_ID))}`);
    assert(routes(await peerFlagsOf(H, B_ID)) === true, 'H carries routed work to B again');
    const anchor = ((await anchorsOf(H))?.anchors ?? []).find((a: { node_id: string }) => a.node_id === A_ID);
    assert(anchor?.read_at && anchor.error === null && anchor.vouches_for_networks === 1, `H read A: ${JSON.stringify(anchor)}`);

    const agent = await makeAgent(H.baseUrl, H.operator, ['*', 'operator:admin'], 'anchorbot');
    const s = await openSession(H.baseUrl, agent.token, 'e2e-federation-anchors');
    const r = await mcpRpc(s, 'tools/call', { name: 'aimeat_federation_network', arguments: { action: 'anchors' } });
    assert(r.result?.isError !== true, `MCP anchors: ${JSON.stringify(r.result ?? r.error).slice(0, 300)}`);
    const out = JSON.parse(r.result.content[0].text);
    assert(out.anchors.some((a: { node_id: string }) => a.node_id === A_ID) && out.networks.some((x: { network: string; tier: string }) => x.network === NET && x.tier === 'member'), `MCP answer: ${JSON.stringify(out).slice(0, 300)}`);
  });

  await test('4. A takes the vouch back: at H\'s next round the network and the link fall back to visiting', async () => {
    const del = await A.json(`/v1/federation/anchor/vouches/${encodeURIComponent(serial)}`, { method: 'DELETE', headers: auth(A.operator.token) });
    assert(del.status === 200, `revoke: ${del.status} ${JSON.stringify(del.body).slice(0, 200)}`);
    const pub = await A.json('/v1/federation/anchor');
    assert(pub.body.data.vouches.length === 0 && JSON.parse(pub.body.data.revocations.text).serials.includes(serial), 'A publishes the revocation, not the vouch');
    const sync = await H.json('/v1/federation/anchors/sync', { method: 'POST', headers: auth(H.operator.token) });
    assert(sync.status === 200 && sync.body.data.fetched.includes(A_ID) && sync.body.data.reapplied >= 1, `sync: ${JSON.stringify(sync.body.data).slice(0, 300)}`);
    assert((await netOf(H))?.tier === 'visiting', 'the network is back at visiting');
    assert((await rowOf(H, B_ID))?.tier === 'visiting' && routes(await peerFlagsOf(H, B_ID)) === false, 'H holds B at visiting again, with no routed work');
  });

  await test('5. Refusals: not the operator; a vouch for its own network or itself; an anchor not trusted; an unknown tier; a vouch H does not trust', async () => {
    const other = await registerOwner(H.baseUrl, `anperson${stamp}`);
    const peek = await H.json('/v1/federation/anchors', { headers: auth(other.token) });
    assert(peek.status === 403 && peek.body?.data === undefined, `a person who is not the operator: ${peek.status}`);
    const trustByOther = await H.json('/v1/federation/anchors', { method: 'POST', headers: auth(other.token), body: JSON.stringify({ url: A.baseUrl }) });
    assert(trustByOther.status === 403, `a person trusting an anchor: ${trustByOther.status}`);
    const onA = await registerOwner(A.baseUrl, `anpersona${stamp}`);
    const vouchByOther = await A.json('/v1/federation/anchor/vouches', { method: 'POST', headers: auth(onA.token), body: JSON.stringify({ network: NET, hub_url: K.baseUrl, tier: 'member' }) });
    assert(vouchByOther.status === 403, `a person vouching: ${vouchByOther.status}`);
    const revokeByOther = await A.json(`/v1/federation/anchor/vouches/${encodeURIComponent(serial)}`, { method: 'DELETE', headers: auth(onA.token) });
    assert(revokeByOther.status === 403, `a person taking a vouch back: ${revokeByOther.status}`);
    const untrustByOther = await H.json(`/v1/federation/anchors/${encodeURIComponent(A_ID)}`, { method: 'DELETE', headers: auth(other.token) });
    assert(untrustByOther.status === 403, `a person removing an anchor: ${untrustByOther.status}`);
    const syncByOther = await H.json('/v1/federation/anchors/sync', { method: 'POST', headers: auth(other.token) });
    assert(syncByOther.status === 403, `a person reading the anchors now: ${syncByOther.status}`);

    const ownNet = await K.json('/v1/federation/anchor/vouches', { method: 'POST', headers: auth(K.operator.token), body: JSON.stringify({ network: NET, hub_url: K.baseUrl, tier: 'member' }) });
    assert(ownNet.status === 400 && ownNet.body.error?.code === 'SELF_VOUCH', `K vouching for its own network: ${ownNet.status} ${JSON.stringify(ownNet.body.error)}`);
    const self = await A.json('/v1/federation/anchor/vouches', { method: 'POST', headers: auth(A.operator.token), body: JSON.stringify({ anchor_url: A.baseUrl }) });
    assert(self.status === 400 && self.body.error?.code === 'SELF_VOUCH', `A vouching for itself: ${self.status}`);
    assert(((await A.json('/v1/federation/anchor')).body.data.vouches ?? []).length === 0, 'the refused vouches were not published');
    const tier = await A.json('/v1/federation/anchor/vouches', { method: 'POST', headers: auth(A.operator.token), body: JSON.stringify({ network: NET, hub_url: K.baseUrl, tier: 'genesis' }) });
    assert(tier.status === 400, `an unknown tier: ${tier.status}`);
    const notTrusted = await H.json(`/v1/federation/anchors/${encodeURIComponent(B_ID)}`, { method: 'DELETE', headers: auth(H.operator.token) });
    assert(notTrusted.status === 404 && notTrusted.body.error?.code === 'NOT_FOUND', `untrusting what H does not trust: ${notTrusted.status}`);

    // B, which H does not trust, vouches for K's network at member: H takes nothing from it.
    const fromB = await B.json('/v1/federation/anchor/vouches', { method: 'POST', headers: auth(B.operator.token), body: JSON.stringify({ network: NET, hub_url: K.baseUrl, tier: 'member' }) });
    assert(fromB.status === 201, `B's vouch: ${fromB.status}`);
    await H.json('/v1/federation/anchors/sync', { method: 'POST', headers: auth(H.operator.token) });
    assert((await netOf(H))?.tier === 'visiting', 'a vouch of an anchor H does not trust counts for nothing');
    assert((await rowOf(H, B_ID))?.tier === 'visiting', 'and the link stays at visiting');
  });

  await test('6. H stops trusting A, and A\'s cache goes with it', async () => {
    const u = await H.json(`/v1/federation/anchors/${encodeURIComponent(A_ID)}`, { method: 'DELETE', headers: auth(H.operator.token) });
    assert(u.status === 200 && u.body.data.removed === true, `untrust: ${u.status} ${JSON.stringify(u.body).slice(0, 200)}`);
    const after = await anchorsOf(H);
    assert(!(after?.anchors ?? []).some((a: { node_id: string }) => a.node_id === A_ID), `H no longer lists A: ${JSON.stringify(after?.anchors)}`);
  });
} finally {
  await Promise.all([K, H, B, A].map(n => stopNodeProcess(n)));
}
finish();
