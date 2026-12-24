/**
 * @file test/e2e-federation-work-settle.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The rest of work between two servers (federation phase 5.4, plan doc-mxnpsvws3tao):
 *   the daily settlement, every move of a dispute across the two servers, the steps sent again after a
 *   server was down, and a person's own daily limit. Three real nodes, each its own process with its
 *   own database: K, the hub; H, the requester's home; B, the provider's server. H and B never link to
 *   each other, so every step goes through K. Nothing is set up by writing to a database.
 *
 *   THE JOURNEY:
 *     1. K runs the network; H and B join it in the role tyo (routed work). B's agent publishes an action.
 *     2. Two items are delivered and one rated. B, whose node id sorts first, proposes the settlement:
 *        both servers then show the same settlement, its net from each one's view (B is owed 20, H
 *        owes 20), and a second round settles nothing again.
 *     3. A dispute moved by both sides: B contests it and delivers again, and H reads both; B offers part
 *        of the toll back, H refuses, and B reads the refusal; B offers again and H accepts, so H's
 *        requester gets the part back and B's provider gives it.
 *     4. A dispute H closes: one by accepting the new delivery, one by withdrawing it; B's copy of each
 *        is resolved and no morsel moves.
 *     5. B is down when H's agent rates an item: the rating waits in H's outbox, and after B is up
 *        again H's outbox round brings it there.
 *     6. The next settlement takes in what the disputes left, and the two servers agree on it.
 *     6b. Work a settlement took in is disputed afterwards and part of its toll given back: the next
 *        settlement carries the refund as a correction, and both servers agree on it.
 *     7. A person's own limit: with `federation.work.budget` at 0, H refuses the request over REST and
 *        over MCP before anything is held, and B's agent receives nothing; without it, the request goes.
 *     8. H ends an item while B is down (its agent is removed). B accepts it afterwards: H's signed refusal,
 *        carried by K, says it is no longer open, and B's row is cancelled too.
 *     9. H fills its half of the provider's queue: the next request is refused with the reason, H's requester
 *        gets back what was held, and when B rejects one the next request goes.
 *
 *   Follows the run's backend (test/helpers/own-node-db.ts).
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-federation-work-settle
 * @version-history
 *   v1.1.0 — 2026-12-23 — Tests 8 and 9: work ends on a signed refusal; one server's share of a queue
 *     (security review portion 47).
 *   v1.0.0 — 2026-12-15 — Initial (federation phase 5.4).
 */
import { startNodeProcess, stopNodeProcess, restartNodeProcess, type NodeProcess } from './helpers/federation-processes.js';
import { suitePort } from './helpers/free-port.js';
import { makeAgent, mcpRpc, openSession, type McpAgent } from './helpers/mcp-session.js';
import { BASE as RUNNER_BASE, test, assert, finish } from './helpers/harness.js';

const stamp = Date.now().toString(36);
const K_ID = `aimeat-wsk-${stamp}`;
// B sorts before H, so B proposes each settlement (work/settlement.ts runWorkSettlement).
const H_ID = `aimeat-wsh-${stamp}`;
const B_ID = `aimeat-wsb-${stamp}`;
const NET = `ws-${stamp}`.slice(0, 40);
const ACTION = 'summarise-across';
const TOLL = 10;
const TOTAL = 11; // the toll and the network fee (services/morsel.ts calculateWorkCost)

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
const flags = { shareCatalogue: true, replicateMemory: false, allowRouting: true, allowMessaging: true, allowBroadcast: false, allowSettlement: true, allowFederatedAuth: false };

let K!: NodeProcess;
let H!: NodeProcess;
let B!: NodeProcess;
let asker!: McpAgent;
let doer!: McpAgent;

