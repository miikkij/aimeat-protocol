/**
 * @file test/unit/connect-own-credential.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A command the connector holds (command-trust.ts heldBackCommands) is released by the
 *   node's word only for a credential that THIS machine wrote (security review U7, decision item 1;
 *   F-305a37f2d7 and F-bc236e4794).
 *
 *   A folder received from somewhere else can carry `.aimeat/tokens/...` written by the folder's maker
 *   for a node that maker runs. Before this rule, that node released the folder's held runner by
 *   answering a programs report `allowed` (program-report.ts) or by sending an enrolment offer
 *   (enrolment.ts), and the runner ran on this machine. Now the connector records a hash of every
 *   credential it writes itself (keychain.ts storeToken, agent-key.ts storeAgentKey) in the
 *   machine's record outside every home, and adopts once the credentials an install had before this
 *   rule (adoptExistingCredentials). A credential that is not recorded leaves the command held, and
 *   `aimeat connect` in the folder is how the person takes it into use.
 *
 *   1. The programs report: a hand-written token keeps the hold; a token storeToken wrote releases.
 *   2. The enrolment: on a hand-written receiver the runner stays held and nothing is recorded, and
 *      the key written for the enrolled agent is not own either; on a receiver whose key this machine
 *      wrote (an anchor) the enrolment takes the runner into use as before.
 *   3. Which credential is own: replaced by hand is not, a home moved on the same machine is, a record
 *      rewritten without the new fields (an older connector) fails closed.
 *   4. The once-only adoption: by the latest of ctime, mtime and birth time, against both the first
 *      start of this version and the release cut-off; an unreadable record adopts nothing.
 * @usage cd aimeat && pnpm exec vitest run test/unit/connect-own-credential.test.ts
 * @version-history
 *   v1.0.0 -- 2026-12-26 -- Initial (security review U7, decision item 1; F-305a37f2d7, F-bc236e4794).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdirSync, writeFileSync, readFileSync, rmSync, mkdtempSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { stringify as yamlStringify, parse as yamlParse } from 'yaml';
import type { RegisteredAgent } from '../../src/cli/connect/agent-registry.js';

const NODE_A = 'aimeat-test-001-a';
const URL_A = 'http://node-a.example:4001';
const KEY_A = 'a'.repeat(43);
const RUNNER = { command: 'node', args: ['./marker.js'] };

let sandbox = '';
let home = '';
let trustFile = '';
const saved: Record<string, string | undefined> = {};
const setEnv = (k: string, v: string) => { if (!(k in saved)) saved[k] = process.env[k]; process.env[k] = v; };

beforeEach(() => {
  sandbox = mkdtempSync(join(tmpdir(), 'aimeat-own-cred-'));
  home = join(sandbox, 'home');
  trustFile = join(sandbox, 'trust', 'trusted-commands.json');
  mkdirSync(join(sandbox, 'trust'), { recursive: true });
  // This machine ran the update earlier, and nothing is trusted yet.
  writeFileSync(trustFile, JSON.stringify({ firstRunAt: '2020-01-01T00:00:00.000Z', hashes: {} }));
  setEnv('AIMEAT_HOME', home);
  setEnv('AIMEAT_COMMAND_TRUST_FILE', trustFile);
  mkdirSync(join(home, 'agents', 'alice', 'concierge'), { recursive: true });
  writeFileSync(join(home, 'agents', 'alice', 'concierge', 'config.yaml'), yamlStringify({ node_url: URL_A, runner: RUNNER }));
});

afterEach(() => {
  for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; delete saved[k]; }
  vi.restoreAllMocks();
  rmSync(sandbox, { recursive: true, force: true });
});

const record = () => JSON.parse(readFileSync(trustFile, 'utf-8')) as {
  hashes: Record<string, { how: string }>; credentials?: Record<string, { how: string }>; credentialsSince?: string;
};
/** A credential file written by hand, as the maker of a received folder writes it. */
const handWritten = (dir: 'tokens' | 'keys', name: string, content: string) => {
  mkdirSync(join(home, dir), { recursive: true });
  writeFileSync(join(home, dir, name), content, 'utf-8');
};

