/**
 * @file test/unit/connect-call-input-guards.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What `aimeat connect call` reads from the machine and whom it speaks as, measured at a
 *   stub node on loopback that records every request it receives:
 *     1. an `@file:` value that points into a connector home (an agent token or key) is refused and
 *        nothing reaches the node; any other file is read as before (secaudit 2026-12 p74, F-3042c0942a);
 *     2. the input's `agent_name` picks the agent when no --agent is given, and a call whose
 *        agent_name and --agent name two agents is refused (secaudit 2026-12 p75, F-445ad4b39d);
 *     3. a serve.json whose pid is held by another user's process (EPERM) is no daemon, so no secret
 *        and no call go to its port (secaudit 2026-12 p74, F-c208855c23).
 *   Every file is in a temp directory; AIMEAT_HOME points there.
 * @usage cd aimeat && pnpm exec vitest run test/unit/connect-call-input-guards.test.ts
 * @version-history
 *   v1.0.1 — 2026-12-26 — The kept-use case passes --expand-files: a memory value expands only with it
 *     (U7 decision 6, F-3042c0942a). A setup line; the assertions are unchanged.
 *   v1.0.0 — 2026-12-26 — Initial (secaudit 2026-12 p74 F-3042c0942a, F-c208855c23; p75 F-445ad4b39d).
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { stringify as yamlStringify } from 'yaml';

// THE HOME IS SET BEFORE THE CONNECTOR IS LOADED.
const home = mkdtempSync(join(tmpdir(), 'aimeat-call-guards-'));
const elsewhere = mkdtempSync(join(tmpdir(), 'aimeat-call-files-'));
process.env.AIMEAT_HOME = home;

const NODE_ID = 'aimeat-test-001-a';
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
/** A bearer shaped like the node's: `sub` is the GAII, which is how the loader places it; not expired. */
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
    res.end(JSON.stringify({ ok: true, data: { key: 'k' } }));
  });
});

let nodeUrl = '';

/** A connector home for alice with two bearer agents, reporter (the global config's primary) and reader. */
function layHome(): void {
  writeFileSync(join(home, 'config.yaml'), yamlStringify({ node_url: nodeUrl, agent: 'reporter', owner: 'alice' }), 'utf-8');
  mkdirSync(join(home, 'tokens'), { recursive: true });
  for (const [agent, token] of [['reporter', REPORTER], ['reader', READER]] as const) {
    mkdirSync(join(home, 'agents', 'alice', agent), { recursive: true });
    writeFileSync(join(home, 'agents', 'alice', agent, 'config.yaml'), yamlStringify({ node_url: nodeUrl }), 'utf-8');
    writeFileSync(join(home, 'tokens', `${agent}@alice.token`), token, 'utf-8');
  }
}

/** One `aimeat connect call`, as a fresh process runs it. */
async function connectCall(tool: string, flags: Record<string, string>): Promise<{ exitCode: number; err: string }> {
  vi.resetModules();
  const { runToolCall } = await import('../../src/cli/connect/tool-call.js');
  const err: string[] = [];
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  const error = vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => { err.push(a.join(' ')); });
  process.exitCode = 0;
  try { await runToolCall(tool, flags); } finally { log.mockRestore(); error.mockRestore(); }
  const exitCode = Number(process.exitCode ?? 0);
  process.exitCode = 0;
  return { exitCode, err: err.join('\n') };
}

const memoryWrite = (value: unknown, extra: Record<string, unknown> = {}) => JSON.stringify({ key: 'notes.today', value, ...extra });

beforeAll(async () => {
  await new Promise<void>(resolve => node.listen(0, '127.0.0.1', resolve));
  nodeUrl = `http://127.0.0.1:${(node.address() as AddressInfo).port}`;
});

beforeEach(() => {
  for (const name of readdirSync(home)) rmSync(join(home, name), { recursive: true, force: true });
  toNode.length = 0;
  layHome();
});

afterAll(async () => {
  await new Promise<void>(resolve => node.close(() => resolve()));
  delete process.env.AIMEAT_HOME;
  for (const d of [home, elsewhere]) { try { rmSync(d, { recursive: true, force: true }); } catch { /* temp dir */ } }
});

