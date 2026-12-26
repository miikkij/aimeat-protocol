/**
 * @file test/unit/prover-connect-call-agent-name-owner.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description change-prover: `aimeat connect call` with an input `agent_name` that is a full identity
 *   of one agent must not run as another agent (secaudit 2026-12 p75, F-445ad4b39d). Stub node on loopback.
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (change-prover run, area U7).
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { stringify as yamlStringify } from 'yaml';

const home = mkdtempSync(join(tmpdir(), 'aimeat-prover-call-'));
process.env.AIMEAT_HOME = home;

const NODE_ID = 'aimeat-test-001-a';
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
const bearer = (agent: string, owner: string) => `${b64({ alg: 'EdDSA' })}.${b64({ sub: `${agent}#${owner}@${NODE_ID}`, exp: 4_102_444_800 })}.sig-${agent}-${owner}`;
const READER_ALICE = bearer('reader', 'alice');
const READER_BOB = bearer('reader', 'bob');

interface Seen { method: string; auth: string }
const toNode: Seen[] = [];
const node: Server = createServer((req, res) => {
  req.resume();
  req.on('end', () => {
    toNode.push({ method: req.method ?? '', auth: String(req.headers.authorization ?? '') });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, data: { key: 'k' } }));
  });
});
let nodeUrl = '';

function layHome(): void {
  writeFileSync(join(home, 'config.yaml'), yamlStringify({ node_url: nodeUrl, agent: 'reader', owner: 'alice' }), 'utf-8');
  mkdirSync(join(home, 'tokens'), { recursive: true });
  for (const [owner, token] of [['alice', READER_ALICE], ['bob', READER_BOB]] as const) {
    mkdirSync(join(home, 'agents', owner, 'reader'), { recursive: true });
    writeFileSync(join(home, 'agents', owner, 'reader', 'config.yaml'), yamlStringify({ node_url: nodeUrl }), 'utf-8');
    writeFileSync(join(home, 'tokens', `reader@${owner}.token`), token, 'utf-8');
  }
}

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
  try { rmSync(home, { recursive: true, force: true }); } catch { /* temp dir */ }
});

describe('agent_name as a full identity is the agent that calls, or the call is refused', () => {
  it('agent_name reader#alice with --owner bob does not run as reader#bob', async () => {
    const r = await connectCall('aimeat_memory_write', { owner: 'bob', json: JSON.stringify({ key: 'notes.today', value: 'x', agent_name: `reader#alice@${NODE_ID}` }) });
    const sentAsBob = toNode.filter(s => s.method === 'POST' && s.auth === `Bearer ${READER_BOB}`);
    expect(r.exitCode === 0 ? `ran, ${sentAsBob.length} request(s) as reader#bob` : 'refused').not.toMatch(/as reader#bob/);
    expect(sentAsBob).toEqual([]);
  });

  it('agent_name of another node (reader#alice@other-node) does not run as the local reader#alice', async () => {
    const r = await connectCall('aimeat_memory_write', { json: JSON.stringify({ key: 'notes.today', value: 'x', agent_name: 'reader#alice@other-node-002' }) });
    const sentAsLocal = toNode.filter(s => s.method === 'POST' && s.auth === `Bearer ${READER_ALICE}`);
    expect(r.exitCode === 0 ? `ran, ${sentAsLocal.length} request(s) as the local reader#alice` : 'refused').not.toMatch(/as the local/);
  });

  it('the connector MCP and /local/call pick by the same registry, which refuses both identities', async () => {
    const { AgentRegistry } = await import('../../src/cli/connect/agent-registry.js');
    const reg = new AgentRegistry();
    for (const owner of ['alice', 'bob']) reg.add({ gaii: `reader#${owner}@${NODE_ID}`, agent: 'reader', owner, config: {} } as never);
    expect(() => reg.resolve('reader#alice@other-node-002')).toThrow(/not loaded/);
    expect(reg.resolve(`reader#alice@${NODE_ID}`).owner).toBe('alice');
  });
});
