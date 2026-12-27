/**
 * @file test/e2e-federation-work-across.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Work asked of an agent of another server (federation phase 5.3, decisions V6 to V9, plan
 *   doc-mxnpsvws3tao), between four real nodes, each its own process with its own database: K, the
 *   hub; H, the requester's home, and B, the provider's server, members in the role tyo, which gives
 *   routed work; D, a member in the role viesti, which gives messages and no routed work. H and B never
 *   link to each other, so every step goes through K. Nothing is set up by writing to a database.
 *
 *   THE JOURNEY:
 *     1. K runs the network; H, B and D join it. B's agent publishes an action pacing 10 morsels.
 *     2. H's agent asks B's agent for work: H holds the escrow (11 and the routing fee), and the item
 *        is in B's agent's inbox, from H's server, through K.
 *     3. B's agent accepts and delivers: H reads the item accepted, then delivered with the output,
 *        and B's provider is credited the toll. Both rows hold the signed steps of both servers.
 *     4. H's agent rates it: B's row is rated, where the provider's score is.
 *     5. MCP: H's agent asks with aimeat_action_execute, which names the provider's server, and B's
 *        agent accepts with aimeat_work_accept.
 *     6. A dispute: H's agent opens it, B's agent sees the copy and accepts fault; the requester gets
 *        the toll back at H and the provider gives it back at B.
 *     7. The operator rules: H's operator splits the toll of an escalated dispute; B takes the share
 *        back first, and H credits the requester.
 *     8. Refusals: B's agent rejects an item, and H returns the escrow; D's agent is refused at K
 *        (no routed work between viesti and tyo) and holds nothing; a step posted to B with no link
 *        is refused; another person on H reads nothing of the item.
 *     9. Erasure: a person of H erases their account; H asks B through K, and B's finished work names a
 *        pseudonym. When B is down, H's operator reads that B has not answered.
 *
 *   Follows the run's backend (test/helpers/own-node-db.ts).
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-federation-work-across
 * @version-history
 *   2026-12-26 — Another account's work item is a missing one to a stranger: 404, was 403 (consumer accounts phase 3).
 *   v1.1.0 — 2026-12-24 — Test 9: an erased person's name in work the other server holds.
 *   v1.0.0 — 2026-12-15 — Initial (federation phase 5.3).
 */
import { startNodeProcess, stopNodeProcess, type NodeProcess } from './helpers/federation-processes.js';
import { suitePort } from './helpers/free-port.js';
import { registerOwner } from './helpers/owner-login.js';
import { makeAgent, mcpRpc, openSession, type McpAgent } from './helpers/mcp-session.js';
import { BASE as RUNNER_BASE, test, assert, finish, expectHiddenFromOther } from './helpers/harness.js';

const stamp = Date.now().toString(36);
const K_ID = `aimeat-wak-${stamp}`;
const H_ID = `aimeat-wah-${stamp}`;
const B_ID = `aimeat-wab-${stamp}`;
const D_ID = `aimeat-wad-${stamp}`;
const NET = `wa-${stamp}`.slice(0, 40);
const ACTION = 'translate-across';
const TOLL = 10;
const TOTAL = 11; // the toll and the network fee (services/morsel/morsel.ts calculateWorkCost)

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
const flags = (routing: boolean) => ({ shareCatalogue: true, replicateMemory: false, allowRouting: routing, allowMessaging: true, allowBroadcast: false, allowSettlement: true, allowFederatedAuth: false });
const role = (id: string, routing: boolean) => ({ id, name: id, tier: 'member', ttl_days: 30, connects_to: '*', flags: flags(routing) });

let K!: NodeProcess;
let H!: NodeProcess;
let B!: NodeProcess;
let D!: NodeProcess;
let asker!: McpAgent;
let doer!: McpAgent;
let dAsker!: McpAgent;

