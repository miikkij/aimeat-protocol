/**
 * @file test/unit/chat-start-list-size.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The node chat's start tools stay under their size limit (CHAT_LIST_MAX_CHARS in
 *   src/mcp/chat-tool-text.ts). The chat reads the list on every model call, so a longer tool text
 *   costs on each one.
 *
 *   test/e2e-mcp-v2.ts measures the same list on a running node, and only the nightly sweep runs it:
 *   a longer tool text in the catalog turned the nightly red after it reached main, at least five times
 *   from 2026-11-14 to 2026-12-24. This file imports the catalog, so `pnpm test:changed` runs it with
 *   the change.
 * @usage cd aimeat && pnpm exec vitest run test/unit/chat-start-list-size.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { describe, it, expect } from 'vitest';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { McpServer } from '@modelcontextprotocol/server';
import type { AimeatConfig } from '../../src/config.js';
import type { Storage } from '../../src/storage/interface.js';
import { registerAllServerTools } from '../../src/mcp/register-all.js';
import { toolRegistrar } from '../../src/mcp/tool-registrar.js';
import { keepOnly } from '../../src/mcp/tool-loader.js';
import { shortenChatTools, CHAT_LIST_MAX_CHARS } from '../../src/mcp/chat-tool-text.js';
import { MCP_SURFACES, toolsForSurface } from '../../src/tool-catalog/surfaces.js';

type ToolFn = (...args: unknown[]) => unknown;
type Listed = { name: string };

/** The chat surface's list, built with the steps mcp/index.ts takes. No tool runs, so nothing reads the storage. */
async function chatList(): Promise<Listed[]> {
  const storage = {} as Storage;
  const config = {
    nodeId: 'probe-node', baseUrl: 'http://localhost', mcpEnforceScopes: true, commerceEnabled: true, portfolioEnabled: true,
  } as unknown as AimeatConfig;
  const principal = () => 'probebot#owner@probe-node';
  const mcp = new McpServer({ name: 'probe', version: '0.0.0' }, { capabilities: { tools: {} } });
  const patchable = mcp as unknown as { registerTool: ToolFn };
  const original = patchable.registerTool.bind(mcp) as ToolFn;
  patchable.registerTool = toolRegistrar(original, { scopes: () => ['*'], principal, storage, config, declareAnswerSize: false });
  registerAllServerTools(mcp, {
    storage, config, role: 'chat', agentGaii: principal, owner: () => 'owner', scopes: ['*'], peers: new Map(),
    getToken: () => undefined, emitResourceUpdated: () => {}, emitResourceListChanged: () => {},
  });
  patchable.registerTool = original;
  keepOnly(mcp, toolsForSurface('chat'));
  shortenChatTools(mcp, toolsForSurface('chat'));

  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'probe', version: '1.0.0' }, { capabilities: {} });
  await Promise.all([mcp.server.connect(serverSide), client.connect(clientSide)]);
  try {
    return (await client.listTools()).tools as unknown as Listed[];
  } finally {
    await client.close();
    await mcp.close();
  }
}

describe("the node chat's start tools", () => {
  it('are listed under the size limit', async () => {
    const tools = await chatList();
    expect(tools.map(t => t.name).sort()).toEqual([...MCP_SURFACES.chat].sort());
    // The failure names the largest tools, so the one that grew is in the message.
    const largest = tools.map(t => ({ name: t.name, size: JSON.stringify(t).length }))
      .sort((a, b) => b.size - a.size).slice(0, 8).map(t => `${t.name} ${t.size}`).join(', ');
    expect(JSON.stringify(tools).length, `give the tool that grew short words in CHAT_TOOL_TEXT; largest: ${largest}`)
      .toBeLessThan(CHAT_LIST_MAX_CHARS);
  }, 60_000);
});
