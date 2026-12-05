/**
 * @file src/routes/admin/ai-tools.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Operator-only routes of the inventory of AI tools (services/ai-tools-inventory/):
 *   which client programs tried to connect to this node and what people and the operator's own
 *   list name, the import of that list, and the invitation that asks a person to connect a program
 *   to their own account. The MCP tool aimeat_admin_agents (view "inventory", actions "import" and
 *   "invite") calls the same three service functions.
 *
 *   The operator check is requireOperator on every route, as on GET /v1/admin/agents: an operator
 *   account in person, or its agent holding operator:admin. A member is answered 403.
 * @structure registerAiToolsRoutes(router, config, storage)
 *   - GET  /v1/admin/ai-tools          the inventory, by state and text, in pages
 *   - POST /v1/admin/ai-tools/import   the operator's own list as CSV
 *   - POST /v1/admin/ai-tools/invite   ask named accounts to connect one program
 *   - GET  /v1/admin/ai-tools/question where the team onboarding's question stands, as counts
 *   - POST /v1/admin/ai-tools/question ask every team member who has not answered, once more
 * @usage registerAiToolsRoutes(router, config, storage);   // routes/admin/agents.ts
 * @version-history
 *   v1.1.0 — 2026-12-05 — /v1/admin/ai-tools/question, the standing of the question and the ask again.
 *   v1.0.0 — 2026-12-05 — Initial (wish-varjoagenttien-kartoitus).
 */
import type { Router } from 'express';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { requireAuth, requireOperator } from '../../auth/middleware.js';
import { success, error } from '../../middleware/envelope.js';
import { validateBody } from '../../models/schemas.js';
import { AiToolsImportBody, AiToolsInviteBody } from '../../models/write-body-schemas.js';
import { readInventoryView } from '../../services/ai-tools-inventory/view.js';
import { importToolList } from '../../services/ai-tools-inventory/import.js';
import { inviteToConnect } from '../../services/ai-tools-inventory/invite.js';
import { askToolsQuestionAgain, toolsQuestionStanding } from '../../services/team/tools-question.js';

export function registerAiToolsRoutes(router: Router, config: AimeatConfig, storage: Storage): void {
    router.get('/v1/admin/ai-tools', requireAuth(), requireOperator(storage), async (req, res) => {
        const view = await readInventoryView({ storage, config }, {
            state: req.query.state, q: req.query.q, limit: req.query.limit, cursor: req.query.cursor,
        });
        if ('ok' in view) { res.status(view.status).json(error(config.nodeId, view.code, view.message)); return; }
        res.json(success(config.nodeId, view));
    });

    router.post('/v1/admin/ai-tools/import', requireAuth(), requireOperator(storage), validateBody(AiToolsImportBody, config.nodeId), async (req, res) => {
        const out = await importToolList({ storage, config }, req.body?.csv);
        if (!out.ok) { res.status(out.status).json(error(config.nodeId, out.code, out.message)); return; }
        res.status(201).json(success(config.nodeId, {
            rows: out.rows, programs: out.programs, added: out.added, updated: out.updated, imported_at: out.imported_at,
        }));
    });

    router.get('/v1/admin/ai-tools/question', requireAuth(), requireOperator(storage), async (_req, res) => {
        res.json(success(config.nodeId, await toolsQuestionStanding(storage)));
    });

    router.post('/v1/admin/ai-tools/question', requireAuth(), requireOperator(storage), async (_req, res) => {
        res.status(201).json(success(config.nodeId, await askToolsQuestionAgain({ storage, config })));
    });

    router.post('/v1/admin/ai-tools/invite', requireAuth(), requireOperator(storage), validateBody(AiToolsInviteBody, config.nodeId), async (req, res) => {
        const out = await inviteToConnect({ storage, config }, { program: req.body?.program, owners: req.body?.owners });
        if (!out.ok) { res.status(out.status).json(error(config.nodeId, out.code, out.message)); return; }
        res.status(201).json(success(config.nodeId, {
            program: out.program, name: out.name, connect_url: out.connect_url, owners: out.owners, invited: out.invited,
        }));
    });
}
