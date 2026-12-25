/**
 * @file cli-surface.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The CLI surface lane of the MCP suites. With `AIMEAT_E2E_TOOL_SURFACE=cli`, the shared
 *   `callTool` of test/helpers/mcp-session.ts runs the tool's CLI dispatch handler (CONNECT_CLI_TOOLS,
 *   what `aimeat connect call`, `/local/call/<tool>` and the connector MCP run) with the session's own
 *   bearer token against the test node, instead of the node MCP tool. Every assertion, setup step and
 *   read-back the suite already holds then runs against the third surface.
 *
 *   WHY. Rule 2b of the testing requirements asks every surface a tool is offered on to be run to its
 *   result. The CLI surface coverage report of 2026-12-14 (Platform Development Notes doc-mxnsu9bhjy9i)
 *   found 369 of 411 write handlers that no E2E test runs as themselves, and the defects of that week
 *   sat exactly there: a handler that dropped or renamed a field, or answered for a route it never
 *   called. Writing those tests by hand would repeat 221 suites' setup; this lane reuses it.
 *
 *   THE ANSWER IN THE MCP SHAPE. A handler answers the route's envelope `{ ok, data, error }`. Done:
 *   `data` is the envelope's `data` with the names the node MCP tool gives the same values
 *   (test/helpers/cli-answer-shapes.ts: second names only, nothing added), `text` the JSON of the
 *   envelope's data as it came. Refused (`ok: false` or a throw): `isError`, and `text` is `CODE: message`, the form
 *   `toolError` gives on MCP, with the error's `details` after it, and `data` is the error itself
 *   (code, message, details). `offered` is false for a refusal that names a missing permission and no
 *   page where one press allows it (/v1/allow?), which on the node MCP is a tool left out. A tool with no CLI
 *   handler, and a session whose token was issued for the MCP endpoint (which every REST route refuses
 *   and no CLI holds), fall back to the node MCP; AIMEAT_E2E_TOOL_SURFACE_LOG (a file path) records
 *   each such call and each handler call, so a run says what it covered.
 * @structure refusedForPermission · callToolOnCli · logSurface
 * @version-history
 *   v1.1.0 — 2026-12-25 — The answer has the node MCP's names for the same values, and `offered` reads a
 *     permission refusal in every form a route gives it, so the suites that were left out run here too.
 *   v1.0.0 — 2026-12-15 — Initial (the CLI surface lane).
 */
import { appendFileSync } from 'node:fs';
import { inMcpNames } from './cli-answer-shapes.js';
import type { McpSession, ToolAnswer } from './mcp-session.js';

type Handler = { name: string; handler: (ctx: unknown, input: Record<string, unknown>) => Promise<any> };
let table: Map<string, Handler> | null = null;
let Client: (new (base: string, token: string) => unknown) | null = null;

/** A token's payload, or an empty object for a token that is not a JWT. */
function payloadOf(token: string): { sub?: string; owner?: string; aud?: string | string[] } {
    try { return JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8')); } catch { return {}; }
}

/** The token's audience as one string ('' when it names none). */
function audienceOf(token: string): string {
    const aud = payloadOf(token).aud;
    return Array.isArray(aud) ? aud.join(' ') : String(aud ?? '');
}

/** The agent and owner names in a token's subject (`name#owner@node`); an owner's token has no agent. */
function principalOf(token: string): { agent?: string; owner?: string } {
    try {
        const payload = payloadOf(token);
        const sub = String(payload.sub ?? '');
        if (!sub.includes('#')) return { owner: payload.owner ?? sub.split('@')[0] };
        const [agent, rest] = sub.split('#') as [string, string];
        return { agent, owner: payload.owner ?? rest.split('@')[0] };
    } catch { return {}; }
}

/** One line in the lane's log: `cli <tool> ok|refused` or `mcp <tool> no-handler`. */
function logSurface(line: string): void {
    const file = process.env.AIMEAT_E2E_TOOL_SURFACE_LOG;
    if (file) appendFileSync(file, `${line}\n`);
}

/**
 * The refusal says the token lacks a permission, in one of the three forms a route gives it: the code
 * SCOPE_DENIED, the page where the owner opens the permission, or the word that is asked. Any other
 * refusal is the route's own answer to a caller that may ask, which on the node MCP is an offered tool.
 */
function refusedForPermission(code: string, message: string, details: unknown): boolean {
    return code === 'SCOPE_DENIED' || typeof (details as { allow_url?: unknown } | undefined)?.allow_url === 'string'
        || /^Requires role .* one of scopes: /.test(message);
}

/**
 * Run `name` through its CLI dispatch handler as the session's principal, answered in callTool's shape.
 * Answers null when the tool has no CLI handler, so the caller uses the node MCP.
 */
export async function callToolOnCli(session: McpSession, name: string, args: Record<string, unknown>): Promise<ToolAnswer | null> {
    if (!table) {
        const { CONNECT_CLI_TOOLS } = await import('../../src/cli/connect/tool-call.js');
        table = new Map((CONNECT_CLI_TOOLS as Handler[]).map(t => [t.name, t]));
        Client = (await import('../../src/tool-dispatch/api-client.js')).AimeatClient as unknown as typeof Client;
    }
    const def = table.get(name);
    if (!def) { logSurface(`mcp ${name} no-handler`); return null; }
    // A token issued for the MCP endpoint (audience <base>/v1/mcp) is refused by every REST route,
    // and no CLI ever holds one: such a session stays on the node MCP.
    if (audienceOf(session.token).endsWith('/v1/mcp')) { logSurface(`mcp ${name} mcp-token`); return null; }
    // The connector runs a handler for one agent: `agentPath` is that agent's name, which a handler
    // takes as its default target (`/v1/agents/<agentPath>/...`). Read it from the token's subject.
    const { agent, owner } = principalOf(session.token);
    let r: any;
    try {
        r = await def.handler({ client: new Client!(session.base, session.token), config: { node_url: session.base, agent, owner }, agentPath: agent ?? session.label }, args);
    } catch (err) {
        const text = err instanceof Error ? err.message : String(err);
        logSurface(`cli ${name} refused`);
        return { isError: true, offered: true, data: { _text: text }, text };
    }
    if (r && typeof r === 'object' && r.ok === false) {
        const code = String(r.error?.code ?? r.code ?? 'ERROR');
        const message = String(r.error?.message ?? r.message ?? '');
        const details = r.error?.details ?? r.details;
        const text = `${code}: ${message}${details !== undefined ? ` ${JSON.stringify(details)}` : ''}`;
        const notOffered = refusedForPermission(code, message, details) && !text.includes('/v1/allow?');
        logSurface(`cli ${name} refused`);
        // As on MCP, a refusal's data is the error itself: its code, message and details.
        return { isError: true, offered: !notOffered, data: { ...(r.error ?? {}), error: code, code, message, ...(details !== undefined ? { details } : {}) }, text };
    }
    const data = r && typeof r === 'object' && r.ok === true && 'data' in r ? r.data : r;
    logSurface(`cli ${name} ok`);
    const text = typeof data === 'string' ? data : JSON.stringify(data ?? null);
    return { isError: false, offered: true, data: inMcpNames(name, data), text };
}