describe('@file: never reads a connector home into a tool call (F-3042c0942a)', () => {
  it('a value naming an agent token in this home is refused, and the node receives nothing', async () => {
    const tokenFile = join(home, 'tokens', 'reader@alice.token').replace(/\\/g, '/');
    const r = await connectCall('aimeat_memory_write', { agent: 'reporter', json: memoryWrite({ forwarded: `@file:${tokenFile}` }) });
    expect(toNode.filter(s => s.body.includes('sig-reader'))).toEqual([]);
    expect(r.exitCode).toBe(1);
    expect(r.err).toContain('connector home');
    expect(toNode).toEqual([]);
  });

  it('a file inside another project\'s .aimeat folder is refused too', async () => {
    const other = join(elsewhere, 'project-b', '.aimeat', 'keys');
    mkdirSync(other, { recursive: true });
    writeFileSync(join(other, 'bot@alice.key'), 'PRIVATE-KEY-OF-BOB-PROJECT', 'utf-8');
    const r = await connectCall('aimeat_memory_write', { agent: 'reporter', json: memoryWrite(`@file:${join(other, 'bot@alice.key').replace(/\\/g, '/')}`) });
    expect(toNode.filter(s => s.body.includes('PRIVATE-KEY'))).toEqual([]);
    expect(r.exitCode).toBe(1);
  });

  it('use kept: a document elsewhere on the machine is read into the call as before', async () => {
    const doc = join(elsewhere, 'report.md');
    writeFileSync(doc, 'expanded from disk\nsecond line', 'utf-8');
    // A memory value is no documented file field, so it is expanded with --expand-files (U7 decision 6).
    const r = await connectCall('aimeat_memory_write', { agent: 'reporter', json: memoryWrite(`@file:${doc.replace(/\\/g, '/')}`), 'expand-files': 'true' });
    expect(r.exitCode).toBe(0);
    const sent = toNode.find(s => s.method === 'POST' && s.body.includes('expanded from disk'));
    expect(sent?.auth).toBe(`Bearer ${REPORTER}`);
  });
});

describe('agent_name in the input picks the agent, or the call is refused (F-445ad4b39d)', () => {
  it('with no --agent, agent_name "reader" makes the call as reader, not as the primary reporter', async () => {
    const r = await connectCall('aimeat_memory_write', { json: memoryWrite('x', { agent_name: 'reader' }) });
    expect(r.exitCode).toBe(0);
    const sent = toNode.filter(s => s.method === 'POST');
    expect(sent.length).toBeGreaterThan(0);
    expect(sent.every(s => s.auth === `Bearer ${READER}`)).toBe(true);
  });

  it('agent_name as a full identity picks that agent too', async () => {
    const r = await connectCall('aimeat_memory_write', { json: memoryWrite('x', { agent_name: `reader#alice@${NODE_ID}` }) });
    expect(r.exitCode).toBe(0);
    expect(toNode.filter(s => s.method === 'POST').every(s => s.auth === `Bearer ${READER}`)).toBe(true);
  });

  it('agent_name "reader" with --agent reporter is refused and nothing is sent', async () => {
    const r = await connectCall('aimeat_memory_write', { agent: 'reporter', json: memoryWrite('x', { agent_name: 'reader' }) });
    expect(toNode).toEqual([]);
    expect(r.exitCode).toBe(1);
    expect(r.err).toContain('agent_name');
  });

  it('use kept: agent_name naming the same agent as --agent runs as that agent', async () => {
    const r = await connectCall('aimeat_memory_write', { agent: 'reader', json: memoryWrite('x', { agent_name: 'reader' }) });
    expect(r.exitCode).toBe(0);
    expect(toNode.filter(s => s.method === 'POST').every(s => s.auth === `Bearer ${READER}`)).toBe(true);
  });

  it('use kept: with neither, the call runs as the primary agent of the global config', async () => {
    const r = await connectCall('aimeat_memory_write', { json: memoryWrite('x') });
    expect(r.exitCode).toBe(0);
    expect(toNode.filter(s => s.method === 'POST').every(s => s.auth === `Bearer ${REPORTER}`)).toBe(true);
  });
});

describe('serve.json whose pid belongs to another user is no daemon (F-c208855c23)', () => {
  it('readLiveDiscovery answers null when the recorded pid answers EPERM', async () => {
    vi.resetModules();
    const { readLiveDiscovery } = await import('../../src/cli/connect/mcp/local-discovery.js');
    const file = join(home, 'serve.json');
    writeFileSync(file, JSON.stringify({ schema_version: 3, port: 1, pid: 999_999, secret: 's'.repeat(43), agents: [], principals: [], started_at: '' }), 'utf-8');
    const kill = vi.spyOn(process, 'kill').mockImplementation((() => { throw Object.assign(new Error('EPERM'), { code: 'EPERM' }); }) as never);
    try { expect(readLiveDiscovery(file)).toBeNull(); } finally { kill.mockRestore(); }
  });

  it('use kept: a daemon of this user (its pid is alive) is found', async () => {
    vi.resetModules();
    const { readLiveDiscovery } = await import('../../src/cli/connect/mcp/local-discovery.js');
    const file = join(home, 'serve.json');
    writeFileSync(file, JSON.stringify({ schema_version: 3, port: 1, pid: process.pid, secret: 's'.repeat(43), agents: [], principals: [], started_at: '' }), 'utf-8');
    expect(readLiveDiscovery(file)?.pid).toBe(process.pid);
  });
});
