/**
 * @file test/e2e-agent-stop-all.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description E2E for stop all, its dry run and its drill on three reaches (routes/agents/stop-all.ts,
 *   services/agent/stop-all.ts, the `reach` of aimeat_agent_stop):
 *   - own: the dry run lists what would stop and stops nothing; alice stops all her agents and the
 *     picture says so; another account's agent keeps running; an agent of alice holding agent:write
 *     cannot start one of them again (403 PERSON_REQUIRED on REST and MCP) nor start the reach; alice
 *     in person starts them again; a stop asked by an agent leaves the asking agent running;
 *   - the drill: an agent cannot start a real drill (PERSON_REQUIRED, it may run the dry run); a drill
 *     of 0 minutes, a drill with a dry run, and a reach that is none of the three are refused; alice
 *     runs a one-minute drill and starts her agents before its end;
 *   - place: the lead of a shared place runs the dry run of the place; a plain member is refused;
 *     the reach without organism_id is refused;
 *   - node: an owner who does not run the node is refused; the operator is refused while
 *     agents.operator_stop_all is off; the operator's AI cannot switch it on (PERSON_REQUIRED); the
 *     operator in person switches it on, runs the dry run, stops the node, reads the operator's
 *     picture, sees the stop on every person's picture, and starts the node again;
 *   - an agent without agent:write is refused a stop; no credential is refused.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=agent-stop-all
 * @version-history
 *   v1.0.0 — 2026-12-06 — Initial (NextGen 2026-12, feature 20).
 */
import { BASE, assert, expectRefusal, finish, json, test } from './helpers/harness.js';
import { registerOwner, setupOperator, type RegisteredOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool, type McpAgent } from './helpers/mcp-session.js';

const ADMIN_PW = process.env.AIMEAT_ADMIN_PASSWORD ?? 'test-admin-pw';
const stamp = Date.now().toString(36).slice(-6);
const short = (v: unknown): string => JSON.stringify(v).slice(0, 400);

const call = (path: string, token: string | null, opts: { body?: unknown; method?: string } = {}) => json(path, {
  method: opts.method ?? (opts.body === undefined ? 'GET' : 'POST'),
  headers: token ? { Authorization: `Bearer ${token}` } : {},
  ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }),
});
const setConfig = (token: string, path: string, value: unknown) => call('/v1/admin/config', token, { method: 'PUT', body: { changes: [{ path, value }] } });

/** Whether each of an owner's agents is stopped now, by name, from the owner's own stop picture. */
async function stoppedByName(owner: RegisteredOwner): Promise<Record<string, boolean>> {
  const r = await call('/v1/agent-stop', owner.token);
  assert(r.status === 200, `picture: ${r.status} ${short(r.body)}`);
  return Object.fromEntries((r.body.data.own.agents as any[]).map(a => [a.name, a.stopped === true || !!a.stopped_at]));
}

console.log('\n=== Stop all, the dry run and the drill, on three reaches ===\n');

let operator!: RegisteredOwner, alice!: RegisteredOwner, bob!: RegisteredOwner;
let manager!: McpAgent, worker!: McpAgent, reader!: McpAgent, bobAgent!: McpAgent, opAgent!: McpAgent;
let orgId = '';

