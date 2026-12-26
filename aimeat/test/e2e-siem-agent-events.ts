/**
 * @file test/e2e-siem-agent-events.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description E2E for how an organisation's security team sees this node's agents
 *   (services/agent/lifecycle-events.ts, services/node-admin/siem-export.ts, routes/scim/scim-agents.ts,
 *   services/sso/scim-agents.ts, services/sso/internal/agents-visible.ts), against a syslog receiver this suite
 *   listens with on UDP.
 *   SIEM:
 *   - with the default kinds (security.siem_events empty) the kinds `agent` and `stop` go out, and the
 *     operator's SSO read says so;
 *   - an agent's life arrives as lines of the kind `agent`: created (with its permission words),
 *     approved by device authorization (with who approved), permissions_changed, stopped (with who),
 *     started and deleted; a line names the agent and its account and never its description;
 *   - a stop of all of a person's agents arrives as a line of the kind `stop`;
 *   - with the kinds named without `agent`, no agent line goes out;
 *   - an owner who does not run the node cannot change the SIEM settings.
 *   SCIM agent list (sso.scim_agent_list, off by default):
 *   - while the list is off, a connection's own token gets 404 at /Agents;
 *   - while it is on, connection A's token lists the agents of the accounts connection A manages and
 *     reads one of them; it does not see connection B's agents, nor an unmanaged account's, and an
 *     agent of connection B read by its id answers 404;
 *   - a wrong token, no token and connection B's token on A's path get the node's 404 for an address
 *     that does not exist; an owner's own session token gets the same;
 *   - the list is read only: a POST answers 501 to the connection's own token;
 *   - an agent's entry carries its permission words and whether it is stopped, and no description.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=siem-agent-events
 * @version-history
 *   v1.0.1 — 2026-12-06 — The agent list's route file is named at its new path (routes/scim/scim-agents.ts).
 *   v1.0.0 — 2026-12-06 — Initial (NextGen 2026-12, feature 14).
 */
import dgram from 'node:dgram';
import { BASE, assert, finish, json, test } from './helpers/harness.js';
import { registerOwner, setupOperator, type RegisteredOwner } from './helpers/owner-login.js';
import { makeAgent, type McpAgent } from './helpers/mcp-session.js';
import { connectAgentByDevice } from './helpers/agent-device.js';
import { requireCleanSsoState } from './helpers/sso-state.js';
import { markEmailVerified } from './helpers/verified-email.js';

const ADMIN_PW = process.env.AIMEAT_ADMIN_PASSWORD ?? 'test-admin-pw';
const SYSLOG_PORT = 29117;
const stamp = Date.now().toString(36).slice(-6);
const short = (v: unknown): string => JSON.stringify(v).slice(0, 400);
const DESCRIPTION = `private-description-${stamp}`;
const CONN_A = `sa${stamp}`;
const CONN_B = `sb${stamp}`;
const DOMAIN_A = `a${stamp}.example`;
const DOMAIN_B = `b${stamp}.example`;

const call = (path: string, token: string | null, opts: { body?: unknown; method?: string } = {}) => json(path, {
  method: opts.method ?? (opts.body === undefined ? 'GET' : 'POST'),
  headers: token ? { Authorization: `Bearer ${token}` } : {},
  ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }),
});
const setConfig = (token: string, path: string, value: unknown) => call('/v1/admin/config', token, { method: 'PUT', body: { changes: [{ path, value }] } });

