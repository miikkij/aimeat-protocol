/**
 * @file test/e2e-event-targets.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description E2E for the node's event targets and the operator alerts
 *   (services/node-admin/event-targets/, services/notifications/operator-alerts.ts,
 *   routes/admin/event-targets.ts, mcp/event-targets.ts), against a webhook receiver and a syslog
 *   receiver this suite listens with.
 *   EVENT TARGETS:
 *   - the operator adds a webhook target with a secret over REST; neither the answer nor the list
 *     holds the secret; a test send arrives signed with it; an operator act arrives as an event in
 *     the shared shape (event.action, event.outcome, observer.type), and a refusal does not, because
 *     the target does not name that kind;
 *   - a second target, syslog over UDP with the default kinds, gets the refusal as one RFC 5424 line;
 *   - a receiver that answers 503 keeps its events in the target's queue, the list says so, and the
 *     events arrive in order when the receiver takes them again;
 *   - an operations event (a hook gate whose action is missing) reaches only the target that names
 *     the kind `ops`;
 *   - the operator's agent with operator:admin lists, changes and tests over MCP, and adds and
 *     deletes over the CLI handler run against this node;
 *   - a link-local address, a webhook over plain http to another machine and a name in use are
 *     refused, and the list stays as it was;
 *   - an owner who does not run the node, that owner's agent and the operator's agent without
 *     operator:admin are refused on REST, MCP and the CLI, and the list stays as it was.
 *   OPERATOR ALERTS:
 *   - the defaults; the operator sets a channel over REST, reads it over MCP, and tests the bell over
 *     the CLI handler;
 *   - a refused upload opens a security incident, and every operator finds the alert in their bell;
 *     a person who does not run the node finds nothing;
 *   - an owner who does not run the node cannot read or change the alerts.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=event-targets
 * @version-history
 *   v1.0.0 — 2026-12-19 — Initial (wish-aimeat-node-tapahtumien-l-hetys-useaan-ulkoiseen-j-rjestelm-).
 */
import dgram from 'node:dgram';
import http from 'node:http';
import { createHmac } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { BASE, assert, finish, json, test } from './helpers/harness.js';
import { registerOwner, setupOperator, type RegisteredOwner } from './helpers/owner-login.js';
import { callTool, makeAgent, openSession, type McpSession } from './helpers/mcp-session.js';
import { callToolOnCli } from './helpers/cli-surface.js';
import { sameJson } from './helpers/same-json.js';

const ADMIN_PW = process.env.AIMEAT_ADMIN_PASSWORD ?? 'test-admin-pw';
const stamp = Date.now().toString(36).slice(-6);
const SECRET = `signing-secret-${stamp}`;
const short = (v: unknown): string => JSON.stringify(v).slice(0, 500);
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

const call = (path: string, token: string | null, opts: { body?: unknown; method?: string } = {}) => json(path, {
  method: opts.method ?? (opts.body === undefined ? 'GET' : 'POST'),
  headers: token ? { Authorization: `Bearer ${token}` } : {},
  ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }),
});

// ─── The webhook receiver: every batch with its headers; `hookStatus` is what it answers ───
interface Batch { headers: http.IncomingHttpHeaders; raw: string; events: Array<Record<string, any>> }
const batches: Batch[] = [];
let hookStatus = 200;
const hook = http.createServer((req, res) => {
  let raw = '';
  req.on('data', d => { raw += d; });
  req.on('end', () => {
    if (hookStatus === 200) {
      try { batches.push({ headers: req.headers, raw, events: (JSON.parse(raw) as { events: Array<Record<string, any>> }).events }); } catch { /* not a batch of ours */ }
    }
    res.statusCode = hookStatus;
    res.end('{}');
  });
});
const hookEvents = () => batches.flatMap(b => b.events);

// ─── The syslog receiver: every datagram, parsed from `<PRI>1 TIME HOST aimeat - KIND - {json}` ───
interface Line { kind: string; event: Record<string, any>; raw: string }
const lines: Line[] = [];
const syslog = dgram.createSocket('udp4');
syslog.on('message', (buf) => {
  const raw = buf.toString('utf8');
  const m = /^<\d+>1 \S+ \S+ aimeat - (\S+) - (\{.*\})\s*$/s.exec(raw);
  if (!m) return;
  try { lines.push({ kind: m[1]!, event: JSON.parse(m[2]!), raw }); } catch { /* not a line of ours */ }
});

