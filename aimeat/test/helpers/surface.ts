/**
 * @file test/helpers/surface.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What an MCP suite asks when its callTool may run on two surfaces: the node MCP tool, or
 *   the tool's CLI dispatch handler (the CLI surface lane, test/helpers/cli-surface.ts).
 *
 *   THE RULE. An assertion states what BOTH surfaces promise. Where they answer the same thing in two
 *   forms, the assertion names each form here and holds the surface of this run to its own: it never
 *   accepts either form on either surface. What only the node MCP has (tools/list, resources, the
 *   handshake) goes behind `nodeMcpOnly`, which skips the test in the lane with its reason and does
 *   nothing on the node MCP.
 * @structure ON_CLI · onSurface() · nodeMcpOnly() · refusedWith()
 * @usage
 *   import { nodeMcpOnly, onSurface, refusedWith } from './helpers/surface.js';
 *   await test('the tool list holds it', async () => { nodeMcpOnly('it reads tools/list'); ... });
 *   refusedWith(r, { mcp: 'FORBIDDEN', cli: 'ACCESS_DENIED' }, 'a member decides');
 * @version-history
 *   v1.0.0 -- 2026-12-25 -- Initial: the suites excluded from the CLI surface lane move into it.
 */
import { skip } from './skip.js';

/** This run's callTool goes through the CLI dispatch handlers. */
export const ON_CLI = process.env.AIMEAT_E2E_TOOL_SURFACE === 'cli';

/** The value that holds on the surface of this run. */
export function onSurface<T>(value: { mcp: T; cli: T }): T {
    return ON_CLI ? value.cli : value.mcp;
}

/** Skip this test in the CLI surface lane: it asks about something that only the node MCP has. */
export function nodeMcpOnly(reason: string): void {
    if (ON_CLI) skip(`node MCP only: ${reason}`);
}

/** Hold a refusal to the code its surface gives: `CODE: message`, or a tool's JSON with `code`, `error.code` or `error: "CODE: message"`. */
export function refusedWith(r: { isError: boolean; data: any; text: string }, code: string | { mcp: string; cli: string }, what: string): void {
    const want = typeof code === 'string' ? code : onSurface(code);
    const codeOf = (s: unknown) => /^([A-Z][A-Z0-9_]+): /.exec(String(s))?.[1];
    const got = codeOf(r.text) ?? r.data?.code ?? r.data?.error?.code ?? codeOf(r.data?.error);
    if (!r.isError || got !== want) throw new Error(`${what}: expected the refusal ${want}, got ${r.isError ? 'the refusal' : 'the answer'} ${r.text.slice(0, 300)}`);
}
