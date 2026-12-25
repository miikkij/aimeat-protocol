/**
 * @file src/services/knowledge/organism-contribute.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who may share a knowledge package with an organism: the one check behind POST
 *   /v1/knowledge/:id/contribute and the import's `overrides.organism_share` (POST /v1/knowledge/import,
 *   aimeat_knowledge_create).
 *
 *   WHY THIS FILE EXISTS. The contribute route asked for the organism, an active membership of the
 *   caller's account and the organism's admission of the calling agent. The import's organism share
 *   wrote the same consent and asked none of the three, so an agent outside an organism listed a package
 *   in it, under its name, to its members (secaudit2026nov26 F2). Both now ask this function before
 *   anything is written.
 * @structure OrganismContributeRefusal · organismContributeRefusal(storage, organismId, ownerName, principal)
 * @usage
 *   const refused = await organismContributeRefusal(storage, organismId, req.auth!.owner, principal);
 *   if (refused) return res.status(refused.status).json(error(nodeId, refused.code, refused.message));
 * @version-history
 *   2026-12-25 — A private organism the caller has no relation to answers as a missing one
 *     (organism/known-to.ts; consumer accounts phase 1, row 7).
 *   v1.0.0 — 2026-11-28 — Initial: moved out of routes/knowledge/organism.ts (secaudit2026nov26 F2).
 */
import type { Storage, OrganismRecord } from '../../storage/interface.js';
import { agentBarred, agentBarredMessage } from '../organism/agent-access.js';
import { knownOrganism } from '../organism/known-to.js';

export interface OrganismContributeRefusal {
    status: 400 | 403 | 404;
    code: 'INVALID_INPUT' | 'NOT_FOUND' | 'NOT_MEMBER' | 'AGENT_NOT_ADMITTED';
    message: string;
}

/**
 * The refusal for sharing a package with `organismId`, or null with the organism when the caller may.
 * `ownerName` is the caller's account (the token's owner) and `principal` its resolved identity.
 */
export async function organismContributeRefusal(
    storage: Storage, organismId: unknown, ownerName: string, principal: string,
): Promise<{ refusal: OrganismContributeRefusal } | { refusal: null; organism: OrganismRecord }> {
    if (typeof organismId !== 'string' || !organismId) {
        return { refusal: { status: 400, code: 'INVALID_INPUT', message: 'The organism to share with is named by its id, a string.' } };
    }
    // A private organism the caller has no relation to answers as a missing one.
    const organism = await knownOrganism(storage, organismId, { principal, owner: ownerName });
    if (!organism) return { refusal: { status: 404, code: 'NOT_FOUND', message: 'Organism not found' } };
    // An invited or banned owner holds a membership row too; only an active one is a member, as at
    // every other organism gate (organism-namespace-access.ts).
    const membership = await storage.getMembership(organismId, ownerName);
    if (!membership || membership.status !== 'active') {
        return { refusal: { status: 403, code: 'NOT_MEMBER', message: 'You are not a member of this organism' } };
    }
    if (agentBarred(organism, principal)) {
        return { refusal: { status: 403, code: 'AGENT_NOT_ADMITTED', message: agentBarredMessage(organism, principal) } };
    }
    return { refusal: null, organism };
}
