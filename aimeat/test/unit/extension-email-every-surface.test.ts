/**
 * @file test/unit/extension-email-every-surface.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An extension's ctx.email sends alike on every surface that runs an action (security
 *   review portion 27, C1). POST /v1/ext hands the run the node's mail service; the MCP tool
 *   aimeat_extension_invoke, a person's approved decision and an AI function's body handed none, so
 *   the same action by the same agent sent over REST and answered false over MCP. The run now takes
 *   the node's own mail service (nodeContext().email) when the surface passes none.
 *
 *   The MCP tool is registered on a recording server and called as alice's agent; the mail service is
 *   a recorder provided as the node's. Real in-memory SQLite and the real sandbox.
 *   Uses kept: a surface that passes its own service (REST) sends through it; a node with no mail
 *   service answers false.
 *
 *   FAIL FIRST, 2026-12-17: "over MCP the action sends" was red on the old code ({ sent: false }, no
 *   message recorded). The use-kept tests were green before and after.
 * @usage cd aimeat && pnpm exec vitest run test/unit/extension-email-every-surface.test.ts
 * @version-history
 *   2026-12-17 — Initial (security review portion 27, C1).
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage, ExtensionRecord } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import type { EmailService } from '../../src/services/email.js';
import { provideNodeService } from '../../src/services/node/context.js';
import { registerExtensionsTools } from '../../src/mcp/extensions.js';
import { invokeExtensionAction } from '../../src/services/extension/invoke.js';
import { enforcePaywall } from '../../src/services/extension-access/paywall.js';
import { createRefusalRecorder } from '../../src/services/extension-access/metered-response.js';
import type { CallerContext } from '../../src/services/caller-context.js';

const NODE = 'ext-email-surface-node';
const AGENT = `claude#alice@${NODE}`;
let storage: Storage;
let config: AimeatConfig;
const tools = new Map<string, (args: Record<string, unknown>) => Promise<{ content: Array<{ text: string }>; isError?: boolean }>>();

function recorder() {
  const sent: string[] = [];
  const svc = { enabled: true, sendNotification: vi.fn(async (to: string) => { sent.push(to); return true; }) } as unknown as EmailService;
  return { svc, sent };
}

beforeAll(async () => {
  config = { ...loadConfig().config, nodeId: NODE };
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  // The operator's grant to mail any one recipient (emailPolicy unrestricted), so the test reads the
  // mail path and not the recipient tiers.
  await storage.createExtension({
    name: 'alice-mailer', version: '1.0.0', description: 'mails', author: 'alice', status: 'active', requiredApis: [],
    actions: [{ id: 'send', method: 'POST', path: '/send', inputSchema: {}, outputSchema: {},
      scriptContent: 'export default async function(ctx) { return { sent: await ctx.email("bob@example.test", "Hi", "Body") }; }' }],
    config: { emailPolicy: 'unrestricted' }, limits: { memoryMb: 16, timeoutMs: 5000, maxApiCalls: 10 },
    federation: { advertise: false, capabilities: [] }, installedBy: 'alice', installedAt: new Date().toISOString(),
  } as unknown as ExtensionRecord);
  const mcp = {
    registerTool: (name: string, _def: unknown, handler: (args: Record<string, unknown>) => Promise<{ content: Array<{ text: string }>; isError?: boolean }>) => { tools.set(name, handler); },
    registerResource: () => {},
  };
  const caller = { principal: AGENT, owner: 'alice', kind: 'agent', roles: ['agent'], scopes: ['ext:invoke'] } as unknown as CallerContext;
  registerExtensionsTools(mcp as never, storage, config, () => AGENT, () => {}, () => {}, [], () => caller);
});

afterEach(() => { provideNodeService('email', null); });

describe('ctx.email over MCP', () => {
  it('over MCP the action sends through the node\'s mail service, as over REST', async () => {
    const { svc, sent } = recorder();
    provideNodeService('email', svc);
    const out = await tools.get('aimeat_extension_invoke')!({ extension_name: 'alice-mailer', action_id: 'send', input: {} });
    expect(out.isError, out.content[0]?.text).toBeFalsy();
    expect(JSON.parse(out.content[0]!.text)).toEqual({ sent: true });
    expect(sent).toEqual(['bob@example.test']);
  }, 30_000);
});

describe('USE KEPT', () => {
  it('a surface that passes its own mail service sends through it', async () => {
    const node = recorder();
    const own = recorder();
    provideNodeService('email', node.svc);
    const out = await invokeExtensionAction({
      config, storage, enforcePaywall, emailService: own.svc, extRef: 'alice-mailer', actionId: 'send', method: 'POST', input: {},
      caller: { gaii: AGENT, metered: AGENT, owner: 'alice', kind: 'agent', roles: ['agent'], scopes: ['ext:invoke'], appGrantId: null },
      paywall: { res: createRefusalRecorder() },
    });
    expect(out).toMatchObject({ kind: 'ok', result: { sent: true } });
    expect(own.sent).toEqual(['bob@example.test']);
    expect(node.sent).toEqual([]);
  }, 30_000);

  it('a node with no mail service answers false', async () => {
    const out = await tools.get('aimeat_extension_invoke')!({ extension_name: 'alice-mailer', action_id: 'send', input: {} });
    expect(JSON.parse(out.content[0]!.text)).toEqual({ sent: false });
  }, 30_000);
});