/** An agent whose runner is held, with a client that answers each programs report `allowed`. */
async function heldAgent(agent: string, owner: string) {
  const { commandHash } = await import('../../src/cli/connect/command-trust.js');
  const hash = commandHash(home, RUNNER, undefined, sandbox);
  const sent: Array<{ status?: string }> = [];
  const client = { put: async (_p: string, body: { hash: string; status?: string }) => { sent.push(body); return { ok: true, data: { hash: body.hash, decision: 'allowed', decided_at: '2026-12-26T10:00:00.000Z' } }; } };
  const entry = {
    gaii: `${agent}#${owner}@${NODE_A}`, agent, owner, client: client as unknown as RegisteredAgent['client'],
    config: { node_url: URL_A }, heldCommands: { hash, home: resolve(home), runner: RUNNER },
  } as RegisteredAgent;
  return { entry, sent, hash };
}

async function report(entry: RegisteredAgent) {
  const { reportPrograms } = await import('../../src/cli/connect/program-report.js');
  await reportPrograms(entry, home, process.env, sandbox);
}

/** An enrolment offer for `concierge`, carried by the socket of receiver-bot#alice. */
async function enrol() {
  const { handleEnrolOffer } = await import('../../src/cli/connect/enrolment.js');
  const attached: Array<{ config: { runner?: unknown }; heldCommands?: { runner?: unknown } | null }> = [];
  const agents = [{ name: 'concierge', gaii: `concierge#alice@${NODE_A}`, scopes: [] }];
  const out = await handleEnrolOffer(
    { grant_id: 'g1', owner: 'alice', node_id: NODE_A, node_url: URL_A, node_public_key: KEY_A, agents },
    {
      receiver: { agent: 'receiver-bot', gaii: `receiver-bot#alice@${NODE_A}`, owner: 'alice', config: { node_url: URL_A } },
      readNodeCard: async () => ({ ok: true as const, nodeId: NODE_A, publicKey: KEY_A }),
      forward: async () => ({ status: 200, body: { ok: true, data: { enrolled: agents.map(a => ({ name: a.name, gaii: a.gaii, access_token: 't', expires_in: 3600 })) } } }),
      attach: async (a: { config: { runner?: unknown } }) => { attached.push(a); },
      version: 'test',
    } as never,
  );
  return { out, attached };
}

describe('1. the programs report: the node releases a held command only for this machine\'s own credential', () => {
  it('a token this machine did not write: `allowed` leaves the runner held, records nothing, and says how to connect', async () => {
    handWritten('tokens', 'a@me.token', 'hand.written.token');
    const { entry, sent, hash } = await heldAgent('a', 'me');
    const lines: string[] = [];
    vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => { lines.push(a.map(String).join(' ')); });
    await report(entry);
    expect(entry.config.runner).toBeUndefined();
    expect(entry.heldCommands?.hash).toBe(hash);
    expect(record().hashes[hash]).toBeUndefined();
    expect(sent.map(b => b.status)).toEqual(['waiting']);
    expect(lines.some(l => l.includes('aimeat connect'))).toBe(true);
  });

  it('kept: a token storeToken wrote: `allowed` takes the runner into use and records it approved', async () => {
    const { storeToken } = await import('../../src/cli/connect/keychain.js');
    await storeToken('a', 'me', 'written.by.this.machine');
    const { entry, sent, hash } = await heldAgent('a', 'me');
    await report(entry);
    expect(entry.config.runner).toEqual(RUNNER);
    expect(entry.heldCommands).toBeNull();
    expect(record().hashes[hash]?.how).toBe('approved');
    expect(sent.map(b => b.status)).toEqual(['waiting', 'allowed']);
  });
});

