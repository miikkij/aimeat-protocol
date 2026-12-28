/**
 * @file src/services/federation-acts/discover.ts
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
 *   2026-12-28 — A search that another server sent here asks no other node, whoever calls this (security review portion 89).
 *   v1.2.0 — 2026-12-28 — An `unreached` entry whose message the other node wrote says so (security review portion 87).
 *   v1.1.0 — 2026-12-23 — An entry's `node` is the server that answered, an address to press is this server's own,
 *     and long texts are cut (security review portion 46, F-836339cdaa).
 *   v1.0.0 — 2026-12-13 — Initial (federation phase 3).
 */
import { forwardToolCall, sentHereRefusal, type ForwardCaller, type ForwardDeps } from './forward.js';
import { memberNodes } from '../federation/member-act/memberships.js';

/** How long one node has to answer (decision V6). */
export const DISCOVER_NODE_MS = 3_000;
/** The most entries one node's answer adds. */
const PER_NODE_LIMIT = 20;
/** The longest text one field of another server's answer adds to a search result. */
const TEXT_MAX = 2_000;
const shorten = (s: string, max = TEXT_MAX): string => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

export interface OtherServers {
  /** The entries the other nodes found; each names its node in `node`. */
  entries: unknown[];
  /** Each node asked, and how many it found. */
  servers: Array<{ node: string; total: number }>;
  /** The nodes that did not answer or refused, with the reason (and, for a missing consent, the address). */
  unreached: Array<{ node: string; code: string; message: string; allow_url?: string;
    /** The other node wrote the message (ForwardRefusal). */
    refused_there?: true }>;
}

/** Ask the person's other nodes. Null when the person has none, when another server sent the search here, or when it is a map probe. */
export async function discoverOnMemberNodes(
  deps: ForwardDeps, caller: ForwardCaller, input: Record<string, unknown>,
): Promise<OtherServers | null> {
  if (input.mode === 'map' || sentHereRefusal(caller)) return null;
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
      // The address is this server's own: forward.ts takes out what another server's refusal names (withoutPress).
      const allow = a.code === 'CONSENT_REQUIRED' ? (a.details as { allow_url?: unknown } | undefined)?.allow_url : undefined;
      out.unreached.push({ node: a.node, code: shorten(a.code, 80), message: shorten(a.message), ...(typeof allow === 'string' ? { allow_url: allow } : {}), ...(a.refused_there ? { refused_there: true as const } : {}) });
      continue;
    }
    const result = (a.result ?? {}) as { entries?: unknown; total?: unknown };
    const entries = (Array.isArray(result.entries) ? result.entries.slice(0, limit) : []).filter(e => e && typeof e === 'object' && !Array.isArray(e)) as Record<string, unknown>[];
    // The node that answered is the one the entry is on, whatever the entry says: a caller opens it there.
    out.entries.push(...entries.map(e => ({
      ...Object.fromEntries(Object.entries(e).map(([k, v]) => [k, typeof v === 'string' ? shorten(v) : v])), node: a.node,
    })));
    out.servers.push({ node: a.node, total: typeof result.total === 'number' ? result.total : entries.length });
  }
  return out;
}
