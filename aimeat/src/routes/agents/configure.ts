/**
 * @file src/routes/agents/configure.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description POST /v1/agents/:name/configure: an agent configures a same-owner agent (display name,
 *   description, mode, tags, scopes, clearance) PROPOSE-THEN-CONFIRM, through
 *   services/agent/operator-configure.ts, the node MCP tool aimeat_operator_agent_configure's function.
 *   Without `confirm_token` nothing is applied: the answer is the current and the proposed state, the
 *   diff and a token bound to exactly that change; with the token the change is applied. The CLI and
 *   connector tool call it, so they decide as MCP does (the developer's decision of 2026-12-15).
 *   An agent only, with the two words the MCP tool asks.
 * @structure registerConfigureRoutes(router, config, storage)
 * @usage registerConfigureRoutes(router, config, storage);
 * @version-history
 *   v1.0.0 — 2026-12-15 — Initial.
 */
import type { Router } from 'express';
import { z } from 'zod';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { requireAuth, requireRole, requireScope } from '../../auth/middleware.js';
import { validateBody } from '../../models/schemas.js';
import { zodShapeFor } from '../../tool-catalog/zod-shape.js';
import { success, error } from '../../middleware/envelope.js';
import { callerOf } from '../../middleware/caller.js';
import { operatorAgentConfigure } from '../../services/agent/operator-configure.js';

/** The MCP tool's catalog schema, the target named in the path instead of `agent_name`. */
const ConfigureBody = z.object(zodShapeFor('aimeat_operator_agent_configure')).omit({ agent_name: true }).strict();

export function registerConfigureRoutes(router: Router, config: AimeatConfig, storage: Storage): void {
    router.post('/v1/agents/:name/configure',
        requireAuth(), requireRole('agent'), requireScope('agent:permissions', 'agent:write'), validateBody(ConfigureBody, config.nodeId),
        async (req, res) => {
            const who = callerOf(req, config.nodeId, storage);
            const body = req.body as z.infer<typeof ConfigureBody>;
            const r = await operatorAgentConfigure({ storage, config }, { agentGaii: who.principal, callerOwner: who.owner || null, caller: () => who },
                { agent_name: req.params.name as string, ...body });
            if (!r.ok) {
                res.status(r.status).json(error(config.nodeId, r.code || (r.status === 404 ? 'NOT_FOUND' : 'INVALID_INPUT'), r.message));
                return;
            }
            res.json(success(config.nodeId, r.data));
        });
}
