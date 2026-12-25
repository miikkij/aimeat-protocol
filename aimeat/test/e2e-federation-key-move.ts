/**
 * @file test/e2e-federation-key-move.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A person moves their home with their move key, without the old home (federation
 *   phase 4, 4.3, plan doc-mxmp8be9l8tj chapter 4.3), between four real nodes, each its own process
 *   with its own database: K, the hub of a network; H, Alice's home; N, the node she moves to; V, a
 *   node where she works in a team. Nothing is set up by writing to a database.
 *
 *   THE JOURNEY:
 *     1. K runs a network; H, N and V join it and link to each other by themselves.
 *     2. Alice of H has a memory record, an agent with its own key and a member account on V, in a
 *        team there. She makes a move key on H and takes her account export.
 *     3. H stops: her old home is gone.
 *     4. On N she has a new account. A wrong key is refused, an agent of hers on N is refused, and
 *        her account on N keeps its own identifier after both.
 *     5. With her key and the export's log and agents she moves to N: her identifier is the same, N
 *        is her home, both addresses are listed, and her agent signs in on N with the key it held.
 *     6. Her record comes back from the export through the memory import.
 *     7. On V her member account followed her to N: the same account, still in the team.
 *
 *   Follows the run's backend (test/helpers/own-node-db.ts).
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-federation-key-move
 * @version-history
 *   2026-12-25 — It runs in the CLI surface lane too: an answer the two surfaces give in two forms is held to its own.
 *   v1.0.0 — 2026-12-14 — Initial (federation phase 4, 4.3).
 */
import * as ed from '@noble/ed25519';
import { startNodeProcess, stopNodeProcess, type NodeProcess } from './helpers/federation-processes.js';
import { suitePort } from './helpers/free-port.js';
import { registerOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool, type McpAgent } from './helpers/mcp-session.js';
import { onSurface } from './helpers/surface.js';
import { BASE as RUNNER_BASE, test, assert, finish } from './helpers/harness.js';

const stamp = Date.now().toString(36);
const K_ID = `aimeat-hub-km-${stamp}`;
const H_ID = `aimeat-home-km-${stamp}`;
const N_ID = `aimeat-new-km-${stamp}`;
const V_ID = `aimeat-visit-km-${stamp}`;
const NET = `keymove-${stamp}`.slice(0, 40);

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
async function eventually(label: string, check: () => Promise<boolean>, ms = 20_000): Promise<void> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (await check()) return;
    await sleep(250);
  }
  assert(false, `${label}: not reached in ${ms / 1000} s`);
}

const ROLES = [
  { id: 'sisainen', name: 'Internal', tier: 'member', ttl_days: 30, connects_to: '*',
    flags: { shareCatalogue: true, replicateMemory: true, allowRouting: true, allowMessaging: true, allowBroadcast: true, allowSettlement: true, allowFederatedAuth: true } },
];

let K!: NodeProcess;
let H!: NodeProcess;
let N!: NodeProcess;
let V!: NodeProcess;
let alice = { name: '', token: '', ghii: '' };
let personId = '';
let moveKey = '';
let exported: any = null;
let agent!: McpAgent;
let onN = { name: '', token: '', ghii: '' };
let orgId = '';

// Port blocks: 32500, and the journey's three (a lane runs one suite at a time).
console.log('\n=== A person moves their home with their move key: four real nodes, the old home gone ===\n');

