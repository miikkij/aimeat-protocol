/**
 * @file test/e2e-approvals-export.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description E2E for the approvals export (routes/owners/approvals-export.ts, services/approvals-export/):
 *   one export that shows where a person approved or declined an agent's act.
 *   - one approval, decided by the organism's creator, is a row of the creator's own export, of the
 *     organism's export and of the whole node's export;
 *   - the row holds who, when, the verdict and the note, and never what the agent asked to send;
 *   - every file's SHA-256 is the one in checksums.txt, the SHA-256 of checksums.txt is the one the
 *     node signed, and the public record of it verifies;
 *   - the whole node's export leaves the note and the subject empty;
 *   - a plain member is refused the organism's export, another owner is refused the creator's own
 *     one, an owner who does not run the node is refused the whole node's, an agent without the
 *     write word is refused a start, and a caller with no credential is refused;
 *   - an agent with the words starts an export and reads its state over MCP, and gets no link;
 *   - a decision-log row trimmed at the log's cap (20 in the test env) is still in the export, read
 *     from the archive;
 *   - an export limited to five rows says what it left out and how to ask for it, and the next
 *     export, asked that way, holds older rows only;
 *   - the page read on each reach (GET of the reach's own address): the current export, the earlier
 *     ones with their checks, the limits, the decision log's keeping, the organisms to narrow to; it
 *     refuses another owner, a plain member and an owner who does not run the node;
 *   - the operator narrows the whole node's export to one organism (organism_id, REST and MCP); an
 *     unknown organism and organism_id on another reach are refused;
 *   - an answer to a workflow question is a row that names who answered and whose run asked.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=approvals-export
 * @version-history
 *   v1.2.0 — 2026-12-23 — 14: the answer to a workflow question (coherence review, portion 39, C6).
 *   v1.1.0 — 2026-12-06 — 12b to 12d: the page read and the one-organism narrowing (NextGen 2026-12, feature 19).
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12, feature 19).
 */
import { createHash } from 'node:crypto';
import yauzl from 'yauzl';
import { BASE, assert, expectRefusal, finish, json, test } from './helpers/harness.js';
import { registerOwner, setupOperator, type RegisteredOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool, type McpAgent } from './helpers/mcp-session.js';

const ADMIN_PW = process.env.AIMEAT_ADMIN_PASSWORD ?? 'test-admin-pw';
/** AIMEAT_ORGANISM_DECISION_LOG_CAP in the test env files. */
const LOG_CAP = 20;
const stamp = Date.now().toString(36).slice(-6);
const short = (v: unknown): string => JSON.stringify(v).slice(0, 300);
const sha256 = (b: Buffer | string): string => createHash('sha256').update(b).digest('hex');
/** What the agent asked to send: content, which no file of an export may hold. */
const ASKED_CONTENT = 'the customer list to the partner';
const NOTE = 'Yes, this once.';

const call = (path: string, token: string | null, opts: { body?: unknown; method?: string } = {}) => json(path, {
  method: opts.method ?? (opts.body === undefined ? 'GET' : 'POST'),
  headers: token ? { Authorization: `Bearer ${token}` } : {},
  ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }),
});

/** A link the node gave, on the node under test (the link carries the node's base URL). */
const onNode = (url: string): string => `${BASE}${new URL(url).pathname}`;

/** Every entry of a ZIP as name → bytes. */
function unzip(buf: Buffer): Promise<Map<string, Buffer>> {
  return new Promise((resolve, reject) => {
    yauzl.fromBuffer(buf, { lazyEntries: true }, (err, zip) => {
      if (err || !zip) { reject(err ?? new Error('no zip')); return; }
      const out = new Map<string, Buffer>();
      zip.on('entry', (entry: yauzl.Entry) => {
        zip.openReadStream(entry, (e, s) => {
          if (e || !s) { reject(e ?? new Error('no stream')); return; }
          const parts: Buffer[] = [];
          s.on('data', (c: Buffer) => parts.push(c));
          s.on('end', () => { out.set(entry.fileName, Buffer.concat(parts)); zip.readEntry(); });
        });
      });
      zip.on('end', () => resolve(out));
      zip.on('error', reject);
      zip.readEntry();
    });
  });
}

