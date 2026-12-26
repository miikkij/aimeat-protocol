/**
 * @file test/unit/serve-local-call-agent-name.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The REAL serve daemon (`runServeDaemon`) with two agents of alice, reporter (primary)
 *   and reader, in front of a stub node on loopback that records which credential each request
 *   carries:
 *     1. `POST /local/call/:tool` with `agent_name` in the body and no X-Aimeat-Agent makes the call as
 *        that agent; it ran as the primary agent (secaudit 2026-12 p75, F-445ad4b39d);
 *     2. a body agent_name that names another agent than the header is refused, and nothing is sent;
 *     3. the header alone and a tool that declares its own agent_name keep working;
 *     4. the daemon's exit listener removes serve.json (secaudit 2026-12 p74, lead 173).
 * @usage cd aimeat && pnpm exec vitest run test/unit/serve-local-call-agent-name.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (secaudit 2026-12 p75 F-445ad4b39d; p74 lead 173).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { stringify as yamlStringify } from 'yaml';

// THE HOME IS SET BEFORE THE CONNECTOR IS LOADED, so serve.json lands in a temp directory.
const home = mkdtempSync(join(tmpdir(), 'aimeat-local-call-'));
process.env.AIMEAT_HOME = home;
process.env.AIMEAT_LOG_TIMESTAMPS = '0';

const { runServeDaemon } = await import('../../src/cli/connect/mcp/local-server.js');
const { AgentRegistry } = await import('../../src/cli/connect/agent-registry.js');
const { AimeatClient } = await import('../../src/cli/connect/api-client.js');

const NODE_ID = 'aimeat-test-001-a';
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
const bearer = (agent: string) => `${b64({ alg: 'EdDSA' })}.${b64({ sub: `${agent}#alice@${NODE_ID}`, exp: 4_102_444_800 })}.sig-${agent}`;
const REPORTER = bearer('reporter');
const READER = bearer('reader');

interface Seen { method: string; path: string; auth: string; body: string }
const toNode: Seen[] = [];
const node: Server = createServer((req, res) => {
  let body = '';
  req.setEncoding('utf8');
  req.on('data', (c: string) => { body += c; });
  req.on('end', () => {
    toNode.push({ method: req.method ?? '', path: req.url ?? '', auth: String(req.headers.authorization ?? ''), body });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, data: {} }));
  });
});

// `/local/shutdown` ends in process.exit; held so the test process stays.
const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
const exitListenersBefore = new Set(process.listeners('exit'));

let port = 0;
let secret = '';

async function localCall(tool: string, body: unknown, headers: Record<string, string> = {}): Promise<{ status: number; body: { ok?: boolean; error?: { code?: string; message?: string } } }> {
  const r = await fetch(`http://127.0.0.1:${port}/local/call/${tool}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${secret}`, ...headers },
    body: JSON.stringify(body),
  });
  return { status: r.status, body: await r.json() as never };
}

/** The writes the stub node received for one key: the request the call made, never a poll. */
const writesFor = (key: string) => toNode.filter(s => s.method !== 'GET' && s.body.includes(key));

beforeAll(async () => {
  await new Promise<void>(resolve => node.listen(0, '127.0.0.1', resolve));
  const nodeUrl = `http://127.0.0.1:${(node.address() as AddressInfo).port}`;
  mkdirSync(join(home, 'tokens'), { recursive: true });
  const registry = new AgentRegistry();
  for (const [agent, token, primary] of [['reporter', REPORTER, true], ['reader', READER, false]] as const) {
    writeFileSync(join(home, 'tokens', `${agent}@alice.token`), token, 'utf-8');
    mkdirSync(join(home, 'agents', 'alice', agent), { recursive: true });
    writeFileSync(join(home, 'agents', 'alice', agent, 'config.yaml'), yamlStringify({ node_url: nodeUrl }), 'utf-8');
    registry.add({ gaii: `${agent}#alice@${NODE_ID}`, agent, owner: 'alice', client: new AimeatClient(nodeUrl, token), config: { node_url: nodeUrl, primary } as never });
  }
  await runServeDaemon({ registry, buildMcp: () => { throw new Error('no MCP session is opened in this test'); } });
  const doc = JSON.parse(readFileSync(join(home, 'serve.json'), 'utf8')) as { port: number; secret?: string };
  port = doc.port;
  secret = String(doc.secret);
}, 60_000);

