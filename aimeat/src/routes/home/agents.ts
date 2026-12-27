/**
 * @file src/routes/home/agents.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The home's read of a person's agents.
 *
 *     GET /v1/home/agents?limit=5          the owner in person
 *     GET /v1/home/agents?agent=<name>     the same answer with that one agent as its only worker
 *
 *   Proposals that wait for the person, the agents that do work (when each works, on which machine,
 *   what it last did) and the person's machines, in one answer. The home's Agents block draws it.
 *   The projection is built in services/home/agents.ts from the functions the Agents page, the
 *   scheduler and the connector list already call.
 *
 *   The owner in person, like every home route (requireOwnerSession): this is the person's own page.
 *   An AI reads the same facts with aimeat_agents_list and aimeat_connector_list.
 * @structure registerHomeAgentsRoutes(router, ctx)
 * @usage registerHomeAgentsRoutes(router, ctx);
 * @version-history
 *   2026-12-26 — The workplace is set and cleared through services/team/workplace-gate.ts: an agent's move
 *     out of a team whose approval gate is on waits for a lead (security review portion 80, 80-7).
 *   v1.5.0 — 2026-12-12 — GET /v1/home/agents?all=1: every agent with its `kind`, `recent` and
 *     `failing`, for the Agents page (wish-agentit-sivu-kanvaksen-mukaan-lista-keskustelu-paneeli-verkk).
 *   v1.4.0 — 2026-10-12 — GET /v1/home/agents/choices/spaces?include=counts: how many published
 *     records each watchable space holds now.
 *   v1.3.0 — 2026-10-12 — GET /v1/home/agents/choices/spaces: the record spaces of one workspace
 *     an agent can watch.
 *   v1.2.0 — 2026-10-12 — GET /v1/home/agents/choices?include=tools: each app with the tools an
 *     agent of the person can call on it.
 *   v1.1.0 — 2026-10-11 — PUT and DELETE /v1/agents/:name/workplace: where an agent's finished
 *     work goes (services/agent-workplace.ts).
 *   v1.0.0 — 2026-10-10 — Initial (wish-agentit-home-ruudusta-kuvaile-tilaa-ja-valitse-kone).
 */
import type { Router, Request, Response } from 'express';
import { requireAuth, requireRole, requireScope } from '../../auth/middleware.js';
import { success, error } from '../../middleware/envelope.js';
import { callerOf } from '../../middleware/caller.js';
import { emitChange } from '../../services/event-bus.js';
import { readHomeAgents } from '../../services/home/agents.js';
import { workplaceView, type WorkplaceCaller } from '../../services/agent/workplace.js';
import { moveWorkplace, type WorkplaceMove } from '../../services/team/workplace-gate.js';
import { readTieChoices, readWatchableSpaces } from '../../services/agent/ties.js';
import { readWorkspaceOp, workspaceCallerOf } from '../../services/workspace/tool-ops.js';
import { readerFor } from '../../services/classification/reader.js';
import type { HomeRouteCtx } from './welcome-mat.js';
import { requireOwnerSession } from '../shell/require-owner-session.js';

/** How many workers one read lists unless the page asks, and the most it may ask for. */
const DEFAULT_LIMIT = 5;
const MAX_LIMIT = 20;

