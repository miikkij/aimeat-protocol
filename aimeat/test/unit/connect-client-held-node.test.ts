/**
 * @file connect-client-held-node.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description `aimeat connect client` reuses a token its home holds only for the node that token
 *   was connected to: the rule `aimeat connect` has (config.ts heldForNode; secaudit2026oct31w2,
 *   W2-2). A run with another `--url` starts the device authorization there, as `aimeat connect`
 *   does, and no client config is given the held token (security review portion 74, coherence C1).
 *   The adapters and runAuth are stand-ins, so no real client config and no node is touched.
 * @usage cd aimeat && pnpm exec vitest run test/unit/connect-client-held-node.test.ts
 * @version-history
 *   v1.0.0 -- 2026-12-26 -- Initial (security review portion 74, coherence C1).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stringify } from 'yaml';

const applied: Array<{ nodeUrl: string; tokenFile: string; agent: string; owner: string }> = [];
const authCalls: Array<{ url?: string; owner?: string; agent?: string }> = [];
/** What the stand-in for runAuth does on the node it is sent to: store a token for that node. */
let onAuth: (args: { url?: string; owner?: string; agent?: string }) => void = () => undefined;

const adapter = (id: string) => ({
  id, label: id, transport: 'http' as const, configPath: () => '',
  apply: async (t: { nodeUrl: string; tokenFile: string; agent: string; owner: string }) => {
    applied.push({ nodeUrl: t.nodeUrl, tokenFile: t.tokenFile, agent: t.agent, owner: t.owner });
    return { written: [], backedUp: [], nextSteps: [] };
  },
});
vi.mock('../../src/cli/connect/clients/goose.js', () => ({ gooseAdapter: adapter('goose') }));
vi.mock('../../src/cli/connect/clients/cursor-vscode.js', () => ({ cursorAdapter: adapter('cursor'), vscodeAdapter: adapter('vscode') }));
vi.mock('../../src/cli/connect/clients/claude.js', () => ({ claudeCodeAdapter: adapter('claude-code'), claudeDesktopAdapter: adapter('claude-desktop') }));
vi.mock('../../src/cli/connect/auth.js', () => ({ runAuth: async (args: { url?: string; owner?: string; agent?: string }) => { authCalls.push(args); onAuth(args); } }));

let sandbox = '';
let home = '';
const saved: Record<string, string | undefined> = {};
const setEnv = (k: string, v: string) => { saved[k] = process.env[k]; process.env[k] = v; };

/** The home holds `agent@alice` connected to `nodeUrl`, as `aimeat connect` writes it. */
function holds(agent: string, nodeUrl: string, token: string): void {
  mkdirSync(join(home, 'tokens'), { recursive: true });
  writeFileSync(join(home, 'tokens', `${agent}@alice.token`), token);
  mkdirSync(join(home, 'agents', 'alice', agent), { recursive: true });
  writeFileSync(join(home, 'agents', 'alice', agent, 'config.yaml'), stringify({ node_url: nodeUrl }));
}

beforeEach(() => {
  sandbox = mkdtempSync(join(tmpdir(), 'aimeat-client-held-'));
  home = join(sandbox, 'client-home');
  setEnv('AIMEAT_HOME', home);
  setEnv('AIMEAT_COMMAND_TRUST_FILE', join(sandbox, 'trust', 'trusted-commands.json'));
  applied.length = 0;
  authCalls.length = 0;
  onAuth = () => undefined;
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  vi.spyOn(process, 'exit').mockImplementation(((code?: number) => { throw new Error(`exit ${code}`); }) as never);
});

afterEach(() => {
  for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  vi.restoreAllMocks();
  rmSync(sandbox, { recursive: true, force: true });
});

const run = async (flags: Record<string, string>) => {
  const { runConnectClient } = await import('../../src/cli/connect/clients/index.js');
  await runConnectClient('goose', { home, owner: 'alice', ...flags });
};

describe('`aimeat connect client` and a token held for another node', () => {
  it('a new --url starts the device authorization there, and the client is never given the held token', async () => {
    holds('goose', 'https://aimeat.io', 'token-for-aimeat-io');
    // The approval on the other node stores that node's token under the same names, as runAuth does.
    onAuth = (a) => holds(a.agent!, a.url!, 'token-for-other');
    await run({ url: 'https://other.example' });
    expect(authCalls).toEqual([{ url: 'https://other.example', owner: 'alice', agent: 'goose' }]);
    expect(applied).toHaveLength(1);
    expect(applied[0].nodeUrl).toBe('https://other.example');
    expect(applied[0].tokenFile).toBe(join(home, 'tokens', 'goose@alice.token'));
  });

  it('an authorization that stores nothing for that node writes no client config', async () => {
    holds('goose', 'https://aimeat.io', 'token-for-aimeat-io');
    await expect(run({ url: 'https://other.example' })).rejects.toThrow('exit 1');
    expect(authCalls).toHaveLength(1);
    expect(applied).toEqual([]);
  });

  it('with --agent, the client is connected as that agent, not as the first token in the home', async () => {
    holds('aaa-first', 'https://aimeat.io', 'token-a');
    holds('helper', 'https://aimeat.io', 'token-h');
    await run({ url: 'https://aimeat.io', agent: 'helper' });
    expect(authCalls).toEqual([]);
    expect(applied.map(a => a.agent)).toEqual(['helper']);
  });

  it('designed use: the same --url reuses the token the home holds, with no new authorization', async () => {
    holds('goose', 'https://aimeat.io', 'token-for-aimeat-io');
    await run({ url: 'https://aimeat.io/' });
    expect(authCalls).toEqual([]);
    expect(applied).toEqual([{ nodeUrl: 'https://aimeat.io', tokenFile: join(home, 'tokens', 'goose@alice.token'), agent: 'goose', owner: 'alice' }]);
  });

  it('designed use: --reuse with the same --url reuses it too', async () => {
    holds('goose', 'https://aimeat.io', 'token-for-aimeat-io');
    await run({ url: 'https://aimeat.io', reuse: 'true' });
    expect(authCalls).toEqual([]);
    expect(applied).toHaveLength(1);
  });

  it('designed use: an empty home authorizes and connects the token it gets', async () => {
    onAuth = (a) => holds(a.agent!, a.url!, 'fresh-token');
    await run({ url: 'https://aimeat.io' });
    expect(authCalls).toHaveLength(1);
    expect(applied.map(a => a.tokenFile)).toEqual([join(home, 'tokens', 'goose@alice.token')]);
  });
});
