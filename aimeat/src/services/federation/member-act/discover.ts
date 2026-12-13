/**
 * @file src/services/federation/member-act/discover.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description aimeat_discover across the person's network (federation phase 3, decision V6 of
 *   2026-12-13): the nodes where the person has a member account are asked in parallel, each with
 *   three seconds, and what they found comes back beside this node's own results. A node that does
 *   not answer, or refuses, is named in `unreached` with its reason, never hidden.
 *
 *   Only the nodes on the person's membership map are asked (memberships.ts), so the cost grows with
 *   the person's own memberships and never with the size of the network. Each node is asked through
 *   forwardToolCall (forward.ts) with the person's consent and the caller's scopes, so a node they
 *   have not let this node act on is named with the address where they allow it. GET /v1/discover and
 *   the node MCP's aimeat_discover (mcp/member-node-forward.ts) both call discoverOnMemberNodes().
 * @structure DISCOVER_NODE_MS · OtherServers · discoverOnMemberNodes()
 * @usage const other = await discoverOnMemberNodes(deps, caller, { q, type, scope, limit });
 * @version-history
 *   v1.0.0 — 2026-12-13 — Initial (federation phase 3).
 */
import { forwardToolCall, type ForwardCaller, type ForwardDeps } from './forward.js';
import { memberNodes } from './memberships.js';

/** How long one node has to answer (decision V6). */
export const DISCOVER_NODE_MS = 3_000;
/** The most entries one node's answer adds. */
const PER_NODE_LIMIT = 20;

export interface OtherServers {
  /** The entries the other nodes found; each names its node in `node`. */
  entries: unknown[];
  /** Each node asked, and how many it found. */
  servers: Array<{ node: string; total: number }>;
  /** The nodes that did not answer or refused, with the reason (and, for a missing consent, the address). */
  unreached: Array<{ node: string; code: string; message: string; allow_url?: string }>;
}

/** Ask the person's other nodes. Null when the person has none, or when the search is a map probe. */
export async function discoverOnMemberNodes(
  deps: ForwardDeps, caller: ForwardCaller, input: Record<string, unknown>,
): Promise<OtherServers | null> {
  if (input.mode === 'map') return null;
  const nodes = (await memberNodes(deps.storage, caller.ownerGhii)).filter(n => n !== deps.config.nodeId);
  if (!nodes.length) return null;
  const limit = typeof input.limit === 'number' ? Math.min(Math.max(1, Math.floor(input.limit)), PER_NODE_LIMIT) : PER_NODE_LIMIT;
  const { node: _drop, ...rest } = input;
  void _drop;
  const answers = await Promise.all(nodes.map(node => forwardToolCall(deps, caller, {
    node, tool: 'aimeat_discover', input: { ...rest, limit }, timeoutMs: DISCOVER_NODE_MS,
  })));
  const out: OtherServers = { entries: [], servers: [], unreached: [] };
  for (const a of answers) {
    if (!a.ok) {
      const allow = (a.details as { allow_url?: unknown } | undefined)?.allow_url;
      out.unreached.push({ node: a.node, code: a.code, message: a.message, ...(typeof allow === 'string' ? { allow_url: allow } : {}) });
      continue;
    }
    const result = (a.result ?? {}) as { entries?: unknown; total?: unknown };
    const entries = Array.isArray(result.entries) ? result.entries.slice(0, limit) : [];
    // An entry names the node it is on; one that did not is given it here.
    out.entries.push(...entries.map(e => (e && typeof e === 'object' ? { ...(e as Record<string, unknown>), node: (e as { node?: unknown }).node ?? a.node } : e)));
    out.servers.push({ node: a.node, total: typeof result.total === 'number' ? result.total : entries.length });
  }
  return out;
}
