/**
 * @file test/e2e-usage-watch-export.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description E2E of the usage watch's findings leaving the node through the one security export
 *   (services/usage-watch/internal/export.ts, services/node-admin/siem-export.ts), on a node of the suite's own
 *   with a syslog receiver over UDP and a webhook receiver over HTTP on loopback. Brief
 *   doc-mxrekv1s9tr8, requirements F1 to F3 and H2; acceptance criterion 5 for the shapes.
 *   - A simulated attack's finding arrives as a `finding` event on syslog and on the webhook, with
 *     its ATT&CK id and the shortened network and no evidence line; the webhook batch is signed with
 *     the secret (HMAC-SHA256), and the finding's id is the one the operator reads on REST.
 *   - Switched to OCSF, ECS and CEF on the Config page, the next finding arrives in that shape at once.
 *   - Confirming a finding sends it again as confirmed.
 *   - With the watch's part `export` off, a finding is recorded and nothing is sent.
 *   - A receiver that refuses becomes a finding of uw-export-broken, which still reaches syslog (H2).
 *   - A webhook address over plain http to another machine is refused, and the secret is never shown.
 *   - With the watch off, an attack sends no finding.
 *   - For tools outside the node (D5, F4, F6): the confirmed finding as a bundle whose SHA-256 the node
 *     signed and the signature checks; the rules out as Sigma and a Sigma rule in, saved, finding its
 *     acts; the confirmed network as a STIX 2.1 indicator with its ATT&CK pattern, and the same over a
 *     read-only TAXII 2.1 collection; another account refused all of it.
 *   - The privacy notice (en, fi) states the watch's mode, retention and address precision from the
 *     settings, and the sign-in dialog's prelude says whether to show its line (G1); both follow the
 *     switch at once.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=usage-watch-export
 * @version-history
 *   v1.1.1 — 2026-12-24 — The node's port is in the suites' fixed band. It was the runner's port plus
 *     7001, and the nightly on PostgreSQL found 47252 held (EADDRINUSE).
 *   v1.1.0 — 2026-12-19 — Step 8: a refused webhook batch waits in the target's queue and is delivered
 *     when the receiver takes events again; the step asserted a drop while the export had no queue.
 *   v1.0.0 — 2026-12-17 — Initial (wish-k-yt-n-valvonta-demonodella-hy-kk-v-n-ja-haitallisen-k-yt-n-, slice 4).
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash, createHmac } from 'node:crypto';
import { canonicalJson } from '../src/services/attestation/attestation.js';
import { createSocket } from 'node:dgram';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { nodeEntryArgs } from './helpers/node-entry.js';
import { ownNodeDb } from './helpers/own-node-db.js';
import { waitForServer } from './helpers/wait-for-server.js';
import { registerOwner, type RegisteredOwner } from './helpers/owner-login.js';
import { exploitPaths, hit, passwordGuessing, pathScanning, type Sim } from './helpers/attack-sim.js';
import { assert, finish, test } from './helpers/harness.js';

// Its own port, in the suites' fixed band (scripts/check-suite-ports.ts).
const PORT = process.env.E2E_USAGE_WATCH_EXPORT_PORT ?? '29202';
const BASE = `http://localhost:${PORT}`;
const NODE_ID = 'aimeat-local-001-dev';
const SECRET = 'e2e-webhook-signing-secret-0123456789';
const LOG = join(mkdtempSync(join(tmpdir(), 'aimeat-usage-watch-export-')), 'auth-failures.log');
const stamp = Date.now().toString(36).slice(-5);
const sim: Sim = { base: BASE, ua: 'attack-sim/1.0' };

const short = (v: unknown) => (JSON.stringify(v) ?? String(v)).slice(0, 600);
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

// ── The receivers ──
const syslogLines: string[] = [];
const udp = createSocket('udp4');
udp.on('message', m => syslogLines.push(m.toString('utf8')));
interface Delivery { headers: Record<string, string | string[] | undefined>; raw: string; body: any }
const deliveries: Delivery[] = [];
let hookStatus = 200;
const hook: Server = createServer((req, res) => {
  const chunks: Buffer[] = [];
  req.on('data', c => chunks.push(c));
  req.on('end', () => {
    const raw = Buffer.concat(chunks).toString('utf8');
    let body: any; try { body = JSON.parse(raw); } catch { body = null; }
    deliveries.push({ headers: req.headers, raw, body });
    res.writeHead(hookStatus).end();
  });
});

/** The finding lines on syslog after `from`, as [header, message]. */
function findingLines(from: number): Array<{ line: string; message: string }> {
  return syslogLines.slice(from).filter(l => / aimeat - finding - /.test(l)).map(line => ({ line, message: line.slice(line.indexOf(' aimeat - finding - ') + ' aimeat - finding - '.length) }));
}
async function waitFor<T>(read: () => T | undefined, ms = 5000): Promise<T | undefined> {
  const end = Date.now() + ms;
  for (;;) {
    const v = read();
    if (v !== undefined || Date.now() > end) return v;
    await sleep(100);
  }
}