/** A CSV file of the export as objects keyed by its header line (RFC 4180 quoting). */
function csvRows(buf: Buffer | undefined): Array<Record<string, string>> {
  if (!buf) throw new Error('the CSV file is not in the export');
  const raw = buf.toString('utf8');
  // The file starts with a byte order mark, which is no part of the header line.
  const text = raw.charCodeAt(0) === 0xFEFF ? raw.slice(1) : raw;
  const table: string[][] = [];
  let row: string[] = [], cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') quoted = false; else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(cell); cell = ''; } else if (ch === '\r') { /* the line ends at \n */ } else if (ch === '\n') { row.push(cell); table.push(row); row = []; cell = ''; } else cell += ch;
  }
  const [head, ...rest] = table;
  return rest.map(r => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ''])));
}

/** Wait until the export at `path` left the queue, and answer it. */
async function waitReady(path: string, token: string): Promise<any> {
  for (let i = 0; i < 160; i++) {
    const c = await call(`${path}/current`, token);
    const st = c.body?.data?.export?.state;
    if (st && st !== 'queued' && st !== 'running') return c.body.data.export;
    await new Promise(r => setTimeout(r, 250));
  }
  throw new Error(`the export at ${path} did not finish in 40 seconds`);
}

/** Start an export, wait for it, download it as a person and answer its state and its files. */
async function exportOf(path: string, token: string, body: Record<string, unknown> = {}): Promise<{ view: any; files: Map<string, Buffer> }> {
  const started = await call(path, token, { body });
  assert(started.status === 202 && started.body.data.export.state === 'queued', `start ${path}: ${started.status} ${short(started.body)}`);
  const view = await waitReady(path, token);
  assert(view.state === 'ready', `ready ${path}: ${short(view)}`);
  assert(view.files?.length === 1 && typeof view.files[0].url === 'string', `one file with a link for the person: ${short(view.files)}`);
  const res = await fetch(onNode(view.files[0].url));
  assert(res.status === 200, `download: ${res.status}`);
  return { view, files: await unzip(Buffer.from(await res.arrayBuffer())) };
}

console.log('\n=== The approvals export: who approved or declined what, on three reaches ===\n');

let operator!: RegisteredOwner, alice!: RegisteredOwner, bob!: RegisteredOwner, carol!: RegisteredOwner;
let aliceAgent!: McpAgent;
let orgId = '';
let approvalId = '';
const WS = 'wsax';
const NS = 'shared.notes';
const ownPath = () => `/v1/owners/${alice.name}/approvals-export`;
const orgPath = () => `/v1/organisms/${orgId}/approvals-export`;
const NODE_PATH = '/v1/admin/compliance/approvals-export';

await test('Setup: an operator, alice with an organism, bob its member, carol outside, and one approval alice decided', async () => {
  operator = await setupOperator(BASE, ADMIN_PW, `axop${stamp}`);
  alice = await registerOwner(BASE, `axal${stamp}`);
  bob = await registerOwner(BASE, `axbo${stamp}`);
  carol = await registerOwner(BASE, `axca${stamp}`);
  const org = await call('/v1/organisms', alice.token, { body: { name: `Approvals export ${stamp}`, description: 'organism for the approvals export suite', type: 'project', join_policy: 'open' } });
  assert(org.status === 201, `organism ${org.status} ${short(org.body)}`);
  orgId = org.body.data.organism.id;
  const j = await call(`/v1/organisms/${orgId}/join`, bob.token, { body: {} });
  assert(j.status === 201, `bob joins ${j.status} ${short(j.body)}`);

  aliceAgent = await makeAgent(BASE, alice, ['organism:read', 'organism:write', 'memory:read', 'memory:write']);
  const s = await openSession(BASE, aliceAgent.token, 'e2e-approvals-export-ask');
  const r = await callTool(s, 'aimeat_organism_approval_request', {
    organism_id: orgId, action: 'data-egress', arguments: { what: ASKED_CONTENT },
    prompt: 'May I send the customer list to the partner?', risk: 'low',
  });
  assert(!r.isError && r.data.gated === true, `the agent's ask waits: ${r.text.slice(0, 300)}`);
  approvalId = r.data.approval.id;
  const d = await call(`/v1/organisms/${orgId}/approvals/${approvalId}`, alice.token, { body: { decision: 'approve', note: NOTE } });
  assert(d.status === 200, `alice approves ${d.status} ${short(d.body)}`);
});

