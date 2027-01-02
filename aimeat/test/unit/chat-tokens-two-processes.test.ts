/**
 * @file test/unit/chat-tokens-two-processes.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The chat agent's tokens when two node processes serve at once, as during a deploy without a
 *   gap (services/chat/session.ts revokeEarlierRunTokens). A process that starts ends the tokens of the
 *   runs before it, and not the tokens a live process still answers a turn with. Once the other process has
 *   ended, what it left is ended too. On a real store, with an agent process that is a stand-in.
 * @usage cd aimeat && pnpm exec vitest run test/unit/chat-tokens-two-processes.test.ts
 * @version-history
 *   v1.0.0 — 2027-01-02 — Initial. Red before: the first turn in this process ended the other one's tokens.
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';

vi.mock('../../src/services/goose/acp.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/services/goose/acp.js')>();
  let sessions = 0;
  class FakeClient {
    isClosed = false;
    static async start(): Promise<FakeClient> { return new FakeClient(); }
    async newSession(): Promise<string> { return `s-${++sessions}`; }
    async *prompt(): AsyncGenerator<unknown> {
      yield { kind: 'text', text: 'Hello.' };
      yield { kind: 'done', stopReason: 'end_turn' };
    }
    async cancel(): Promise<void> { /* nothing to cancel */ }
    close(): void { this.isClosed = true; }
  }
  return { ...real, GooseAcpClient: FakeClient };
});

import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { loadCatalog } from '../../src/services/ai-catalog/store.js';
import { runChatTurn, shutdownChat } from '../../src/services/chat/session.js';
import { noteChatAgentUp } from '../../src/services/chat/internal/agent-health.js';
import { createThread } from '../../src/services/chat/threads.js';
import { ensureChatAgent } from '../../src/services/chat/agent.js';
import { initNodeKeys } from '../../src/auth/jwt.js';
import { generateKeyPair } from '../../src/auth/keypair.js';

const NODE = 'aimeat-local-001-dev';
let storage: Storage;
let cfg: AimeatConfig;
let run = 0;
let name = '';

const config = (processes: 'single' | 'multiple'): AimeatConfig => ({
  ...loadConfig().config,
  openrouterInstanceKey: 'sk-node-never-sent', chatFreeAllowanceUsd: 1, aiNodeKeyWhenSpent: 'refuse',
  modelFreeFallback: 'openrouter/free', nodeId: NODE, baseUrl: 'http://localhost:40050', port: 41021, nodeProcesses: processes,
  chatMaxLiveThreads: 50, maxAgentScopes: [], agentJwtTtlSeconds: 3600, gooseBin: 'a-stand-in', goosePathRoot: '', gooseProviderApiKey: '',
} as unknown as AimeatConfig);

/** The other process's lease: alive for `ms` more, or ended when that is not positive. */
async function otherProcess(ms: number): Promise<void> {
  const now = new Date().toISOString();
  await storage.setMemory({
    key: 'lease.process.other-host:41022', ownerGaii: `system@${NODE}`, visibility: 'private', tags: ['lease'], ttlHours: null, version: 1, createdAt: now, updatedAt: now,
    value: { name: 'other-host:41022', boot: 'other-boot', until: new Date(Date.now() + ms).toISOString(), startedAt: now },
  });
}
/** A token another process minted for this person's chat agent. */
async function tokenOfOther(id: string, ageMs: number): Promise<void> {
  const { gaii } = await ensureChatAgent(storage, cfg, name);
  await storage.createSession({
    sessionId: id, gaii, owner: name, issuedAt: new Date(Date.now() - ageMs).toISOString(), expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
  } as never);
}
async function turn(): Promise<void> {
  const t = await createThread(storage, cfg, `${name}@${NODE}`);
  const out: Array<Record<string, unknown>> = [];
  for await (const u of runChatTurn({ storage, config: cfg }, name, t.id, 'hello', undefined, [], { locale: 'en' })) out.push(u as Record<string, unknown>);
  expect(out.at(-1)).toMatchObject({ kind: 'done' });
}
const live = async () => (await storage.listActiveSessions(name)).map(s => s.sessionId);

beforeAll(async () => {
  const kp = await generateKeyPair();
  await initNodeKeys(kp.publicKey, kp.privateKey);
});
async function node(processes: 'single' | 'multiple'): Promise<void> {
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  cfg = config(processes);
  // A person of its own per case: what this process has ended already is kept per chat agent.
  name = `alice${run++}`;
  const now = new Date().toISOString();
  await storage.createGHII({
    username: name, nodeId: NODE, ghii: `${name}@${NODE}`, displayName: name, verificationLevel: 0, ownerName: name, createdAt: now, updatedAt: now, totpEnabled: false,
  });
  await loadCatalog(storage, cfg);
  noteChatAgentUp(cfg);
}
beforeEach(() => node('multiple'));
afterEach(() => {
  shutdownChat();
  (storage as unknown as SqliteStorage).close();
});

describe('the chat tokens of another process', () => {
  it('stay good while that process is alive, and end when it has ended', async () => {
    await tokenOfOther('chat-other', 60_000);
    await otherProcess(30_000);
    await turn();
    expect(await live()).toContain('chat-other');

    await otherProcess(-1);
    const mine = await live();
    await turn();
    const after = await live();
    expect(after).not.toContain('chat-other');
    // This process's own token for the model calls and the first conversation's session stay.
    expect(after).toEqual(expect.arrayContaining(mine.filter(id => id !== 'chat-other')));
  });

  it('KEPT: the tokens of an earlier run end before this one\'s first turn, on one process and on several', async () => {
    await tokenOfOther('chat-earlier', 60_000);
    await turn();
    expect(await live()).not.toContain('chat-earlier');

    (storage as unknown as SqliteStorage).close();
    await node('single');
    await otherProcess(30_000);
    await tokenOfOther('chat-earlier', 60_000);
    await turn();
    expect(await live()).not.toContain('chat-earlier');
  });
});