/** A SCIM request to a connection's path with a bearer, scim+json both ways. */
async function scim(token: string | null, method: string, conn: string, path: string, body?: unknown): Promise<{ status: number; body: any }> {
  const res = await fetch(`${BASE}/v1/scim/v2/${conn}${path}`, {
    method,
    headers: { 'Content-Type': 'application/scim+json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  let parsed: any;
  try { parsed = text ? JSON.parse(text) : null; } catch { parsed = { _raw: text }; }
  return { status: res.status, body: parsed };
}

// ─── The syslog receiver: every datagram, parsed from `<PRI>1 TIME HOST aimeat - KIND - {json}` ───
interface Line { kind: string; event: Record<string, any>; raw: string }
const lines: Line[] = [];
const receiver = dgram.createSocket('udp4');
receiver.on('message', (buf) => {
  const raw = buf.toString('utf8');
  const m = /^<\d+>1 \S+ \S+ aimeat - (\S+) - (\{.*\})\s*$/s.exec(raw);
  if (!m) return;
  try { lines.push({ kind: m[1]!, event: JSON.parse(m[2]!), raw }); } catch { /* not a line of ours */ }
});

/** The first line since `from` that `pred` accepts, waiting up to five seconds for it. */
async function lineWhere(from: number, pred: (l: Line) => boolean, ms = 5000): Promise<Line | undefined> {
  const end = Date.now() + ms;
  for (;;) {
    const hit = lines.slice(from).find(pred);
    if (hit || Date.now() > end) return hit;
    await new Promise(r => setTimeout(r, 100));
  }
}
const agentEvent = (gaii: string, event: string) => (l: Line) => l.kind === 'agent' && l.event.event === event && l.event.agent === gaii;

console.log('\n=== Agents in the security team\'s tools: SIEM events and the SCIM agent list ===\n');

let operator!: RegisteredOwner, alice!: RegisteredOwner, bob!: RegisteredOwner, carol!: RegisteredOwner;
let aliceAgent!: McpAgent, bobAgent!: McpAgent, carolAgent!: McpAgent;
let tokenA = '', tokenB = '';

try {
  await new Promise<void>((r) => receiver.bind(SYSLOG_PORT, '127.0.0.1', () => r()));

  await test('Setup: an operator, the syslog target on this suite\'s receiver, the default kinds', async () => {
    operator = await setupOperator(BASE, ADMIN_PW, `seop${stamp}`);
    await requireCleanSsoState(BASE, operator.token);
    const target = await setConfig(operator.token, 'security.siem_syslog', `udp://127.0.0.1:${SYSLOG_PORT}`);
    assert(target.status === 200, `syslog target: ${target.status} ${short(target.body)}`);
    const kinds = await setConfig(operator.token, 'security.siem_events', '');
    assert(kinds.status === 200, `default kinds: ${kinds.status} ${short(kinds.body)}`);
  });

  console.log('\nSIEM');
  await test('1. The operator\'s SSO read says the kinds agent and stop go out by default, to the target that is named', async () => {
    const r = await call('/v1/admin/sso/connections', operator.token);
    assert(r.status === 200, `sso read: ${r.status} ${short(r.body)}`);
    const siem = r.body.data.agents_visible?.siem;
    assert(siem && siem.target_set === true && siem.kind_on === true && siem.sending === true, `sending: ${short(siem)}`);
    assert(siem.kinds.includes('agent') && siem.kinds.includes('stop'), `the default kinds: ${short(siem.kinds)}`);
    assert(!siem.kinds.includes('trail') && !siem.kinds.includes('gateway'), `trail and gateway only when named: ${short(siem.kinds)}`);
    assert(r.body.data.agents_visible.scim.on === false, 'the agent list is off by default');
  });

  await test('2. A new agent arrives as `created` with its permission words and its account, and without its description', async () => {
    alice = await registerOwner(BASE, `seal${stamp}`, { body: { email: `alice@${DOMAIN_A}` } });
    const from = lines.length;
    const reg = await call('/v1/agents', alice.token, { body: { name: `sealbot${stamp}`, owner: alice.name, scopes: ['memory:read', 'agent:read'], description: DESCRIPTION } });
    assert(reg.status === 201, `agent: ${reg.status} ${short(reg.body)}`);
    const gaii = reg.body.data.agent.gaii as string;
    const line = await lineWhere(from, agentEvent(gaii, 'created'));
    assert(line, `a created line: ${lines.slice(from).map(l => l.raw).join(' | ').slice(0, 400)}`);
    assert(line!.event.account === alice.ghii && String(line!.event.scopes).split(',').sort().join(',') === 'agent:read,memory:read', `account and words: ${short(line!.event)}`);
    assert(!line!.raw.includes(DESCRIPTION), 'the line holds no description');
    aliceAgent = await makeAgent(BASE, alice, ['memory:read', 'agent:read'], `seala${stamp}`);
  });

  await test('3. An agent approved by device authorization arrives as `approved` with who approved and the words granted', async () => {
    const from = lines.length;
    const dev = await connectAgentByDevice(BASE, { owner: alice.name, ownerToken: alice.token, name: `sedev${stamp}`, scopes: ['memory:read'] });
    const gaii = String(dev.answer.gaii ?? (dev.answer as any).data?.gaii ?? `sedev${stamp}#${alice.ghii}`);
    const line = await lineWhere(from, (l) => l.kind === 'agent' && l.event.event === 'approved' && String(l.event.agent).startsWith(`sedev${stamp}#`));
    assert(line, `an approved line for ${gaii}: ${lines.slice(from).map(l => l.raw).join(' | ').slice(0, 400)}`);
    assert(String(line!.event.approved_by ?? line!.event.actor ?? '').includes(alice.name), `who approved: ${short(line!.event)}`);
  });

  await test('4. A change of permissions, a stop, a start and a removal each arrive as their own line', async () => {
    const name = `sealbot${stamp}`;
    const gaii = `${name}#${alice.ghii}`;
    let from = lines.length;
    const scoped = await call(`/v1/agents/${name}/scopes`, alice.token, { method: 'PATCH', body: { scopes: ['memory:read'] } });
    assert(scoped.status === 200, `scopes: ${scoped.status} ${short(scoped.body)}`);
    const changed = await lineWhere(from, agentEvent(gaii, 'permissions_changed'));
    assert(changed && JSON.stringify(changed.event).includes('agent:read'), `permissions_changed names the removed word: ${short(changed?.event)}`);
    from = lines.length;
    assert((await call(`/v1/agents/${name}/stop`, alice.token, { body: {} })).status === 200, 'stop');
    const stopped = await lineWhere(from, agentEvent(gaii, 'stopped'));
    assert(stopped && String(stopped.event.stopped_by ?? '').includes(alice.name), `stopped, by whom: ${short(stopped?.event)}`);
    from = lines.length;
    assert((await call(`/v1/agents/${name}/start`, alice.token, { body: {} })).status === 200, 'start');
    assert(await lineWhere(from, agentEvent(gaii, 'started')), 'started');
    from = lines.length;
    const del = await call(`/v1/agents/${name}`, alice.token, { method: 'DELETE' });
    assert(del.status === 200, `delete: ${del.status} ${short(del.body)}`);
    assert(await lineWhere(from, agentEvent(gaii, 'deleted')), 'deleted');
  });

  await test('5. A stop of all of a person\'s agents arrives as a line of the kind `stop`', async () => {
    const from = lines.length;
    const stop = await call('/v1/agent-stop', alice.token, { body: { reach: 'own' } });
    assert(stop.status === 200 && stop.body.data.changed === true, `stop all: ${stop.status} ${short(stop.body)}`);
    const line = await lineWhere(from, (l) => l.kind === 'stop' && l.event.act === 'stop' && l.event.reach === 'own');
    assert(line && String(line.event.account ?? '').split('@')[0] === alice.name && typeof line.event.agents === 'number', `a stop line: ${short(line?.event)}`);
    const start = await call('/v1/agent-stop/start', alice.token, { body: { reach: 'own' } });
    assert(start.status === 200, `start again: ${start.status} ${short(start.body)}`);
  });

  await test('6. With the kinds named without `agent`, a new agent sends no line; the operator puts the default back', async () => {
    assert((await setConfig(operator.token, 'security.siem_events', 'refusal,operator')).status === 200, 'kinds named');
    const from = lines.length;
    const quiet = await makeAgent(BASE, alice, ['memory:read'], `sequiet${stamp}`);
    await new Promise(r => setTimeout(r, 1000));
    assert(!lines.slice(from).some(agentEvent(quiet.gaii, 'created')), 'no agent line went out');
    const sso = await call('/v1/admin/sso/connections', operator.token);
    assert(sso.body.data.agents_visible.siem.kind_on === false && sso.body.data.agents_visible.siem.switch_value.includes('agent'), `the read says the kind is off and how to switch it: ${short(sso.body.data.agents_visible.siem)}`);
    assert((await setConfig(operator.token, 'security.siem_events', '')).status === 200, 'default back');
  });

  await test('7. An owner who does not run the node cannot change the SIEM settings or read the SSO overview', async () => {
    const r = await setConfig(alice.token, 'security.siem_events', 'refusal');
    assert(r.status === 403, `alice: ${r.status} ${short(r.body)}`);
    const sso = await call('/v1/admin/sso/connections', alice.token);
    assert(sso.status === 403, `alice's SSO read: ${sso.status}`);
  });

  console.log('\nSCIM agent list');
  await test('Setup: SSO on, connections A and B with SCIM tokens; alice is A\'s, bob is B\'s, carol nobody\'s', async () => {
    assert((await setConfig(operator.token, 'sso.enabled', true)).status === 200, 'sso on');
    for (const [id, domain] of [[CONN_A, DOMAIN_A], [CONN_B, DOMAIN_B]] as const) {
      const mk = await call('/v1/admin/sso/connections', operator.token, { body: { id, name: `Company ${id}`, domains: [domain], login_visibility: 'hidden' } });
      assert(mk.status === 201, `connection ${id}: ${mk.status} ${short(mk.body)}`);
      const tok = await call(`/v1/admin/sso/connections/${id}/scim-token`, operator.token, { body: {} });
      assert(tok.status === 201 && typeof tok.body.data.scim_token === 'string', `scim token ${id}: ${tok.status}`);
      if (id === CONN_A) tokenA = tok.body.data.scim_token; else tokenB = tok.body.data.scim_token;
    }
    bob = await registerOwner(BASE, `sebo${stamp}`, { body: { email: `bob@${DOMAIN_B}` } });
    carol = await registerOwner(BASE, `seca${stamp}`);
    bobAgent = await makeAgent(BASE, bob, ['memory:read'], `sebob${stamp}`);
    carolAgent = await makeAgent(BASE, carol, ['memory:read'], `secarol${stamp}`);
    // Each connection adopts its own person: a verified address in the connection's own domain.
    for (const [who, conn, token, domain] of [[alice, CONN_A, tokenA, DOMAIN_A], [bob, CONN_B, tokenB, DOMAIN_B]] as const) {
      const email = `${who === alice ? 'alice' : 'bob'}@${domain}`;
      await markEmailVerified(who.name, email);
      const u = await scim(token, 'POST', conn, '/Users', {
        schemas: ['urn:ietf:params:scim:schemas:core:2.0:User'], userName: email, externalId: `ext-${who.name}`, active: true,
        emails: [{ value: email, primary: true }],
      });
      assert(u.status === 201 && u.body.id === who.name, `${conn} adopts ${who.name}: ${u.status} ${short(u.body)}`);
    }
  });

  await test('8. While the list is off, connection A\'s own token gets 404 at /Agents', async () => {
    const r = await scim(tokenA, 'GET', CONN_A, '/Agents');
    assert(r.status === 404, `list off: ${r.status} ${short(r.body)}`);
    assert((await setConfig(operator.token, 'sso.scim_agent_list', true)).status === 200, 'list on');
  });

  let aliceAgentId = '';
  let bobAgentId = '';
  await test('9. Connection A\'s token lists the agents of the accounts A manages, and not B\'s or an unmanaged account\'s', async () => {
    const r = await scim(tokenA, 'GET', CONN_A, '/Agents');
    assert(r.status === 200, `list: ${r.status} ${short(r.body)}`);
    const names = (r.body.Resources as any[]).map(a => a.name as string);
    assert(names.includes(aliceAgent.gaii), `alice's agent is listed: ${short(names)}`);
    // The ids the cases below read by, taken before the isolation asserts so a red one does not hide them.
    aliceAgentId = (r.body.Resources as any[]).find(a => a.name === aliceAgent.gaii).id;
    bobAgentId = `${bobAgent.name}.${bob.ghii}`;
    assert(!names.includes(bobAgent.gaii), `connection B's agent is not listed: ${short(names)}`);
    assert(!names.includes(carolAgent.gaii), `an unmanaged account's agent is not listed: ${short(names)}`);
    assert(names.every(n => n.endsWith(`#${alice.ghii}`)), `only A's people's agents: ${short(names)}`);
    assert(r.body.totalResults === names.length, `the total is A's: ${r.body.totalResults}`);
    const entry = (r.body.Resources as any[]).find(a => a.name === aliceAgent.gaii);
    assert(entry.active === true && (entry.entitlements as any[]).some(e => e.value === 'memory:read'), `the entry: ${short(entry)}`);
    assert(!JSON.stringify(r.body).includes(DESCRIPTION), 'no description in the list');
    const b = await scim(tokenB, 'GET', CONN_B, '/Agents');
    assert(b.status === 200, `B's list: ${b.status}`);
    const bNames = (b.body.Resources as any[]).map(a => a.name as string);
    assert((b.body.Resources as any[]).find(a => a.name === bobAgent.gaii)?.id === bobAgentId, 'the id form of B\'s agent');
    assert(bNames.includes(bobAgent.gaii) && !bNames.includes(aliceAgent.gaii), `B lists bob's and not alice's: ${short(bNames)}`);
  });

  await test('10. Connection A reads its own agent by id; B\'s agent by its id answers 404 to A', async () => {
    const one = await scim(tokenA, 'GET', CONN_A, `/Agents/${encodeURIComponent(aliceAgentId)}`);
    assert(one.status === 200 && one.body.name === aliceAgent.gaii, `one: ${one.status} ${short(one.body)}`);
    assert(bobAgentId, 'bob\'s agent has an id in B\'s list');
    const theirs = await scim(tokenA, 'GET', CONN_A, `/Agents/${encodeURIComponent(bobAgentId)}`);
    assert(theirs.status === 404, `B's agent read by A: ${theirs.status} ${short(theirs.body)}`);
  });

  await test('11. A wrong token, no token, B\'s token on A\'s path and an owner\'s session token all get 404', async () => {
    for (const [label, token] of [['wrong token', 'not-a-scim-token'], ['no token', null], ['B\'s token', tokenB], ['owner session', alice.token]] as const) {
      const r = await scim(token, 'GET', CONN_A, '/Agents');
      assert(r.status === 404, `${label}: ${r.status} ${short(r.body)}`);
      assert(!JSON.stringify(r.body ?? '').includes(aliceAgent.gaii), `${label} learns no agent`);
    }
  });

  await test('12. The list is read only: a POST answers 501 to the connection\'s own token', async () => {
    const r = await scim(tokenA, 'POST', CONN_A, '/Agents', { name: 'x' });
    assert(r.status === 501, `post: ${r.status} ${short(r.body)}`);
  });

  await test('13. A stopped agent is listed as not active, with when it stopped', async () => {
    assert((await call(`/v1/agents/${aliceAgent.name}/stop`, alice.token, { body: {} })).status === 200, 'stop');
    const one = await scim(tokenA, 'GET', CONN_A, `/Agents/${encodeURIComponent(aliceAgentId)}`);
    assert(one.status === 200 && one.body.active === false && typeof one.body.stoppedAt === 'string', `stopped: ${short(one.body)}`);
    assert((await call(`/v1/agents/${aliceAgent.name}/start`, alice.token, { body: {} })).status === 200, 'start');
  });
} finally {
  if (operator) {
    for (const path of ['sso.scim_agent_list', 'security.siem_syslog', 'security.siem_events']) {
      await json(`/v1/admin/config/${path}`, { method: 'DELETE', headers: { Authorization: `Bearer ${operator.token}` } }).catch(() => undefined);
    }
    for (const id of [CONN_A, CONN_B]) {
      await json(`/v1/admin/sso/connections/${id}`, { method: 'DELETE', headers: { Authorization: `Bearer ${operator.token}` } }).catch(() => undefined);
    }
    await setConfig(operator.token, 'sso.enabled', false).catch(() => undefined);
  }
  receiver.close();
}

finish();