let ownView: any;
await test('1. alice\'s own export holds the approval: who, when, the verdict and her note, and not what was asked', async () => {
  const { view, files } = await exportOf(ownPath(), alice.token);
  ownView = view;
  assert(view.reach === 'own' && view.rows >= 1 && view.by_source['organism-approvals'] >= 1, `the state counts it: ${short(view)}`);
  const row = csvRows(files.get('organism-approvals.csv')).find(r => r.ref === approvalId);
  assert(row, `the approval is a row: ${[...files.keys()].join(',')}`);
  assert(row!.verdict === 'approved' && row!.kind === 'data-egress', `verdict and kind: ${short(row)}`);
  assert(row!.decided_by === alice.ghii && row!.decided_by_kind === 'person', `who decided: ${short(row)}`);
  assert(row!.asked_by === aliceAgent.gaii && row!.place === orgId, `who asked, and where: ${short(row)}`);
  assert(row!.reason === NOTE && row!.ground.includes('approver role'), `the ground and her note: ${short(row)}`);
  assert(!Number.isNaN(Date.parse(row!.at)) && Date.now() - Date.parse(row!.at) < 600_000, `when: ${row!.at}`);
  for (const [name, bytes] of files) {
    assert(!bytes.toString('utf8').includes(ASKED_CONTENT), `${name} holds what the agent asked to send`);
    assert(!bytes.toString('utf8').includes('May I send'), `${name} holds the question's text`);
  }
  assert(files.get('summary.md')!.toString('utf8').includes('organism-approvals.csv'), 'the summary names the files');
});

await test('2. The checksum verifies: each file against checksums.txt, checksums.txt against the signed record', async () => {
  const res = await fetch(onNode(ownView.files[0].url));
  const files = await unzip(Buffer.from(await res.arrayBuffer()));
  const sums = files.get('checksums.txt')!.toString('utf8');
  const listed = sums.trim().split('\n').map(l => { const [sum, name] = l.split('  '); return { sum, name }; });
  assert(listed.length === 8, `six CSV files and the two summaries are listed: ${sums}`);
  assert(files.get('summary.pdf')!.subarray(0, 5).toString('latin1') === '%PDF-', 'the PDF summary is a PDF');
  for (const l of listed) assert(sha256(files.get(l.name)!) === l.sum, `${l.name} matches its checksum`);
  assert(sha256(files.get('checksums.txt')!) === ownView.checksum.sha256, 'the state names the checksum of checksums.txt');
  const inZip = JSON.parse(files.get('attestation.json')!.toString('utf8'));
  assert(inZip.attestation === ownView.checksum.attestation && inZip.checksums_sha256 === ownView.checksum.sha256, `attestation.json: ${short(inZip)}`);

  // The public record: anyone holding its id asks the node, with no credential.
  const pub = await call(`/v1/attestations/${ownView.checksum.attestation}`, null);
  assert(pub.status === 200 && pub.body.data.verified === true, `the record verifies: ${pub.status} ${short(pub.body)}`);
  const att = pub.body.data.attestation;
  assert(att.kind === 'approvals-export' && att.state === 'complete', `a node statement: ${short(att)}`);
  assert(att.payload.checksums_sha256 === ownView.checksum.sha256, 'the signed value is the checksum of checksums.txt');
  assert(att.seal?.alg === 'Ed25519' && att.seal?.pq?.alg === 'ML-DSA-65', `signed with both node keys: ${short(att.seal)}`);
  assert(!JSON.stringify(att).includes(alice.name), 'the public record does not name the account');
  // The node's own Ed25519 key signed it: the key the node publishes.
  const wk = await call('/.well-known/aimeat', null);
  assert(wk.status === 200 && JSON.stringify(wk.body).includes(att.seal.publicKey), 'the seal names the node\'s published key');
});

