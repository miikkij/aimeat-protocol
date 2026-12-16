/**
 * @file test/unit/mcp-checkout-fulfil-scopes.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description aimeat_checkout_complete mints a short token for the callable app tool it fulfils
 *   (mcp/commerce.ts). The token carries the session's own words, never more: an MCP session can be
 *   narrower than its agent record (an agent an organisation's identity provider connected gets only
 *   the words its assertion asks, services/sso/ema/grant.ts), and the fulfilment invoke reads its
 *   authority from this token (commerce/sellable-resolvers.ts, authorityFromToken). The REST twin,
 *   POST /v1/commerce/checkout-sessions/:id/complete, forwards the caller's own bearer, which is the
 *   session's words (portion 17, F-4144661efb).
 *
 *   Red on the old code: the token carried the agent record's whole list, so a session holding only
 *   commerce:buy ran the bought tool with mcp:use and memory:write. Use kept: a session holding the
 *   record's whole list still mints a token with every word of it.
 * @usage cd aimeat && pnpm exec vitest run test/unit/mcp-checkout-fulfil-scopes.test.ts
 * @version-history
 *   2026-12-16 — Initial (portion 17, F-4144661efb).
 */
import { describe, it, expect, beforeAll, vi } from 'vitest';
import type { McpServer } from '@modelcontextprotocol/server';

let capturedJwt: string | undefined;
vi.mock('../../src/commerce/session-service.js', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    getSession: vi.fn(async () => ({ id: 'cs-1', status: 'open', items: [] })),
    completeSession: vi.fn(async (...args: unknown[]) => {
        capturedJwt = args[5] as string | undefined;
        return { id: 'cs-1', status: 'completed' };
    }),
}));

import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { initNodeKeys, verifyJWT } from '../../src/auth/jwt.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { authorityFromToken } from '../../src/services/capabilities/invoke.js';
import { registerCommerceTools } from '../../src/mcp/commerce.js';

const NODE = 'fy3-node';
const RECORD = ['commerce:buy', 'mcp:use', 'memory:write'];
let storage: Storage;
let config: AimeatConfig;

type Handler = (args: Record<string, unknown>) => Promise<{ isError?: boolean; content: { text: string }[] }>;

/** The commerce tools of one MCP session of alice's agent, holding `sessionScopes`. */
function toolsFor(name: string, sessionScopes: string[]): Map<string, Handler> {
    const tools = new Map<string, Handler>();
    const mcp = { registerTool: (tool: string, _cfg: unknown, handler: Handler) => { tools.set(tool, handler); } } as unknown as McpServer;
    const gaii = `${name}#alice@${NODE}`;
    registerCommerceTools(mcp, storage, config, () => gaii, () => {}, () => {}, sessionScopes,
        () => callerFromAuth({ sub: gaii, owner: 'alice', roles: ['agent'], scopes: sessionScopes }, NODE, storage));
    return tools;
}

beforeAll(async () => {
    config = { ...loadConfig().config, nodeId: NODE, commerceEnabled: true } as AimeatConfig;
    storage = new SqliteStorage(':memory:') as unknown as Storage;
    const keys = await generateKeyPair();
    await initNodeKeys(keys.publicKey, keys.privateKey);
    const now = new Date().toISOString();
    for (const name of ['shopper', 'wide']) {
        await storage.createAgent({
            name, owner: 'alice', gaii: `${name}#alice@${NODE}`, publicKey: keys.publicKey, trustScore: 50, morselBalance: 0,
            capabilities: [], defaultScopes: RECORD, createdAt: now, lastSeen: now,
        } as never);
    }
});

describe('aimeat_checkout_complete: the fulfilment token', () => {
    it('carries only the words the session holds, not the agent record\'s whole list', async () => {
        capturedJwt = undefined;
        const out = await toolsFor('shopper', ['commerce:buy']).get('aimeat_checkout_complete')!({ session_id: 'cs-1' });
        expect(out.isError, out.content[0]?.text).toBeFalsy();
        expect(capturedJwt).toBeTypeOf('string');
        const verified = await verifyJWT(capturedJwt!);
        expect(verified?.sub).toBe(`shopper#alice@${NODE}`);
        expect([...(verified?.scopes ?? [])].sort()).toEqual(['commerce:buy']);
        // The fulfilment invoke reads its authority from this token: no word the session lacked.
        const authority = await authorityFromToken(storage, capturedJwt);
        expect(authority.scopes).not.toContain('mcp:use');
        expect(authority.scopes).not.toContain('memory:write');
    });

    it('USE KEPT: a session holding the record\'s whole list mints a token with every word of it', async () => {
        capturedJwt = undefined;
        const out = await toolsFor('wide', RECORD).get('aimeat_checkout_complete')!({ session_id: 'cs-1' });
        expect(out.isError, out.content[0]?.text).toBeFalsy();
        const verified = await verifyJWT(capturedJwt!);
        expect([...(verified?.scopes ?? [])].sort()).toEqual([...RECORD].sort());
        const authority = await authorityFromToken(storage, capturedJwt);
        expect([...authority.scopes].sort()).toEqual([...RECORD].sort());
    });
});