export function registerHomeAgentsRoutes(router: Router, ctx: HomeRouteCtx): void {
    const { config, storage } = ctx;

    router.get('/v1/home/agents', requireAuth(), requireRole('owner'), requireOwnerSession(config.nodeId), async (req, res) => {
        const asked = Number.parseInt(String(req.query.limit ?? ''), 10);
        const limit = Number.isFinite(asked) && asked > 0 ? Math.min(asked, MAX_LIMIT) : DEFAULT_LIMIT;
        const only = typeof req.query.agent === 'string' && req.query.agent.trim() ? req.query.agent.trim() : undefined;
        // ?all=1: every agent in its group, the recent work across all of them and the failing ones,
        // which the Agents page lists (services/home/agents.ts, THE WHOLE LIST).
        const all = req.query.all === '1' || req.query.all === 'true';
        const view = await readHomeAgents({ config, storage }, req.auth!.owner, limit, only, { all });
        res.json(success(config.nodeId, view, [
            { description: 'Every agent', method: 'GET', url: '/v1/agents?include=stats' },
            { description: 'The machines', method: 'GET', url: '/v1/agents/v2/connectors' },
        ]));
    });

    // GET /v1/home/agents/choices — what the person can pick for an agent's ties: the workspaces of
    // the organisms they are in (where its work may go) and their own apps (which may show it).
    // ?include=tools adds, to each app, the tools an agent of the person can call on it: the page
    // that drafts a new agent gives them to the model that writes the draft.
    router.get('/v1/home/agents/choices', requireAuth(), requireRole('owner'), requireOwnerSession(config.nodeId), async (req, res) => {
        const include = typeof req.query.include === 'string' ? req.query.include.split(',') : [];
        res.json(success(config.nodeId, await readTieChoices({ config, storage }, req.auth!.owner, { tools: include.includes('tools') })));
    });

    // GET /v1/home/agents/choices/spaces?organism_id=&workspace_id= — the spaces of one workspace an
    // agent can watch: the record spaces whose published records wake it. A read of its own and not
    // a part of the choices above, because the page asks it each time the person picks a workspace.
    // A workspace the person cannot read answers like one that does not exist.
    router.get('/v1/home/agents/choices/spaces', requireAuth(), requireRole('owner'), requireOwnerSession(config.nodeId), async (req, res) => {
        const organismId = typeof req.query.organism_id === 'string' ? req.query.organism_id.trim() : '';
        const workspaceId = typeof req.query.workspace_id === 'string' ? req.query.workspace_id.trim() : '';
        if (!organismId || !workspaceId) {
            res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'Name the workspace with organism_id and workspace_id.'));
            return;
        }
        const spaces = await readWatchableSpaces({ config, storage }, req.auth!.owner, organismId, workspaceId);
        if (!spaces) { res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'No such workspace.')); return; }
        // ?include=counts adds `records` to each space: how many published records it holds now,
        // which is what an agent that also works on the records already there is given as tasks.
        // Counted from the workspace index, the read an agent makes of the same workspace, so the
        // number is the one the agent's runtime will find. It materialises the workspace's
        // content, so the page asks for it only when the person can make that choice.
        const include = typeof req.query.include === 'string' ? req.query.include.split(',') : [];
        if (!include.includes('counts')) {
            res.json(success(config.nodeId, { organism_id: organismId, workspace_id: workspaceId, spaces }));
            return;
        }
        const who = callerOf(req, config.nodeId, storage);
        const index = await readWorkspaceOp({ config, storage },
            workspaceCallerOf({ principal: who.principal, ownerName: who.owner, roles: [...who.roles], scopes: who.scopes }, config),
            { organismId, ws: workspaceId, reader: readerFor({ storage, config }, req.auth) });
        if (!index.ok) { res.status(index.status).json(error(config.nodeId, index.code, index.message)); return; }
        const listed = (index.data.index ?? {}) as Record<string, Array<{ published?: boolean }>>;
        res.json(success(config.nodeId, {
            organism_id: organismId, workspace_id: workspaceId,
            spaces: spaces.map(s => ({ ...s, records: (listed[s.name] ?? []).filter(e => e.published === true).length })),
        }));
    });

    /** Who is asking, in the terms services/agent/workplace.ts takes. */
    const workplaceCaller = (req: Request): WorkplaceCaller => {
        const caller = callerOf(req, config.nodeId, storage);
        return { principal: caller.principal, ownerName: caller.owner, roles: [...caller.roles], scopes: [...caller.scopes] };
    };

    /** A refusal as it comes; one that waits for a team's lead says where it is decided (details). */
    const refuseMove = (res: Response, out: Extract<WorkplaceMove, { ok: false }>): void => {
        res.status(out.status).json(error(config.nodeId, out.code, out.message, out.status, 'details' in out ? out.details : undefined));
    };

    // PUT /v1/agents/:name/workplace — name the workspace this agent's finished work is shared with.
    // Body: { organism_id, workspace_id }. The owner in person, or a session of theirs that may
    // change the agent; a move out of a team whose approval gate is on waits for a lead when an AI
    // asks for it (403 TEAM_APPROVAL_REQUIRED). The answer is the stored place; GET /v1/home/agents reads it with names.
    router.put('/v1/agents/:name/workplace', requireAuth(), requireScope('agent:write'), async (req, res) => {
        const out = await moveWorkplace({ config, storage }, workplaceCaller(req), req.params.name as string, {
            organismId: req.body?.organism_id, workspaceId: req.body?.workspace_id,
        });
        if (!out.ok) { refuseMove(res, out); return; }
        emitChange('agents');
        res.json(success(config.nodeId, { agent: req.params.name, workplace: workplaceView(out.workplace) }));
    });

    // DELETE /v1/agents/:name/workplace — back to the default: the work stays in the agent's own
    // memory. What was already shared stays shared.
    router.delete('/v1/agents/:name/workplace', requireAuth(), requireScope('agent:write'), async (req, res) => {
        const out = await moveWorkplace({ config, storage }, workplaceCaller(req), req.params.name as string, null);
        if (!out.ok) { refuseMove(res, out); return; }
        emitChange('agents');
        res.json(success(config.nodeId, { agent: req.params.name, workplace: null }));
    });
}