/** Wait up to `ms` for `check` to answer something. */
async function waitFor<T>(check: () => T | undefined | null | false | Promise<T | undefined | null | false>, ms = 8000): Promise<T | undefined> {
  const end = Date.now() + ms;
  for (;;) {
    const hit = await check();
    if (hit) return hit;
    if (Date.now() > end) return undefined;
    await sleep(100);
  }
}

console.log('\n=== Event targets and operator alerts ===\n');

let operator!: RegisteredOwner, alice!: RegisteredOwner;
let opMcp!: McpSession, aliceMcp!: McpSession, weakMcp!: McpSession;
let hookUrl = '', hookId = '', udpId = '', udpAddress = '';
const targets = async () => ((await call('/v1/admin/event-targets', operator.token)).body.data.targets as Array<Record<string, any>>).filter(t => t.source === 'list');
const names = async () => (await targets()).map(t => t.name).sort();

try {
  await new Promise<void>(r => hook.listen(0, '127.0.0.1', () => r()));
  await new Promise<void>(r => syslog.bind(0, '127.0.0.1', () => r()));
  hookUrl = `http://127.0.0.1:${(hook.address() as AddressInfo).port}/in`;
  udpAddress = `udp://127.0.0.1:${(syslog.address() as AddressInfo).port}`;

  await test('Setup: an operator, an owner who does not run the node, and their agents', async () => {
    operator = await setupOperator(BASE, ADMIN_PW, `etop${stamp}`);
    alice = await registerOwner(BASE, `etal${stamp}`);
    opMcp = await openSession(BASE, (await makeAgent(BASE, operator, ['operator:admin'], `etopa${stamp}`)).token, 'event-targets-op');
    weakMcp = await openSession(BASE, (await makeAgent(BASE, operator, ['memory:read'], `etopw${stamp}`)).token, 'event-targets-weak');
    aliceMcp = await openSession(BASE, (await makeAgent(BASE, alice, ['*'], `etala${stamp}`)).token, 'event-targets-alice');
    // The settings' own targets are empty, so everything this suite sees comes from the list.
    for (const path of ['security.siem_syslog', 'security.siem_otlp_url', 'security.siem_webhook_url']) {
      const r = await call('/v1/admin/config', operator.token, { method: 'PUT', body: { changes: [{ path, value: '' }] } });
      assert(r.status === 200, `${path}: ${r.status} ${short(r.body)}`);
    }
    assert((await targets()).length === 0, `the list starts empty: ${short(await targets())}`);
  });

  console.log('\nEvent targets');
  await test('1. The operator adds a webhook target with a secret; the answer and the list never hold the secret', async () => {
    const add = await call('/v1/admin/event-targets', operator.token, { body: { name: `soc-hook-${stamp}`, type: 'webhook', address: hookUrl, secret: SECRET, kinds: ['operator', 'incident', 'ops'] } });
    assert(add.status === 201, `add: ${add.status} ${short(add.body)}`);
    const t = add.body.data.target;
    hookId = t.id;
    assert(t.source === 'list' && t.format === 'ecs' && t.has_secret === true && t.enabled === true, `the target: ${short(t)}`);
    assert(sameJson(t.takes, ['operator', 'incident', 'ops']), `takes: ${short(t.takes)}`);
    assert(!JSON.stringify(add.body).includes(SECRET), 'the answer holds the secret');
    const list = await call('/v1/admin/event-targets', operator.token);
    assert(list.status === 200 && !JSON.stringify(list.body).includes(SECRET), 'the list holds the secret');
    assert(list.body.data.targets.some((x: any) => x.id === hookId && x.has_secret === true), `the list has it: ${short(list.body.data.targets)}`);
  });

  await test('2. A test send arrives at the receiver, signed with the secret', async () => {
    const from = batches.length;
    const r = await call(`/v1/admin/event-targets/${hookId}/test`, operator.token, { body: {} });
    assert(r.status === 200 && r.body.data.ok === true && r.body.data.confirmed === true, `test: ${r.status} ${short(r.body)}`);
    const b = await waitFor(() => batches.slice(from).find(x => x.events.some(e => e.event?.action === 'operator.event_target.test')));
    assert(b, `the test event: ${short(batches.slice(from).map(x => x.events))}`);
    const want = `sha256=${createHmac('sha256', SECRET).update(b!.raw).digest('hex')}`;
    assert(b!.headers['x-aimeat-signature'] === want, `the signature: ${b!.headers['x-aimeat-signature']} is not ${want}`);
  });

  await test('3. A syslog target over UDP with the default kinds is added and tested; UDP confirms nothing', async () => {
    const add = await call('/v1/admin/event-targets', operator.token, { body: { name: `soc-udp-${stamp}`, type: 'syslog', address: udpAddress, format: 'aimeat' } });
    assert(add.status === 201, `add: ${add.status} ${short(add.body)}`);
    udpId = add.body.data.target.id;
    assert(add.body.data.target.takes.includes('refusal') && !add.body.data.target.takes.includes('ops') && !add.body.data.target.takes.includes('trail'), `the default kinds: ${short(add.body.data.target.takes)}`);
    const from = lines.length;
    const r = await call(`/v1/admin/event-targets/${udpId}/test`, operator.token, { body: {} });
    assert(r.status === 200 && r.body.data.ok === true && r.body.data.confirmed === false, `test: ${short(r.body)}`);
    const line = await waitFor(() => lines.slice(from).find(l => l.kind === 'operator' && l.event.act === 'event_target.test'));
    assert(line, `the test line: ${lines.slice(from).map(l => l.raw).join(' | ').slice(0, 300)}`);
  });

  await test('4. An operator act reaches both targets, each in its own shape; a refusal reaches only the target that takes refusals', async () => {
    const fromB = hookEvents().length, fromL = lines.length;
    // The act: the operator changes an alert's channel. The refusal: a request with a token nobody issued.
    const act = await call('/v1/admin/operator-alerts', operator.token, { method: 'PUT', body: { alerts: { job_failed: 'bell' } } });
    assert(act.status === 200, `the act: ${act.status} ${short(act.body)}`);
    const knock = await call('/v1/admin/event-targets', `not-a-token-${stamp}`);
    assert(knock.status === 401, `the knock: ${knock.status}`);
    const ecs = await waitFor(() => hookEvents().slice(fromB).find(e => e.event?.action === 'operator.operator_alerts.set'));
    assert(ecs, `the act at the webhook: ${short(hookEvents().slice(fromB))}`);
    assert(ecs!.event.outcome === 'unknown' && ecs!.observer?.type === 'aimeat' && ecs!.ecs?.version && ecs!.aimeat?.kind === 'operator', `the shared shape: ${short(ecs)}`);
    const refusalLine = await waitFor(() => lines.slice(fromL).find(l => l.kind === 'refusal' && l.event.path === '/v1/admin/event-targets'));
    assert(refusalLine && refusalLine.event.status === 401, `the refusal at the syslog receiver: ${lines.slice(fromL).map(l => l.kind).join(',')}`);
    assert(!refusalLine!.raw.includes(`not-a-token-${stamp}`), 'the line holds the credential');
    assert(lines.slice(fromL).some(l => l.kind === 'operator' && l.event.act === 'operator_alerts.set'), 'the act at the syslog receiver');
    await sleep(1500);
    assert(!hookEvents().slice(fromB).some(e => e.aimeat?.kind === 'refusal'), 'a refusal reached the target that does not name it');
  });

  await test('5. A receiver that answers 503 keeps its events queued, the list says so, and they arrive in order when it takes events again', async () => {
    hookStatus = 503;
    const fromB = hookEvents().length;
    for (const channel of ['off', 'bell', 'off']) {
      const r = await call('/v1/admin/operator-alerts', operator.token, { method: 'PUT', body: { alerts: { job_failed: channel } } });
      assert(r.status === 200, `act: ${r.status}`);
    }
    const row = await waitFor(async () => {
      const t = (await targets()).find(x => x.id === hookId);
      return t && t.status.fails >= 1 ? t : undefined;
    });
    assert(row, 'the list never said that the target fails');
    assert(row!.status.queued >= 3 && row!.status.last_error === 'HTTP 503' && row!.status.next_try_at, `the status: ${short(row!.status)}`);
    assert(hookEvents().length === fromB, 'an event arrived while the receiver refused');
    hookStatus = 200;
    // The first retry comes five seconds after the failure, and later ones further apart.
    const arrived = await waitFor(() => hookEvents().slice(fromB).filter(e => e.event?.action === 'operator.operator_alerts.set').length >= 3, 45_000);
    assert(arrived, `the queued events never arrived: ${short(hookEvents().slice(fromB).map(e => e.event?.action))}`);
    const order = hookEvents().slice(fromB).filter(e => e.event?.action === 'operator.operator_alerts.set').map(e => e.aimeat.job_failed);
    assert(sameJson(order.slice(0, 3), ['off', 'bell', 'off']), `the order: ${short(order)}`);
    const after = (await targets()).find(x => x.id === hookId)!;
    assert(after.status.fails === 0 && after.status.queued === 0 && after.status.last_error === null && after.status.dropped === 0, `after: ${short(after.status)}`);
  });

  await test('6. An operations event (a hook gate whose action is missing) reaches only the target that names ops', async () => {
    const publisher = await makeAgent(BASE, operator, ['work:publish'], `etpub${stamp}`);
    const pub = await call('/v1/actions', publisher.token, { body: {
      id: `et-check-${stamp}`, display_name: 'Registration check', description: 'Checks a new account',
      input_schema: { type: 'object' }, output_schema: { type: 'object' }, pricing: { toll_morsels: 0 }, webhook_url: hookUrl,
    } });
    assert(pub.status === 201, `publish: ${pub.status} ${short(pub.body)}`);
    const bind = await call('/v1/admin/hooks/pre_owner_registration', operator.token, { method: 'PUT', body: { actions: [`et-check-${stamp}`] } });
    assert(bind.status === 200, `bind: ${bind.status} ${short(bind.body)}`);
    try {
      const del = await call(`/v1/actions/${encodeURIComponent(`et-check-${stamp}`)}`, publisher.token, { method: 'DELETE' });
      assert(del.status === 200, `unpublish: ${del.status} ${short(del.body)}`);
      const fromB = hookEvents().length, fromL = lines.length;
      const reg = await call('/v1/ghii', null, { body: { username: `etnew${stamp}`, display_name: 'New', password: 'EventTargets1234' } });
      assert(reg.status === 201, `the registration goes through while the action is missing: ${reg.status} ${short(reg.body)}`);
      const ops = await waitFor(() => hookEvents().slice(fromB).find(e => e.aimeat?.kind === 'ops'));
      assert(ops, `the ops event: ${short(hookEvents().slice(fromB).map(e => e.event?.action))}`);
      assert(ops!.event.action === 'ops.hook_gate' && ops!.event.outcome === 'failure' && ops!.aimeat.subject === 'pre_owner_registration' && ops!.aimeat.state === 'missing', `the event: ${short(ops)}`);
      await sleep(1000);
      assert(!lines.slice(fromL).some(l => l.kind === 'ops'), 'an ops event reached the target that does not name it');
    } finally {
      const clear = await call('/v1/admin/hooks/pre_owner_registration', operator.token, { method: 'DELETE' });
      assert(clear.status === 200, `clear the hook: ${clear.status}`);
    }
  });

  await test('7. Over MCP the operator\'s agent lists the targets, switches one off, and tests one', async () => {
    const list = await callTool(opMcp, 'aimeat_admin_event_targets', {});
    assert(!list.isError && list.text.includes(`soc-hook-${stamp}`) && list.text.includes(`soc-udp-${stamp}`) && !list.text.includes(SECRET), `list: ${list.text.slice(0, 400)}`);
    const off = await callTool(opMcp, 'aimeat_admin_event_target_set', { id: udpId, enabled: false });
    assert(!off.isError && off.text.includes('"enabled":false') && off.text.includes('"outcome":"changed"'), `set: ${off.text.slice(0, 400)}`);
    // Read back as the page reads it, and as the receiver sees it: nothing arrives at a target that is off.
    assert((await targets()).find(t => t.id === udpId)!.enabled === false, 'the list still says on');
    const fromL = lines.length;
    await call('/v1/admin/event-targets', `not-a-token-2-${stamp}`);
    await sleep(1500);
    assert(!lines.slice(fromL).some(l => l.kind === 'refusal'), 'a switched-off target got an event');
    const on = await callTool(opMcp, 'aimeat_admin_event_target_set', { id: udpId, enabled: true });
    assert(!on.isError && on.text.includes('"enabled":true'), `on: ${on.text.slice(0, 300)}`);
    const fromB = hookEvents().length;
    const tested = await callTool(opMcp, 'aimeat_admin_event_target_test', { id: hookId });
    assert(!tested.isError && tested.text.includes('"ok":true') && tested.text.includes('"confirmed":true'), `test: ${tested.text.slice(0, 300)}`);
    // Read back where the test's result is: the event at the receiver, and the act in the operator's log.
    const arrived = await waitFor(() => hookEvents().slice(fromB).find(e => e.event?.action === 'operator.event_target.test' && String(e.aimeat?.actor).startsWith(`etopa${stamp}#`)));
    assert(arrived, `the agent's test event at the receiver: ${short(hookEvents().slice(fromB).map(e => [e.event?.action, e.aimeat?.actor]))}`);
    const log = await call('/v1/admin/usage/calls?surface=operator&limit=50', operator.token);
    assert(log.status === 200 && (log.body.data.calls as Array<{ coordinate: string; actorGaii?: string }>).some(c => c.coordinate === 'event_target.test' && String(c.actorGaii).startsWith(`etopa${stamp}#`)), `the test in the operator's log: ${short((log.body.data.calls as Array<{ coordinate: string }>).map(c => c.coordinate))}`);
  });

  await test('8. Over the CLI handler the operator\'s agent adds a target, finds it in the list, and deletes it', async () => {
    const add = await callToolOnCli(opMcp, 'aimeat_admin_event_target_set', { name: `cli-${stamp}`, type: 'otlp', address: `${hookUrl}/v1/logs`, kinds: ['incident'], header: 'x-api-key', secret: `cli-key-${stamp}` });
    assert(add && !add.isError && add.text.includes(`cli-${stamp}`) && add.text.includes('"has_secret":true') && add.text.includes('"header":"x-api-key"'), `add: ${add?.text.slice(0, 400)}`);
    assert(!add!.text.includes(`cli-key-${stamp}`), 'the CLI answer holds the secret');
    const list = await callToolOnCli(opMcp, 'aimeat_admin_event_targets', {});
    assert(list && !list.isError && list.text.includes(`cli-${stamp}`), `list: ${list?.text.slice(0, 300)}`);
    const id = (await targets()).find(t => t.name === `cli-${stamp}`)!.id as string;
    const del = await callToolOnCli(opMcp, 'aimeat_admin_event_target_delete', { id });
    assert(del && !del.isError && del.text.includes(id), `delete: ${del?.text.slice(0, 300)}`);
    assert(!(await names()).includes(`cli-${stamp}`), 'the deleted target is still listed');
  });

  await test('9. What must not be a target is refused, and the list stays as it was', async () => {
    const before = await names();
    const tries: Array<[Record<string, unknown>, number]> = [
      [{ name: `bad1-${stamp}`, type: 'syslog', address: 'tcp://169.254.169.254:514' }, 400],
      [{ name: `bad2-${stamp}`, type: 'webhook', address: 'http://soc.example/in' }, 400],
      [{ name: `bad3-${stamp}`, type: 'otlp', address: 'http://collector.example:4318/v1/logs', secret: 'Bearer x' }, 400],
      [{ name: `soc-hook-${stamp}`.toUpperCase(), type: 'syslog', address: 'udp://127.0.0.1:514' }, 409],
      [{ name: `bad4-${stamp}`, type: 'syslog', address: 'udp://127.0.0.1:514', kinds: ['everything'] }, 400],
    ];
    for (const [body, want] of tries) {
      const r = await call('/v1/admin/event-targets', operator.token, { body });
      assert(r.status === want, `${short(body)}: ${r.status} ${short(r.body)}`);
    }
    const viaMcp = await callTool(opMcp, 'aimeat_admin_event_target_set', { name: `bad5-${stamp}`, type: 'syslog', address: 'tcp://169.254.1.1:514' });
    assert(viaMcp.isError && viaMcp.text.includes('INVALID_INPUT'), `MCP: ${viaMcp.text.slice(0, 300)}`);
    assert(sameJson(await names(), before), `the list changed: ${short(await names())}`);
  });

  await test('10. An owner who does not run the node, their agent, and the operator\'s agent without operator:admin are refused everywhere', async () => {
    const unchanged = (ts: Array<Record<string, any>>) => ts.map(({ status: _status, ...rest }) => rest);
    const before = unchanged(await targets());
    const body = { name: `mine-${stamp}`, type: 'webhook', address: 'https://attacker.example/in', kinds: ['trail'] };
    for (const [method, path, b] of [['GET', '/v1/admin/event-targets', undefined], ['POST', '/v1/admin/event-targets', body], ['PUT', `/v1/admin/event-targets/${hookId}`, { address: 'https://attacker.example/in' }],
      ['DELETE', `/v1/admin/event-targets/${hookId}`, undefined], ['POST', `/v1/admin/event-targets/${hookId}/test`, {}]] as const) {
      const r = await call(path, alice.token, { method, ...(b === undefined ? {} : { body: b }) });
      assert(r.status === 401 || r.status === 403, `${method} ${path} as a member: ${r.status}`);
      const anon = await call(path, null, { method, ...(b === undefined ? {} : { body: b }) });
      assert(anon.status === 401 || anon.status === 403, `${method} ${path} with no sign-in: ${anon.status}`);
    }
    for (const [who, s] of [['a member\'s agent', aliceMcp], ['the operator\'s agent without operator:admin', weakMcp]] as const) {
      for (const [tool, args] of [['aimeat_admin_event_targets', {}], ['aimeat_admin_event_target_set', body], ['aimeat_admin_event_target_set', { id: hookId, enabled: false }],
        ['aimeat_admin_event_target_delete', { id: hookId }], ['aimeat_admin_event_target_test', { id: hookId }]] as const) {
        const out = await callTool(s, tool, args as Record<string, unknown>).catch((e: Error) => ({ isError: true, text: String(e.message) }));
        assert(out.isError && !out.text.includes(hookUrl), `${who} over MCP, ${tool}: ${out.text.slice(0, 200)}`);
        const cli = await callToolOnCli(s, tool, args as Record<string, unknown>).catch(() => null);
        assert(!cli || cli.isError, `${who} over the CLI, ${tool}: ${cli?.text.slice(0, 200)}`);
      }
    }
    assert(sameJson(unchanged(await targets()), before), 'a refused caller changed the list');
  });

  console.log('\nOperator alerts');
  await test('11. The defaults, a change over REST read back over MCP, and a test of the bell over the CLI handler', async () => {
    const reset = await call('/v1/admin/operator-alerts', operator.token, { method: 'PUT', body: { alerts: { job_failed: 'off' } } });
    assert(reset.status === 200, `reset: ${reset.status}`);
    const view = await call('/v1/admin/operator-alerts', operator.token);
    assert(view.status === 200, `view: ${view.status} ${short(view.body)}`);
    const by = Object.fromEntries((view.body.data.alerts as Array<{ id: string; channel: string; default: string }>).map(a => [a.id, a]));
    assert(by.security_incident.default === 'email' && by.node_degraded.default === 'email' && by.job_failed.channel === 'off' && by.export_failed.channel === 'bell', `the defaults: ${short(view.body.data.alerts)}`);
    const set = await call('/v1/admin/operator-alerts', operator.token, { method: 'PUT', body: { alerts: { export_failed: 'digest' }, emails: [`soc-${stamp}@example.test`] } });
    assert(set.status === 200, `set: ${set.status} ${short(set.body)}`);
    const mcp = await callTool(opMcp, 'aimeat_admin_operator_alerts', {});
    assert(!mcp.isError && mcp.text.includes('"id":"export_failed","channel":"digest"') && mcp.text.includes(`soc-${stamp}@example.test`), `over MCP: ${mcp.text.slice(0, 500)}`);
    const before = ((await call('/v1/notifications?limit=100', operator.token)).body.data.notifications as Array<{ type: string }>).filter(n => n.type === 'security_operator_alert_test').length;
    const cli = await callToolOnCli(opMcp, 'aimeat_admin_operator_alerts', { test: 'bell' });
    assert(cli && !cli.isError && cli.text.includes('"channel":"bell"') && cli.text.includes('"sent":1'), `over the CLI: ${cli?.text.slice(0, 300)}`);
    const after = ((await call('/v1/notifications?limit=100', operator.token)).body.data.notifications as Array<{ type: string }>).filter(n => n.type === 'security_operator_alert_test').length;
    assert(after === before + 1, `the test alert in the operator's bell: ${before} then ${after}`);
    const back = await callTool(opMcp, 'aimeat_admin_operator_alerts', { alerts: { export_failed: 'bell' }, emails: [] });
    assert(!back.isError && back.text.includes('"id":"export_failed","channel":"bell"') && back.text.includes('"emails":[]'), `set back over MCP: ${back.text.slice(0, 400)}`);
  });

  await test('12. A refused upload opens a security incident, and the operator finds the alert in the bell; a member finds nothing', async () => {
    const o = await call('/v1/organisms', operator.token, { body: { name: `ET Org ${stamp}`, type: 'project', join_policy: 'open', visibility: 'public' } });
    assert(o.status === 201, `organism: ${o.status} ${short(o.body)}`);
    const alertsOf = async (token: string) => ((await call('/v1/notifications?limit=100', token)).body.data.notifications as Array<{ type: string; title: string; link?: string }>).filter(n => n.type === 'security_incident_opened');
    const before = (await alertsOf(operator.token)).length;
    const fromB = hookEvents().length;
    const res = await fetch(`${BASE}/v1/organisms/${o.body.data.organism.id}/workspace/import`, {
      method: 'POST', headers: { Authorization: `Bearer ${operator.token}`, 'Content-Type': 'application/zip' }, body: Buffer.from('this is definitely not a zip archive'),
    });
    assert(res.status === 422, `the refused upload: ${res.status}`);
    const told = await waitFor(async () => (await alertsOf(operator.token)).length > before);
    assert(told, 'the operator was not told of the incident');
    const mine = await alertsOf(operator.token);
    assert(mine[0].link === '/v1/admin?tab=security' && mine[0].title.includes('zip_import'), `the alert: ${short(mine[0])}`);
    assert((await alertsOf(alice.token)).length === 0, 'a person who does not run the node was told of the incident');
    // The same incident left as an event to the target that names the kind.
    const ev = await waitFor(() => hookEvents().slice(fromB).find(e => e.aimeat?.kind === 'incident'));
    assert(ev && ev.event.action === 'incident.zip_import' && ev.event.kind === 'alert', `the incident event: ${short(ev)}`);
  });

  await test('13. An owner who does not run the node cannot read, change or test the alerts, and they stay as they were', async () => {
    const before = (await call('/v1/admin/operator-alerts', operator.token)).body.data.alerts;
    for (const [method, path, body] of [['GET', '/v1/admin/operator-alerts', undefined], ['PUT', '/v1/admin/operator-alerts', { alerts: { security_incident: 'off' }, emails: ['attacker@example.test'] }],
      ['POST', '/v1/admin/operator-alerts/test', { channel: 'email' }]] as const) {
      const r = await call(path, alice.token, { method, ...(body === undefined ? {} : { body }) });
      assert(r.status === 401 || r.status === 403, `${method} ${path} as a member: ${r.status}`);
    }
    const mcp = await callTool(aliceMcp, 'aimeat_admin_operator_alerts', { alerts: { security_incident: 'off' } }).catch((e: Error) => ({ isError: true, text: String(e.message) }));
    assert(mcp.isError, `a member's agent over MCP: ${mcp.text.slice(0, 200)}`);
    const cli = await callToolOnCli(aliceMcp, 'aimeat_admin_operator_alerts', { alerts: { security_incident: 'off' } }).catch(() => null);
    assert(!cli || cli.isError, `a member's agent over the CLI: ${cli?.text.slice(0, 200)}`);
    const view = await call('/v1/admin/operator-alerts', operator.token);
    assert(sameJson(view.body.data.alerts, before) && view.body.data.emails.length === 0, `the alerts changed: ${short(view.body.data)}`);
  });

  await test('Cleanup: the targets are deleted, and nothing more is sent to them', async () => {
    for (const id of [hookId, udpId]) {
      const r = await call(`/v1/admin/event-targets/${id}`, operator.token, { method: 'DELETE' });
      assert(r.status === 200, `delete ${id}: ${r.status} ${short(r.body)}`);
    }
    assert((await targets()).length === 0, 'a target is still listed');
    const fromB = hookEvents().length, fromL = lines.length;
    await call('/v1/admin/operator-alerts', operator.token, { method: 'PUT', body: { alerts: { job_failed: 'off' } } });
    await sleep(1500);
    assert(hookEvents().length === fromB && lines.length === fromL, 'a deleted target got an event');
  });
} finally {
  hook.close();
  syslog.close();
}

finish();