async function joinTo(node: NodeProcess, roleId: string): Promise<void> {
  const code = await K.json(`/v1/federation/networks/${NET}/invites`, { method: 'POST', headers: auth(K.operator.token), body: JSON.stringify({ role: roleId }) });
  assert(code.status === 201, `invite: ${code.status} ${JSON.stringify(code.body).slice(0, 200)}`);
  const joined = await node.json('/v1/federation/network/join', { method: 'POST', headers: auth(node.operator.token), body: JSON.stringify({ hub_url: K.baseUrl, code: code.body.data.code }) });
  assert(joined.status === 201, `${node.nodeId} joins: ${joined.status} ${JSON.stringify(joined.body).slice(0, 200)}`);
}
const balance = async (n: NodeProcess, token: string) => Number((await n.json('/v1/wallet', { headers: auth(token) })).body?.data?.balance);
const item = async (n: NodeProcess, token: string, tc: string) => (await n.json(`/v1/work/${tc}`, { headers: auth(token) })).body?.data;

async function ask(from: NodeProcess, agent: McpAgent): Promise<{ status: number; body: any }> {
  return from.json('/v1/work', { method: 'POST', headers: auth(agent.token), body: JSON.stringify({ action_id: ACTION, provider_gaii: doer.gaii, input: { text: 'hello' }, ttl_hours: 24 }) });
}
async function step(tc: string, verb: string, body?: unknown): Promise<{ status: number; body: any }> {
  return B.json(`/v1/work/${tc}/${verb}`, { method: 'POST', headers: auth(doer.token), ...(body ? { body: JSON.stringify(body) } : {}) });
}
/** An item asked from H, accepted and delivered at B; answers its tracking code. */
async function delivered(): Promise<string> {
  const r = await ask(H, asker);
  assert(r.status === 201, `ask: ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
  const tc = r.body.data.tracking_code as string;
  assert((await step(tc, 'accept')).status === 200, 'accept');
  const d = await step(tc, 'deliver', { output: { result: 'hei' } });
  assert(d.status === 200, `deliver: ${d.status} ${JSON.stringify(d.body).slice(0, 300)}`);
  return tc;
}

console.log('\n=== Work asked of an agent of another server, through the network\'s hub: four real nodes ===\n');

try {
  await test('1. K runs the network; H, B and D join it; B\'s agent publishes an action and H\'s agent has morsels', async () => {
    [K, H, B, D] = await Promise.all([
      startNodeProcess({ port: suitePort(32500, RUNNER_BASE), nodeId: K_ID, operatorName: `wakop${stamp}` }),
      startNodeProcess({ port: suitePort(31500, RUNNER_BASE), nodeId: H_ID, operatorName: `wahop${stamp}` }),
      startNodeProcess({ port: suitePort(31600, RUNNER_BASE), nodeId: B_ID, operatorName: `wabop${stamp}` }),
      startNodeProcess({ port: suitePort(31700, RUNNER_BASE), nodeId: D_ID, operatorName: `wadop${stamp}` }),
    ]);
    const made = await K.json('/v1/federation/networks', { method: 'POST', headers: auth(K.operator.token), body: JSON.stringify({ id: NET, name: NET, roles: [role('tyo', true), role('viesti', false)] }) });
    assert(made.status === 201, `network: ${made.status} ${JSON.stringify(made.body).slice(0, 200)}`);
    await joinTo(H, 'tyo');
    await joinTo(B, 'tyo');
    await joinTo(D, 'viesti');
    const peersOfH = (await H.json('/v1/federation/peers', { headers: auth(H.operator.token) })).body?.data?.peers ?? [];
    assert(!peersOfH.some((p: { node_id?: string; nodeId?: string }) => (p.node_id ?? p.nodeId) === B_ID), 'H has no link to B');

    asker = await makeAgent(H.baseUrl, H.operator, ['*'], 'asker');
    doer = await makeAgent(B.baseUrl, B.operator, ['*'], 'doer');
    dAsker = await makeAgent(D.baseUrl, D.operator, ['*'], 'dasker');
    const act = await B.json('/v1/actions', { method: 'POST', headers: auth(doer.token), body: JSON.stringify({
      id: ACTION, display_name: 'Translate', description: 'Translates a text',
      input_schema: { type: 'object', properties: { text: { type: 'string' } } },
      output_schema: { type: 'object', properties: { result: { type: 'string' } } },
      pricing: { toll_morsels: TOLL },
    }) });
    assert(act.status === 201, `action: ${act.status} ${JSON.stringify(act.body).slice(0, 200)}`);
    for (const [n, a] of [[H, asker], [D, dAsker]] as const) {
      const mint = await n.json('/v1/admin/mint', { method: 'POST', headers: auth(n.operator.token), body: JSON.stringify({ gaii: a.gaii, amount: 200 }) });
      assert(mint.status === 200, `mint on ${n.nodeId}: ${mint.status} ${JSON.stringify(mint.body).slice(0, 200)}`);
    }
  });

  let tc = '';
  let hBefore = 0;
  await test('2. H\'s agent asks B\'s agent for work: H holds the escrow, and the item is in B\'s agent\'s inbox, from H, through K', async () => {
    hBefore = await balance(H, H.operator.token);
    const r = await ask(H, asker);
    assert(r.status === 201, `ask: ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
    tc = r.body.data.tracking_code;
    assert(r.body.data.provider_server === B_ID && r.body.data.route === 'hub' && r.body.data.network === NET, `the answer names B through K: ${JSON.stringify(r.body.data)}`);
    const after = await balance(H, H.operator.token);
    assert(after === hBefore - TOTAL - 1, `H holds the escrow and the routing fee: ${hBefore} -> ${after}`);
    const inbox = await B.json('/v1/work/inbox', { headers: auth(doer.token) });
    const row = (inbox.body?.data?.items ?? []).find((w: { tracking_code: string }) => w.tracking_code === tc);
    assert(row?.requester_gaii === asker.gaii && row?.requester_server === H_ID && row?.route === 'hub', `B's inbox: ${JSON.stringify(row)}`);
  });

  await test('3. B\'s agent accepts and delivers: H reads it accepted, then delivered with the output; B\'s provider is credited', async () => {
    const bBefore = await balance(B, B.operator.token);
    assert((await step(tc, 'accept')).status === 200, 'accept');
    assert((await item(H, asker.token, tc))?.status === 'accepted', 'H reads it accepted');
    const d = await step(tc, 'deliver', { output: { result: 'hei' }, metadata: { model: 'probe' } });
    assert(d.status === 200, `deliver: ${d.status} ${JSON.stringify(d.body).slice(0, 300)}`);
    const onH = await item(H, asker.token, tc);
    assert(onH?.status === 'delivered' && onH?.output?.result === 'hei' && onH?.metadata?.model === 'probe', `H's item: ${JSON.stringify(onH).slice(0, 400)}`);
    // request, B's ack; accepted, H's ack; delivered, H's ack: each signed by the server that took the step.
    assert(onH?.signed_steps === 6, `H keeps both servers' six signed steps: ${onH?.signed_steps}`);
    const onB = await item(B, doer.token, tc);
    assert(onB?.status === 'delivered' && onB?.signed_steps === onH?.signed_steps, `B's row holds the same steps: ${onB?.signed_steps} / ${onH?.signed_steps}`);
    assert(await balance(B, B.operator.token) === bBefore + TOLL, 'B\'s provider is credited the toll');
    const hTx = (await H.json('/v1/wallet/transactions?type=federation_work_out', { headers: auth(H.operator.token) })).body?.data?.transactions ?? [];
    assert(hTx.some((t: { type: string; tracking_code?: string; amount: number }) => t.type === 'federation_work_out' && t.tracking_code === tc && t.amount === -TOLL),
      `H's ledger records the toll owed to B: ${JSON.stringify(hTx.slice(0, 6)).slice(0, 400)}`);
  });

  await test('4. H\'s agent rates it, and B\'s row, where the provider\'s score is, is rated', async () => {
    const rate = await H.json(`/v1/work/${tc}/rate`, { method: 'POST', headers: auth(asker.token), body: JSON.stringify({ rating: 'positive', comment: 'good' }) });
    assert(rate.status === 200 && rate.body.data.provider_server_told === true, `rate: ${rate.status} ${JSON.stringify(rate.body).slice(0, 300)}`);
    const onB = await item(B, doer.token, tc);
    assert(onB?.status === 'rated' && onB?.rating?.score === 5, `B's row: ${JSON.stringify(onB?.rating)} ${onB?.status}`);
  });

  await test('5. MCP: aimeat_action_execute names the provider\'s server, and B\'s agent accepts with aimeat_work_accept', async () => {
    const hs = await openSession(H.baseUrl, asker.token, 'e2e-federation-work-across-h');
    const r = await mcpRpc(hs, 'tools/call', { name: 'aimeat_action_execute', arguments: { action_id: ACTION, provider_gaii: doer.gaii, input: { text: 'mcp' } } });
    assert(r.result?.isError !== true, `action_execute: ${JSON.stringify(r.result ?? r.error).slice(0, 300)}`);
    const out = JSON.parse(r.result.content[0].text);
    assert(out.provider_server === B_ID && typeof out.tracking_code === 'string', `the answer: ${JSON.stringify(out)}`);
    const bs = await openSession(B.baseUrl, doer.token, 'e2e-federation-work-across-b');
    const a = await mcpRpc(bs, 'tools/call', { name: 'aimeat_work_accept', arguments: { tracking_code: out.tracking_code } });
    assert(a.result?.isError !== true, `work_accept: ${JSON.stringify(a.result ?? a.error).slice(0, 300)}`);
    assert((await item(H, asker.token, out.tracking_code))?.status === 'accepted', 'H reads the MCP item accepted');
  });

  await test('6. A dispute: H opens it, B\'s agent sees the copy and accepts fault; the toll goes back at H and comes back from B', async () => {
    const dtc = await delivered();
    const open = await H.json(`/v1/work/${dtc}/dispute`, { method: 'POST', headers: auth(asker.token), body: JSON.stringify({ reason: 'Wrong language' }) });
    assert(open.status === 201 && open.body.data.provider_server_told === true, `open: ${open.status} ${JSON.stringify(open.body).slice(0, 300)}`);
    const copy = await B.json(`/v1/work/${dtc}/dispute`, { headers: auth(doer.token) });
    assert(copy.status === 200 && JSON.stringify(copy.body).includes('Wrong language'), `B's copy: ${copy.status} ${JSON.stringify(copy.body).slice(0, 300)}`);
    const hBal = await balance(H, H.operator.token);
    const bBal = await balance(B, B.operator.token);
    const fault = await B.json(`/v1/work/${dtc}/accept-fault`, { method: 'POST', headers: auth(doer.token) });
    assert(fault.status === 200 && fault.body.data.refund_morsels === TOLL, `accept fault: ${fault.status} ${JSON.stringify(fault.body).slice(0, 300)}`);
    assert(await balance(H, H.operator.token) === hBal + TOLL, 'the requester gets the toll back at H');
    assert(await balance(B, B.operator.token) === bBal - TOLL, 'the provider gives the toll back at B');
    const onH = await H.json(`/v1/work/${dtc}/dispute`, { headers: auth(asker.token) });
    assert(JSON.stringify(onH.body).includes('"resolved"'), `H's dispute is resolved: ${JSON.stringify(onH.body).slice(0, 300)}`);
  });

  await test('7. H\'s operator rules an escalated dispute: B takes the share back first, and H credits the requester', async () => {
    const rtc = await delivered();
    const open = await H.json(`/v1/work/${rtc}/dispute`, { method: 'POST', headers: auth(asker.token), body: JSON.stringify({ reason: 'Half done' }) });
    assert(open.status === 201, `open: ${open.status}`);
    const esc = await H.json(`/v1/work/${rtc}/escalate`, { method: 'POST', headers: auth(asker.token) });
    assert(esc.status === 200 && esc.body.data.other_server_told === true, `escalate: ${esc.status} ${JSON.stringify(esc.body).slice(0, 200)}`);
    // B's operator does not rule it: the requester's server does (V9).
    const onBOp = await B.json(`/v1/admin/disputes/${open.body.data.dispute_id}/rule`, { method: 'POST', headers: auth(B.operator.token), body: JSON.stringify({ ruling: 'split', distribution: { to_requester: 5 }, reason: 'x' }) });
    assert(onBOp.status === 409 && onBOp.body.error?.code === 'RULED_AT_REQUESTER_SERVER', `B's operator: ${onBOp.status} ${JSON.stringify(onBOp.body.error)}`);
    const hBal = await balance(H, H.operator.token);
    const bBal = await balance(B, B.operator.token);
    const rule = await H.json(`/v1/admin/disputes/${open.body.data.dispute_id}/rule`, { method: 'POST', headers: auth(H.operator.token), body: JSON.stringify({ ruling: 'split', distribution: { to_requester: 4, burned: 2 }, reason: 'Half done' }) });
    assert(rule.status === 200, `rule: ${rule.status} ${JSON.stringify(rule.body).slice(0, 300)}`);
    assert(await balance(H, H.operator.token) === hBal + 4, 'H credits the requester its share');
    assert(await balance(B, B.operator.token) === bBal - 6, 'B takes the requester\'s share and the burned share back');
    const onB = await B.json(`/v1/work/${rtc}/dispute`, { headers: auth(doer.token) });
    assert(JSON.stringify(onB.body).includes('"resolved"'), `B's copy is resolved: ${JSON.stringify(onB.body).slice(0, 300)}`);
  });

  await test('8. Refusals: a rejection returns H\'s escrow; D is refused at K and holds nothing; no link, no step; another person reads nothing', async () => {
    const before = await balance(H, H.operator.token);
    const r = await ask(H, asker);
    assert(r.status === 201, 'ask');
    const rtc = r.body.data.tracking_code;
    const rej = await step(rtc, 'reject', { reason: 'busy' });
    assert(rej.status === 200, `reject: ${rej.status} ${JSON.stringify(rej.body).slice(0, 200)}`);
    assert((await item(H, asker.token, rtc))?.status === 'cancelled', 'H\'s item is cancelled');
    assert(await balance(H, H.operator.token) === before - 1, 'H returned the escrow; only the routing fee stays taken');

    const dBefore = await balance(D, D.operator.token);
    const fromD = await ask(D, dAsker);
    assert(fromD.status === 502 && fromD.body.error?.code === 'PEER_REFUSED', `D's request: ${fromD.status} ${JSON.stringify(fromD.body.error).slice(0, 300)}`);
    assert(await balance(D, D.operator.token) === dBefore, 'D holds nothing and keeps the routing fee');
    const inbox = await B.json('/v1/work/inbox', { headers: auth(doer.token) });
    assert(!(inbox.body?.data?.items ?? []).some((w: { requester_gaii: string }) => w.requester_gaii === dAsker.gaii), 'B\'s agent holds nothing from D');

    const straight = await B.json('/v1/federation/work', { method: 'POST', body: JSON.stringify({ source_node: H_ID, step: { node: H_ID, text: '{}', signature: 'x' }, timestamp: new Date().toISOString(), signature: 'x' }) });
    assert(straight.status === 403, `a step with no link: ${straight.status} ${JSON.stringify(straight.body?.error)}`);
    const afterStraight = await B.json('/v1/work/inbox', { headers: auth(doer.token) });
    assert((afterStraight.body?.data?.items ?? []).length === (inbox.body?.data?.items ?? []).length, 'the refused step left B\'s agent\'s inbox as it was');

    const other = await registerOwner(H.baseUrl, `waother${stamp}`);
    const peek = await H.json(`/v1/work/${tc}`, { headers: auth(other.token) });
    expectHiddenFromOther(peek, 'another account');
    assert(peek.body?.data === undefined, `another person on H: ${peek.status}`);
  });

  await test('9. A person of H erases their account: H asks B, B\'s finished work names a pseudonym, and a server that does not answer is on H\'s operator\'s page', async () => {
    const job = '/v1/admin/scheduler/jobs/core:federation-work-outbox';
    // The job runs each minute; paused here, so each round below is the operator's own.
    const pause = await H.json(job, { method: 'PATCH', headers: auth(H.operator.token), body: JSON.stringify({ enabled: false }) });
    assert(pause.status === 200, `pause the outbox job: ${pause.status} ${JSON.stringify(pause.body).slice(0, 200)}`);
    const round = async () => {
      const r = await H.json(`${job}/trigger`, { method: 'POST', headers: auth(H.operator.token) });
      assert(r.status === 200, `the outbox round: ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
    };
    const unanswered = async () => (await H.json('/v1/admin/federation/overview', { headers: auth(H.operator.token) })).body?.data?.erased_names?.unanswered;
    /** A person of H with an agent, and one item of theirs that B's agent delivered. */
    const personWithWork = async (name: string) => {
      const who = await registerOwner(H.baseUrl, name);
      const agent = await makeAgent(H.baseUrl, who, ['*'], 'helper');
      const mint = await H.json('/v1/admin/mint', { method: 'POST', headers: auth(H.operator.token), body: JSON.stringify({ gaii: agent.gaii, amount: 50 }) });
      assert(mint.status === 200, `mint: ${mint.status} ${JSON.stringify(mint.body).slice(0, 200)}`);
      const r = await ask(H, agent);
      assert(r.status === 201, `ask: ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
      const code = r.body.data.tracking_code as string;
      assert((await step(code, 'accept')).status === 200, 'accept');
      assert((await step(code, 'deliver', { output: { result: 'hei' } })).status === 200, 'deliver');
      return { who, agent, code };
    };
    const erin = await personWithWork(`waerin${stamp}`);
    const frank = await personWithWork(`wafrank${stamp}`);
    assert((await item(B, doer.token, erin.code))?.requester_gaii === erin.agent.gaii, 'B\'s item names the agent of the person before the erasure');

    const gone = await H.json(`/v1/owners/${erin.who.name}`, { method: 'DELETE', headers: auth(erin.who.token) });
    assert(gone.status === 200, `erase on H: ${gone.status} ${JSON.stringify(gone.body).slice(0, 300)}`);
    await round();
    const atB = await B.json(`/v1/work/${erin.code}`, { headers: auth(doer.token) });
    assert(atB.status === 200 && atB.body.data.status === 'delivered' && atB.body.data.output?.result === 'hei', `B's agent still reads its work: ${atB.status} ${JSON.stringify(atB.body).slice(0, 300)}`);
    assert(String(atB.body.data.requester_gaii).startsWith('erased:'), `B's item names a pseudonym: ${atB.body.data.requester_gaii}`);
    assert(!JSON.stringify(atB.body).includes(erin.who.name), `nothing in B's answer names the person: ${JSON.stringify(atB.body).slice(0, 600)}`);
    assert((await item(B, doer.token, frank.code))?.requester_gaii === frank.agent.gaii, 'another person\'s item on B is as it was');
    assert((await unanswered())?.length === 0, `nothing waits on H's operator's page: ${JSON.stringify(await unanswered())}`);

    await stopNodeProcess(B);
    const second = await H.json(`/v1/owners/${frank.who.name}`, { method: 'DELETE', headers: auth(frank.who.token) });
    assert(second.status === 200, `the erasure does not wait for B: ${second.status} ${JSON.stringify(second.body).slice(0, 300)}`);
    await round();
    const rows = await unanswered();
    assert(rows?.length === 1 && rows[0].node_id === B_ID && rows[0].waiting === 1 && rows[0].given_up === 0 && rows[0].tracking_codes?.[0] === frank.code, `H's operator sees B: ${JSON.stringify(rows)}`);
    assert(!JSON.stringify(rows).includes(frank.who.name), 'and the page does not name the person');
  });
} finally {
  await Promise.all([K, H, B, D].map(n => stopNodeProcess(n)));
}
finish();