await test('3. The organism\'s export holds the same approval, and its decision-log row', async () => {
  const { view, files } = await exportOf(orgPath(), alice.token);
  assert(view.reach === 'organism' && view.organism_id === orgId, `reach: ${short(view)}`);
  const row = csvRows(files.get('organism-approvals.csv')).find(r => r.ref === approvalId);
  assert(row?.verdict === 'approved' && row.reason === NOTE, `the approval: ${short(row)}`);
  const log = csvRows(files.get('organism-decision-log.csv')).find(r => r.subject === approvalId);
  assert(log?.verdict === 'approved' && log.kind === 'gate:data-egress' && log.decided_by === alice.ghii, `the log row: ${short(log)}`);
  assert(csvRows(files.get('ai-decision-reviews.csv')).length === 0, 'a person\'s own AI decision reviews are not an organism\'s');
});

await test('4. The whole node\'s export holds it too, with the note and the subject left empty', async () => {
  const { view, files } = await exportOf(NODE_PATH, operator.token);
  assert(view.reach === 'node', `reach: ${short(view)}`);
  const row = csvRows(files.get('organism-approvals.csv')).find(r => r.ref === approvalId);
  assert(row?.verdict === 'approved' && row.decided_by === alice.ghii, `who decided: ${short(row)}`);
  assert(row!.reason === '' && row!.subject === '', `the operator does not read the note: ${short(row)}`);
  assert(!files.get('organism-approvals.csv')!.toString('utf8').includes(NOTE), 'the note is in no row');
});

/** A refusal with its status and its code, said in the test's own assert so the failure names both. */
const codeOf = (r: { body: any }): string => r.body?.error?.code ?? '';

await test('5. A plain member, and an owner outside the organism, are refused the organism\'s export', async () => {
  const start = await call(`/v1/organisms/${orgId}/approvals-export`, bob.token, { method: 'POST', body: {} });
  assert(start.status === 403 && codeOf(start) === 'ACCESS_DENIED', `a member's start: ${start.status} ${short(start.body)}`);
  const read = await call(`/v1/organisms/${orgId}/approvals-export/current`, bob.token, { method: 'GET' });
  assert(read.status === 403 && codeOf(read) === 'ACCESS_DENIED', `a member's read: ${read.status} ${short(read.body)}`);
  const remove = await call(`/v1/organisms/${orgId}/approvals-export/current`, bob.token, { method: 'DELETE' });
  assert(remove.status === 403 && codeOf(remove) === 'ACCESS_DENIED', `a member's removal: ${remove.status} ${short(remove.body)}`);
  const outside = await call(`/v1/organisms/${orgId}/approvals-export`, carol.token, { method: 'POST', body: {} });
  assert(outside.status === 403 && codeOf(outside) === 'ACCESS_DENIED', `an outsider's start: ${outside.status} ${short(outside.body)}`);
});

await test('6. Another owner is refused alice\'s own export: its start, its state and its removal', async () => {
  const start = await call(`/v1/owners/${alice.name}/approvals-export`, carol.token, { method: 'POST', body: {} });
  assert(start.status === 403 && codeOf(start) === 'ACCESS_DENIED', `start: ${start.status} ${short(start.body)}`);
  const read = await call(`/v1/owners/${alice.name}/approvals-export/current`, carol.token, { method: 'GET' });
  assert(read.status === 403 && codeOf(read) === 'ACCESS_DENIED', `read: ${read.status} ${short(read.body)}`);
  const remove = await call(`/v1/owners/${alice.name}/approvals-export/current`, carol.token, { method: 'DELETE' });
  assert(remove.status === 403 && codeOf(remove) === 'ACCESS_DENIED', `removal: ${remove.status} ${short(remove.body)}`);
  const still = await call(`${ownPath()}/current`, alice.token);
  assert(still.status === 200 && still.body.data.export.state === 'ready', `alice's export is untouched: ${short(still.body)}`);
});