try {
  await test('Setup: an operator; alice with three agents; bob with one, leading a place alice is a member of', async () => {
    operator = await setupOperator(BASE, ADMIN_PW, `saop${stamp}`);
    alice = await registerOwner(BASE, `saal${stamp}`);
    bob = await registerOwner(BASE, `sabo${stamp}`);
    manager = await makeAgent(BASE, alice, ['agent:read', 'agent:write', 'memory:read'], `samgr${stamp}`);
    worker = await makeAgent(BASE, alice, ['memory:read'], `sawrk${stamp}`);
    reader = await makeAgent(BASE, alice, ['agent:read', 'memory:read'], `sardr${stamp}`);
    bobAgent = await makeAgent(BASE, bob, ['memory:read'], `sabob${stamp}`);
    const org = await call('/v1/organisms', bob.token, { body: { name: `Stop place ${stamp}`, description: 'stop-all suite', type: 'project', join_policy: 'open' } });
    assert(org.status === 201, `organism: ${org.status} ${short(org.body)}`);
    orgId = org.body.data.organism.id;
    assert((await call(`/v1/organisms/${orgId}/join`, alice.token, { body: {} })).status === 201, 'alice joins');
  });

  console.log('\nOwn reach');
  await test('1. The dry run over MCP lists what a stop would hold, and stops nothing', async () => {
    const s = await openSession(BASE, manager.token, 'e2e-stop-all-dry');
    const r = await callTool(s, 'aimeat_agent_stop', { reach: 'own', dry_run: true });
    assert(!r.isError && r.data.changed === false && r.data.report?.kind === 'dry_run', `dry run: ${r.text.slice(0, 300)}`);
    const names = (r.data.report.stopped as any[]).map(a => a.name);
    assert(names.includes(worker.name) && names.includes(reader.name), `it names alice's agents: ${short(names)}`);
    assert(!names.includes(bobAgent.name), 'not bob\'s');
    const now = await stoppedByName(alice);
    assert(!now[worker.name] && !now[reader.name] && !now[manager.name], `nothing stopped: ${short(now)}`);
  });

  await test('2. A stop asked by alice\'s agent stops her other agents and leaves the asking agent running', async () => {
    const r = await call('/v1/agent-stop', manager.token, { body: { reach: 'own' } });
    assert(r.status === 200 && r.body.data.changed === true, `stop: ${r.status} ${short(r.body)}`);
    assert((r.body.data.report.kept as string[]).includes(manager.name), `the asking agent is kept: ${short(r.body.data.report.kept)}`);
    const now = await stoppedByName(alice);
    assert(now[worker.name] && now[reader.name] && !now[manager.name], `the others are stopped: ${short(now)}`);
    const pic = await call('/v1/agent-stop', alice.token);
    assert(pic.body.data.own.in_force?.stopped === true && pic.body.data.own.stopped === 2 && pic.body.data.own.running === 1, `the picture says so: ${short(pic.body.data.own)}`);
    assert((pic.body.data.own.agents as any[]).find(a => a.name === worker.name)?.by_stop_all === true, 'the agent is marked as held by the stop of all');
  });

  await test('3. bob\'s agent keeps running', async () => {
    const now = await stoppedByName(bob);
    assert(now[bobAgent.name] === false, `bob's agent: ${short(now)}`);
  });

  await test('4. alice\'s agent cannot start one of them again, nor start the reach: a person\'s own press', async () => {
    expectRefusal(await call(`/v1/agents/${worker.name}/start`, manager.token, { body: {} }), 403, 'PERSON_REQUIRED');
    const s = await openSession(BASE, manager.token, 'e2e-stop-all-start');
    const viaMcp = await callTool(s, 'aimeat_agent_start', { target_agent_name: worker.name });
    assert(viaMcp.isError && /PERSON_REQUIRED/.test(viaMcp.text), `over MCP: ${viaMcp.text.slice(0, 200)}`);
    const reach = await call('/v1/agent-stop/start', manager.token, { body: { reach: 'own' } });
    assert(reach.status === 403, `the reach's start: ${reach.status} ${short(reach.body)}`);
    const now = await stoppedByName(alice);
    assert(now[worker.name] && now[reader.name], 'still stopped');
  });

  await test('5. alice in person starts them again', async () => {
    const r = await call('/v1/agent-stop/start', alice.token, { body: { reach: 'own' } });
    assert(r.status === 200 && r.body.data.changed === true && r.body.data.started_agents >= 2, `start: ${r.status} ${short(r.body)}`);
    const now = await stoppedByName(alice);
    assert(!now[worker.name] && !now[reader.name], `running again: ${short(now)}`);
  });

  console.log('\nThe drill');
  await test('6. An agent cannot start a real drill; wrong drill input is refused', async () => {
    expectRefusal(await call('/v1/agent-stop', manager.token, { body: { reach: 'own', drill_minutes: 5 } }), 403, 'PERSON_REQUIRED');
    // A length or a reach outside the contract is refused by the body check (openapi.yaml); the pair
    // dry_run and drill_minutes only the route knows to refuse.
    expectRefusal(await call('/v1/agent-stop', alice.token, { body: { reach: 'own', drill_minutes: 0 } }), 400, 'VALIDATION_ERROR');
    expectRefusal(await call('/v1/agent-stop', alice.token, { body: { reach: 'own', drill_minutes: 5, dry_run: true } }), 400, 'INVALID_INPUT');
    expectRefusal(await call('/v1/agent-stop', alice.token, { body: { reach: 'everything' } }), 400, 'VALIDATION_ERROR');
    const now = await stoppedByName(alice);
    assert(!now[worker.name], 'no refused drill stopped anything');
  });

  await test('7. alice runs a one-minute drill: her agents stop with the agreed end; she starts them before it', async () => {
    const r = await call('/v1/agent-stop', alice.token, { body: { reach: 'own', drill_minutes: 1 } });
    assert(r.status === 200 && r.body.data.changed === true && r.body.data.report.kind === 'drill', `drill: ${r.status} ${short(r.body)}`);
    assert(r.body.data.report.minutes === 1 && typeof r.body.data.report.until === 'string', `the agreed end: ${short(r.body.data.report)}`);
    const now = await stoppedByName(alice);
    assert(now[worker.name] && now[manager.name], `all stopped, the person asked: ${short(now)}`);
    const start = await call('/v1/agent-stop/start', alice.token, { body: { reach: 'own' } });
    assert(start.status === 200 && start.body.data.changed === true, `started: ${short(start.body)}`);
  });

  console.log('\nPlace reach');
  await test('8. bob, the place\'s lead, runs its dry run; alice, a member, is refused; the reach needs organism_id', async () => {
    const lead = await call('/v1/agent-stop', bob.token, { body: { reach: 'place', organism_id: orgId, dry_run: true } });
    assert(lead.status === 200 && lead.body.data.changed === false && lead.body.data.report.organism?.id === orgId, `lead: ${lead.status} ${short(lead.body)}`);
    expectRefusal(await call('/v1/agent-stop', alice.token, { body: { reach: 'place', organism_id: orgId } }), 403, 'ACCESS_DENIED');
    expectRefusal(await call('/v1/agent-stop', bob.token, { body: { reach: 'place' } }), 400, 'INVALID_INPUT');
    expectRefusal(await call('/v1/agent-stop', bob.token, { body: { reach: 'place', organism_id: 'no-such-place' } }), 404, 'NOT_FOUND');
  });

  console.log('\nNode reach');
  await test('9. An owner who does not run the node is refused; the operator is refused while the setting is off', async () => {
    expectRefusal(await call('/v1/agent-stop', alice.token, { body: { reach: 'node', dry_run: true } }), 403, 'ACCESS_DENIED');
    expectRefusal(await call('/v1/agent-stop', operator.token, { body: { reach: 'node', dry_run: true } }), 403, 'OPERATOR_STOP_ALL_OFF');
    const pic = await call('/v1/admin/agent-stop', alice.token);
    assert(pic.status === 403, `alice's operator picture: ${pic.status}`);
  });

  await test('10. The operator\'s AI cannot switch the setting on; the operator in person does', async () => {
    opAgent = await makeAgent(BASE, operator, ['operator:admin', 'agent:read', 'agent:write'], `saopa${stamp}`);
    expectRefusal(await setConfig(opAgent.token, 'agents.operator_stop_all', true), 403, 'PERSON_REQUIRED');
    const on = await setConfig(operator.token, 'agents.operator_stop_all', true);
    assert(on.status === 200, `on: ${on.status} ${short(on.body)}`);
  });

  await test('11. The operator runs the dry run, stops the node, and everyone\'s picture shows the node\'s stop', async () => {
    const dry = await call('/v1/agent-stop', operator.token, { body: { reach: 'node', dry_run: true } });
    assert(dry.status === 200 && dry.body.data.changed === false, `dry run: ${short(dry.body)}`);
    const names = (dry.body.data.report.stopped as any[]).map(a => a.name);
    assert(names.includes(worker.name) && names.includes(bobAgent.name), `it names every account's agents: ${short(names)}`);
    const stop = await call('/v1/agent-stop', operator.token, { body: { reach: 'node' } });
    assert(stop.status === 200 && stop.body.data.changed === true && typeof stop.body.data.incident_id === 'string', `stop: ${short(stop.body)}`);
    const op = await call('/v1/admin/agent-stop', operator.token);
    assert(op.status === 200 && op.body.data.operator_stop_all === true && op.body.data.node?.stopped === true
      && op.body.data.node.incident === stop.body.data.incident_id, `the operator's picture: ${short(op.body.data)}`);
    const bobs = await call('/v1/agent-stop', bob.token);
    assert(bobs.body.data.node?.stopped === true, `bob's picture shows the node's stop: ${short(bobs.body.data.node)}`);
  });

  await test('12. The operator starts the node again', async () => {
    const r = await call('/v1/agent-stop/start', operator.token, { body: { reach: 'node' } });
    assert(r.status === 200 && r.body.data.changed === true, `start: ${short(r.body)}`);
    const op = await call('/v1/admin/agent-stop', operator.token);
    assert(op.body.data.node?.stopped === false, `the node's stop is over: ${short(op.body.data.node)}`);
  });

  await test('13. An agent without agent:write is refused a stop; no credential is refused', async () => {
    expectRefusal(await call('/v1/agent-stop', reader.token, { body: { reach: 'own', dry_run: true } }), 403, 'SCOPE_DENIED');
    expectRefusal(await call('/v1/agent-stop', null, { body: { reach: 'own' } }), 401);
    expectRefusal(await call('/v1/agent-stop/start', null, { body: { reach: 'own' } }), 401);
    expectRefusal(await call('/v1/agent-stop', null), 401);
  });
} finally {
  if (operator) {
    await call('/v1/agent-stop/start', operator.token, { body: { reach: 'node' } }).catch(() => undefined);
    await json('/v1/admin/config/agents.operator_stop_all', { method: 'DELETE', headers: { Authorization: `Bearer ${operator.token}` } }).catch(() => undefined);
  }
  if (alice) await call('/v1/agent-stop/start', alice.token, { body: { reach: 'own' } }).catch(() => undefined);
}

finish();
