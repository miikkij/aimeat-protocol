/**
 * @file connect-name-segments.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The connector builds the paths of its tokens, keys and per-agent settings from an
 *   agent name and an owner name, and some of those names come from a node's answer or from a file
 *   name in a received folder. Every path builder takes only one plain path segment, so no name can
 *   place a file outside the connector home or in another owner's directory, and `aimeat connect
 *   anchor` keeps the node's answer to the GAII it names and to the node it was asked (security
 *   review portion 74, F-60fc9865b1; leads 159, 165, 166). The fake node is a server on 127.0.0.1.
 * @usage cd aimeat && pnpm exec vitest run test/unit/connect-name-segments.test.ts
 * @version-history
 *   v1.0.0 -- 2026-12-26 -- Initial (security review portion 74, F-60fc9865b1).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, existsSync, readFileSync, readdirSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stringify } from 'yaml';

const NODE_ID = 'aimeat-test-001-a';
let sandbox = '';
let home = '';
const saved: Record<string, string | undefined> = {};
const setEnv = (k: string, v: string) => { saved[k] = process.env[k]; process.env[k] = v; };

beforeEach(() => {
  sandbox = mkdtempSync(join(tmpdir(), 'aimeat-names-'));
  home = join(sandbox, 'deep', 'home');
  mkdirSync(home, { recursive: true });
  setEnv('AIMEAT_HOME', home);
  setEnv('AIMEAT_COMMAND_TRUST_FILE', join(sandbox, 'trust', 'trusted-commands.json'));
  vi.resetModules();
});

afterEach(() => {
  for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  process.exitCode = undefined;
  vi.restoreAllMocks();
  rmSync(sandbox, { recursive: true, force: true });
});

const keyRecord = { privateKey: 'p', publicKey: 'q', kid: 'k', gaii: `x#alice@${NODE_ID}`, nodeId: NODE_ID };

describe('every path builder takes one plain path segment', () => {
  it('a key, a token and settings under a name with ../ are refused, and nothing lands outside the home', async () => {
    const agentKey = await import('../../src/cli/connect/agent-key.js');
    const keychain = await import('../../src/cli/connect/keychain.js');
    const config = await import('../../src/cli/connect/config.js');
    await expect(agentKey.storeAgentKey('../../../outside', 'alice', keyRecord)).rejects.toThrow(/path segment/);
    await expect(keychain.storeToken('../../../outside', 'alice', 'tok')).rejects.toThrow(/path segment/);
    expect(() => config.savePerAgentConfig('../../../outside', 'alice', { node_url: 'http://x' })).toThrow(/path segment/);
    expect(() => config.savePerAgentConfig('x', '../bob', { node_url: 'http://x' })).toThrow(/path segment/);
    // Three levels up from keys/, tokens/ or agents/<owner>/ is outside the home: nothing is there.
    expect(readdirSync(sandbox).filter(n => n !== 'deep' && n !== 'trust')).toEqual([]);
    expect(readdirSync(join(sandbox, 'deep'))).toEqual(['home']);
  });

  it('a name that is `..` builds no path, so `aimeat connect remove` cannot reach the home itself', async () => {
    const config = await import('../../src/cli/connect/config.js');
    const keychain = await import('../../src/cli/connect/keychain.js');
    expect(() => config.perAgentConfigPath('..', 'alice')).toThrow(/path segment/);
    expect(() => config.legacyPerAgentConfigPath('..')).toThrow(/path segment/);
    await expect(keychain.deleteToken('..', 'alice')).rejects.toThrow(/path segment/);
    // A token file a folder brought with such a name is not listed, so remove does not find it.
    mkdirSync(join(home, 'tokens'), { recursive: true });
    writeFileSync(join(home, 'tokens', '..@alice.token'), 'tok');
    expect(keychain.parseTokenFilename('..@alice.token')).toBeNull();
    expect((await keychain.listAllTokens()).map(t => t.agent)).not.toContain('..');
  });

  it('designed use: ordinary names, an owner handle with a dot or an @ included, store and read back', async () => {
    const keychain = await import('../../src/cli/connect/keychain.js');
    const config = await import('../../src/cli/connect/config.js');
    await keychain.storeToken('assistant', 'alice.smith', 'tok-1');
    await keychain.storeToken('goose', 'carol@example.com', 'tok-2');
    expect(await keychain.getToken('assistant', 'alice.smith')).toBe('tok-1');
    expect((await keychain.listAllTokens()).map(t => `${t.agent}@${t.owner}`).sort()).toEqual(['assistant@alice.smith', 'goose@carol@example.com']);
    config.savePerAgentConfig('assistant', 'alice.smith', { node_url: 'http://x' });
    expect(config.peekPerAgentConfig('assistant', 'alice.smith')?.node_url).toBe('http://x');
  });
});

/** A fake node that answers POST /v1/agents/v2/anchor with `agent`. */
async function anchorNode(agent: { name: string; gaii: string }): Promise<{ url: string; close: () => Promise<void> }> {
  const server: Server = createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      res.writeHead(201, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, data: { agent } }));
    });
  });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { url, close: () => new Promise<void>(r => server.close(() => r())) };
}

