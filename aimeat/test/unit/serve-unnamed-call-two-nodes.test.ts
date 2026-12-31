/**
 * @file test/unit/serve-unnamed-call-two-nodes.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The real serve daemon with one agent of alice at node A (primary) and one agent of
 *   another person who is also called alice, at node B. `alice@node-a` and `alice@node-b` are two
 *   accounts, so a local call that names no agent is refused with 400 UNKNOWN_AGENT and the identities,
 *   as it is for two account names, and nothing is sent to either node.
 * @usage cd aimeat && pnpm exec vitest run test/unit/serve-unnamed-call-two-nodes.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-31 — Initial.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { stringify as yamlStringify } from 'yaml';

const home = mkdtempSync(join(tmpdir(), 'aimeat-two-nodes-'));
process.env.AIMEAT_HOME = home;
process.env.AIMEAT_LOG_TIMESTAMPS = '0';

const { runServeDaemon } = await import('../../src/cli/connect/mcp/local-server.js');
const { AgentRegistry } = await import('../../src/cli/connect/agent-registry.js');
const { loadAllAgents } = await import('../../src/cli/connect/config.js');
const { AimeatClient } = await import('../../src/cli/connect/api-client.js');

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
const AGENTS = [
  { agent: 'reporter', gaii: 'reporter#alice@node-a-001', primary: true },
  { agent: 'reader', gaii: 'reader#alice@node-b-001', primary: false },
];
const bearer = (gaii: string) => `${b64({ alg: 'EdDSA' })}.${b64({ sub: gaii, exp: 4_102_444_800 })}.sig`;

const seen: Array<{ node: string; method: string; body: string }> = [];
const stub = (name: string): Server => createServer((req, res) => {
  let body = '';
  req.setEncoding('utf8');
  req.on('data', (c: string) => { body += c; });
  req.on('end', () => {
    seen.push({ node: name, method: req.method ?? '', body });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, data: {} }));
  });
});
const nodes = [stub('node-a'), stub('node-b')];
const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
let port = 0;
let secret = '';

beforeAll(async () => {
  mkdirSync(join(home, 'tokens'), { recursive: true });
  const registry = new AgentRegistry();
  for (const [i, a] of AGENTS.entries()) {
    await new Promise<void>(r => nodes[i].listen(0, '127.0.0.1', r));
    const nodeUrl = `http://127.0.0.1:${(nodes[i].address() as AddressInfo).port}`;
    writeFileSync(join(home, 'tokens', `${a.agent}@alice.token`), bearer(a.gaii), 'utf-8');
    mkdirSync(join(home, 'agents', 'alice', a.agent), { recursive: true });
    writeFileSync(join(home, 'agents', 'alice', a.agent, 'config.yaml'), yamlStringify({ node_url: nodeUrl }), 'utf-8');
    registry.add({ gaii: a.gaii, agent: a.agent, owner: 'alice', client: new AimeatClient(nodeUrl, bearer(a.gaii)), config: { node_url: nodeUrl, primary: a.primary } as never });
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
  for (const n of nodes) await new Promise<void>(r => n.close(() => r()));
  delete process.env.AIMEAT_HOME;
  delete process.env.AIMEAT_LOG_TIMESTAMPS;
  try { rmSync(home, { recursive: true, force: true }); } catch { /* temp dir */ }
});

describe('a local call that names no agent, with accounts of the same name at two nodes', () => {
  it('a connector home holds both identities: the loader reads each from its own credential', async () => {
    const loaded = await loadAllAgents();
    expect(loaded.map(a => a.gaii).sort()).toEqual(AGENTS.map(a => a.gaii).sort());
  });

  it('is refused with both identities, and no node gets the write', async () => {
    const r = await fetch(`http://127.0.0.1:${port}/local/call/aimeat_memory_write`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${secret}` },
      body: JSON.stringify({ key: 'k.unnamed', value: 'x' }),
    });
    const body = await r.json() as { error?: { code?: string; message?: string } };
    expect({ status: r.status, code: body.error?.code, wroteTo: seen.filter(s => s.method !== 'GET' && s.body.includes('k.unnamed')).map(s => s.node) })
      .toEqual({ status: 400, code: 'UNKNOWN_AGENT', wroteTo: [] });
    for (const a of AGENTS) expect(body.error?.message).toContain(a.gaii);
  });
});
