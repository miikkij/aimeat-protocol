/**
 * @file e2e-ai-provenance-connector.ts
 * @description E2E for the CONNECTOR's tool surfaces (TARGET-058 Phase 11): a declaration made
 *   through `aimeat connect serve` reaches the node, or the caller is told it did not.
 *
 *   WHY THIS SUITE EXISTS. Phase 4 wired provenance into `src/mcp/` — the surface a claude.ai
 *   connector talks to. It did not wire `src/cli/connect/`, which is what `aimeat connect serve`
 *   exposes and what every crewaimeat crew calls through. The catalog advertised `ai_provenance` on
 *   fourteen write tools; the connector's zod shapes did not carry it, so the block was STRIPPED as
 *   an unknown key before the body was posted. A crew declared `level: original,
 *   human_involvement: full-human`, got `ok: true`, and the node stored `ai-generated` / `none`.
 *   Found by probing the live node on 2026-08-01, reproduced here.
 *
 *   THE FAILURE THIS PROGRAMME EXISTS TO HUNT is a caller declaring, getting ok:true, and the
 *   declaration vanishing with no error. Every test below is written so that unwiring the thing it
 *   protects makes it fail.
 *
 *   IT DRIVES THE REAL DAEMON. Nothing here calls a connector function directly: the suite spawns
 *   `aimeat connect serve --http` against a temp AIMEAT_HOME and talks to it over MCP
 *   (Streamable HTTP, /v1/mcp) and over the shell-callable dispatch (/local/call/:tool), because
 *   those two surfaces are what was broken and they are separate code paths.
 * @structure owner + two agents (one with provenance:write, one without) · daemon · schema · declare ·
 *   bogus level · spoofed principal · attach-by-id · non-carrying tool · shell path · patch · scope gate
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=ai-provenance-connector
 * @version-history
 *   2026-12-15 — A patch with ai_provenance over the connector MCP and the shell path stores the declared
 *     level on the merged record; without provenance:write it is refused and the record is unchanged.
 *   2026-11-15 — Audit L018: a catalog tool declaring ai_provenance that the connector does not expose fails the test.
 *   2026-10-20 — Imports the MCP SDK v2 packages (@modelcontextprotocol/server, /node, /client) in place of @modelcontextprotocol/sdk, through the official codemod (SDK v2 migration step 4b).
 *   v1.1.0 — 2026-10-08 — Phase 5 flips: POST /v1/boards/:id/posts records a declaration (aiprov D5),
 *     so aimeat_board_post through the connector stores the crew's level and human involvement
 *     instead of answering recorded:false. The case had asserted the gap this change closes.
 *   v1.0.1 — 2026-09-24 — Every call to the daemon and both MCP sessions carry the secret from
 *     serve.json, which the daemon now requires (secaudit 2026-09, A9-1).
 *   v1.0.0 — 2026-08-01 — TARGET-058 Phase 11.
 */
import * as ed from '@noble/ed25519';
import { nodeEntryArgs } from './helpers/node-entry.js';
import { createHash } from 'node:crypto';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, writeFileSync, existsSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { stringify as yamlStringify } from 'yaml';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { registerOwner } from './helpers/owner-login.js';

ed.hashes.sha512 = (m: Uint8Array) => new Uint8Array(createHash('sha512').update(m).digest());

const BASE = process.env.E2E_BASE ?? 'http://localhost:40251';
const NODE_ID = process.env.E2E_NODE_ID ?? 'aimeat-local-001-dev';

let passed = 0;
let failed = 0;

async function test(name: string, fn: () => Promise<void>) {
  try { await fn(); passed++; console.log(`  ✅ ${name}`); }
  catch (err: any) { failed++; console.error(`  ❌ ${name}: ${err.message}`); }
}
function assert(cond: boolean, msg: string) { if (!cond) throw new Error(msg); }
function sleep(ms: number) { return new Promise(r => setTimeout(r, ms)); }

/** The daemon's secret from serve.json, sent on every call to it (never to the node). */
let daemonSecret = '';
const LOOPBACK = /^http:\/\/127\.0\.0\.1:\d+$/;
function daemonAuth(): Record<string, string> {
  return daemonSecret ? { Authorization: `Bearer ${daemonSecret}` } : {};
}