async function api(path: string, token: string, opts: { method?: string; body?: unknown } = {}) {
  const res = await fetch(`${BASE}${path}`, {
    method: opts.method ?? (opts.body === undefined ? 'GET' : 'POST'),
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }),
  });
  const text = await res.text();
  let body: any; try { body = JSON.parse(text); } catch { body = { _raw: text }; }
  return { status: res.status, body };
}
const setConfig = (token: string, changes: Array<{ path: string; value: unknown }>) => api('/v1/admin/config', token, { method: 'PUT', body: { changes } });

async function startNode(udpPort: number, hookPort: number): Promise<ChildProcess> {
  const db = await ownNodeDb(`usage-watch-export-${PORT}`);
  const env = {
    ...process.env, ...db.env, AIMEAT_PORT: PORT, AIMEAT_BASE_URL: BASE, AIMEAT_NODE_ID: NODE_ID,
    AIMEAT_TRUST_PROXY: 'loopback', AIMEAT_AUTH_LOG_PATH: LOG,
    AIMEAT_LOGIN_TARPIT_ENABLED: 'true', AIMEAT_LOGIN_TARPIT_STEP_MS: '50', AIMEAT_LOGIN_TARPIT_MAX_DELAY_MS: '200',
    AIMEAT_LOGIN_TARPIT_BLOCK_AFTER: '40', AIMEAT_LOGIN_RATE_LIMIT_MAX: '30', AIMEAT_REGISTRATION_RATE_LIMIT_MAX: '30',
    AIMEAT_RL_GLOBAL: '10000', AIMEAT_RL_AUTH: '1000',
    AIMEAT_USAGE_WATCH: 'shadow', AIMEAT_IP_PRECISION_V4: '24', AIMEAT_IP_PRECISION_V6: '48',
    AIMEAT_SIEM_SYSLOG: `udp://127.0.0.1:${udpPort}`, AIMEAT_SIEM_EVENTS: '',
    AIMEAT_SIEM_WEBHOOK_URL: `http://127.0.0.1:${hookPort}/hook`, AIMEAT_SIEM_WEBHOOK_SECRET: SECRET, AIMEAT_SIEM_FORMAT: 'aimeat',
    // A fictional operator, so the privacy notice renders (it answers 503 while one is missing).
    AIMEAT_OPERATOR_NAME: 'AIMEAT E2E Operator', AIMEAT_OPERATOR_TYPE: 'natural_person', AIMEAT_OPERATOR_BUSINESS_ID: '',
    AIMEAT_OPERATOR_ADDRESS: 'Testikatu 1, Localhost', AIMEAT_OPERATOR_COUNTRY: 'Finland', AIMEAT_OPERATOR_EMAIL: 'operator@localhost',
    AIMEAT_OPERATOR_SECURITY_EMAIL: 'security@localhost', AIMEAT_OPERATOR_HOSTING_NAME: 'E2E Hosting',
    AIMEAT_OPERATOR_HOSTING_URL: 'http://localhost', AIMEAT_OPERATOR_HOSTING_LOCATION: 'Finland',
    AIMEAT_OPERATOR_SUPERVISORY_NAME: 'E2E Data Protection Authority', AIMEAT_OPERATOR_SUPERVISORY_URL: 'http://dpa.localhost',
    AIMEAT_OPERATOR_EFFECTIVE_DATE: '2026-01-01', AIMEAT_OPERATOR_POLICY_VERSION: '1.0',
  };
  const child = spawn('node', [...nodeEntryArgs(), 'start', ...db.args], { env, stdio: ['ignore', 'pipe', 'pipe'], cwd: process.cwd() });
  return waitForServer(child, BASE, { label: 'the usage watch export node' });
}