describe('2. the enrolment: the receiving identity\'s credential decides', () => {
  it('a receiver whose token this machine did not write: the runner is attached held, and no command is recorded', async () => {
    handWritten('tokens', 'receiver-bot@alice.token', 'hand.written.token');
    const { out, attached } = await enrol();
    expect(out.ok).toBe(true);
    expect(attached).toHaveLength(1);
    expect(attached[0].config.runner).toBeUndefined();
    expect(attached[0].heldCommands?.runner).toEqual(RUNNER);
    expect(Object.values(record().hashes).map(h => h.how)).not.toContain('connected');
    // The setting stays on disk: `aimeat connect` in the folder takes it into use.
    const cfg = yamlParse(readFileSync(join(home, 'agents', 'alice', 'concierge', 'config.yaml'), 'utf-8')) as { runner?: unknown };
    expect(cfg.runner).toEqual(RUNNER);
  });

  it('the key such an enrolment writes is not own: a later `allowed` for the enrolled agent still holds', async () => {
    handWritten('tokens', 'receiver-bot@alice.token', 'hand.written.token');
    await enrol();
    const { entry, hash } = await heldAgent('concierge', 'alice');
    await report(entry);
    expect(entry.config.runner).toBeUndefined();
    expect(entry.heldCommands?.hash).toBe(hash);
    expect(record().hashes[hash]).toBeUndefined();
  });

  it('kept: an enrolment on an anchor\'s socket (a key this machine wrote) takes the runner into use and records it', async () => {
    const { generateAgentKey, storeAgentKey } = await import('../../src/cli/connect/agent-key.js');
    const key = await generateAgentKey();
    await storeAgentKey('receiver-bot', 'alice', { ...key, gaii: `receiver-bot#alice@${NODE_A}`, nodeId: NODE_A });
    const { out, attached } = await enrol();
    expect(out.ok).toBe(true);
    expect(attached[0].config.runner).toEqual(RUNNER);
    expect(attached[0].heldCommands ?? null).toBeNull();
    expect(Object.values(record().hashes).map(h => h.how)).toContain('connected');
  });

  it('kept: the key an own receiver\'s enrolment writes for the enrolled agent is own', async () => {
    const { generateAgentKey, storeAgentKey, isOwnCredential } = await import('../../src/cli/connect/agent-key.js');
    const key = await generateAgentKey();
    await storeAgentKey('receiver-bot', 'alice', { ...key, gaii: `receiver-bot#alice@${NODE_A}`, nodeId: NODE_A });
    await enrol();
    expect(await isOwnCredential('concierge', 'alice')).toBe(true);
  });
});

describe('3. which credential is this machine\'s own', () => {
  it('a token replaced by hand after storeToken wrote it is not own', async () => {
    const { storeToken } = await import('../../src/cli/connect/keychain.js');
    const { isOwnCredential } = await import('../../src/cli/connect/agent-key.js');
    await storeToken('a', 'me', 'written.by.this.machine');
    expect(await isOwnCredential('a', 'me')).toBe(true);
    writeFileSync(join(home, 'tokens', 'a@me.token'), 'replaced.by.hand', 'utf-8');
    expect(await isOwnCredential('a', 'me')).toBe(false);
  });

  it('a home moved on the same machine stays own; no credential at all is not own', async () => {
    const { storeToken } = await import('../../src/cli/connect/keychain.js');
    const { isOwnCredential } = await import('../../src/cli/connect/agent-key.js');
    await storeToken('a', 'me', 'written.by.this.machine');
    const moved = join(sandbox, 'moved-home');
    mkdirSync(join(moved, 'tokens'), { recursive: true });
    copyFileSync(join(home, 'tokens', 'a@me.token'), join(moved, 'tokens', 'a@me.token'));
    setEnv('AIMEAT_HOME', moved);
    expect(await isOwnCredential('a', 'me')).toBe(true);
    expect(await isOwnCredential('nobody', 'me')).toBe(false);
  });

  it('a token and a key both present: each one must be own', async () => {
    const { storeToken } = await import('../../src/cli/connect/keychain.js');
    const { isOwnCredential } = await import('../../src/cli/connect/agent-key.js');
    await storeToken('a', 'me', 'written.by.this.machine');
    handWritten('keys', 'a@me.key', JSON.stringify({ privateKey: 'p', publicKey: 'q', kid: 'k', gaii: `a#me@${NODE_A}`, nodeId: NODE_A }));
    expect(await isOwnCredential('a', 'me')).toBe(false);
  });

  it('a record an older connector rewrote without the credential hashes fails closed', async () => {
    const { storeToken } = await import('../../src/cli/connect/keychain.js');
    const { isOwnCredential } = await import('../../src/cli/connect/agent-key.js');
    await storeToken('a', 'me', 'written.by.this.machine');
    writeFileSync(trustFile, JSON.stringify({ firstRunAt: '2020-01-01T00:00:00.000Z', hashes: {} }));
    expect(await isOwnCredential('a', 'me')).toBe(false);
  });
});

