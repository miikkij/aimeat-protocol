/**
 * @file src/mcp/skill-accessor.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who reads the skills registry over MCP: the SkillAccessor that the aimeat_skill_*
 *   tools (mcp/skills.ts) and the MCP Skills extension (mcp/skills-extension.ts) hand to
 *   services/skills.ts. One function, so the two MCP code paths that read a skill decide access on
 *   the same facts: the session's principal, its owner's account, its scopes and its caller.
 *
 *   Node scope is the operator's, asked of THIS AGENT: an operator account's agent holding
 *   operator:admin (services/operator/principal.ts), never the owner record alone. The shared
 *   anonymous principal reads as a reader with no account, as routes/skills.ts accessorOf reads it
 *   on REST: 'members' means this node's accounts, and that principal is not one of them.
 * @structure mcpSkillAccessor(storage, config, agentGaii, scopes, caller?) → () => Promise<SkillAccessor>
 * @usage
 *   const accessor = mcpSkillAccessor(storage, config, agentGaii, scopes, caller);
 *   const skill = await resolveSkillRef(storage, config, ref, await accessor());
 * @version-history
 *   v1.0.0 — 2026-11-29 — Moved out of mcp/skills.ts unchanged, for the MCP Skills extension
 *     (wish-skills-over-mcp-noden-skillit-mcp-n-skills-laajennuksena).
 */
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { parseGAII, localAccountName } from '../utils/gaii.js';
import { resolveOperatorAgentName } from '../services/operator/principal.js';
import type { SkillAccessor } from '../services/skills.js';
import { readerForAgent, readerFor } from '../services/classification/reader.js';
import { agentSessionCaller, type CallerContext } from '../services/caller-context.js';
import { isAnonymousPrincipal } from '../auth/anonymous-principal.js';

/** The owner's bare account name for a principal, or null when it names no account. */
export function skillOwnerName(agentGaii: string): string | null {
    return parseGAII(agentGaii) ? localAccountName(agentGaii) : null;
}

/** The accessor for one MCP principal; built on each call, because scopes and the operator answer can change. */
export function mcpSkillAccessor(
    storage: Storage,
    config: AimeatConfig,
    agentGaii: string,
    scopes: readonly string[],
    caller?: () => CallerContext,
): () => Promise<SkillAccessor> {
    const ownerName = skillOwnerName(agentGaii);
    const anonymous = isAnonymousPrincipal({ sub: agentGaii });
    return async () => anonymous ? {
        ownerName: null,
        reader: readerFor({ storage, config }, null),
    } : ({
        ownerName,
        isOperator: (await resolveOperatorAgentName(storage, agentGaii, scopes)) !== null,
        sub: agentGaii,
        gaii: agentGaii,
        reader: readerForAgent({ storage, config }, agentGaii, scopes),
        // The workspace WRITE rule for a workspace skill decides on the session (secaudit 2026-10).
        caller: caller ? caller() : agentSessionCaller(agentGaii, ownerName ?? '', scopes, config.nodeId, storage),
    });
}