await test('7. An owner who does not run the node is refused the whole node\'s export, and a caller with no credential every one', async () => {
  const start = await call('/v1/admin/compliance/approvals-export', alice.token, { method: 'POST', body: {} });
  assert(start.status === 403, `alice's start: ${start.status} ${short(start.body)}`);
  const read = await call('/v1/admin/compliance/approvals-export/current', alice.token, { method: 'GET' });
  assert(read.status === 403, `alice's read: ${read.status} ${short(read.body)}`);
  const remove = await call('/v1/admin/compliance/approvals-export/current', alice.token, { method: 'DELETE' });
  assert(remove.status === 403, `alice's removal: ${remove.status} ${short(remove.body)}`);
  const op = await call(`${NODE_PATH}/current`, operator.token);
  assert(op.status === 200 && op.body.data.export.state === 'ready', `the operator's export is untouched: ${short(op.body)}`);
  const nobodyNode = await call('/v1/admin/compliance/approvals-export', null, { method: 'POST', body: {} });
  assert(nobodyNode.status === 401, `no credential, the node's: ${nobodyNode.status}`);
  const nobodyOwn = await call(`/v1/owners/${alice.name}/approvals-export`, null, { method: 'POST', body: {} });
  assert(nobodyOwn.status === 401, `no credential, alice's own: ${nobodyOwn.status}`);
});

await test('8. An agent without the write word is refused a start, over REST and over MCP', async () => {
  const reader = await makeAgent(BASE, alice, ['memory:read', 'organism:read']);
  expectRefusal(await call(ownPath(), reader.token, { body: {} }), 403, 'SCOPE_DENIED');
  expectRefusal(await call(orgPath(), reader.token, { body: {} }), 403, 'SCOPE_DENIED');
  const s = await openSession(BASE, reader.token, 'e2e-approvals-export-reader');
  const own = await callTool(s, 'aimeat_trail_list', { export: 'start' });
  assert(own.isError && own.text.startsWith('SCOPE_DENIED'), `own over MCP: ${own.text.slice(0, 200)}`);
  const org = await callTool(s, 'aimeat_trail_list', { export: 'start', reach: 'organism', organism_id: orgId });
  assert(org.isError && org.text.startsWith('SCOPE_DENIED'), `organism over MCP: ${org.text.slice(0, 200)}`);
  // It may read the state, and gets no link.
  const st = await callTool(s, 'aimeat_trail_list', { export: 'status' });
  const view = st.data.export;
  assert(!st.isError && view.state === 'ready' && view.files.length === 1 && !('url' in view.files[0]), `the state without a link: ${st.text.slice(0, 300)}`);
});

await test('9. An agent with the words starts an export and reads its state over MCP, and gets no link', async () => {
  const s = await openSession(BASE, aliceAgent.token, 'e2e-approvals-export-agent');
  const started = await callTool(s, 'aimeat_trail_list', { export: 'start', reach: 'organism', organism_id: orgId });
  assert(!started.isError && started.data.export.state === 'queued', `start: ${started.text.slice(0, 300)}`);
  await waitReady(orgPath(), aliceAgent.token);
  const st = await callTool(s, 'aimeat_trail_list', { export: 'status', reach: 'organism', organism_id: orgId });
  const view = st.data.export;
  assert(!st.isError && view.state === 'ready' && view.rows >= 2, `ready: ${st.text.slice(0, 300)}`);
  assert(view.files.length === 1 && !('url' in view.files[0]) && typeof view.links === 'string', `no link for an agent: ${short(view.files)}`);
  assert(typeof view.checksum.attestation === 'string' && view.checksum.sha256.length === 64, `the checksum and its record: ${short(view.checksum)}`);
  // The trail itself still answers as before.
  const trail = await callTool(s, 'aimeat_trail_list', { limit: 5 });
  assert(!trail.isError && Array.isArray(trail.data.entries), `the trail: ${trail.text.slice(0, 200)}`);
});

