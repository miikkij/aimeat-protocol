/**
 * @file src/routes/agents/identities.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description REST endpoints for an agent's identities in other systems (Microsoft Entra, Okta,
 *   SPIFFE, an A2A agent card, a DID, a Web Bot Auth key directory, ERC-8004, a model provider's id…).
 *   The list never grants a right; the work is services/agent/identities.ts, which the MCP tool
 *   aimeat_agent_identities calls too.
 *
 *   WHO. The agent itself, or its own owner in person (mayActOnAgent, utils/gaii.ts), as on
 *   /v1/agents/:name/capabilities. The shared anonymous principal is refused on every write. A
 *   write from the agent is `claimed`, from the owner `added_by_owner`. Removing one is also open to
 *   another agent of the owner holding agent:write, because an entry gives no right (Jouni, 2026-12-25).
 *   A caller never sets `verified`: only POST .../verify does, by the node's own check.
 * @structure
 *   - GET    /v1/agents/:name/identities         -- the list
 *   - PUT    /v1/agents/:name/identities         -- the agent reports, or the owner adds (merge by system + id)
 *   - DELETE /v1/agents/:name/identities         -- remove one { system, id }
 *   - POST   /v1/agents/:name/identities/verify  -- the node checks one { system, id } (key on web)
 * @version-history
 *   2026-12-25 — DELETE is open to the agent itself and to the owner's other agents holding agent:write
 *     (security review, item E1.1).
 *   2026-12-16 — POST .../verify answers `message`, "Checked at <host>: …" when the check passed, and the
 *     identity carries `verifiedHost` (decision-an-agent-identity-check-shows-the-host-it-was-checked-at,
 *     security review portion 20).
 *   v1.0.0 — 2026-12-13 — Initial (decision-agentin-tunnukset-ja-hello-integraation-kyvykkyyskoe-viisi-l).
 */

import { Router, type Request, type Response } from 'express';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { success, error } from '../../middleware/envelope.js';
import { refuseNotYours } from '../../middleware/refusals.js';
import { requireAuth } from '../../auth/middleware.js';
import { requireScopeUnlessSelf } from '../../auth/self-or-scope.js';
import { refuseAnonymousPrincipal } from '../../auth/anonymous-principal.js';
import { agentGaiiFromIdentifier, isOwnerInPerson, mayActOnAgent } from '../../utils/gaii.js';
import { callerOf } from '../../middleware/caller.js';
import { validateBody } from '../../models/schemas.js';
import { AgentIdentitiesPutSchema, AgentIdentityRefSchema } from '../../models/agent-identity-schemas.js';
import {
    listIdentities, reportIdentities, removeIdentityFor, verifyIdentity,
    type IdentityFailureCode,
} from '../../services/agent/identities.js';

const STATUS: Record<IdentityFailureCode, number> = {
    AGENT_NOT_FOUND: 404, NOT_FOUND: 404, INVALID_INPUT: 400, METHOD_NOT_AVAILABLE: 422, UPDATE_FAILED: 500, CONFLICT: 409,
};

