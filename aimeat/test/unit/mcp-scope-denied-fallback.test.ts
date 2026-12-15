/**
 * @file test/unit/mcp-scope-denied-fallback.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description When the MCP SDK no longer lets the node wrap its tools/call handler (a release moved the
 *   private map mcp/sdk-seams.ts reads), a listed tool this token may not call still does not run
 *   (F-471899bff2). A tool the person can allow with one press is registered and enabled before it is
 *   allowed, and the wrapper was its only check: on such an SDK the code logged and ran the tool.
 *
 *   The SDK here is the real one; only wrapToolsCall is made to answer false, as it does when the map
 *   is gone, and in the last case seamsPresent says the registered tools are hidden too.
 *   - The tool this token may not call is switched off and its handler never runs.
 *   - Kept: a tool the token may call still runs.
 *   - With the registered tools hidden too, building the session fails instead of running unchecked.
 * @usage cd aimeat && pnpm exec vitest run test/unit/mcp-scope-denied-fallback.test.ts
 * @version-history
 *   2026-12-15 — Initial (F-471899bff2).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/server';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';

const seam = vi.hoisted(() => ({ registeredToolsHidden: false }));
vi.mock('../../src/mcp/sdk-seams.js', async (importOriginal) => {
    const real = await importOriginal<typeof import('../../src/mcp/sdk-seams.js')>();
    return {
        ...real,
        wrapToolsCall: () => false,
        seamsPresent: (mcp: McpServer) => ({ ...real.seamsPresent(mcp), requestHandlers: false, toolsCallHandler: false, ...(seam.registeredToolsHidden ? { registeredTools: false } : {}) }),
    };
});
vi.mock('../../src/utils/logger.js', async (importOriginal) => {
    const real = await importOriginal<Record<string, unknown>>();
    const quiet: unknown = new Proxy({}, { get: () => () => quiet });
    return { ...real, logger: quiet };
});

import { answerScopeDeniedTools } from '../../src/mcp/scope-denied-answer.js';

const ran: string[] = [];

function server(): McpServer {
    const mcp = new McpServer({ name: 'fallback', version: '1.0.0' });
    for (const name of ['aimeat_memory_read', 'aimeat_memory_write']) {
        mcp.registerTool(name, { description: name, inputSchema: z.object({ text: z.string() }) },
            async ({ text }) => { ran.push(name); return { content: [{ type: 'text', text }] }; });
    }
    return mcp;
}

/** Call one tool through a real client over an in-memory transport. */
async function call(mcp: McpServer, name: string): Promise<{ isError?: boolean; text: string }> {
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'fallback-test', version: '1.0.0' }, { capabilities: {} });
    await Promise.all([mcp.server.connect(serverSide), client.connect(clientSide)]);
    try {
        const out = await client.callTool({ name, arguments: { text: 'hi' } }) as { isError?: boolean; content?: Array<{ text?: string }> };
        return { isError: out.isError, text: out.content?.[0]?.text ?? '' };
    } catch (err) {
        return { isError: true, text: String(err) };
    } finally { await client.close(); }
}

const opts = {
    // The token holds memory:read and not memory:write, which the person could allow with one press.
    missingWords: (name: string) => (name === 'aimeat_memory_write' ? ['memory:write'] : []),
    principal: () => 'claude#alice@node-test',
    baseUrl: 'https://node.test',
};

beforeEach(() => { ran.length = 0; seam.registeredToolsHidden = false; });

describe('the tools/call wrapper cannot be installed (F-471899bff2)', () => {
    it('a listed tool this token may not call does not run', async () => {
        const mcp = server();
        answerScopeDeniedTools(mcp, opts);
        const out = await call(mcp, 'aimeat_memory_write');
        expect(out.isError).toBe(true);
        expect(ran).not.toContain('aimeat_memory_write');
    });

    it('kept: a tool the token may call still runs', async () => {
        const mcp = server();
        answerScopeDeniedTools(mcp, opts);
        const out = await call(mcp, 'aimeat_memory_read');
        expect(out.isError).toBeFalsy();
        expect(out.text).toBe('hi');
        expect(ran).toEqual(['aimeat_memory_read']);
    });

    it('with the registered tools hidden too, the session is not built', () => {
        seam.registeredToolsHidden = true;
        expect(() => answerScopeDeniedTools(server(), opts)).toThrow(/no permission check can run/);
    });
});