await test('10. The operator\'s report tool starts the whole node\'s export; an owner who does not run the node is refused there', async () => {
  const opAgent = await makeAgent(BASE, operator, ['compliance:read', 'compliance:write', 'wallet:read']);
  const s = await openSession(BASE, opAgent.token, 'e2e-approvals-export-operator');
  const started = await callTool(s, 'aimeat_compliance_report', { approvals_export: 'start' });
  assert(!started.isError && started.data.export.state === 'queued' && started.data.export.reach === 'node', `start: ${started.text.slice(0, 300)}`);
  await waitReady(NODE_PATH, operator.token);
  const st = await callTool(s, 'aimeat_compliance_report', { approvals_export: 'status' });
  assert(!st.isError && st.data.export.state === 'ready' && !('url' in st.data.export.files[0]), `state: ${st.text.slice(0, 300)}`);
  const notOp = await makeAgent(BASE, alice, ['compliance:read', 'compliance:write', 'wallet:read']);
  const s2 = await openSession(BASE, notOp.token, 'e2e-approvals-export-not-operator');
  const refused = await callTool(s2, 'aimeat_compliance_report', { approvals_export: 'start' });
  assert(refused.isError, `alice's agent is refused: ${refused.text.slice(0, 200)}`);
});

await test('11. A decision-log row trimmed at the cap is still in the export, read from the archive', async () => {
  const root = `organism.${orgId}.w.${WS}`;
  await call('/v1/memory', alice.token, { body: { key: `organism.${orgId}.meta.workspaces`, value: { workspaces: [{ id: WS, name: 'WS', createdAt: new Date().toISOString(), createdBy: alice.name }] }, visibility: 'private' } });
  const manifest = { manifestVersion: '1.0', id: orgId, name: 'WS', kind: 'project', status: 'active', objectTypes: [{ name: 'note', schemaRef: 'schema:note@1', namespace: NS, backing: 'memory', writeRole: 'member', cardinality: 'many', mode: 'records' }] };
  const mr = await call('/v1/memory', alice.token, { body: { key: `${root}.meta.manifest`, value: manifest, visibility: 'private' } });
  assert(mr.status === 201 || mr.status === 200, `manifest ${mr.status} ${short(mr.body)}`);
  // One publish writes one decision row; more of them than the cap holds trims the oldest, the gate's row first.
  const publishes = LOG_CAP + 10;
  for (let i = 0; i < publishes; i++) {
    const w = await call('/v1/memory', alice.token, { body: { key: `${root}.${NS}.n${i}.draft`, value: { id: `n${i}`, title: `Note ${i}` }, visibility: 'private' } });
    assert(w.status === 201 || w.status === 200, `draft ${i}: ${w.status}`);
    const p = await call(`/v1/organisms/${orgId}/workspace/records/publish`, alice.token, { body: { ws: WS, namespace: NS, instances: [`n${i}`] } });
    assert(p.status === 200, `publish ${i}: ${p.status} ${short(p.body)}`);
  }
  const live = await call(`/v1/memory?owner_scope=true&count=true&prefix=${encodeURIComponent(`organism.${orgId}.meta.decisions.`)}`, alice.token);
  assert(live.status === 200 && live.body.data.count <= LOG_CAP, `the log is trimmed to its cap: ${short(live.body)}`);

  const { files } = await exportOf(orgPath(), alice.token);
  const log = csvRows(files.get('organism-decision-log.csv'));
  const gate = log.find(r => r.subject === approvalId);
  assert(gate?.from_archive === 'yes' && gate.verdict === 'approved', `the trimmed gate row comes from the archive: ${short(gate)}`);
  const published = log.filter(r => r.verdict === 'published');
  assert(published.length === publishes, `every publish is a row, trimmed or not: ${published.length} of ${publishes}`);
  assert(published.some(r => r.from_archive === 'yes') && published.some(r => r.from_archive === ''), 'some from the archive, some from the log');
  assert(new Set(log.map(r => r.ref)).size === log.length, 'no row twice');
});

