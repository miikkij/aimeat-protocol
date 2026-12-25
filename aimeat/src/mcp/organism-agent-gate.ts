/**
 * @file src/mcp/organism-agent-gate.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Refuses a node MCP tool call that names an organism which does not admit this agent
 *   (agentAccess 'listed', services/organism/agent-access.ts). Every MCP session is an agent, and the
 *   organism tools resolve the agent's owner and check the owner's membership, so without this an
 *   agent passes wherever its owner does. Applied at registration, like the usage measurement in
 *   tool-usage-wrap.ts, so a tool added later is covered without its author knowing the rule exists.
 *   The connector MCP calls the REST routes, which carry the same guard (routes/organisms.ts) or ask
 *   the same rule in their service.
 *
 *   WHICH ARGUMENTS NAME AN ORGANISM. ORGANISM_ARGUMENTS, every top-level input name the tool catalog
 *   uses for an organism id: `organism_id`, and `organism` (the secret share, Design Book and customer
 *   due diligence tools). test/unit/mcp-organism-agent-gate.test.ts walks the catalog and fails when a
 *   tool names an organism under a name this list does not hold. Until 2026-12-15 the gate read
 *   `organism_id` only (security review M15, F-eb86ccc3b2).
 * @structure ORGANISM_ARGUMENTS · withOrganismAgentGate(register, principal, storage) → a registrar
 * @usage patchable.tool = withOrganismAgentGate(originalTool, () => agentGaii, storage);
 * @version-history
 *   2026-12-25 — ORGANISM_ARGUMENTS lives in tool-catalog/organism-arguments.ts, which the connector reads too.
 *   2026-12-15 — Reads every argument name in ORGANISM_ARGUMENTS, `organism` beside `organism_id`
 *     (security review M15, F-eb86ccc3b2).
 *   v1.0.0 — 2026-09-28 — Initial.
 */
import type { Storage } from '../storage/interface.js';
import { barredAgentFor, agentBarredMessage } from '../services/organism/agent-access.js';
import { ORGANISM_ARGUMENTS } from '../tool-catalog/organism-arguments.js';
import { toolError } from './tool-error.js';

type AnyFn = (...args: unknown[]) => unknown;

export { ORGANISM_ARGUMENTS };

/** The organism ids a call's input names, once each. */
function organismsNamed(input: unknown): string[] {
  if (!input || typeof input !== 'object') return [];
  const named = ORGANISM_ARGUMENTS.map(k => (input as Record<string, unknown>)[k]).filter((v): v is string => typeof v === 'string' && !!v);
  return [...new Set(named)];
}

export function withOrganismAgentGate(register: AnyFn, principal: () => string, storage: Pick<Storage, 'getOrganism'>): AnyFn {
  return (...args: unknown[]) => {
    const last = args.length - 1;
    const handler = args[last];
    if (typeof handler !== 'function') return register(...args);

    const gated = async (...handlerArgs: unknown[]): Promise<unknown> => {
      const gaii = principal();
      for (const organismId of organismsNamed(handlerArgs[0])) {
        const organism = await barredAgentFor(storage, organismId, gaii);
        if (organism) {
          // The same code the REST routes answer (routes/organisms.ts).
          return toolError('AGENT_NOT_ADMITTED', agentBarredMessage(organism, gaii));
        }
      }
      return (handler as AnyFn)(...handlerArgs);
    };

    const next = [...args];
    next[last] = gated;
    return register(...next);
  };
}