afterAll(async () => {
  try { await fetch(`http://127.0.0.1:${port}/local/shutdown`, { method: 'POST', headers: { Authorization: `Bearer ${secret}` } }); } catch { /* gone */ }
  await new Promise(r => setTimeout(r, 300));
  exit.mockRestore();
  await new Promise<void>(resolve => node.close(() => resolve()));
  delete process.env.AIMEAT_HOME;
  delete process.env.AIMEAT_LOG_TIMESTAMPS;
  try { rmSync(home, { recursive: true, force: true }); } catch { /* temp dir */ }
});

describe('/local/call honours the body agent_name (F-445ad4b39d)', () => {
  it('agent_name "reader" with no header makes the call as reader, not as the primary reporter', async () => {
    const r = await localCall('aimeat_memory_write', { key: 'k.body-name', value: 'x', agent_name: 'reader' });
    expect(r.body.ok).toBe(true);
    const sent = writesFor('k.body-name');
    expect(sent.length).toBeGreaterThan(0);
    expect(sent.every(s => s.auth === `Bearer ${READER}`)).toBe(true);
  });

  it('agent_name naming another agent than X-Aimeat-Agent is refused, and nothing is sent', async () => {
    const r = await localCall('aimeat_memory_write', { key: 'k.mismatch', value: 'x', agent_name: 'reader' }, { 'X-Aimeat-Agent': 'reporter' });
    expect(r.status).toBe(400);
    expect(r.body.error?.message).toContain('agent_name');
    expect(writesFor('k.mismatch')).toEqual([]);
  });

  it('use kept: the header alone picks the agent, as before', async () => {
    const r = await localCall('aimeat_memory_write', { key: 'k.header', value: 'x' }, { 'X-Aimeat-Agent': 'reader' });
    expect(r.body.ok).toBe(true);
    expect(writesFor('k.header').every(s => s.auth === `Bearer ${READER}`)).toBe(true);
  });

  it('use kept: with neither, the primary agent makes the call', async () => {
    const r = await localCall('aimeat_memory_write', { key: 'k.none', value: 'x' });
    expect(r.body.ok).toBe(true);
    const sent = writesFor('k.none');
    expect(sent.length).toBeGreaterThan(0);
    expect(sent.every(s => s.auth === `Bearer ${REPORTER}`)).toBe(true);
  });

  it('use kept: the same agent in the header and in agent_name runs as that agent', async () => {
    const r = await localCall('aimeat_memory_write', { key: 'k.same', value: 'x', agent_name: 'reader' }, { 'X-Aimeat-Agent': `reader#alice@${NODE_ID}` });
    expect(r.body.ok).toBe(true);
    expect(writesFor('k.same').every(s => s.auth === `Bearer ${READER}`)).toBe(true);
  });

  it('use kept: a tool whose own input is agent_name (whose offer) does not route by it', async () => {
    const r = await localCall('aimeat_offer_price_set', { agent_name: 'some-other-agent', offer_id: 'k-offer', visibility: 'public' }, { 'X-Aimeat-Agent': 'reporter' });
    // The field is the tool's: no refusal for a name this daemon does not serve, and the call reaches
    // the node as the agent the header names.
    expect(r.body.error?.code).not.toBe('UNKNOWN_AGENT');
    // The handler reads the offers document of the agent the field names first.
    const sent = toNode.filter(s => s.path.includes('/v1/agents/some-other-agent/offers'));
    expect(sent.length).toBeGreaterThan(0);
    expect(sent.every(s => s.auth === `Bearer ${REPORTER}`)).toBe(true);
  });
});

describe('the daemon removes serve.json on every exit path (lead 173)', () => {
  it('an exit listener the daemon added removes the file that names this process', () => {
    const file = join(home, 'serve.json');
    expect(existsSync(file)).toBe(true);
    const added = process.listeners('exit').filter(l => !exitListenersBefore.has(l));
    for (const listener of added) (listener as (code: number) => void)(1);
    expect(existsSync(file)).toBe(false);
  });
});
