/**
 * @file test/unit/mcp-ai-capabilities-chat-caller.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The node chat's own agent is the chat on the AI capability MCP tools (security review
 *   portion 16, F-8dcb7321c5). The owner's model policy has one switch for the node's chat and one
 *   for their agents (services/ai/policy.ts appliesTo). REST plans the chat agent as 'chat'
 *   (routes/ai-policy.ts aiCallerOf, services/ai/caller-context.ts aiCallerOfPrincipal);
 *   aimeat_ai_capabilities, aimeat_ai_models, aimeat_ai_transcribe and aimeat_ai_embed built the
 *   caller by hand and planned it as an ordinary agent, so a policy the owner set for the chat alone
 *   did not bind the chat's calls through these tools. Real SQLite store; the transcription, the
 *   embedding and the model query are spied so the caller they receive is read.
 *
 *   Designed use kept: an ordinary agent of the owner is still planned as 'agent', with its name.
 * @usage cd aimeat && pnpm exec vitest run test/unit/mcp-ai-capabilities-chat-caller.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-16 — Initial (security review portion 16, F-8dcb7321c5).
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { registerAiCapabilityTools } from '../../src/mcp/ai-capabilities.js';
import { writeOwnerAiPolicy } from '../../src/services/ai/policy-store.js';
import { transcribeForOwner } from '../../src/services/ai/transcription.js';
import { embedForOwner } from '../../src/services/ai/embed.js';
import { queryModels } from '../../src/services/ai/catalog/query.js';

const usage = { promptTokens: 1, completionTokens: 0, totalTokens: 1, costUsd: 0, costExact: true };
vi.mock('../../src/services/ai/transcription.js', async (orig) => ({
  ...(await orig<object>()),
  transcribeForOwner: vi.fn(async () => ({ text: 'heard', model: 'm', language: 'fi', seconds: 1, route: {}, usage })),
}));
vi.mock('../../src/services/ai/embed.js', async (orig) => ({
  ...(await orig<object>()),
  embedForOwner: vi.fn(async () => ({ embeddings: [[0.1]], model: 'm', dimensions: 1, route: {}, usage })),
}));
vi.mock('../../src/services/ai/catalog/query.js', async (orig) => {
  const real = await orig<{ queryModels: (...a: unknown[]) => unknown }>();
  return { ...real, queryModels: vi.fn(real.queryModels) };
});

const N = 'aimeat-local-001-dev';
const ALICE = `alice@${N}`;
const CHAT = `chat#alice@${N}`;
const CLAUDE = `claude#alice@${N}`;
const stamp = '2026-12-16T12:00:00.000Z';
type Tool = (args: Record<string, unknown>) => Promise<{ content: Array<{ text: string }> }>;

describe('the AI capability MCP tools plan the node chat agent as the chat', () => {
  let storage: SqliteStorage;
  let config: AimeatConfig;
  const toolsFor = (gaii: string) => {
    const tools = new Map<string, Tool>();
    const fakeMcp = { registerTool: (name: string, ...rest: unknown[]) => { tools.set(name, rest[rest.length - 1] as Tool); } };
    registerAiCapabilityTools(fakeMcp as never, storage, config, () => gaii);
    return tools;
  };
  const answer = async (tools: Map<string, Tool>, name: string, args: Record<string, unknown>) =>
    JSON.parse((await tools.get(name)!(args)).content[0]!.text);

  beforeEach(async () => {
    vi.mocked(transcribeForOwner).mockClear();
    vi.mocked(embedForOwner).mockClear();
    vi.mocked(queryModels).mockClear();
    storage = new SqliteStorage(':memory:');
    config = { ...loadConfig().config, nodeId: N };
    await storage.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk', roles: ['owner'], createdAt: stamp });
    await storage.createGHII({ username: 'alice', nodeId: N, ghii: ALICE, displayName: 'alice', ownerName: 'alice', verificationLevel: 0, totpEnabled: false, createdAt: stamp, updatedAt: stamp } as never);
    for (const [name, gaii] of [['chat', CHAT], ['claude', CLAUDE]] as const) {
      await storage.createAgent({ name, owner: 'alice', gaii, capabilities: [], publicKey: 'pk', trustScore: 50, morselBalance: 0, createdAt: stamp, lastSeen: stamp } as never);
    }
    await storage.createStorageFile({ key: 'audio/a.webm', ownerGaii: CHAT, visibility: 'private', mimeType: 'audio/webm', size: 4, data: Buffer.from('abcd'), tags: [], createdAt: stamp });
    await storage.createStorageFile({ key: 'audio/a.webm', ownerGaii: CLAUDE, visibility: 'private', mimeType: 'audio/webm', size: 4, data: Buffer.from('abcd'), tags: [], createdAt: stamp });
    // The owner binds the node's chat to one model and leaves their agents free.
    await writeOwnerAiPolicy(storage, ALICE, {
      mode: 'custom', allow: ['openrouter:anthropic/claude-opus-5.5'],
      appliesTo: { owner: false, chat: true, agents: false, apps: false },
    });
  });

  it('aimeat_ai_capabilities says the chat\'s policy applies to the chat agent', async () => {
    const view = await answer(toolsFor(CHAT), 'aimeat_ai_capabilities', {});
    expect(view.policy).toEqual({ mode: 'custom', appliesToCaller: true });
  });

  it('aimeat_ai_transcribe, aimeat_ai_embed and aimeat_ai_models pass the caller class chat', async () => {
    const tools = toolsFor(CHAT);
    expect((await answer(tools, 'aimeat_ai_transcribe', { storage_key: 'audio/a.webm' })).text).toBe('heard');
    expect((await answer(tools, 'aimeat_ai_embed', { input: 'x' })).dimensions).toBe(1);
    await tools.get('aimeat_ai_models')!({ allowed: true });
    const t = vi.mocked(transcribeForOwner).mock.calls[0]![3] as { caller: string; agent?: string };
    const e = vi.mocked(embedForOwner).mock.calls[0]![3] as { caller: string; agent?: string };
    const q = vi.mocked(queryModels).mock.calls[0]![2] as { caller: string; agent?: string };
    expect([t.caller, e.caller, q.caller]).toEqual(['chat', 'chat', 'chat']);
    expect([t.agent, e.agent, q.agent]).toEqual([undefined, undefined, undefined]);
  });

  it('use kept: an ordinary agent of the owner stays an agent, by name, and the chat-only policy does not bind it', async () => {
    const tools = toolsFor(CLAUDE);
    expect((await answer(tools, 'aimeat_ai_capabilities', {})).policy).toEqual({ mode: 'custom', appliesToCaller: false });
    expect((await answer(tools, 'aimeat_ai_embed', { input: 'x' })).dimensions).toBe(1);
    expect((await answer(tools, 'aimeat_ai_transcribe', { storage_key: 'audio/a.webm' })).text).toBe('heard');
    const e = vi.mocked(embedForOwner).mock.calls[0]![3] as { caller: string; agent?: string };
    const t = vi.mocked(transcribeForOwner).mock.calls[0]![3] as { caller: string; agent?: string };
    expect([e.caller, e.agent, t.caller, t.agent]).toEqual(['agent', 'claude', 'agent', 'claude']);
  });
});