await test('12. An export limited to five rows says what it left out and how to ask for it; the next one holds older rows only', async () => {
  const first = await exportOf(orgPath(), alice.token, { max_rows: 5 });
  const v = first.view;
  assert(v.max_rows === 5 && v.rows >= 1 && v.rows <= 5, `at most five rows: ${short(v)}`);
  assert(typeof v.limit_reached === 'string' && v.limit_reached.includes('at most 5 rows') && v.limit_reached.includes(v.next.to), `the limit answers plainly: ${short(v.limit_reached)}`);
  assert(first.files.get('summary.md')!.toString('utf8').includes(v.next.to), 'the summary in the export says the same');
  const firstRows = [...first.files.entries()].filter(([n]) => n.endsWith('.csv')).flatMap(([, b]) => csvRows(b));
  assert(firstRows.length === v.rows && firstRows.every(r => r.at >= v.next.to), `the kept rows are the newest: ${v.rows}`);

  const next = await exportOf(orgPath(), alice.token, { to: v.next.to });
  const nextRows = [...next.files.entries()].filter(([n]) => n.endsWith('.csv')).flatMap(([, b]) => csvRows(b));
  assert(nextRows.length >= LOG_CAP && nextRows.every(r => r.at < v.next.to), `older rows only: ${nextRows.length}`);
  assert(next.view.limit_reached === undefined, 'nothing was left out of the second');
  const seen = new Set(firstRows.map(r => `${r.source} ${r.ref}`));
  assert(!nextRows.some(r => seen.has(`${r.source} ${r.ref}`)), 'no row is in both');

  const over = await call(orgPath(), alice.token, { body: { max_rows: 100_000_000 } });
  expectRefusal(over, 400, 'INVALID_INPUT');
  expectRefusal(await call(orgPath(), alice.token, { body: { from: '2026-12-02T00:00:00Z', to: '2026-12-01T00:00:00Z' } }), 400, 'INVALID_INPUT');
});

await test('12b. What a page reads on each reach: the current export, the earlier ones with their checks, the limits', async () => {
  const own = await call(ownPath(), alice.token);
  assert(own.status === 200 && own.body.data.current?.state === 'ready' && own.body.data.limits?.max_rows > 0, `own: ${own.status} ${short(own.body)}`);
  const org = await call(orgPath(), alice.token);
  assert(org.status === 200 && org.body.data.current?.reach === 'organism', `organism: ${org.status} ${short(org.body)}`);
  const earlier = org.body.data.earlier as Array<{ attestation: string; verify_url: string; organism?: string }>;
  assert(earlier.length >= 1 && earlier.every(p => p.verify_url.endsWith(`/v1/attestations/${p.attestation}`)), `the earlier exports with their checks: ${short(earlier)}`);
  const log = org.body.data.decision_log;
  assert(log.cap === LOG_CAP && log.rows <= LOG_CAP && log.archive_records >= 1, `how the decision log is kept: ${short(log)}`);
  const node = await call(NODE_PATH, operator.token);
  assert(node.status === 200 && (node.body.data.organisms as Array<{ id: string }>).some(o => o.id === orgId), `the organisms to narrow to: ${short(node.body.data?.organisms)}`);
});

await test('12c. Another owner, a plain member and an owner who does not run the node are refused the page read', async () => {
  const theirs = await call(ownPath(), carol.token);
  assert(theirs.status === 403 && codeOf(theirs) === 'ACCESS_DENIED', `carol on alice's: ${theirs.status} ${short(theirs.body)}`);
  const member = await call(orgPath(), bob.token);
  assert(member.status === 403 && codeOf(member) === 'ACCESS_DENIED', `a member on the organism's: ${member.status} ${short(member.body)}`);
  const node = await call(NODE_PATH, alice.token);
  assert(node.status === 403, `alice on the node's: ${node.status}`);
  expectRefusal(await call(ownPath(), null), 401);
});