try {
  await test('K, H, N and V start as nodes of their own; K runs a network, the others join and link by themselves', async () => {
    const policy = { AIMEAT_FEDERATION_AUTH_POLICY: 'all_peers', AIMEAT_FEDERATION_MEMBER_ACCOUNTS: 'true' };
    [K, H, N, V] = await Promise.all([
      startNodeProcess({ port: suitePort(32500, RUNNER_BASE), nodeId: K_ID, operatorName: `kmhubop${stamp}`, env: policy }),
      startNodeProcess({ port: suitePort(31500, RUNNER_BASE), nodeId: H_ID, operatorName: `kmhomeop${stamp}`, env: policy }),
      startNodeProcess({ port: suitePort(31600, RUNNER_BASE), nodeId: N_ID, operatorName: `kmnewop${stamp}`, env: policy }),
      startNodeProcess({ port: suitePort(31700, RUNNER_BASE), nodeId: V_ID, operatorName: `kmvisitop${stamp}`, env: policy }),
    ]);
    const made = await K.json('/v1/federation/networks', { method: 'POST', headers: auth(K.operator.token), body: JSON.stringify({ id: NET, name: 'Key move', roles: ROLES }) });
    assert(made.status === 201, `network: ${made.status} ${JSON.stringify(made.body).slice(0, 200)}`);
    for (const node of [H, N, V]) {
      const code = await K.json(`/v1/federation/networks/${NET}/invites`, { method: 'POST', headers: auth(K.operator.token), body: JSON.stringify({ role: 'sisainen' }) });
      const joined = await node.json('/v1/federation/network/join', { method: 'POST', headers: auth(node.operator.token), body: JSON.stringify({ hub_url: K.baseUrl, code: code.body.data.code }) });
      assert(joined.status === 201, `${node.nodeId} joins: ${joined.status} ${JSON.stringify(joined.body).slice(0, 200)}`);
    }
    for (const [from, to] of [[H, V], [H, N], [N, V]] as const) {
      const linked = await from.json('/v1/federation/network/connect-to', { method: 'POST', headers: auth(from.operator.token), body: JSON.stringify({ network: NET, member_url: to.baseUrl }) });
      assert(linked.status === 200, `${from.nodeId} links to ${to.nodeId}: ${linked.status} ${JSON.stringify(linked.body).slice(0, 200)}`);
    }
  });

  await test('Alice of H has a record, an agent, a team on V, a move key and her account export', async () => {
    const p = await registerOwner(H.baseUrl, `kmalice${stamp}`);
    alice = { name: p.name, token: p.token, ghii: `${p.name}@${H_ID}` };
    const put = await H.json('/v1/memory', { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ key: 'notes.lingonberries', value: { text: 'The lingonberries grow by the lake.' } }) });
    // A new key: the write makes the record.
    assert(put.status === 201, `her record: ${put.status}`);
    agent = await makeAgent(H.baseUrl, alice, ['memory:read', 'memory:write'], `kmbot${stamp}`.slice(0, 30));
    // She lets V sign her in, and V's operator puts her member account in a team.
    const consent = await H.json('/v1/consent', { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ recipient: `node:${V_ID}`, scope: 'auth', data_pattern: '_identity', purpose: 'federation_login' }) });
    assert(consent.status === 201, `she lets V sign her in: ${consent.status}`);
    const a = await H.json('/v1/federation/auth/attest', { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ audience: V_ID }) });
    const s = await V.json('/v1/ghii/login/federated', { method: 'POST', body: JSON.stringify({ attestation: a.body.data.attestation, signature: a.body.data.signature }) });
    assert(s.status === 200 && s.body.data.member_account === true, `member account on V: ${s.status} ${JSON.stringify(s.body?.data ?? s.body).slice(0, 300)}`);
    const team = await V.json('/v1/organisms', { method: 'POST', headers: auth(V.operator.token), body: JSON.stringify({ name: `Key team ${stamp}`, description: 'A team across nodes', type: 'team', visibility: 'private' }) });
    orgId = team.body.data.organism.id;
    const add = await V.json(`/v1/organisms/${orgId}/members`, { method: 'POST', headers: auth(V.operator.token), body: JSON.stringify({ ghii: alice.ghii, role: 'member' }) });
    assert(add.status === 201, `in V's team: ${add.status} ${JSON.stringify(add.body).slice(0, 200)}`);
    const key = await H.json('/v1/identity/move-key', { method: 'POST', headers: auth(alice.token), body: '{}' });
    assert(key.status === 200 && typeof key.body.data.move_key === 'string', `her move key: ${key.status} ${JSON.stringify(key.body?.error)}`);
    moveKey = key.body.data.move_key;
    personId = key.body.data.person_id;
    const exp = await H.json(`/v1/owners/${alice.name}/export`, { headers: auth(alice.token) });
    assert(exp.status === 200, `her export: ${exp.status}`);
    exported = exp.body.data;
    assert(exported.person_log?.home?.id === personId && exported.person_log.home.entries.length === 2, `the export holds her log with the move key: ${JSON.stringify(exported.person_log).slice(0, 200)}`);
    const exportedAgent = (exported.agents ?? []).find((x: { gaii: string }) => x.gaii === agent.gaii);
    const agentPublic = Buffer.from(await ed.getPublicKeyAsync(Buffer.from(agent.privateKey, 'base64'))).toString('base64');
    assert(exportedAgent?.public_key === agentPublic, `the export names her agent's public key: ${JSON.stringify(exportedAgent).slice(0, 200)}`);
  });

  await test('H stops: her old home is gone', async () => {
    await stopNodeProcess(H);
    const gone = await fetch(`${H.baseUrl}/v1/health`).then(r => r.status, () => 0);
    assert(gone === 0, `H answers nothing: ${gone}`);
  });

  await test('on N, a wrong key and an agent of hers are refused, and her new account keeps its own identifier', async () => {
    const p = await registerOwner(N.baseUrl, `kmalicen${stamp}`);
    onN = { name: p.name, token: p.token, ghii: `${p.name}@${N_ID}` };
    const before = (await N.json('/v1/identity', { headers: auth(onN.token) })).body.data;
    assert(before.person_id && before.person_id !== personId, `her new account has an identifier of its own: ${JSON.stringify(before).slice(0, 200)}`);
    const wrong = await N.json('/v1/identity/move/with-key', { method: 'POST', headers: auth(onN.token), body: JSON.stringify({ move_key: Buffer.alloc(32, 7).toString('base64'), log: exported.person_log.home, agents: exported.agents }) });
    assert(wrong.status === 403 && wrong.body.error?.code === 'WRONG_MOVE_KEY', `a wrong key is refused: ${wrong.status} ${JSON.stringify(wrong.body?.error)}`);
    const nAgent = await makeAgent(N.baseUrl, onN, ['memory:read', 'memory:write'], `kmnbot${stamp}`.slice(0, 30));
    const byAgent = await N.json('/v1/identity/move/with-key', { method: 'POST', headers: auth(nAgent.token), body: JSON.stringify({ move_key: moveKey, log: exported.person_log.home }) });
    assert(byAgent.status === 403, `her agent cannot move her: ${byAgent.status} ${JSON.stringify(byAgent.body?.error)}`);
    const mcp = await callTool(await openSession(N.baseUrl, nAgent.token, 'km-agent'), 'aimeat_account_move', { action: 'with_key', move_key: moveKey, log: exported.person_log.home });
    assert(mcp.isError && mcp.text.includes(onSurface({ mcp: 'OWNER_IN_PERSON', cli: 'ACCESS_DENIED: This changes how the account is signed into' })), `nor over MCP: ${mcp.text.slice(0, 200)}`);
    const after = (await N.json('/v1/identity', { headers: auth(onN.token) })).body.data;
    assert(after.person_id === before.person_id && after.home.node_id === N_ID, `nothing changed: ${JSON.stringify(after).slice(0, 200)}`);
  });

  await test('with her key and the export she moves to N: the same identifier, N her home, her agent signs in with its key', async () => {
    const moved = await N.json('/v1/identity/move/with-key', { method: 'POST', headers: auth(onN.token), body: JSON.stringify({ move_key: moveKey, log: exported.person_log.home, agents: exported.agents }) });
    assert(moved.status === 200 && moved.body.data.move.by_key === true, `she moves: ${moved.status} ${JSON.stringify(moved.body).slice(0, 300)}`);
    const id = (await N.json('/v1/identity', { headers: auth(onN.token) })).body.data;
    assert(id.person_id === personId && id.home.node_id === N_ID && id.member_account === false, `N is her home: ${JSON.stringify(id).slice(0, 300)}`);
    assert(id.addresses[0] === alice.ghii && id.addresses.includes(onN.ghii), `both addresses: ${JSON.stringify(id.addresses)}`);
    const newGaii = `${agent.name}#${onN.name}@${N_ID}`;
    const ts = new Date().toISOString();
    const sig = await ed.signAsync(new TextEncoder().encode(newGaii + ts), Buffer.from(agent.privateKey, 'base64'));
    const tok = await N.json('/v1/auth/token', { method: 'POST', body: JSON.stringify({ gaii: newGaii, timestamp: ts, signature: Buffer.from(sig).toString('base64') }) });
    assert(tok.status === 200 && tok.body.data.token, `her agent signs in on N with its own key: ${tok.status} ${JSON.stringify(tok.body).slice(0, 300)}`);
    const again = await N.json('/v1/identity/move/with-key', { method: 'POST', headers: auth(onN.token), body: JSON.stringify({ move_key: moveKey, log: exported.person_log.home }) });
    assert(again.status === 409, `the same move again is refused: ${again.status} ${JSON.stringify(again.body?.error)}`);
  });

  await test('her record comes back from the export through the memory import', async () => {
    const entries = (exported.memories ?? []).filter((m: { key: string }) => m.key === 'notes.lingonberries');
    assert(entries.length === 1, `the export holds her record: ${entries.length}`);
    const imp = await N.json('/v1/memory/import', { method: 'POST', headers: auth(onN.token), body: JSON.stringify({ entries }) });
    assert(imp.status === 200, `import: ${imp.status} ${JSON.stringify(imp.body).slice(0, 200)}`);
    const rec = await N.json('/v1/memory/notes.lingonberries', { headers: auth(onN.token) });
    assert(rec.status === 200 && JSON.stringify(rec.body).includes('by the lake'), `her record on N: ${rec.status}`);
  });

  await test('on V her member account followed her to N: the same account, still in the team', async () => {
    let row: any = null;
    await eventually('V follows her to N', async () => {
      const owners = (await V.json('/v1/admin/owners', { headers: auth(V.operator.token) })).body?.data?.owners ?? [];
      row = owners.find((o: any) => String(o.managed_by ?? o.managedBy ?? '') === `federation:${N_ID}`);
      return !!row;
    });
    assert(row.home_ghii === onN.ghii, `V names her new address: ${JSON.stringify(row)}`);
    const members = await V.json(`/v1/organisms/${orgId}/members`, { headers: auth(V.operator.token) });
    assert(JSON.stringify(members.body).includes(row.name), `still in the team: ${JSON.stringify(members.body).slice(0, 300)}`);
    const report = (await N.json('/v1/identity/move', { headers: auth(onN.token) })).body.data.move_in;
    assert((report.peers ?? []).some((p: { node: string; outcome: string }) => p.node === V_ID && p.outcome === 'followed'), `N says V followed her: ${JSON.stringify(report.peers)}`);
  });
} finally {
  await Promise.all([stopNodeProcess(K), stopNodeProcess(N), stopNodeProcess(V), H ? stopNodeProcess(H).catch(() => undefined) : undefined]);
}

finish();