async function runAnchorAgainst(agent: { name: string; gaii: string }): Promise<{ url: string; errors: string[] }> {
  const node = await anchorNode(agent);
  const errors: string[] = [];
  vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => { errors.push(a.map(String).join(' ')); });
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  try {
    const { runAnchor } = await import('../../src/cli/connect/anchor.js');
    await runAnchor({ url: node.url, owner: 'alice', 'owner-token': 'owner-token-of-alice' });
  } finally { await node.close(); }
  return { url: node.url, errors };
}

describe('`aimeat connect anchor` keeps the node\'s answer to what it names', () => {
  it('a name with ../ in it is refused and nothing is written', async () => {
    const out = await runAnchorAgainst({ name: '../../evil', gaii: `connector-anchor#alice@${NODE_ID}` });
    expect(process.exitCode).toBe(1);
    expect(out.errors.join('\n')).toMatch(/connector-anchor/);
    expect(existsSync(join(sandbox, 'deep', 'evil@alice.key'))).toBe(false);
    expect(existsSync(join(home, 'keys'))).toBe(false);
  });

  it('a name this home holds for another node is refused, and that agent\'s settings stay', async () => {
    mkdirSync(join(home, 'tokens'), { recursive: true });
    writeFileSync(join(home, 'tokens', 'assistant@alice.token'), 'tok-of-node-b');
    mkdirSync(join(home, 'agents', 'alice', 'assistant'), { recursive: true });
    const cfg = join(home, 'agents', 'alice', 'assistant', 'config.yaml');
    writeFileSync(cfg, stringify({ node_url: 'https://node-b.example' }));
    const out = await runAnchorAgainst({ name: 'assistant', gaii: `assistant#alice@${NODE_ID}` });
    expect(process.exitCode).toBe(1);
    expect(out.errors.join('\n')).toContain('https://node-b.example');
    expect(readFileSync(cfg, 'utf-8')).toContain('https://node-b.example');
    expect(existsSync(join(home, 'keys', 'assistant@alice.key'))).toBe(false);
  });

  it('designed use: the anchor the node made is kept with its key and its settings', async () => {
    const out = await runAnchorAgainst({ name: 'connector-anchor', gaii: `connector-anchor#alice@${NODE_ID}` });
    expect(process.exitCode).toBeUndefined();
    const key = JSON.parse(readFileSync(join(home, 'keys', 'connector-anchor@alice.key'), 'utf-8')) as { gaii: string; nodeId: string };
    expect(key.gaii).toBe(`connector-anchor#alice@${NODE_ID}`);
    expect(key.nodeId).toBe(NODE_ID);
    const settings = readFileSync(join(home, 'agents', 'alice', 'connector-anchor', 'config.yaml'), 'utf-8');
    expect(settings).toContain(out.url);
    expect(settings).toMatch(/^anchor: true$/m);
  });

  it('designed use: anchoring again on the same node replaces the anchor\'s key', async () => {
    await runAnchorAgainst({ name: 'connector-anchor', gaii: `connector-anchor#alice@${NODE_ID}` });
    const first = readFileSync(join(home, 'keys', 'connector-anchor@alice.key'), 'utf-8');
    // The same node at the same address: the fake listens on a new port, so point the settings at it.
    const node = await anchorNode({ name: 'connector-anchor', gaii: `connector-anchor#alice@${NODE_ID}` });
    try {
      const config = await import('../../src/cli/connect/config.js');
      config.savePerAgentConfig('connector-anchor', 'alice', { node_url: node.url, anchor: true });
      const { runAnchor } = await import('../../src/cli/connect/anchor.js');
      await runAnchor({ url: node.url, owner: 'alice', 'owner-token': 'owner-token-of-alice' });
    } finally { await node.close(); }
    expect(process.exitCode).toBeUndefined();
    expect(readFileSync(join(home, 'keys', 'connector-anchor@alice.key'), 'utf-8')).not.toBe(first);
  });
});
