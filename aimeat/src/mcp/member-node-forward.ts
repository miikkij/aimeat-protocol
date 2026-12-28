/**
 * @file src/mcp/member-node-forward.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The node MCP's half of a forwarded tool call (federation phase 3, decision V3 of
 *   2026-12-13: one wrapper at registration, and the AI uses the same tools as before).
 *
 *   A tool of tool-catalog/member-node.ts that names `node` (another node), or an organism this node
 *   does not hold and the person's membership map places on another node, is sent there by
 *   services/federation-acts/forward.ts forwardToolCall, the same service POST
 *   /v1/federation/forward runs. The answer is `{ node, result }`, so the AI sees which node it came
 *   from; a refusal keeps the other node's code (`toolError`). Any other call runs the tool's own
 *   handler here, without `node`.
 *
 *   aimeat_discover with no `node` runs here and then asks the person's other nodes too
 *   (member-act/discover.ts): their entries come back under `other_servers`, each naming its node,
 *   with the nodes that did not answer.
 *
 *   Where it sits: inside the organism agent gate (which passes an organism this node does not hold)
 *   and outside the app reference input, so the other node reads an app name as it was sent.
 *   mcp/tool-registrar.ts has the whole chain.
 * @structure withMemberNodeForward(register, deps)
 * @usage const forwarded = withMemberNodeForward(gated, { principal: () => agentGaii, scopes: () => scopes, config });
 * @version-history
 *   2026-12-28 — A forwarded answer, that node's refusal and its findings state a writer from outside, so the
 *     others' text notice marks them (security review portion 87).
 *   2026-12-24 — The notes and message tools of a connected home account; a tool with an output schema answers its own fields and `node`.
 *   v1.1.0 — 2026-12-16 — The answer names what the call paced on the other server (`paced`, federation phase A.2), and the
 *     money it was charged there (`money`, phase A.3).
 *   v1.0.0 — 2026-12-13 — Initial (federation phase 3).
 */
import type { AimeatConfig } from '../config.js';
import { isForwardedTool } from '../tool-catalog/member-node.js';
import { forwardingDeps, forwardToolCall, nodeForCall } from '../services/federation-acts/forward.js';
import { discoverOnMemberNodes, type OtherServers } from '../services/federation-acts/discover.js';
import { ownerGhiiOf } from '../utils/gaii.js';
import { logger } from '../utils/logger.js';
import { toolError } from './tool-error.js';
import { withOutsideWriter, wroteAnything } from './others-text-writers.js';

type AnyFn = (...args: unknown[]) => unknown;
type TextResult = { content?: Array<{ type: string; text?: string }>; structuredContent?: unknown; isError?: boolean };

export interface MemberNodeForwardDeps {
  principal: () => string;
  scopes: () => readonly string[];
  config: Pick<AimeatConfig, 'nodeId'>;
}

/** The forwarded answer as the tool's result: text, and structured content when the tool declares an output schema. */
function forwardedResult(node: string, result: unknown, structured: boolean, paced?: number, money?: unknown[]): TextResult {
  // `paced`: the morsels of the person's balance the call paced there (phase A.2); `money`: what it was charged (A.3).
  // A tool with an output schema answers its own fields, with the node beside them.
  if (structured && result && typeof result === 'object' && !Array.isArray(result)) {
    const own = { ...result, node };
    return { content: [{ type: 'text', text: JSON.stringify(own) }], structuredContent: own };
  }
  const payload = { node, result, ...(paced !== undefined ? { paced } : {}), ...(money?.length ? { money } : {}) };
  return {
    content: [{ type: 'text', text: JSON.stringify(payload) }],
    ...(structured ? { structuredContent: payload } : {}),
  };
}

/** This node's discover result with the other nodes' findings beside it, under `other_servers`. */
function withOtherServers(local: unknown, other: OtherServers): unknown {
  const r = local as TextResult;
  const first = r?.content?.[0];
  if (!r || r.isError || !first || first.type !== 'text' || typeof first.text !== 'string') return local;
  try {
    const parsed = JSON.parse(first.text) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return local;
    const both = { ...r, content: [{ ...first, text: JSON.stringify({ ...(parsed as object), other_servers: other }) }, ...(r.content?.slice(1) ?? [])] };
    return withOutsideWriter(both, wroteAnything(other));
  } catch (err) {
    logger.warn('member-node-forward: the discover answer was not JSON; the other servers are left out', { error: (err as Error).message });
    return local;
  }
}

export function withMemberNodeForward(register: AnyFn, deps: MemberNodeForwardDeps): AnyFn {
  return (...args: unknown[]) => {
    const name = args[0] as string;
    const last = args.length - 1;
    const handler = args[last];
    if (typeof handler !== 'function' || !isForwardedTool(name)) return register(...args);
    const structured = !!(args[1] && typeof args[1] === 'object' && (args[1] as { outputSchema?: unknown }).outputSchema);

    const wrapped = async (...handlerArgs: unknown[]): Promise<unknown> => {
      const input = (handlerArgs[0] && typeof handlerArgs[0] === 'object' ? handlerArgs[0] : {}) as Record<string, unknown>;
      const { node: _node, ...local } = input;
      void _node;
      const run = () => (handler as AnyFn)(local, ...handlerArgs.slice(1));
      const fd = forwardingDeps(deps.config.nodeId);
      if (!fd) return run();
      const principal = deps.principal();
      const caller = { principal, ownerGhii: ownerGhiiOf(principal), scopes: deps.scopes() };
      const node = await nodeForCall(fd, caller.ownerGhii, input);
      if (node) {
        const out = await forwardToolCall(fd, caller, { node, tool: name, input: local });
        // Another server composed the answer, so it is marked whatever names that server put in it.
        return out.ok ? withOutsideWriter(forwardedResult(out.node, out.result, structured, out.paced, out.money), true)
          : withOutsideWriter(toolError(out.code, `${out.message} (${out.node})`), out.refused_there === true);
      }
      const result = await run();
      if (name !== 'aimeat_discover') return result;
      const other = await discoverOnMemberNodes(fd, caller, local);
      return other ? withOtherServers(result, other) : result;
    };

    const next = [...args];
    next[last] = wrapped;
    return register(...next);
  };
}