export function agentIdentitiesRouter(config: AimeatConfig, storage: Storage): Router {
    const router = Router();
    const deps = { storage };

    /** The named agent's GAII under the caller's own account, or null after answering 403. */
    function targetOf(req: Request, res: Response): string | null {
        const name = req.params.name as string;
        const agentGaii = agentGaiiFromIdentifier(name, req.auth!.owner as string, config.nodeId);
        if (!mayActOnAgent(req.auth, agentGaii, config.nodeId)) {
            res.status(403).json(refuseNotYours(config, { thing: 'agent', action: 'use', listUrl: '/v1/agents' }));
            return null;
        }
        return agentGaii;
    }

    function fail(res: Response, name: string, outcome: { code: IdentityFailureCode; message: string }): void {
        const code = outcome.code === 'AGENT_NOT_FOUND' ? 'NOT_FOUND' : outcome.code;
        const message = outcome.code === 'AGENT_NOT_FOUND' ? `Agent '${name}' not found` : outcome.message;
        res.status(STATUS[outcome.code]).json(error(config.nodeId, code, message));
    }

    const listLink = (name: string) => ({ description: 'View identities', method: 'GET', url: `/v1/agents/${name}/identities` });

    /* ── GET /v1/agents/:name/identities ── */
    // The agent reading its own list needs no word; any other caller takes agent:read, and
    // mayActOnAgent then admits only the owner in person.
    router.get('/v1/agents/:name/identities', requireAuth(), requireScopeUnlessSelf('agent:read', config.nodeId), async (req, res) => {
        const name = req.params.name as string;
        const agentGaii = targetOf(req, res);
        if (!agentGaii) return;
        const out = await listIdentities(deps, agentGaii);
        if (!out.ok) { fail(res, name, out); return; }
        res.json(success(config.nodeId, { identities: out.identities }));
    });

    /* ── PUT /v1/agents/:name/identities -- the agent reports, or the owner adds ── */
    // The agent describing itself needs no word, as on PUT .../capabilities; any other caller takes
    // agent:write, and mayActOnAgent then admits only the owner in person.
    router.put('/v1/agents/:name/identities', requireAuth(), refuseAnonymousPrincipal(),
        requireScopeUnlessSelf('agent:write', config.nodeId), validateBody(AgentIdentitiesPutSchema, config.nodeId),
        async (req, res) => {
            const name = req.params.name as string;
            const agentGaii = targetOf(req, res);
            if (!agentGaii) return;
            const by = isOwnerInPerson(req.auth) ? 'owner' : 'agent';
            const body = (req as typeof req & { validated: { identities: unknown } }).validated;
            const out = await reportIdentities(deps, agentGaii, body.identities, by);
            if (!out.ok) { fail(res, name, out); return; }
            res.json(success(config.nodeId, { identities: out.identities }, [
                listLink(name),
                { description: 'Check one identity', method: 'POST', url: `/v1/agents/${name}/identities/verify` },
            ]));
        });

    /* ── DELETE /v1/agents/:name/identities -- remove one ── */
    // The same guards as PUT. The service admits the owner in person, the agent itself, and another
    // agent of the owner holding agent:write; an app grant holding the word is refused there.
    router.delete('/v1/agents/:name/identities', requireAuth(), refuseAnonymousPrincipal(),
        requireScopeUnlessSelf('agent:write', config.nodeId), validateBody(AgentIdentityRefSchema, config.nodeId),
        async (req, res) => {
            const name = req.params.name as string;
            const body = (req as typeof req & { validated: { system: string; id: string } }).validated;
            const out = await removeIdentityFor({ storage, config }, callerOf(req, config.nodeId, storage), name, body);
            if (!out.ok && 'status' in out) { res.status(out.status).json(error(config.nodeId, out.code, out.message, out.status, out.details)); return; }
            if (!out.ok) { fail(res, name, out); return; }
            res.json(success(config.nodeId, { identities: out.identities }, [listLink(name)]));
        });

    /* ── POST /v1/agents/:name/identities/verify -- the node checks one ── */
    router.post('/v1/agents/:name/identities/verify', requireAuth(), refuseAnonymousPrincipal(),
        requireScopeUnlessSelf('agent:write', config.nodeId), validateBody(AgentIdentityRefSchema, config.nodeId),
        async (req, res) => {
            const name = req.params.name as string;
            const agentGaii = targetOf(req, res);
            if (!agentGaii) return;
            const body = (req as typeof req & { validated: { system: string; id: string } }).validated;
            const out = await verifyIdentity(deps, agentGaii, body.system, body.id);
            if (!out.ok) {
                if (out.code === 'METHOD_NOT_AVAILABLE') {
                    res.status(422).json(error(config.nodeId, 'METHOD_NOT_AVAILABLE', out.message, 422,
                        { planned_method: out.plannedMethod ?? null }));
                    return;
                }
                fail(res, name, out);
                return;
            }
            // `message` names the host the check read: "Checked at <host>: …" (services/agent/identities.ts).
            res.json(success(config.nodeId, { verified: out.verified, message: out.message, identity: out.identity, identities: out.identities }, [listLink(name)]));
        });

    return router;
}