async function joinTo(node: NodeProcess): Promise<void> {
  const code = await K.json(`/v1/federation/networks/${NET}/invites`, { method: 'POST', headers: auth(K.operator.token), body: JSON.stringify({ role: 'tyo' }) });
  assert(code.status === 201, `invite: ${code.status} ${JSON.stringify(code.body).slice(0, 200)}`);
  const joined = await node.json('/v1/federation/network/join', { method: 'POST', headers: auth(node.operator.token), body: JSON.stringify({ hub_url: K.baseUrl, code: code.body.data.code }) });
  assert(joined.status === 201, `${node.nodeId} joins: ${joined.status} ${JSON.stringify(joined.body).slice(0, 200)}`);
}
const balance = async (n: NodeProcess) => Number((await n.json('/v1/wallet', { headers: auth(n.operator.token) })).body?.data?.balance);
const item = async (n: NodeProcess, token: string, tc: string) => (await n.json(`/v1/work/${tc}`, { headers: auth(token) })).body?.data;
const dispute = async (n: NodeProcess, token: string, tc: string) => (await n.json(`/v1/work/${tc}/dispute`, { headers: auth(token) })).body?.data;
const events = (d: { messages?: Array<{ event: string }> } | undefined) => (d?.messages ?? []).map(m => m.event);
const settlementsOf = async (n: NodeProcess) => (await n.json('/v1/admin/federation/overview', { headers: auth(n.operator.token) })).body?.data?.work_settlements;
const runJob = async (n: NodeProcess, job: string) => {
  const r = await n.json(`/v1/admin/scheduler/jobs/${encodeURIComponent(job)}/trigger`, { method: 'POST', headers: auth(n.operator.token) });
  assert(r.status === 200, `${job} on ${n.nodeId}: ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
};
async function ask(): Promise<{ status: number; body: any }> {
  return H.json('/v1/work', { method: 'POST', headers: auth(asker.token), body: JSON.stringify({ action_id: ACTION, provider_gaii: doer.gaii, input: { text: 'a long text' }, ttl_hours: 24 }) });
}
const onB = (tc: string, verb: string, body?: unknown) => B.json(`/v1/work/${tc}/${verb}`, { method: 'POST', headers: auth(doer.token), ...(body ? { body: JSON.stringify(body) } : {}) });
const onH = (tc: string, verb: string, body?: unknown) => H.json(`/v1/work/${tc}/${verb}`, { method: 'POST', headers: auth(asker.token), ...(body ? { body: JSON.stringify(body) } : {}) });

/** An item asked from H, accepted and delivered at B; answers its tracking code. */
async function delivered(): Promise<string> {
  const r = await ask();
  assert(r.status === 201, `ask: ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
  const tc = r.body.data.tracking_code as string;
  assert((await onB(tc, 'accept')).status === 200, 'accept');
  const d = await onB(tc, 'deliver', { output: { result: 'short' } });
  assert(d.status === 200, `deliver: ${d.status} ${JSON.stringify(d.body).slice(0, 300)}`);
  return tc;
}
/** A delivered item with a dispute H's agent opened; answers its tracking code. */
async function disputed(reason: string): Promise<string> {
  const tc = await delivered();
  const open = await onH(tc, 'dispute', { reason });
  assert(open.status === 201 && open.body.data.provider_server_told === true, `open: ${open.status} ${JSON.stringify(open.body).slice(0, 300)}`);
  return tc;
}

console.log('\n=== Settling work between two servers, the dispute across them, steps sent again, and a person\'s limit ===\n');

try {
  await test('1. K runs the network; H and B join it; B\'s agent publishes an action and H\'s agent has morsels', async () => {
    [K, H, B] = await Promise.all([
      startNodeProcess({ port: suitePort(32500, RUNNER_BASE), nodeId: K_ID, operatorName: `wskop${stamp}` }),
      startNodeProcess({ port: suitePort(31500, RUNNER_BASE), nodeId: H_ID, operatorName: `wshop${stamp}` }),
      startNodeProcess({ port: suitePort(31600, RUNNER_BASE), nodeId: B_ID, operatorName: `wsbop${stamp}` }),
    ]);
    const made = await K.json('/v1/federation/networks', { method: 'POST', headers: auth(K.operator.token), body: JSON.stringify({ id: NET, name: NET, roles: [{ id: 'tyo', name: 'tyo', tier: 'member', ttl_days: 30, connects_to: '*', flags }] }) });
    assert(made.status === 201, `network: ${made.status} ${JSON.stringify(made.body).slice(0, 200)}`);
    await joinTo(H);
    await joinTo(B);
    asker = await makeAgent(H.baseUrl, H.operator, ['*'], 'asker');
    doer = await makeAgent(B.baseUrl, B.operator, ['*'], 'doer');
    const act = await B.json('/v1/actions', { method: 'POST', headers: auth(doer.token), body: JSON.stringify({
      id: ACTION, display_name: 'Summarise', description: 'Summarises a text',
      input_schema: { type: 'object', properties: { text: { type: 'string' } } },
      output_schema: { type: 'object', properties: { result: { type: 'string' } } },
      pricing: { toll_morsels: TOLL },
    }) });
    assert(act.status === 201, `action: ${act.status} ${JSON.stringify(act.body).slice(0, 200)}`);
    const mint = await H.json('/v1/admin/mint', { method: 'POST', headers: auth(H.operator.token), body: JSON.stringify({ gaii: asker.gaii, amount: 400 }) });
    assert(mint.status === 200, `mint: ${mint.status} ${JSON.stringify(mint.body).slice(0, 200)}`);
  });

  let first = '';
  let settledItem = '';
  await test('2. B proposes the settlement of two delivered items; both servers show it, each from its own view; a second round settles nothing', async () => {
    const a = await delivered();
    settledItem = a;
    await delivered();
    const rate = await onH(a, 'rate', { rating: 'positive' });
    assert(rate.status === 200, `rate: ${rate.status}`);
    assert((await settlementsOf(H))?.settlements?.length === 0, 'H shows no settlement before the round');
    await runJob(H, 'core:federation-work-settlement');
    assert((await settlementsOf(B))?.settlements?.length === 0, 'H, which sorts second, proposed nothing');
    await runJob(B, 'core:federation-work-settlement');
    const atB = await settlementsOf(B);
    const atH = await settlementsOf(H);
    assert(atB?.settlements?.length === 1 && atH?.settlements?.length === 1, `one settlement each: ${JSON.stringify(atB).slice(0, 300)} / ${JSON.stringify(atH).slice(0, 300)}`);
    const [sb, sh] = [atB.settlements[0], atH.settlements[0]];
    first = sb.id;
    assert(sb.id === sh.id && sb.proposed_by === B_ID && sh.proposed_by === B_ID, `the same settlement, proposed by B: ${sb.id} ${sh.id}`);
    assert(sb.peer === H_ID && sh.peer === B_ID, `each names the other: ${sb.peer} ${sh.peer}`);
    assert(sb.items === 2 && sh.items === 2, `two items: ${sb.items} ${sh.items}`);
    assert(sb.net_morsels === 2 * TOLL && sh.net_morsels === -2 * TOLL, `B is owed ${2 * TOLL}, H owes it: ${sb.net_morsels} ${sh.net_morsels}`);
    assert(atB.waiting.length === 0 && atB.mismatches.length === 0 && atH.mismatches.length === 0, 'nothing waits, nothing differed');
    await runJob(B, 'core:federation-work-settlement');
    assert((await settlementsOf(B))?.settlements?.length === 1 && (await settlementsOf(H))?.settlements?.length === 1, 'a second round settled nothing again');
  });

  await test('3. A dispute moved by both sides: contested, delivered again, an offer refused, an offer accepted; the part moves', async () => {
    const tc = await disputed('Too long');
    const counter = await onB(tc, 'counter-dispute', { reason: 'It follows the brief' });
    assert(counter.status === 200, `counter: ${counter.status} ${JSON.stringify(counter.body).slice(0, 300)}`);
    assert((await dispute(H, asker.token, tc))?.status === 'contested', 'H reads the dispute contested');

    const again = await onB(tc, 'redeliver', { output: { result: 'shorter' } });
    assert(again.status === 200, `redeliver: ${again.status} ${JSON.stringify(again.body).slice(0, 300)}`);
    assert((await item(H, asker.token, tc))?.output?.result === 'shorter', 'H holds the new delivery');

    const offer = await onB(tc, 'offer-partial', { refund_morsels: 4, message: 'Four back' });
    assert(offer.status === 200, `offer: ${offer.status} ${JSON.stringify(offer.body).slice(0, 300)}`);
    const seenOffer = (await dispute(H, asker.token, tc))?.messages?.find((m: { event: string }) => m.event === 'partial_offer');
    assert(seenOffer?.data?.refund_morsels === 4, `H holds the offer: ${JSON.stringify(seenOffer)}`);
    const tooMuch = await onB(tc, 'offer-partial', { refund_morsels: TOLL + 1 });
    assert(tooMuch.status === 400 && tooMuch.body.error?.code === 'REFUND_EXCEEDS_ESCROW', `an offer past the toll: ${tooMuch.status}`);
    assert(events(await dispute(H, asker.token, tc)).filter(e => e === 'partial_offer').length === 1, 'the refused offer did not reach H');

    const no = await onH(tc, 'reject-partial');
    assert(no.status === 200, `reject: ${no.status}`);
    assert(events(await dispute(B, doer.token, tc)).includes('partial_rejected'), 'B reads the refusal');

    assert((await onB(tc, 'offer-partial', { refund_morsels: 6, message: 'Six back' })).status === 200, 'second offer');
    const hBal = await balance(H);
    const bBal = await balance(B);
    const yes = await onH(tc, 'accept-partial');
    assert(yes.status === 200 && yes.body.data.refund_morsels === 6, `accept: ${yes.status} ${JSON.stringify(yes.body).slice(0, 300)}`);
    assert(await balance(H) === hBal + 6, 'H\'s requester gets six back');
    assert(await balance(B) === bBal - 6, 'B\'s provider gives six');
    assert((await dispute(B, doer.token, tc))?.status === 'resolved' && (await dispute(H, asker.token, tc))?.status === 'resolved', 'both copies resolved');
  });

  await test('4. H closes two disputes: by accepting the new delivery and by withdrawing; B\'s copies resolve and no morsel moves', async () => {
    const r = await disputed('Wrong tone');
    assert((await onB(r, 'redeliver', { output: { result: 'kinder' } })).status === 200, 'redeliver');
    const hBal = await balance(H);
    const bBal = await balance(B);
    const ok = await onH(r, 'accept-redelivery');
    assert(ok.status === 200 && ok.body.data.other_server_told === true, `accept redelivery: ${ok.status} ${JSON.stringify(ok.body).slice(0, 300)}`);
    assert((await dispute(B, doer.token, r))?.status === 'resolved', 'B\'s copy is resolved');
    assert(await balance(H) === hBal && await balance(B) === bBal, 'no morsel moved on accepting the new delivery');

    const w = await disputed('Never mind');
    const hBal2 = await balance(H);
    const bBal2 = await balance(B);
    const off = await onH(w, 'withdraw-dispute');
    assert(off.status === 200, `withdraw: ${off.status} ${JSON.stringify(off.body).slice(0, 300)}`);
    assert((await dispute(B, doer.token, w))?.status === 'resolved', 'B\'s copy of the withdrawn dispute is resolved');
    assert(await balance(H) === hBal2 && await balance(B) === bBal2, 'no morsel moved on withdrawing');
  });

  await test('5. B is down when H\'s agent rates: the rating waits in H\'s outbox, and reaches B when B is up again', async () => {
    const tc = await delivered();
    // H's outbox runs each minute; paused here, so its round cannot try B while B is down and put the
    // next try five minutes away. The round below is the operator's own.
    const pause = await H.json('/v1/admin/scheduler/jobs/core:federation-work-outbox', { method: 'PATCH', headers: auth(H.operator.token), body: JSON.stringify({ enabled: false }) });
    assert(pause.status === 200, `pause the outbox job: ${pause.status} ${JSON.stringify(pause.body).slice(0, 200)}`);
    await stopNodeProcess(B);
    const rate = await onH(tc, 'rate', { rating: 'positive', comment: 'fine' });
    assert(rate.status === 200 && rate.body.data.provider_server_told === false, `rate while B is down: ${rate.status} ${JSON.stringify(rate.body).slice(0, 300)}`);
    await restartNodeProcess(B);
    assert((await item(B, doer.token, tc))?.status === 'delivered', 'B has not heard of the rating yet');
    await runJob(H, 'core:federation-work-outbox');
    const after = await item(B, doer.token, tc);
    assert(after?.status === 'rated' && after?.rating?.score === 5, `B's row is rated from the outbox: ${after?.status} ${JSON.stringify(after?.rating)}`);
  });

  await test('6. The next settlement takes in what the disputes left, and the two servers agree on it', async () => {
    await runJob(B, 'core:federation-work-settlement');
    const atB = await settlementsOf(B);
    const atH = await settlementsOf(H);
    const sb = atB?.settlements?.find((s: { id: string }) => s.id !== first);
    const sh = atH?.settlements?.find((s: { id: string }) => s.id === sb?.id);
    assert(sb && sh, `a second settlement on both: ${JSON.stringify(atB?.settlements).slice(0, 400)} / ${JSON.stringify(atH?.settlements).slice(0, 400)}`);
    // Three resolved disputes (one gave 6 back) and one rated item: 4 + 10 + 10 + 10.
    assert(sb.items === 4 && sh.items === 4, `four items: ${sb.items} ${sh.items}`);
    assert(sb.net_morsels === 34 && sh.net_morsels === -34, `the net, from each view: ${sb.net_morsels} ${sh.net_morsels}`);
    assert(atB.mismatches.length === 0 && atH.mismatches.length === 0, 'the books agreed');
  });

  await test('6b. Work a settlement took in is disputed afterwards: the refund comes in the next settlement as a correction', async () => {
    const open = await onH(settledItem, 'dispute', { reason: 'Found a mistake later' });
    assert(open.status === 201, `open: ${open.status} ${JSON.stringify(open.body).slice(0, 300)}`);
    assert((await onB(settledItem, 'offer-partial', { refund_morsels: 3, message: 'Three back' })).status === 200, 'offer');
    const yes = await onH(settledItem, 'accept-partial');
    assert(yes.status === 200 && yes.body.data.refund_morsels === 3, `accept: ${yes.status} ${JSON.stringify(yes.body).slice(0, 300)}`);
    const before = new Set(((await settlementsOf(B))?.settlements ?? []).map((x: { id: string }) => x.id));
    await runJob(B, 'core:federation-work-settlement');
    const sb = ((await settlementsOf(B))?.settlements ?? []).find((x: { id: string }) => !before.has(x.id));
    const sh = ((await settlementsOf(H))?.settlements ?? []).find((x: { id: string }) => x.id === sb?.id);
    assert(sb && sh, `a correction settlement on both: ${JSON.stringify(sb)} ${JSON.stringify(sh)}`);
    // Only the refund counts, the other way: B owes H three.
    assert(sb.items === 1 && sb.net_morsels === -3 && sh.net_morsels === 3, `the correction from each view: ${sb.items} ${sb.net_morsels} ${sh.net_morsels}`);
    assert((await settlementsOf(B))?.mismatches?.length === 0, 'the books agreed');
  });

  await test('7. A person\'s own limit: at 0, H refuses the request over REST and MCP before anything is held; without it, the request goes', async () => {
    const set = await H.json('/v1/memory', { method: 'POST', headers: auth(H.operator.token), body: JSON.stringify({ key: 'federation.work.budget', value: { morsels_per_day: 0 } }) });
    assert(set.status === 200 || set.status === 201, `budget: ${set.status} ${JSON.stringify(set.body).slice(0, 200)}`);
    const before = await balance(H);
    const inboxBefore = ((await B.json('/v1/work/inbox', { headers: auth(doer.token) })).body?.data?.items ?? []).length;
    const r = await ask();
    assert(r.status === 402 && r.body.error?.code === 'BUDGET_EXCEEDED' && r.body.error?.details?.morsels_per_day === 0 && r.body.error?.details?.needed === TOTAL,
      `REST: ${r.status} ${JSON.stringify(r.body.error).slice(0, 300)}`);
    const hs = await openSession(H.baseUrl, asker.token, 'e2e-federation-work-settle-h');
    const m = await mcpRpc(hs, 'tools/call', { name: 'aimeat_action_execute', arguments: { action_id: ACTION, provider_gaii: doer.gaii, input: { text: 'mcp' } } });
    assert(m.result?.isError === true && JSON.stringify(m.result).includes('BUDGET_EXCEEDED'), `MCP: ${JSON.stringify(m.result ?? m.error).slice(0, 300)}`);
    assert(await balance(H) === before, 'nothing was held, not even the routing fee');
    const inboxAfter = ((await B.json('/v1/work/inbox', { headers: auth(doer.token) })).body?.data?.items ?? []).length;
    assert(inboxAfter === inboxBefore, 'B\'s agent received nothing');

    // The agent the limit holds may not raise it in its owner's name: the key is reserved (utils/reserved-keys.ts).
    const raise = await H.json('/v1/memory', { method: 'POST', headers: auth(asker.token), body: JSON.stringify({ key: 'federation.work.budget', value: { morsels_per_day: 100000 }, owner_scope: true }) });
    assert(raise.status === 403 && raise.body.error?.code === 'RESERVED_KEY', `the agent raises the limit: ${raise.status} ${JSON.stringify(raise.body.error)}`);
    const still = await ask();
    assert(still.status === 402 && still.body.error?.code === 'BUDGET_EXCEEDED', `the limit still holds: ${still.status}`);

    const del = await H.json('/v1/memory/federation.work.budget', { method: 'DELETE', headers: auth(H.operator.token) });
    assert(del.status === 200 || del.status === 204, `remove the limit: ${del.status}`);
    const go = await ask();
    assert(go.status === 201, `without the limit: ${go.status} ${JSON.stringify(go.body).slice(0, 200)}`);
    assert(await balance(H) === before - TOTAL - 1, 'the escrow and the routing fee are held');
  });

  await test('8. H ends an item while B is down: B\'s accept meets H\'s signed refusal through the hub, and B\'s row is cancelled too', async () => {
    const leaver = await makeAgent(H.baseUrl, H.operator, ['*'], 'leaver');
    const r = await H.json('/v1/work', { method: 'POST', headers: auth(leaver.token), body: JSON.stringify({ action_id: ACTION, provider_gaii: doer.gaii, input: { text: 'soon gone' }, ttl_hours: 24 }) });
    assert(r.status === 201, `ask: ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
    const tc = r.body.data.tracking_code as string;
    await stopNodeProcess(B);
    const gone = await H.json(`/v1/agents/${leaver.name}`, { method: 'DELETE', headers: auth(H.operator.token) });
    assert(gone.status === 200, `remove the agent: ${gone.status} ${JSON.stringify(gone.body).slice(0, 300)}`);
    await restartNodeProcess(B);
    assert((await item(B, doer.token, tc))?.status === 'pending', 'B has not heard that the item ended');
    const accept = await onB(tc, 'accept');
    assert(accept.status === 409 && accept.body.error?.code === 'CONFLICT', `accept: ${accept.status} ${JSON.stringify(accept.body).slice(0, 300)}`);
    assert((await item(B, doer.token, tc))?.status === 'cancelled', 'B\'s row is cancelled on H\'s signed word');
  });

  await test('9. H fills its half of the queue: the next request is refused and nothing is held; when one ends, the next goes', async () => {
    const codes: string[] = [];
    let last = await ask();
    // The queue holds ten open items by default, so one other server's half is five; test 7 left one open.
    while (last.status === 201 && codes.length < 10) { codes.push(last.body.data.tracking_code); last = await ask(); }
    const peer = last.body.error?.details?.peer_error;
    assert(last.status === 502 && peer?.code === 'QUEUE_FULL' && peer?.details?.max_from_one_server === 5 && peer?.details?.open_from_your_server === 5,
      `the refusal names the share: ${last.status} ${JSON.stringify(last.body.error).slice(0, 400)}`);
    assert(codes.length === 4, `four more fitted beside the one from test 7: ${codes.length}`);
    const before = await balance(H);
    assert((await ask()).status === 502, 'refused again');
    assert(await balance(H) === before, 'nothing is held for a refused request');
    const no = await onB(codes[0], 'reject', { reason: 'Busy this week' });
    assert(no.status === 200, `reject: ${no.status} ${JSON.stringify(no.body).slice(0, 300)}`);
    const go = await ask();
    assert(go.status === 201, `after one ended: ${go.status} ${JSON.stringify(go.body).slice(0, 300)}`);
    assert((await item(B, doer.token, go.body.data.tracking_code))?.status === 'pending', 'B\'s agent received it');
  });
} finally {
  await Promise.all([K, H, B].map(n => stopNodeProcess(n)));
}
finish();
