/**
 * @file src/mcp/organism-agent-gate.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Refuses a node MCP tool call that names an organism the agent may not know, or one that
 *   does not admit this agent (agentAccess 'listed', services/place/agent-access.ts). Every MCP
 *   session is an agent, and the organism tools resolve the agent's owner and check the owner's
 *   membership, so without this an agent passes wherever its owner does. Applied at registration, like
 *   the usage measurement in tool-usage-wrap.ts, so a tool added later is covered without its author
 *   knowing the rule exists. The connector MCP calls the REST routes, which carry the same guards
 *   (middleware/organism-known.ts, routes/organisms.ts) or ask the same rule in their service.
 *
 *   AN ORGANISM THE CALLER MAY NOT KNOW (services/place/known-to.ts) answers NOT_FOUND, and so does an
 *   id that names nothing, with one sentence and before the tool runs (Jouni, 2026-12-25). An id this node does
 *   not hold passes on when the call names another node or the person is a member of that organism on
 *   another one: mcp/member-node-forward.ts sends it there.
 *
 *   WHICH ARGUMENTS NAME AN ORGANISM. ORGANISM_ARGUMENTS, every top-level input name the tool catalog
 *   uses for an organism id: `organism_id`, and `organism` (the secret share, Design Book and customer
 *   due diligence tools). test/unit/mcp-organism-agent-gate.test.ts walks the catalog and fails when a
 *   tool names an organism under a name this list does not hold. Until 2026-12-15 the gate read
 *   `organism_id` only (security review M15, F-eb86ccc3b2).
 * @structure ORGANISM_ARGUMENTS · withOrganismAgentGate(register, principal, storage, opts) → a registrar
 * @usage patchable.tool = withOrganismAgentGate(originalTool, () => agentGaii, storage, { config, roles, scopes });
 * @version-history
 *   2026-12-29 — aimeat_workspace_follow with `follow: false` passes: it was refused where the REST route
 *     and the CLI handler stop the follow.
 *   2026-12-26 — aimeat_company_create and aimeat_company_update store the organism id they are given, as
 *     REST does: an id this node does not hold was refused.
 *   2026-12-25 — ORGANISM_ARGUMENTS lives in tool-catalog/organism-arguments.ts, which the connector reads too.
 *   2026-12-25 — A private organism the caller has no relation to and an id that names nothing are one
 *     NOT_FOUND, before the tool runs (consumer accounts phase 1, row 7).
 *   2026-12-15 — Reads every argument name in ORGANISM_ARGUMENTS, `organism` beside `organism_id`
 *     (security review M15, F-eb86ccc3b2).
 *   v1.0.0 — 2026-09-28 — Initial.
 */
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { ORGANISM_ARGUMENTS } from '../tool-catalog/organism-arguments.js';
import { agentBarred, agentBarredMessage } from '../services/place/agent-access.js';
import { knownOrganism, ORGANISM_NOT_FOUND } from '../services/place/known-to.js';
import { forwardingDeps } from '../services/federation-acts/forward.js';
import { organismOnlyElsewhere } from '../services/federation/member-act/memberships.js';
import { isForwardedTool } from '../tool-catalog/member-node.js';
import { localAccountName, ownerGhiiOf } from '../utils/gaii.js';
import { toolError } from './tool-error.js';

type AnyFn = (...args: unknown[]) => unknown;

export { ORGANISM_ARGUMENTS };

/**
 * The tools that answer an organism the caller may not know by a rule of their own, a private one and a
 * missing one alike: the two lists, whose argument narrows what the caller reads of their own; the join
 * (services/organism-read/member.ts organismToJoin); and the kit in force, which refuses a non-member
 * and with view "defaults" reads no organism at all (services/design-book/kit-defaults.ts). A company's
 * `organism_id` is a word the company keeps: the tools store it and look nothing up, as POST and PATCH
 * /v1/companies do, so the answer is the same for every id.
 */
const OWN_RULE_TOOLS: ReadonlySet<string> = new Set([
  'aimeat_trail_list', 'aimeat_skill_list', 'aimeat_organism_join', 'aimeat_designbook_kit', 'aimeat_company_create', 'aimeat_company_update',
]);

/**
 * Stopping a follow changes only the person's own list of follows, so the gate does not ask about the
 * organism: DELETE /v1/workspace-follows does not either. The service names nothing of a place the caller
 * may not read (services/workspace-follow/follow.ts stopFollowing), so every organism id answers alike.
 */
const stopsOwnFollow = (tool: string, input: Record<string, unknown> | undefined): boolean =>
  tool === 'aimeat_workspace_follow' && input?.follow === false;

/** The organism ids a call's input names, once each. */
function organismsNamed(input: unknown): string[] {
  if (!input || typeof input !== 'object') return [];
  const named = ORGANISM_ARGUMENTS.map(k => (input as Record<string, unknown>)[k]).filter((v): v is string => typeof v === 'string' && !!v);
  return [...new Set(named)];
}

export function withOrganismAgentGate(
  register: AnyFn, principal: () => string, storage: Storage,
  opts: { config: AimeatConfig; roles?: (() => readonly string[]) | undefined; scopes?: (() => readonly string[]) | undefined },
): AnyFn {
  return (...args: unknown[]) => {
    const last = args.length - 1;
    const handler = args[last];
    if (typeof handler !== 'function') return register(...args);
    const ownRule = OWN_RULE_TOOLS.has(String(args[0]));

    const gated = async (...handlerArgs: unknown[]): Promise<unknown> => {
      const gaii = principal();
      const input = handlerArgs[0] as Record<string, unknown>;
      if (stopsOwnFollow(String(args[0]), input)) return (handler as AnyFn)(...handlerArgs);
      // Only a tool the forward really sends may skip this node's answer; any other runs here.
      const forwards = isForwardedTool(String(args[0])) && !!forwardingDeps(opts.config.nodeId);
      const node = typeof input?.node === 'string' ? input.node.trim() : '';
      const sentAway = forwards && !!node && node !== opts.config.nodeId;
      for (const organismId of sentAway ? [] : organismsNamed(input)) {
        const organism = await knownOrganism(storage, organismId, {
          principal: gaii, owner: localAccountName(gaii),
          auth: { sub: gaii, owner: localAccountName(gaii), roles: opts.roles?.() ?? ['agent'], scopes: opts.scopes?.() ?? [] },
        });
        if (!organism && !ownRule) {
          // Asked for a hidden and for a missing organism, so the refusal costs the same.
          const elsewhere = await organismOnlyElsewhere(storage, ownerGhiiOf(gaii), organismId);
          if (forwards && elsewhere && input.organism_id === organismId) continue;
          return toolError('NOT_FOUND', ORGANISM_NOT_FOUND);
        }
        if (organism && agentBarred(organism, gaii)) {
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
