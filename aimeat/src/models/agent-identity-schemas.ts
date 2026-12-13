/**
 * @file src/models/agent-identity-schemas.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The input shape of an agent's identity in another system (Microsoft Entra, Okta,
 *   SPIFFE, AWS, an A2A agent card, a DID, a Web Bot Auth key directory, ERC-8004, a model
 *   provider's id…), shared by the REST routes (routes/agents/identities.ts), the MCP tool
 *   aimeat_agent_identities, the identify_platform onboarding step and the service
 *   (services/agent/identities.ts).
 *
 *   `system` is a free lowercase word, so a new system needs no code. The caller gives only what it
 *   knows (system, id, issuer, url); the status, the check method and the check time are the node's,
 *   and an object carrying them has them stripped here, never stored. Another identity never grants
 *   a right: rights stay on the agent's own GAII.
 * @structure AGENT_IDENTITIES_MAX · isHttpsUrl · AgentIdentityInputSchema · AgentIdentityListSchema ·
 *   AgentIdentitiesPutSchema · AgentIdentityRefSchema · AgentIdentityInput
 * @version-history
 *   v1.0.0 — 2026-12-13 — Initial (decision-agentin-tunnukset-ja-hello-integraation-kyvykkyyskoe-viisi-l).
 */
import { z } from 'zod';

/** The most identities one agent holds. */
export const AGENT_IDENTITIES_MAX = 20;

const SYSTEM_PATTERN = /^[a-z0-9][a-z0-9._-]{0,39}$/;

/** True for a full https:// address. */
export function isHttpsUrl(u: string): boolean {
    return URL.canParse(u) && new URL(u).protocol === 'https:';
}

const httpsUrl = z.string().trim().max(500).refine(isHttpsUrl, { message: 'The address must be a full https:// address.' });

/** One identity as a caller gives it. Unknown keys (status, method, verifiedAt…) are stripped. */
export const AgentIdentityInputSchema = z.object({
    system: z.string().trim().toLowerCase().max(40).regex(SYSTEM_PATTERN, {
        message: 'system is one lowercase word: letters, digits, dot, dash or underscore, at most 40 characters.',
    }).describe('The other system, one lowercase word: entra, okta, spiffe, aws, a2a, did, webbotauth, erc8004, xai, ee-agent, or any other.'),
    id: z.string().trim().min(1).max(300).describe('The agent\'s id in that system (an object id, a SPIFFE id, a DID, a card URL…).'),
    issuer: z.string().trim().max(200).optional().describe('The issuer or trust domain: an Entra tenant, a SPIFFE trust domain, a card\'s host.'),
    url: httpsUrl.optional().describe('An https address of a document the node can fetch to check the identity: an A2A card, a key directory.'),
});

export type AgentIdentityInput = z.infer<typeof AgentIdentityInputSchema>;

export const AgentIdentityListSchema = z.array(AgentIdentityInputSchema).max(AGENT_IDENTITIES_MAX);

/** PUT /v1/agents/:name/identities. */
export const AgentIdentitiesPutSchema = z.object({ identities: AgentIdentityListSchema });

/** DELETE /v1/agents/:name/identities and POST /v1/agents/:name/identities/verify. */
export const AgentIdentityRefSchema = z.object({
    system: z.string().trim().toLowerCase().max(40).regex(SYSTEM_PATTERN),
    id: z.string().trim().min(1).max(300),
});
