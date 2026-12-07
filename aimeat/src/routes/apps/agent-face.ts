/**
 * @file src/routes/apps/agent-face.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description PUT /v1/apps/:owner/:filename/agent-face: write the app's agent face in the app
 *   owner's own record, the one the app's address serves. The work is services/app/agent-face-write.ts,
 *   which aimeat_app_manage { action: "face_set" } on the node MCP calls too; this route is what the
 *   connector and the CLI dispatch call for the same action. They posted the face to /v1/memory,
 *   which writes in the caller's namespace, so an agent's face landed beside the owner's copy that the
 *   address reads first.
 *
 *   `:owner` is `me` or the caller's own account: the face of somebody else's app is not the caller's
 *   to write. The scope is memory:write, as POST /v1/memory asks for the same record.
 * @structure registerAgentFaceRoutes(router, config, storage)
 * @usage registerAgentFaceRoutes(router, config, storage);
 * @version-history
 *   v1.0.1 — 2026-12-07 — The refusal says "description for AIs", not the project's own name.
 *   v1.0.0 — 2026-12-03 — Initial.
 */
import type { Router } from 'express';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { requireAuth, requireExternalPrincipal, requireScope } from '../../auth/middleware.js';
import { success, error } from '../../middleware/envelope.js';
import { writeAgentFace, faceSetAnswer } from '../../services/app/agent-face-write.js';
import { parseDeclaredProvenanceInput } from '../../services/ai/provenance-input.js';
import { isForeignPrincipal, resolveIdentity } from '../../utils/gaii.js';
import { isSameAccount } from '../../utils/same-account.js';
import { z } from 'zod';
import { validateBody } from '../../models/schemas.js';
import { documentText } from '../../models/input-limits.js';

/** The body: the whole face (its byte ceiling is the service's, AGENT_FACE_MAX_BYTES) and how it was made. */
const AgentFaceWriteSchema = z.object({
    markdown: documentText(),
    // Parsed by parseDeclaredProvenanceInput below, which names each violation.
    ai_provenance: z.unknown().optional(),
    ai_provenance_id: z.string().max(100).optional(),
});

export function registerAgentFaceRoutes(router: Router, config: AimeatConfig, storage: Storage): void {
    router.put('/v1/apps/:owner/:filename/agent-face', requireAuth(), requireExternalPrincipal(), requireScope('memory:write'),
        validateBody(AgentFaceWriteSchema, config.nodeId), async (req, res) => {
        const auth = req.auth!;
        const owner = String(req.params.owner ?? '');
        const ownerName = String(auth.owner ?? '');
        if (owner !== 'me' && !isSameAccount(owner, ownerName)) {
            res.status(403).json(error(config.nodeId, 'FORBIDDEN', 'You write the description for AIs of your own apps only: name `me` or your own account as the owner.'));
            return;
        }
        const body = (req.body ?? {}) as Record<string, unknown>;
        const declaration = parseDeclaredProvenanceInput(body.ai_provenance);
        if (!declaration.ok) {
            res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'The ai_provenance block does not parse.', 400, { violations: declaration.violations }));
            return;
        }
        const out = await writeAgentFace({ storage, config }, {
            principal: resolveIdentity(auth, config.nodeId),
            scopes: auth.scopes ?? [],
            roles: auth.roles,
            federated: isForeignPrincipal(auth),
            ...(auth.app ? { app: auth.app } : {}),
        }, ownerName, String(req.params.filename ?? ''), body.markdown, {
            declared: declaration.declared,
            declaredId: typeof body.ai_provenance_id === 'string' ? body.ai_provenance_id : undefined,
        }, 'rest.app.agent_face');
        if (!out.ok) {
            res.status(out.status).json(error(config.nodeId, out.code, out.message, out.status, 'details' in out ? out.details : undefined));
            return;
        }
        // 202 when the record waits for the owner to allow it public, as POST /v1/memory answers.
        res.status(out.publishRequest ? 202 : 200).json(success(config.nodeId, faceSetAnswer(out)));
    });
}