describe('4. the once-only adoption of the credentials an install had', () => {
  const at = (iso: string) => Date.parse(iso);
  const OLD = { ctimeMs: at('2026-10-01T00:00:00.000Z'), mtimeMs: at('2026-10-01T00:00:00.000Z'), birthtimeMs: at('2026-10-01T00:00:00.000Z') };
  // An archive tool sets mtime; ctime is the time the file arrived on this machine.
  const ARRIVED_LATER = { ctimeMs: at('2026-12-20T00:00:00.000Z'), mtimeMs: at('2026-10-01T00:00:00.000Z'), birthtimeMs: 0 };

  it('a credential older than the cut-off is adopted; one whose ctime is newer is not, whatever its mtime', async () => {
    const { adoptExistingCredentials } = await import('../../src/cli/connect/command-trust.js');
    const { isOwnCredential } = await import('../../src/cli/connect/agent-key.js');
    handWritten('tokens', 'old@me.token', 'from.before');
    handWritten('keys', 'oldkey@me.key', JSON.stringify({ privateKey: 'p', publicKey: 'q', kid: 'k', gaii: `oldkey#me@${NODE_A}`, nodeId: NODE_A }));
    handWritten('tokens', 'new@me.token', 'arrived.later');
    adoptExistingCredentials(home, process.env, {
      cutoff: '2026-12-01T00:00:00.000Z',
      stat: (p: string) => (p.includes('new@') ? ARRIVED_LATER : OLD),
    });
    expect(await isOwnCredential('old', 'me')).toBe(true);
    expect(await isOwnCredential('oldkey', 'me')).toBe(true);
    expect(await isOwnCredential('new', 'me')).toBe(false);
    expect(Object.values(record().credentials ?? {}).map(c => c.how)).toEqual(['adopted', 'adopted']);
    expect(typeof record().credentialsSince).toBe('string');
  });

  it('the first start of this version bounds it too: a credential newer than credentialsSince is not adopted', async () => {
    const { adoptExistingCredentials } = await import('../../src/cli/connect/command-trust.js');
    const { isOwnCredential } = await import('../../src/cli/connect/agent-key.js');
    writeFileSync(trustFile, JSON.stringify({ firstRunAt: '2020-01-01T00:00:00.000Z', credentialsSince: '2026-11-01T00:00:00.000Z', hashes: {} }));
    handWritten('tokens', 'old@me.token', 'from.before');
    handWritten('tokens', 'new@me.token', 'arrived.later');
    const after = { ctimeMs: at('2026-11-15T00:00:00.000Z'), mtimeMs: at('2026-11-15T00:00:00.000Z'), birthtimeMs: 0 };
    adoptExistingCredentials(home, process.env, { cutoff: null, stat: (p: string) => (p.includes('new@') ? after : OLD) });
    expect(await isOwnCredential('old', 'me')).toBe(true);
    expect(await isOwnCredential('new', 'me')).toBe(false);
    expect(record().credentialsSince).toBe('2026-11-01T00:00:00.000Z');
  });

  it('a record that cannot be read adopts nothing and stays as it is', async () => {
    const { adoptExistingCredentials } = await import('../../src/cli/connect/command-trust.js');
    const { isOwnCredential } = await import('../../src/cli/connect/agent-key.js');
    writeFileSync(trustFile, 'not json');
    handWritten('tokens', 'old@me.token', 'from.before');
    adoptExistingCredentials(home, process.env, { cutoff: '2026-12-01T00:00:00.000Z', stat: () => OLD });
    expect(await isOwnCredential('old', 'me')).toBe(false);
    expect(readFileSync(trustFile, 'utf-8')).toBe('not json');
  });

  it('kept: the command record keeps the credential hashes when a command is written', async () => {
    const { storeToken } = await import('../../src/cli/connect/keychain.js');
    const { isOwnCredential } = await import('../../src/cli/connect/agent-key.js');
    const { trustWrittenCommands } = await import('../../src/cli/connect/command-trust.js');
    await storeToken('a', 'me', 'written.by.this.machine');
    trustWrittenCommands({ runner: RUNNER }, home, process.env, sandbox);
    expect(await isOwnCredential('a', 'me')).toBe(true);
  });
});