async function json(base: string, path: string, opts: RequestInit = {}): Promise<{ status: number; body: any }> {
  const auth = LOOPBACK.test(base) ? daemonAuth() : {};
  const res = await fetch(`${base}${path}`, { ...opts, headers: { 'Content-Type': 'application/json', ...auth, ...opts.headers } });
  const ct = res.headers.get('content-type') ?? '';
  const body = res.status === 204 ? null : ct.includes('json') ? await res.json() : { _raw: await res.text() };
  return { status: res.status, body };
}
async function signMsg(privB64: string, message: string): Promise<string> {
  const sig = await ed.signAsync(new TextEncoder().encode(message), Buffer.from(privB64, 'base64'));
  return Buffer.from(sig).toString('base64');
}
async function getAuthToken(gaii: string, priv: string): Promise<string> {
  const ts = new Date().toISOString();
  const signature = await signMsg(priv, gaii + ts);
  const payload = { gaii, timestamp: ts, signature };
  const { body } = await json(BASE, '/v1/auth/token', { method: 'POST', body: JSON.stringify(payload) });
  assert(body.ok === true, `token: ${JSON.stringify(body.error)}`);
  return body.data.token;
}

/** Lay down a connector home dir: stored token + per-agent config. */
function writeConnectorHome(home: string, agents: Array<{ agent: string; owner: string; token: string; primary: boolean }>, nodeUrl: string): void {
  mkdirSync(join(home, 'tokens'), { recursive: true });
  for (const a of agents) {
    mkdirSync(join(home, 'agents', a.agent), { recursive: true });
    writeFileSync(join(home, 'tokens', `${a.agent}@${a.owner}.token`), a.token, 'utf-8');
    writeFileSync(
      join(home, 'agents', a.agent, 'config.yaml'),
      yamlStringify({ agent: a.agent, owner: a.owner, node_url: nodeUrl, primary: a.primary }),
      'utf-8',
    );
  }
}