await test('12d. The operator narrows the whole node\'s export to one organism, on REST and over MCP; another reach is refused organism_id', async () => {
  const { view, files } = await exportOf(NODE_PATH, operator.token, { organism_id: orgId });
  assert(view.reach === 'node' && view.organism_id === orgId, `narrowed: ${short(view)}`);
  const rows = csvRows(files.get('organism-approvals.csv'));
  assert(rows.length >= 1 && rows.every(r => r.place === orgId), `only the organism's rows: ${short(rows.map(r => r.place))}`);
  expectRefusal(await call(NODE_PATH, operator.token, { body: { organism_id: 'no-such-organism' } }), 404, 'NOT_FOUND');
  expectRefusal(await call(ownPath(), alice.token, { body: { organism_id: orgId } }), 400, 'INVALID_INPUT');
  const opAgent = await makeAgent(BASE, operator, ['compliance:read', 'compliance:write', 'wallet:read']);
  const s = await openSession(BASE, opAgent.token, 'e2e-approvals-export-narrow');
  const started = await callTool(s, 'aimeat_compliance_report', { approvals_export: 'start', organism_id: orgId });
  assert(!started.isError && started.data.export.reach === 'node' && started.data.export.organism_id === orgId, `over MCP: ${started.text.slice(0, 300)}`);
  await waitReady(NODE_PATH, operator.token);
});

await test('13. An export is removed on request, and its link then answers 404', async () => {
  const cur = await call(`${orgPath()}/current`, alice.token);
  const url = onNode(cur.body.data.export.files[0].url);
  const del = await call(`${orgPath()}/current`, alice.token, { method: 'DELETE' });
  assert(del.status === 200 && del.body.data.export.state === 'cancelled', `removed: ${del.status} ${short(del.body)}`);
  assert((await fetch(url)).status === 404, 'the link is dead');
  expectRefusal(await call(`${orgPath()}/current`, alice.token, { method: 'DELETE' }), 404, 'NO_EXPORT');
});

await test('14. An answer to a workflow question is a row of the own export: who answered, whose run asked, and the words, and carol\'s export has none of it', async () => {
  const def = {
    title: { en_US: 'Plan review' }, description: { en_US: 'One question' }, trigger: { kind: 'manual' }, vars: [], on_step_fail: 'inspect',
    steps: [{ id: 'review', description: { en_US: 'Is the plan right?' }, required_to_function: 'none', action: { kind: 'human-input', question: { prompt: 'Is the plan right?', options: [{ id: 'yes', label: 'Yes' }, { id: 'no', label: 'No' }], allowOther: true } } }],
  };
  const put = await call('/v1/workflows/plan-review', alice.token, { method: 'PUT', body: def });
  assert(put.status === 200, `workflow ${put.status} ${short(put.body)}`);
  const run = await call('/v1/workflows/plan-review/run', alice.token, { body: { mode: 'full' } });
  assert(run.status === 200, `run ${run.status} ${short(run.body)}`);
  const runId = run.body.data.runId as string;
  const words = 'After the second check';
  const answered = await call(`/v1/workflows/plan-review/runs/${runId}/steps/review/answer`, alice.token, { body: { picks: ['yes'], other: words } });
  assert(answered.status === 200, `answer ${answered.status} ${short(answered.body)}`);

  const { view, files } = await exportOf(ownPath(), alice.token);
  const rows = csvRows(files.get('workflow-answers.csv')).filter(r => r.ref === `plan-review/${runId}/review`);
  assert(rows.length === 1 && view.by_source['workflow-answers'] >= 1, `one row for the one answer: ${short(rows)}`);
  assert(rows[0]!.verdict === 'answered:yes' && rows[0]!.decided_by === alice.ghii && rows[0]!.reason === words, `who answered, and what: ${short(rows[0])}`);
  assert(rows[0]!.asked_by === alice.ghii, `the principal the run acts for asked: ${short(rows[0])}`);

  const theirs = await exportOf(`/v1/owners/${carol.name}/approvals-export`, carol.token);
  assert(!theirs.files.get('workflow-answers.csv')!.toString('utf8').includes(runId), 'carol\'s own export does not hold alice\'s answer');
});

finish();