let operator!: RegisteredOwner;
let firstFindingId = '';

async function main() {
  await new Promise<void>(r => udp.bind(0, '127.0.0.1', () => r()));
  await new Promise<void>(r => hook.listen(0, '127.0.0.1', () => r()));
  const udpPort = (udp.address() as AddressInfo).port;
  const hookPort = (hook.address() as AddressInfo).port;
  const server = await startNode(udpPort, hookPort);
  console.log('\n=== The usage watch: findings out through the security export ===\n');
  try {
    await test('Setup: the operator', async () => {
      operator = await registerOwner(BASE, `uxop${stamp}`);
      assert(operator.roles.includes('operator'), `the first account is the operator: ${short(operator.roles)}`);
    });

    console.log('\nWhat a person reads before signing up (G1)');
    await test('0. The privacy notice says the watch runs in test mode, keeps /24 and /48 for 14 days, and the sign-in dialog shows its line', async () => {
      const en = await (await fetch(`${BASE}/v1/privacy`)).text();
      assert(en.includes('id="usage-watch"') && en.includes('runs the usage watch now in test mode'), `the English notice: ${en.slice(en.indexOf('usage-watch'), en.indexOf('usage-watch') + 300)}`);
      assert(en.includes('the first 24 bits of an IPv4 address and the first 48 bits') && en.includes('A finding is kept 14 days') && !en.includes('{{usageWatch'), 'precision and retention are filled in');
      const fi = await (await fetch(`${BASE}/v1/privacy/fi`)).text();
      assert(fi.includes('käyttää nyt käytön valvontaa kokeilutilassa') && fi.includes('Havainto säilyy 14 vrk'), 'the Finnish notice says the same');
      const lib = await (await fetch(`${BASE}/v1/libs/aimeat-auth.js`)).text();
      assert(lib.includes('"usageWatch":true') && lib.includes('#usage-watch'), 'the dialog knows the watch runs and links to the section');
    });

    console.log('\nThe node\'s own shape');
    await test('1. A password guessing finding arrives on syslog with its ATT&CK id and the /24 network, and no evidence', async () => {
      const from = syslogLines.length;
      await passwordGuessing(sim, '203.0.113.9', `ghost${stamp}`, 9);
      const got = await waitFor(() => findingLines(from).map(l => JSON.parse(l.message)).find(j => j.rule === 'uw-password-guessing'));
      assert(got, `a finding line: ${short(syslogLines.slice(from).filter(l => l.includes('finding')))}`);
      assert(got.kind === 'finding' && got.act === 'new' && got.class === 'attack' && got.severity === 'high' && got.mode === 'shadow', `the facts: ${short(got)}`);
      assert(got.attack === 'T1110.001' && got.finding_kind === 1, `the ATT&CK id and the kind: ${short(got)}`);
      assert(got.source === '203.0.113.0/24', `the shortened network: ${got.source}`);
      assert(!('evidence' in got) && !JSON.stringify(got).includes('203.0.113.9'), `no evidence line and no whole address: ${short(got)}`);
      // Read back: the id the SOC got is the finding the operator opens.
      const r = await api(`/v1/admin/usage-watch/findings/${got.id}`, operator.token);
      assert(r.status === 200 && r.body.data.finding.rule === 'uw-password-guessing', `the finding on REST: ${r.status} ${short(r.body)}`);
      firstFindingId = got.id;
    });

    await test('2. The same finding reaches the webhook in a batch signed with the secret', async () => {
      const d = await waitFor(() => deliveries.find(x => x.body?.events?.some((e: any) => e.kind === 'finding' && e.id === firstFindingId)));
      assert(d, `a webhook batch with the finding: ${deliveries.length} batches`);
      const expected = `sha256=${createHmac('sha256', SECRET).update(d.raw).digest('hex')}`;
      assert(d.headers['x-aimeat-signature'] === expected, `the signature: ${d.headers['x-aimeat-signature']}`);
      assert(d.headers['x-aimeat-event'] === 'security.events' && d.body.format === 'aimeat' && d.body.node === NODE_ID, `the batch: ${short({ h: d.headers['x-aimeat-event'], f: d.body.format, n: d.body.node })}`);
      assert(!d.raw.includes(SECRET), 'the secret is not in the body');
    });

    console.log('\nThe standard shapes, switched on the Config page');
    await test('3. OCSF: the next finding is a Detection Finding with ATT&CK T1595 on syslog and on the webhook', async () => {
      const set = await setConfig(operator.token, [{ path: 'security.siem_format', value: 'ocsf' }]);
      assert(set.status === 200, `set: ${set.status} ${short(set.body)}`);
      const from = syslogLines.length, dFrom = deliveries.length;
      await pathScanning(sim, '45.33.1.9', 25);
      const got = await waitFor(() => findingLines(from).map(l => JSON.parse(l.message)).find(j => j.finding_info?.analytic?.uid === 'uw-path-scanning'));
      assert(got, `an OCSF finding line: ${short(findingLines(from))}`);
      assert(got.class_uid === 2004 && got.category_uid === 2 && got.metadata.version === '1.9.0' && got.severity_id === 3, `the class: ${short(got)}`);
      assert(got.finding_info.attacks?.[0]?.technique?.uid === 'T1595' && got.finding_info.attacks[0].sub_technique?.uid === 'T1595.003', `the technique: ${short(got.finding_info)}`);
      assert(got.unmapped.source === '45.33.1.0/24' && got.src_endpoint === undefined, `the network is not an address: ${short(got.unmapped.source)}`);
      const d = await waitFor(() => deliveries.slice(dFrom).find(x => x.body?.format === 'ocsf' && x.body.events.some((e: any) => e.class_uid === 2004)));
      assert(d, 'the webhook batch is OCSF too');
    });

    await test('4. ECS: the next finding is an alert with rule and threat fields', async () => {
      const set = await setConfig(operator.token, [{ path: 'security.siem_format', value: 'ecs' }]);
      assert(set.status === 200, `set: ${set.status} ${short(set.body)}`);
      const from = syslogLines.length;
      await exploitPaths(sim, '45.33.3.9');
      const got = await waitFor(() => findingLines(from).map(l => JSON.parse(l.message)).find(j => j.rule?.id === 'uw-exploit-paths'));
      assert(got, `an ECS finding line: ${short(findingLines(from))}`);
      assert(got.ecs.version === '9.4.0' && got.event.kind === 'alert' && got.event.dataset === 'aimeat.finding', `the event: ${short(got.event)}`);
      assert(got.threat?.framework === 'MITRE ATT&CK' && got.threat.technique.id.includes('T1595'), `the threat: ${short(got.threat)}`);
      assert(got.source?.address === '45.33.3.0/24' && got.source.ip === undefined, `the source: ${short(got.source)}`);
    });

    await test('5. CEF: the next finding is one CEF line with its ids in cs2', async () => {
      const set = await setConfig(operator.token, [{ path: 'security.siem_format', value: 'cef' }]);
      assert(set.status === 200, `set: ${set.status} ${short(set.body)}`);
      const from = syslogLines.length;
      await passwordGuessing(sim, '198.51.100.20', `ghost2${stamp}`, 9);
      const got = await waitFor(() => findingLines(from).find(l => l.message.includes('|uw-password-guessing|')));
      assert(got, `a CEF finding line: ${short(findingLines(from))}`);
      assert(got.message.startsWith('CEF:0|AIMEAT|AIMEAT node|') && /\|Password guessing from one network\|8\|/.test(got.message), `the header: ${got.message.slice(0, 160)}`);
      assert(got.message.includes('cs2Label=attack cs2=T1110.001') && got.message.includes('cs6=198.51.100.0/24') && got.message.includes('act=new'), `the extension: ${got.message}`);
    });

    await test('6. Confirming the first finding sends it again as confirmed', async () => {
      const from = syslogLines.length;
      const r = await api(`/v1/admin/usage-watch/findings/${firstFindingId}/decide`, operator.token, { body: { decision: 'confirm', note: 'export test' } });
      assert(r.status === 200, `confirm: ${r.status} ${short(r.body)}`);
      const got = await waitFor(() => findingLines(from).find(l => l.message.includes(`externalId=${firstFindingId}`)));
      assert(got && got.message.includes('act=confirmed') && got.message.includes('cs4=confirmed'), `the confirmed line: ${short(findingLines(from))}`);
    });

    console.log('\nThe part export, a broken receiver, and the settings');
    await test('7. With the part export off, a finding is recorded and nothing is sent', async () => {
      const set = await setConfig(operator.token, [{ path: 'usage_watch.parts', value: 'track,assess' }, { path: 'security.siem_format', value: 'aimeat' }]);
      assert(set.status === 200, `set: ${set.status} ${short(set.body)}`);
      const from = syslogLines.length;
      await pathScanning(sim, '45.33.7.9', 25);
      const end = Date.now() + 4000;
      let recorded: any[] = [];
      while (Date.now() < end && !recorded.length) {
        const r = await api('/v1/admin/usage-watch/findings?rule=uw-path-scanning&limit=50', operator.token);
        recorded = (r.body.data?.items ?? []).filter((f: any) => f.source === '45.33.7.0/24');
        if (!recorded.length) await sleep(150);
      }
      assert(recorded.length === 1, `the finding is recorded: ${recorded.length}`);
      await sleep(1500);
      assert(findingLines(from).length === 0, `nothing sent: ${short(findingLines(from))}`);
      const back = await setConfig(operator.token, [{ path: 'usage_watch.parts', value: '' }]);
      assert(back.status === 200, `parts back: ${back.status}`);
    });

    await test('8. A webhook receiver that refuses becomes a finding of uw-export-broken, which still reaches syslog (H2)', async () => {
      hookStatus = 500;
      const from = syslogLines.length;
      // Any default kind goes out: a refusal at the door.
      await fetch(`${BASE}/v1/memory`, { headers: { Authorization: 'Bearer not-a-token' } });
      const got = await waitFor(() => findingLines(from).map(l => JSON.parse(l.message)).find(j => j.rule === 'uw-export-broken'), 8000);
      assert(got, `an export-broken finding on syslog: ${short(findingLines(from))}`);
      assert(got.severity === 'high' && got.attack === 'T1562.006', `its facts: ${short(got)}`);
      const r = await api('/v1/admin/usage-watch/findings?rule=uw-export-broken', operator.token);
      const f = (r.body.data?.items ?? [])[0];
      assert(f && f.group.target?.startsWith('webhook:http://127.0.0.1:'), `the finding names the transport: ${short(f)}`);
      const o = await api('/v1/admin/usage-watch', operator.token);
      // The refused batch is kept, not dropped: until 2026-12-19 the export had no queue, and this step
      // asserted the drop (sent.dropped >= 1). The status now names the target that fails and what waits.
      const ex = o.body.data.export;
      assert(ex.webhook_signed === true && ex.sends_findings === true && ex.sent.dropped === 0 && ex.queued >= 1 && ex.failing.includes('security.siem_webhook_url'), `the export status: ${short(ex)}`);
      hookStatus = 200;
      // The receiver takes events again: what waited arrives at the next try (five seconds after the first failure).
      let again = ex;
      for (const end = Date.now() + 20_000; Date.now() < end && (again.queued > 0 || again.failing.length > 0); await sleep(250)) {
        again = (await api('/v1/admin/usage-watch', operator.token)).body.data.export;
      }
      assert(again.queued === 0 && again.failing.length === 0 && again.sent.dropped === 0, `the queued events were not delivered after the receiver came back: ${short(again)}`);
    });

    await test('9. A webhook over plain http to another machine is refused, and the secret is never shown', async () => {
      const bad = await setConfig(operator.token, [{ path: 'security.siem_webhook_url', value: 'http://soc.example/aimeat' }]);
      assert(bad.status === 400, `refused: ${bad.status} ${short(bad.body)}`);
      const c = await api('/v1/admin/config', operator.token);
      const text = JSON.stringify(c.body);
      assert(c.status === 200 && !text.includes(SECRET), 'the secret is not in the config read');
      assert(text.includes(`http://127.0.0.1:${hookPort}/hook`), 'the address is unchanged');
    });

    console.log('\nFor tools outside the node: a signed bundle, Sigma, STIX and TAXII');
    await test('9b. The confirmed finding as a signed bundle: its SHA-256 is the one the node signed, and the signature holds (D5)', async () => {
      const r = await api(`/v1/admin/usage-watch/findings/${firstFindingId}/bundle`, operator.token);
      assert(r.status === 200 && r.body.data.bundle.finding.id === firstFindingId, `bundle: ${r.status} ${short(r.body).slice(0, 300)}`);
      const { bundle, sha256, attestation } = r.body.data;
      assert(bundle.timeline.lines.length >= 8 && bundle.steps !== undefined, `the timeline is in it: ${bundle.timeline.lines.length}`);
      assert(createHash('sha256').update(canonicalJson(bundle)).digest('hex') === sha256, 'the SHA-256 is the canonical JSON\'s');
      // Anyone who holds the attestation id checks it, without signing in.
      const attRes = await fetch(`${BASE}/v1/attestations/${attestation}`, { headers: { Accept: 'application/json' } });
      const att = { status: attRes.status, body: await attRes.json() as any };
      assert(att.status === 200 && att.body.data.verified === true && att.body.data.attestation.payload.bundle_sha256 === sha256, `the signature holds: ${short(att.body).slice(0, 300)}`);
      // One changed byte and the hash no longer matches what the node signed.
      const changed = { ...bundle, made_by: 'someone else' };
      assert(createHash('sha256').update(canonicalJson(changed)).digest('hex') !== sha256, 'a changed bundle does not match');
    });

    await test('9c. Sigma: the rules go out, a rule of the operator\'s own comes in and saved, and it finds its acts (F4)', async () => {
      const sig = await fetch(`${BASE}/v1/admin/usage-watch/rules?format=sigma`, { headers: { Authorization: `Bearer ${operator.token}` } });
      const yaml = await sig.text();
      assert(sig.status === 200 && yaml.includes('name: uw-password-guessing') && yaml.includes('type: event_count'), `sigma export: ${yaml.slice(0, 200)}`);
      const rule = [
        'title: Probing a test path', 'name: zz-watch-probe', 'level: medium', 'description: Someone asks for the test path again and again.',
        'logsource:', '  product: aimeat', '  service: usage-watch', 'detection:', '  selection:', '    stream: response', '    status: 404',
        '    act|contains: /zzwatch', '  condition: selection', 'tags:', '  - aimeat.class.suspicious', '  - attack.t1595', '---',
        'title: Probing a test path (correlation)', 'correlation:', '  type: event_count', '  rules:', '    - zz-watch-probe',
        '  group-by:', '    - source', '  timespan: 60s', '  condition:', '    gte: 2',
      ].join('\n');
      const dry = await api('/v1/admin/usage-watch/rules/import', operator.token, { body: { sigma: rule } });
      assert(dry.status === 200 && dry.body.data.saved === false && dry.body.data.rule.correlation.gte === 2, `checked only: ${short(dry.body)}`);
      const saved = await api('/v1/admin/usage-watch/rules/import', operator.token, { body: { sigma: rule, save: true } });
      assert(saved.status === 200 && saved.body.data.saved === true, `saved: ${short(saved.body)}`);
      const cfg = await api('/v1/admin/config', operator.token);
      assert(JSON.stringify(cfg.body).includes('zz-watch-probe'), 'the rule is in usage_watch.custom_rules');
      await hit(sim, '/zzwatch-a', { ip: '192.0.2.77' });
      await hit(sim, '/zzwatch-b', { ip: '192.0.2.77' });
      const f = await waitFor(async () => (await api('/v1/admin/usage-watch/findings?rule=zz-watch-probe', operator.token)).body.data?.items?.[0]);
      assert(f && f.source === '192.0.2.0/24' && f.class === 'suspicious', `the imported rule finds: ${short(f)}`);
      const badRule = await api('/v1/admin/usage-watch/rules/import', operator.token, { body: { sigma: 'title: Bad\nname: zz-bad\ndetection:\n  selection:\n    path: /x\n  condition: selection\n', save: true } });
      assert(badRule.status === 400 && /not a field/.test(badRule.body.error.message), `a wrong field is refused: ${short(badRule.body)}`);
    });

    await test('9d. STIX 2.1 and TAXII 2.1: the confirmed network is an indicator with T1110, and another account is refused (F6)', async () => {
      const stix = await fetch(`${BASE}/v1/admin/usage-watch/stix`, { headers: { Authorization: `Bearer ${operator.token}` } });
      const b = await stix.json() as any;
      assert(stix.headers.get('content-type')?.includes('application/stix+json') && b.type === 'bundle', `stix: ${stix.status} ${stix.headers.get('content-type')}`);
      const ind = b.objects.find((o: any) => o.type === 'indicator' && o.pattern.includes('203.0.113.0/24'));
      assert(ind && b.objects.some((o: any) => o.type === 'attack-pattern' && o.external_references[0].external_id === 'T1110.001'), `indicator and pattern: ${short(b.objects.map((o: any) => o.type))}`);
      assert(!JSON.stringify(b).includes('evidence'), 'no evidence leaves');
      const taxii = async (path: string, token = operator.token) => { const r = await fetch(`${BASE}/v1/admin/usage-watch/taxii2${path}`, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/taxii+json;version=2.1' } }); return { status: r.status, type: r.headers.get('content-type') ?? '', body: await r.json().catch(() => null) as any }; };
      const disc = await taxii('');
      assert(disc.status === 200 && disc.type.includes('application/taxii+json') && disc.body.api_roots[0].endsWith('/taxii2/api/'), `discovery: ${short(disc)}`);
      const cols = await taxii('/api/collections');
      const id = cols.body.collections[0].id;
      assert(cols.body.collections[0].can_read === true && cols.body.collections[0].can_write === false, 'one read-only collection');
      const objs = await taxii(`/api/collections/${id}/objects`);
      assert(objs.status === 200 && objs.body.more === false && objs.body.objects.some((o: any) => o.id === ind.id), `objects: ${short(objs.body).slice(0, 300)}`);
      const later = await taxii(`/api/collections/${id}/objects?added_after=2099-01-01T00:00:00Z`);
      assert(later.body.objects.filter((o: any) => o.type === 'indicator').length === 0, 'added_after filters');
      const stranger = await registerOwner(BASE, `uxst${stamp}`);
      for (const p of ['', '/api/collections', `/api/collections/${id}/objects`]) assert((await taxii(p, stranger.token)).status === 403, `another account is refused ${p}`);
      assert((await api('/v1/admin/usage-watch/stix', stranger.token)).status === 403, 'and STIX too');
      assert((await api(`/v1/admin/usage-watch/findings/${firstFindingId}/bundle`, stranger.token)).status === 403, 'and the bundle');
    });

    await test('10. With the watch off, an attack sends no finding', async () => {
      const set = await setConfig(operator.token, [{ path: 'usage_watch.mode', value: 'off' }]);
      assert(set.status === 200, `set: ${set.status}`);
      const from = syslogLines.length;
      await passwordGuessing(sim, '192.0.2.50', `ghost3${stamp}`, 9);
      await sleep(1500);
      assert(findingLines(from).length === 0, `no finding line: ${short(findingLines(from))}`);
      assert(syslogLines.slice(from).some(l => / aimeat - refusal - /.test(l)), 'the refusals themselves still go out');
      // Off, the notice says nothing is recorded and the dialog has no line.
      const en = await (await fetch(`${BASE}/v1/privacy`)).text();
      assert(en.includes('does not run the usage watch now'), 'the notice follows the switch at once');
      const lib = await (await fetch(`${BASE}/v1/libs/aimeat-auth.js`)).text();
      assert(lib.includes('"usageWatch":false'), 'the dialog shows no line while it is off');
    });
  } finally {
    server.kill();
    udp.close();
    hook.close();
  }
  finish();
}

main().catch(err => { console.error(err); process.exit(1); });