function spawnDaemon(home: string): { child: ChildProcess; output: () => string } {
  let buf = '';
  const child = spawn('node', [...nodeEntryArgs(), 'connect', 'serve', '--http'], {
    cwd: process.cwd(),
    env: { ...process.env, AIMEAT_HOME: home },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout?.on('data', (d) => { buf += d.toString(); });
  child.stderr?.on('data', (d) => { buf += d.toString(); });
  return { child, output: () => buf };
}

async function waitForDiscovery(home: string, timeoutMs = 40_000): Promise<any> {
  const file = join(home, 'serve.json');
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (existsSync(file)) {
      try { return JSON.parse(readFileSync(file, 'utf-8')); } catch { /* mid-write */ }
    }
    await sleep(150);
  }
  throw new Error(`serve.json did not appear in ${home} within ${timeoutMs}ms`);
}

/**
 * Call a connector MCP tool and return the parsed JSON payload its text content carries.
 *
 * A schema violation is a PROTOCOL error (the SDK throws McpError before the handler runs) while a
 * handler throwing comes back as `isError: true`. Both mean "the call was refused", and a test that
 * only understood one of them would report a refusal as a crash.
 */
async function mcpCall(client: Client, name: string, args: Record<string, unknown>): Promise<{ isError: boolean; payload: any; raw: string }> {
  let r: any;
  try { r = await client.callTool({ name, arguments: args }); }
  catch (err: any) { return { isError: true, payload: null, raw: String(err?.message ?? err) }; }
  const raw = (r.content ?? []).map((c: any) => c.text ?? '').join('\n');
  let payload: any = null;
  try { payload = JSON.parse(raw); } catch { /* not JSON */ }
  return { isError: r.isError === true, payload, raw };
}

/** The stored provenance for one of this agent's memory keys, resolved through the node's own API. */
async function storedProvenanceFor(token: string, key: string): Promise<{ id: string | null; record: any }> {
  const read = await json(BASE, `/v1/memory/${encodeURIComponent(key)}`, { headers: { Authorization: `Bearer ${token}` } });
  assert(read.status === 200, `memory read ${key}: ${read.status} ${JSON.stringify(read.body?.error ?? {})}`);
  const id: string | null = read.body?.data?.ai_provenance_id ?? null;
  if (!id) return { id: null, record: null };
  const prov = await json(BASE, `/v1/provenance/${encodeURIComponent(id)}`, { headers: { Authorization: `Bearer ${token}` } });
  assert(prov.status === 200, `provenance read ${id}: ${prov.status}`);
  return { id, record: prov.body?.data?.provenance ?? null };
}

// ─── State ───
const stamp = Date.now();
const home = resolve(process.cwd(), `test/.tmp-prov-connector-${stamp}`);
const declarer = 'provbot';        // scopes: *  → may declare
const mute = 'mutebot';            // scopes: memory:write only → may NOT declare
let ownerName = '';
let declarerToken = '';
let muteToken = '';
let declarerGaii = '';
let daemon: { child: ChildProcess; output: () => string } | null = null;
let loopbackBase = '';
let mcp: Client | null = null;

console.log('\n=== AIMEAT Connector AI-Provenance E2E (TARGET-058 Phase 11) ===\n');

console.log('Setup — owner, two agents, connector home, daemon');

await test('Register owner + a declaring agent + an agent without provenance:write', async () => {
  ownerName = `provconn${stamp}`;
  const ownerToken = (await registerOwner(BASE, ownerName)).token;

  const a1 = await json(BASE, '/v1/agents', {
    method: 'POST', headers: { Authorization: `Bearer ${ownerToken}` },
    body: JSON.stringify({ name: declarer, owner: ownerName, capabilities: ['memory'], scopes: ['*'] }),
  });
  assert(a1.status === 201, `declarer status ${a1.status}: ${JSON.stringify(a1.body)}`);
  declarerGaii = a1.body.data.agent.gaii;
  declarerToken = await getAuthToken(declarerGaii, a1.body.data.private_key);

  const a2 = await json(BASE, '/v1/agents', {
    method: 'POST', headers: { Authorization: `Bearer ${ownerToken}` },
    body: JSON.stringify({ name: mute, owner: ownerName, capabilities: ['memory'], scopes: ['memory:write', 'memory:read'] }),
  });
  assert(a2.status === 201, `mute status ${a2.status}: ${JSON.stringify(a2.body)}`);
  muteToken = await getAuthToken(a2.body.data.agent.gaii, a2.body.data.private_key);

  writeConnectorHome(home, [
    { agent: declarer, owner: ownerName, token: declarerToken, primary: true },
    { agent: mute, owner: ownerName, token: muteToken, primary: false },
  ], BASE);
});

await test('`aimeat connect serve --http` starts and both agents register', async () => {
  daemon = spawnDaemon(home);
  const disc = await waitForDiscovery(home).catch((err) => {
    throw new Error(`${err.message}\n--- daemon output ---\n${daemon!.output()}`);
  });
  assert(disc.agents.length === 2, `agents: ${JSON.stringify(disc.agents)}`);
  loopbackBase = `http://127.0.0.1:${disc.port}`;
  daemonSecret = String(disc.secret ?? '');
  mcp = new Client({ name: 'prov-connector-e2e', version: '1.0.0' });
  await mcp.connect(new StreamableHTTPClientTransport(new URL(`${loopbackBase}/v1/mcp`), {
    requestInit: { headers: daemonAuth() },
  }));
});

// ─── 1. The schema the crews actually read ───
console.log('\nPhase 1 — The parameter exists on the surface crews call through');

await test('CONNECTOR MCP: aimeat_memory_write advertises ai_provenance and ai_provenance_id', async () => {
  const tools = await mcp!.listTools();
  const t = tools.tools.find(x => x.name === 'aimeat_memory_write');
  assert(!!t, 'aimeat_memory_write is not on the connector surface');
  const props = (t!.inputSchema as any)?.properties ?? {};
  assert('ai_provenance' in props,
    `ai_provenance is absent from the connector schema, so a declaration is STRIPPED before the body is posted. Properties: ${Object.keys(props).join(', ')}`);
  assert('ai_provenance_id' in props, `ai_provenance_id absent. Properties: ${Object.keys(props).join(', ')}`);
});

await test('CONNECTOR MCP: every catalog tool that declares ai_provenance carries it here too', async () => {
  const { CLI_FALLBACK_TOOL_DEFINITIONS } = await import('../src/tool-catalog/definitions.js');
  const expected = CLI_FALLBACK_TOOL_DEFINITIONS
    .filter(d => d.input && 'ai_provenance' in d.input)
    .map(d => d.name);
  assert(expected.length > 0, 'the catalog declares ai_provenance on no tool at all — check the catalog, not the connector');
  const tools = await mcp!.listTools();
  const byName = new Map(tools.tools.map(t => [t.name, t]));
  // A tool the connector does not expose at all is a crew losing the surface it declares through.
  const absent = expected.filter(n => !byName.has(n));
  assert(absent.length === 0, `${absent.length} catalog tool(s) declaring ai_provenance are not on the connector: ${absent.join(', ')}`);
  const missing = expected.filter(n => !('ai_provenance' in ((byName.get(n)!.inputSchema as any)?.properties ?? {})));
  assert(missing.length === 0,
    `${missing.length} connector tool(s) advertise ai_provenance in the catalog but drop it from their schema: ${missing.join(', ')}`);
});

// ─── 2. The crewaimeat probe, reproduced ───
console.log('\nPhase 2 — A declared write arrives as declared');

await test('THE PROBE: level=original / human_involvement=full-human is STORED, not defaulted', async () => {
  const key = 'crew.relayed.human.text';
  const r = await mcpCall(mcp!, 'aimeat_memory_write', {
    key,
    value: { brief: 'A person typed this and the crew is only relaying it.' },
    visibility: 'private',
    ai_provenance: { level: 'original', human_involvement: 'full-human', notes: 'Pasted brief from the operator.' },
  });
  assert(!r.isError, `write failed: ${r.raw}`);

  const { id, record } = await storedProvenanceFor(declarerToken, key);
  assert(id !== null, 'the write stored NO provenance id at all');
  assert(record.level === 'original',
    `stored level is "${record.level}", not "original" — the declaration did not survive the connector hop. Stored record: ${JSON.stringify(record)}`);
  assert(record.humanInvolvement === 'full-human',
    `stored humanInvolvement is "${record.humanInvolvement}", not "full-human". Stored record: ${JSON.stringify(record)}`);
});

await test('THE PROBE, echoed: the tool result states what was actually recorded', async () => {
  const key = 'crew.relayed.human.text.echo';
  const r = await mcpCall(mcp!, 'aimeat_memory_write', {
    key,
    value: { brief: 'Another operator paste.' },
    visibility: 'private',
    ai_provenance: { level: 'original', human_involvement: 'full-human' },
  });
  assert(!r.isError, `write failed: ${r.raw}`);
  const echo = r.payload?.ai_provenance;
  assert(!!echo, `the result carries no ai_provenance echo, so a caller cannot see whether its block survived. Result: ${r.raw.slice(0, 600)}`);
  assert(echo.recorded === true, `echo says recorded=${echo.recorded}: ${JSON.stringify(echo)}`);
  assert(echo.level === 'original' && echo.human_involvement === 'full-human',
    `echo disagrees with what was declared: ${JSON.stringify(echo)}`);
  // Shaped like the READ surfaces ({ id, record, record_url }) so aimeat-crewai's read_provenance()
  // — which keys off record.spec — works on a write result without a second parser.
  assert(echo.record?.spec === 'aimeat.provenance/v1',
    `the echo carries no aimeat.provenance/v1 record, so read_provenance() reads it as UNSTATED: ${JSON.stringify(echo)}`);
  assert(typeof echo.record_url === 'string' && echo.record_url.includes('/v1/provenance/'),
    `no resolvable record_url in the echo: ${JSON.stringify(echo)}`);
});

await test('model AND provider both survive the connector — "who ran it" is not lost', async () => {
  // Reported from the crewaimeat side: the declared write returned recorded:true and stored `model`,
  // while `generator` came back {principal, model, nodeId} with no provider. The field existed in the
  // schema and was typed here; toDeclareBody dropped it on the last line before the POST, and a
  // dropped optional field raises no error anywhere. Both questions — which model wrote it, and who
  // served it — must reach the stored record, and neither may overwrite the other in `generator`.
  const key = 'crew.model.and.provider';
  const r = await mcpCall(mcp!, 'aimeat_memory_write', {
    key,
    value: { x: 3 },
    ai_provenance: {
      level: 'ai-generated',
      human_involvement: 'none',
      model: 'nvidia/nemotron-nano-12b-v2-vl',
      provider: 'openrouter',
    },
  });
  assert(!r.isError, `write failed: ${r.raw}`);

  const { record } = await storedProvenanceFor(declarerToken, key);
  const generator = record.generator ?? {};
  assert(generator.model === 'nvidia/nemotron-nano-12b-v2-vl',
    `the declared model did not reach the record: ${JSON.stringify(generator)}`);
  assert(generator.provider === 'openrouter',
    `the declared provider was DROPPED between the connector and the record: ${JSON.stringify(generator)}`);
  // The node still owns identity: it fills these in and a caller cannot state them.
  assert(generator.principal === declarerGaii, `wrong principal: ${JSON.stringify(generator)}`);
  assert(generator.nodeId === NODE_ID, `wrong nodeId: ${JSON.stringify(generator)}`);
});

// ─── 3. A bogus declaration is refused, not defaulted ───
console.log('\nPhase 3 — A declaration that cannot be honoured never looks like one that was');

await test('A bogus level is REFUSED (not silently defaulted to the node stamp)', async () => {
  const key = 'crew.bogus.level';
  const r = await mcpCall(mcp!, 'aimeat_memory_write', {
    key,
    value: { x: 1 },
    ai_provenance: { level: 'hand-carved-by-elves', human_involvement: 'full-human' },
  });
  assert(r.isError, `the call SUCCEEDED with an invalid level — the block was stripped and the node stamped its default. Result: ${r.raw.slice(0, 600)}`);
  assert(/level/i.test(r.raw), `the refusal does not name the offending field: ${r.raw.slice(0, 400)}`);
  const read = await json(BASE, `/v1/memory/${encodeURIComponent(key)}`, { headers: { Authorization: `Bearer ${declarerToken}` } });
  assert(read.status === 404, `a refused declaration still wrote the record (status ${read.status})`);
});

await test('A spoofed principal inside the block is ignored AND the caller can see it was', async () => {
  const key = 'crew.spoofed.principal';
  const r = await mcpCall(mcp!, 'aimeat_memory_write', {
    key,
    value: { x: 2 },
    ai_provenance: {
      level: 'ai-generated',
      human_involvement: 'none',
      principal: `ghostwriter#victim@${NODE_ID}`,
      node_id: 'some-other-node',
    } as Record<string, unknown>,
  });
  assert(!r.isError, `write failed: ${r.raw}`);
  const echo = r.payload?.ai_provenance;
  assert(!!echo, `no echo, so the caller cannot tell its spoofed principal was discarded: ${r.raw.slice(0, 600)}`);
  assert(typeof echo.principal === 'string' && echo.principal === declarerGaii,
    `the echo does not show the REAL principal (${declarerGaii}); got ${JSON.stringify(echo.principal)}`);

  const { record } = await storedProvenanceFor(declarerToken, key);
  assert(record.generator?.principal === declarerGaii,
    `the node stored a spoofed principal: ${record.generator?.principal}`);
  assert(record.generator?.nodeId === NODE_ID, `the node stored a spoofed nodeId: ${record.generator?.nodeId}`);
});

// ─── 4. Attaching a record the node already minted ───
console.log('\nPhase 4 — ai_provenance_id travels too');

await test('ai_provenance_id minted over REST attaches through the connector write', async () => {
  const content = JSON.stringify({ draft: 'Written by a model, reviewed by a person.' });
  const dec = await json(BASE, '/v1/provenance', {
    method: 'POST',
    headers: { Authorization: `Bearer ${declarerToken}` },
    body: JSON.stringify({ level: 'assisted', humanInvolvement: 'editorial-control', content }),
  });
  assert(dec.status === 201, `declare: ${dec.status} ${JSON.stringify(dec.body?.error ?? {})}`);
  const mintedId = dec.body.data.id;

  const key = 'crew.attached.by.id';
  const r = await mcpCall(mcp!, 'aimeat_memory_write', {
    key, value: { draft: 'Written by a model, reviewed by a person.' }, ai_provenance_id: mintedId,
  });
  assert(!r.isError, `write failed: ${r.raw}`);
  const { id, record } = await storedProvenanceFor(declarerToken, key);
  assert(id === mintedId, `the record attached is ${id}, not the minted ${mintedId}`);
  assert(record.level === 'assisted' && record.humanInvolvement === 'editorial-control',
    `attached record reads ${JSON.stringify({ level: record.level, humanInvolvement: record.humanInvolvement })}`);
});

// ─── 4b. THE READ DIRECTION ───
// Reported by the crewaimeat developer on 2026-08-01: read_provenance() never returns anything for
// memory reads. Same class as the write-side strip, pointing the other way — the node serves the
// record on the ENVELOPE carrier (`meta.provenance`, the one carrier 22-frozen-vocabulary.md §A4
// froze), and the connector unwraps `resp.data` and throws the envelope away.
console.log('\nPhase 4b — Reading it back through the connector');

await test('CONNECTOR MCP: aimeat_memory_read returns the record, not just the id', async () => {
  const key = 'crew.read.back';
  const w = await mcpCall(mcp!, 'aimeat_memory_write', {
    key,
    value: { brief: 'A person wrote this; the crew relayed it.' },
    ai_provenance: { level: 'original', human_involvement: 'full-human' },
  });
  assert(!w.isError, `write failed: ${w.raw}`);

  const r = await mcpCall(mcp!, 'aimeat_memory_read', { key });
  assert(!r.isError, `read failed: ${r.raw}`);
  const block = r.payload?.ai_provenance;
  assert(!!block,
    `the read result carries no ai_provenance block, so a crew reading its own content back cannot `
    + `state how it was made. The node DOES send it (meta.provenance); the connector dropped it. `
    + `Result keys: ${Object.keys(r.payload ?? {}).join(', ')}`);
  assert(block.record?.spec === 'aimeat.provenance/v1',
    `no aimeat.provenance/v1 document in the block, so read_provenance() reads it as UNSTATED: ${JSON.stringify(block)}`);
  assert(block.record.level === 'original',
    `read back the wrong level: ${JSON.stringify(block.record)}`);
  assert(typeof block.id === 'string' && typeof block.record_url === 'string',
    `the block is not the { id, record, record_url } shape every other read surface uses: ${JSON.stringify(block)}`);
});

await test('SHELL: /local/call/aimeat_memory_read returns the record too', async () => {
  const key = 'crew.read.back.shell';
  const w = await json(loopbackBase, '/local/call/aimeat_memory_write', {
    method: 'POST',
    body: JSON.stringify({ key, value: { brief: 'Relayed.' }, ai_provenance: { level: 'original', human_involvement: 'full-human' } }),
  });
  assert(w.status === 200 && w.body.ok === true, `shell write: ${w.status} ${JSON.stringify(w.body)}`);

  const r = await json(loopbackBase, '/local/call/aimeat_memory_read', { method: 'POST', body: JSON.stringify({ key }) });
  assert(r.status === 200 && r.body.ok === true, `shell read: ${r.status} ${JSON.stringify(r.body)}`);
  const block = r.body.data?.ai_provenance;
  assert(!!block, `the shell read dropped the record: ${JSON.stringify(r.body.data)}`);
  assert(block.record?.spec === 'aimeat.provenance/v1' && block.record.level === 'original',
    `shell read block is wrong: ${JSON.stringify(block)}`);
});

// ─── 5. A board post's declaration reaches the node through the connector ───
// Until 2026-10-08 POST /v1/boards/:id/posts took no declaration, and this phase asserted the echo
// said recorded:false. The route records it now (aiprov D5), and names the record in its answer,
// so the case asserts the record the node STORED: the declaration's level and human involvement.
// The not-carried echo stays proven in test/unit/provenance-carry-attached-id.test.ts.
console.log('\nPhase 5 — A board post carries its declaration through the connector');

await test('aimeat_board_post through the connector records the declaration the crew made', async () => {
  // SHARED rather than public. A PUBLIC board is operator-gated (services/boards/write.ts), and this
  // probe has to be made by the DECLARER agent itself, because what it measures is what that agent's
  // own tool reports back. Swapping in an owner session to clear the gate would change the subject of
  // the test. The visibility is incidental here: the board exists so there is somewhere to post.
  // It read `public` and passed until audit H-2 stopped POST /v1/auth/token from copying the owner's
  // operator role onto agent JWTs, which is what had been clearing that gate.
  const boards = await json(BASE, '/v1/boards', {
    method: 'POST', headers: { Authorization: `Bearer ${declarerToken}` },
    body: JSON.stringify({ name: `provboard${stamp}`, description: 'Phase 11 probe board', visibility: 'shared' }),
  });
  assert(boards.status === 201, `board create: ${boards.status} ${JSON.stringify(boards.body?.error ?? {})}`);
  const boardId = boards.body.data.id ?? boards.body.data.board_id;

  const r = await mcpCall(mcp!, 'aimeat_board_post', {
    board_id: boardId,
    title: 'Relayed from a person',
    body: 'A human wrote this paragraph; the crew is only posting it.',
    ai_provenance: { level: 'original', human_involvement: 'full-human' },
  });
  assert(!r.isError, `board post failed: ${r.raw}`);
  const block = r.payload?.ai_provenance;
  assert(!!block, `the declaration vanished silently on aimeat_board_post — no record in the result: ${r.raw.slice(0, 600)}`);
  assert(block.record?.level === 'original' && block.record?.humanInvolvement === 'full-human',
    `the node stored something other than the declaration: ${JSON.stringify(block)}`);
  assert(r.payload?.ai_provenance_id === block.id, `the answer names the record: ${JSON.stringify(r.payload)}`);
});

// ─── 6. The shell-callable surface is the same code path's twin ───
console.log('\nPhase 6 — The shell-callable surface (/local/call, `aimeat connect call`)');

await test('SHELL: /local/call/aimeat_memory_write honours a declaration too', async () => {
  const key = 'crew.shell.declared';
  const w = await json(loopbackBase, '/local/call/aimeat_memory_write', {
    method: 'POST',
    body: JSON.stringify({
      key, value: { brief: 'Relayed through the shell path.' },
      ai_provenance: { level: 'original', human_involvement: 'full-human' },
    }),
  });
  assert(w.status === 200 && w.body.ok === true, `shell write: ${w.status} ${JSON.stringify(w.body)}`);
  const { id, record } = await storedProvenanceFor(declarerToken, key);
  assert(id !== null, 'the shell write stored NO provenance id');
  assert(record.level === 'original' && record.humanInvolvement === 'full-human',
    `the shell path dropped the declaration: ${JSON.stringify({ level: record.level, humanInvolvement: record.humanInvolvement })}`);
});

// ─── 6b. A patch carries the declaration too (sixth chat walk, 2026-12-15) ───
// A chat that relayed a person's facts with `patch` and `ai_provenance` was refused, then left the
// block out, and the merged record was stamped model-written. The declaration now describes the merged value.

await test('PATCH over CONNECTOR MCP: a declared patch stores the declared level on the merged record', async () => {
  const key = 'crew.patch.declared.mcp';
  const w = await mcpCall(mcp!, 'aimeat_memory_write', { key, value: { job: 'paint', when: 'monday' } });
  assert(!w.isError, `seed write failed: ${w.raw.slice(0, 400)}`);
  const r = await mcpCall(mcp!, 'aimeat_memory_write', {
    key, patch: { when: 'tuesday', phone: '040 123' },
    ai_provenance: { level: 'original', human_involvement: 'full-human' },
  });
  assert(!r.isError, `the declared patch was refused: ${r.raw.slice(0, 600)}`);
  assert(r.payload?.ai_provenance?.recorded === true && r.payload.ai_provenance.level === 'original',
    `the answer does not say the declaration was recorded: ${r.raw.slice(0, 600)}`);
  const read = await json(BASE, `/v1/memory/${encodeURIComponent(key)}`, { headers: { Authorization: `Bearer ${declarerToken}` } });
  assert(read.body?.data?.value?.when === 'tuesday' && read.body.data.value.job === 'paint', `the merge did not land: ${JSON.stringify(read.body?.data?.value)}`);
  const { record } = await storedProvenanceFor(declarerToken, key);
  assert(record?.level === 'original' && record?.humanInvolvement === 'full-human',
    `the merged record is not stamped as declared: ${JSON.stringify({ level: record?.level, humanInvolvement: record?.humanInvolvement })}`);
});

await test('PATCH over SHELL: /local/call/aimeat_memory_write sends a patch\'s declaration to the route', async () => {
  const key = 'crew.patch.declared.shell';
  const seed = await json(loopbackBase, '/local/call/aimeat_memory_write', { method: 'POST', body: JSON.stringify({ key, value: { job: 'roof' } }) });
  assert(seed.status === 200 && seed.body.ok === true, `seed: ${seed.status} ${JSON.stringify(seed.body)}`);
  const w = await json(loopbackBase, '/local/call/aimeat_memory_write', {
    method: 'POST',
    body: JSON.stringify({ key, patch: { size: '120 m2' }, ai_provenance: { level: 'assisted', human_involvement: 'editorial-control' } }),
  });
  assert(w.status === 200 && w.body.ok === true, `shell patch: ${w.status} ${JSON.stringify(w.body)}`);
  const { record } = await storedProvenanceFor(declarerToken, key);
  assert(record?.level === 'assisted' && record?.humanInvolvement === 'editorial-control',
    `the shell path dropped the patch's declaration: ${JSON.stringify({ level: record?.level, humanInvolvement: record?.humanInvolvement })}`);
});

// ─── 7. The scope gate is not bypassed by going through the connector ───
console.log('\nPhase 7 — MCP is not a way around the REST scope gate');

// The mute agent needs its OWN MCP session. A connector MCP session is scoped to one identity,
// chosen at connect time from the X-Aimeat-Agent header and defaulting to the primary — the session
// registry holds exactly that one agent "so `resolve()` inside every tool module has exactly one
// answer and cannot refuse" (mcp/local-server.ts). So `agent_name` selects nothing across identities
// any more, and these two tests had been asking the provbot session for mutebot and being told,
// correctly, that mutebot is not loaded in it. The daemon had both all along; its own log says
// "2 agent(s)".
let muteMcp: Client | undefined;

await test('a second MCP session binds to the OTHER identity through X-Aimeat-Agent', async () => {
  muteMcp = new Client({ name: 'prov-connector-e2e-mute', version: '1.0.0' });
  await muteMcp.connect(new StreamableHTTPClientTransport(new URL(`${loopbackBase}/v1/mcp`), {
    requestInit: { headers: { ...daemonAuth(), 'X-Aimeat-Agent': mute } },
  }));
  const tools = await muteMcp.listTools();
  assert(tools.tools.some(t => t.name === 'aimeat_memory_write'),
    'the mute session serves the same tool surface');
});

await test('CROSS-SCOPE → refused: an agent without provenance:write cannot declare through the connector', async () => {
  const r = await mcpCall(muteMcp!, 'aimeat_memory_write', {
    key: 'crew.unscoped.declaration',
    value: { x: 3 },
    ai_provenance: { level: 'original', human_involvement: 'full-human' },
  });
  assert(r.isError, `an agent without provenance:write DECLARED successfully: ${r.raw.slice(0, 600)}`);
  assert(/provenance:write/.test(r.raw), `the refusal does not name the missing scope: ${r.raw.slice(0, 400)}`);
});

await test('The same agent can still WRITE — only the declaration is gated', async () => {
  const key = 'crew.unscoped.plain';
  const r = await mcpCall(muteMcp!, 'aimeat_memory_write', { key, value: { x: 4 } });
  assert(!r.isError, `an undeclared write was refused: ${r.raw.slice(0, 400)}`);
  const { record } = await storedProvenanceFor(muteToken, key);
  assert(record?.level === 'ai-generated' && record?.humanInvolvement === 'none',
    `the node's own stamp is missing or wrong: ${JSON.stringify(record)}`);
});

await test('CROSS-SCOPE → refused: a declared PATCH without provenance:write changes nothing', async () => {
  const key = 'crew.unscoped.patch';
  const seed = await mcpCall(muteMcp!, 'aimeat_memory_write', { key, value: { a: 1 } });
  assert(!seed.isError, `seed: ${seed.raw.slice(0, 300)}`);
  const before = await json(BASE, `/v1/memory/${encodeURIComponent(key)}`, { headers: { Authorization: `Bearer ${muteToken}` } });
  const r = await mcpCall(muteMcp!, 'aimeat_memory_write', { key, patch: { a: 2 }, ai_provenance: { level: 'original' } });
  assert(r.isError && /provenance:write/.test(r.raw), `an agent without provenance:write declared on a patch: ${r.raw.slice(0, 400)}`);
  const after = await json(BASE, `/v1/memory/${encodeURIComponent(key)}`, { headers: { Authorization: `Bearer ${muteToken}` } });
  assert(after.body?.data?.version === before.body?.data?.version && after.body?.data?.value?.a === 1,
    `the refused patch wrote: ${JSON.stringify(after.body?.data)}`);
});

// A refusal from the connector that names an agent as "not loaded" is only readable next to what the
// daemon said while loading it. serve.json's agent list is written straight from the registry, so a
// suite that passes "both agents register" and then cannot address one of them has lost an entry
// somewhere in between — and the answer is in the daemon's own log, which was being buffered and
// thrown away on every failure but the discovery one.
if (failed > 0 && daemon) {
  console.log('\n--- daemon output (last 40 lines) ---');
  console.log(daemon.output().split('\n').slice(-40).join('\n'));
}

// ─── Teardown ───
if (muteMcp) { try { await muteMcp.close(); } catch { /* closing */ } }
if (mcp) { try { await mcp.close(); } catch { /* closing */ } }
if (daemon) {
  daemon.child.kill('SIGTERM');
  await sleep(1_500);
  if (daemon.child.exitCode === null) daemon.child.kill('SIGKILL');
}
try { rmSync(home, { recursive: true, force: true }); } catch { /* best effort */ }

console.log(`\n=== Results: ${passed} passed, ${failed} failed ===\n`);
process.exit(failed > 0 ? 1 : 0);
