/**
 * @file test/unit/connect-call-expand-files.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Where `aimeat connect call` expands an `@file:<path>` value, measured at a stub node on
 *   loopback that records every request it receives:
 *     1. a field the tool does not document as a file field (a memory `value`) is sent as the literal
 *        string, and the file's text never leaves the process;
 *     2. the same call with --expand-files sends the file's text;
 *     3. a documented file field (a field whose description in the tool definition says `@file:`,
 *        here aimeat_cortex_install `manifest`) is expanded without the option, as before;
 *     4. a `@file:` path into a connector home is refused in any field, also where it would not be
 *        expanded.
 *   Every file is in a temp directory; AIMEAT_HOME points there.
 * @usage cd aimeat && pnpm exec vitest run test/unit/connect-call-expand-files.test.ts
 * @version-history
 *   2026-12-26 — Initial (security review U7, decision item 6, F-3042c0942a remaining part).
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { stringify as yamlStringify } from 'yaml';

// THE HOME IS SET BEFORE THE CONNECTOR IS LOADED.
const home = mkdtempSync(join(tmpdir(), 'aimeat-call-expand-'));
const elsewhere = mkdtempSync(join(tmpdir(), 'aimeat-call-expand-files-'));
process.env.AIMEAT_HOME = home;

const NODE_ID = 'aimeat-test-001-a';
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
const REPORTER = `${b64({ alg: 'EdDSA' })}.${b64({ sub: `reporter#alice@${NODE_ID}`, exp: 4_102_444_800 })}.sig-reporter`;

interface Seen { method: string; path: string; body: string }
const toNode: Seen[] = [];

const node: Server = createServer((req, res) => {
  let body = '';
  req.setEncoding('utf8');
  req.on('data', (c: string) => { body += c; });
  req.on('end', () => {
    toNode.push({ method: req.method ?? '', path: req.url ?? '', body });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, data: { key: 'k' } }));
  });
});

let nodeUrl = '';

function layHome(): void {
  writeFileSync(join(home, 'config.yaml'), yamlStringify({ node_url: nodeUrl, agent: 'reporter', owner: 'alice' }), 'utf-8');
  mkdirSync(join(home, 'tokens'), { recursive: true });
  mkdirSync(join(home, 'agents', 'alice', 'reporter'), { recursive: true });
  writeFileSync(join(home, 'agents', 'alice', 'reporter', 'config.yaml'), yamlStringify({ node_url: nodeUrl }), 'utf-8');
  writeFileSync(join(home, 'tokens', 'reporter@alice.token'), REPORTER, 'utf-8');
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

const fwd = (p: string) => p.replace(/\\/g, '/');
let doc = '';

beforeAll(async () => {
  await new Promise<void>(resolve => node.listen(0, '127.0.0.1', resolve));
  nodeUrl = `http://127.0.0.1:${(node.address() as AddressInfo).port}`;
  doc = join(elsewhere, 'notes-of-alice.md');
  writeFileSync(doc, 'TEXT-OF-THE-FILE second line', 'utf-8');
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

describe('@file: expands only in documented file fields, or with --expand-files (U7 item 6)', () => {
  it('a memory value is sent as the literal string without --expand-files, and the file text stays here', async () => {
    const r = await connectCall('aimeat_memory_write', { json: JSON.stringify({ key: 'notes.today', value: `@file:${fwd(doc)}` }) });
    expect(r.exitCode).toBe(0);
    expect(toNode.filter(s => s.body.includes('TEXT-OF-THE-FILE'))).toEqual([]);
    const sent = toNode.find(s => s.method === 'POST');
    expect(sent?.body).toContain(JSON.stringify(`@file:${fwd(doc)}`));
  });

  it('the same call with --expand-files sends the file text', async () => {
    const r = await connectCall('aimeat_memory_write', { json: JSON.stringify({ key: 'notes.today', value: `@file:${fwd(doc)}` }), 'expand-files': 'true' });
    expect(r.exitCode).toBe(0);
    const sent = toNode.find(s => s.method === 'POST');
    expect(sent?.body).toContain('TEXT-OF-THE-FILE second line');
    expect(sent?.body).not.toContain('@file:');
  });

  it('a nested value is sent literally without the option and expanded with it', async () => {
    const input = JSON.stringify({ key: 'notes.today', value: { body: `@file:${fwd(doc)}` } });
    await connectCall('aimeat_memory_write', { json: input });
    expect(toNode.filter(s => s.body.includes('TEXT-OF-THE-FILE'))).toEqual([]);
    toNode.length = 0;
    await connectCall('aimeat_memory_write', { json: input, 'expand-files': 'true' });
    expect(toNode.filter(s => s.body.includes('TEXT-OF-THE-FILE'))).toHaveLength(1);
  });

  it('use kept: a documented file field (aimeat_cortex_install manifest) expands without the option', async () => {
    const manifest = join(elsewhere, 'cortex.yaml');
    writeFileSync(manifest, 'name: alice-cortex\nversion: 1.0.0\n', 'utf-8');
    const r = await connectCall('aimeat_cortex_install', { json: JSON.stringify({ manifest: `@file:${fwd(manifest)}` }) });
    expect(r.exitCode).toBe(0);
    const sent = toNode.find(s => s.method === 'POST');
    expect(sent?.body).toContain('alice-cortex');
    expect(sent?.body).not.toContain('@file:');
  });

  it('a path into the connector home is refused in a field that would not be expanded, and nothing is sent', async () => {
    const tokenFile = fwd(join(home, 'tokens', 'reporter@alice.token'));
    const r = await connectCall('aimeat_memory_write', { json: JSON.stringify({ key: 'notes.today', value: `@file:${tokenFile}` }) });
    expect(r.exitCode).toBe(1);
    expect(r.err).toContain('connector home');
    expect(toNode).toEqual([]);
  });
});
