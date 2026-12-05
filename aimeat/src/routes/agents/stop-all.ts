/**
 * @file src/routes/agents/stop-all.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Stop all, its dry run, its drill and the start, on three reaches
 *   (services/agent/stop-all.ts, which the MCP tool aimeat_agent_stop calls with `reach`):
 *
 *   GET  /v1/agent-stop          what is stopped now for the caller's account: the node's setting and
 *                                stop, the own agents, the shared places, the newest reports.
 *   POST /v1/agent-stop          { reach: own | place | node, organism_id?, dry_run?, drill_minutes?,
 *                                include_required? }: stop the reach, list what a stop would hold
 *                                (dry_run), or run a real drill for drill_minutes.
 *   POST /v1/agent-stop/start    { reach, organism_id? }: start the reach again.
 *   GET  /v1/admin/agent-stop    the operator's picture of the node's reach.
 *
 *   WHO. A stop takes `agent:write`, the word that stops one agent: the person, or their agent
 *   holding it. The reach then decides: `place` only for a lead of the place, `node` only for an
 *   operator and only while agents.operator_stop_all is on. A start and a real drill take the
 *   account holder signed in themselves (requireOwnerPrincipal, and the service asks again): an
 *   agent starts nothing, and a drill's restore is approved by a person in advance.
 * @structure registerStopAllRoutes(router, config, storage)
 * @usage registerStopAllRoutes(router, config, storage);
 * @version-history
 *   v1.0.0 — 2026-12-05 — Initial (wish-agenttih-iri-n-harjoitus-ja-pys-yt-kaikki).
 */
import type { Router, Request } from 'express';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { requireAuth, requireScope, requireOwnerPrincipal, requireOperator } from '../../auth/middleware.js';
import { requireRestScope } from '../../auth/rest-scope-gate.js';
import { success, error } from '../../middleware/envelope.js';
import { callerOf } from '../../middleware/caller.js';
import { stopReach, startReach, type StopCaller } from '../../services/agent/stop-all.js';
import { ownStopPicture, nodeStopPicture } from '../../services/agent/stop-picture.js';
import type { StopReach, StopKind } from '../../services/agent/stop-report.js';

const REACHES: readonly StopReach[] = ['own', 'place', 'node'];

export function registerStopAllRoutes(router: Router, config: AimeatConfig, storage: Storage): void {
  const deps = { storage, config };

  const stopCaller = async (req: Request): Promise<StopCaller> => {
    const c = callerOf(req, config.nodeId, storage);
    return { principal: c.principal, owner: c.owner, inPerson: c.inPerson, operator: await c.operator('operator:admin') };
  };

  router.get('/v1/agent-stop', requireAuth(), requireRestScope('agent:read'), async (req, res) => {
    const c = callerOf(req, config.nodeId, storage);
    res.json(success(config.nodeId, await ownStopPicture(deps, { owner: c.owner })));
  });

  router.post('/v1/agent-stop', requireAuth(), requireScope('agent:write'), async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const reach = typeof body.reach === 'string' ? body.reach as StopReach : 'own';
    if (!REACHES.includes(reach)) { res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'reach is "own", "place" or "node".')); return; }
    const drill = body.drill_minutes !== undefined && body.drill_minutes !== null;
    if (drill && body.dry_run === true) { res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'Give dry_run or drill_minutes, not both: a dry run stops nothing, a drill stops for that many minutes.')); return; }
    const mode: StopKind = body.dry_run === true ? 'dry_run' : drill ? 'drill' : 'stop';
    const out = await stopReach(deps, await stopCaller(req), {
      reach, mode,
      ...(typeof body.organism_id === 'string' ? { organismId: body.organism_id } : {}),
      ...(drill ? { minutes: Number(body.drill_minutes) } : {}),
      ...(body.include_required === true ? { includeRequired: true } : {}),
    });
    if (!out.ok) { res.status(out.status).json(error(config.nodeId, out.code, out.message, out.status, out.details)); return; }
    res.json(success(config.nodeId, { changed: out.changed, incident_id: out.incident_id, report: out.report }));
  });

  router.post('/v1/agent-stop/start', requireAuth(), requireOwnerPrincipal('Starting agents again after a stop or a drill is the account holder\'s own press, signed in themselves. An AI cannot start them.'), async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const reach = typeof body.reach === 'string' ? body.reach as StopReach : 'own';
    if (!REACHES.includes(reach)) { res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'reach is "own", "place" or "node".')); return; }
    const out = await startReach(deps, await stopCaller(req), { reach, ...(typeof body.organism_id === 'string' ? { organismId: body.organism_id } : {}) });
    if (!out.ok) { res.status(out.status).json(error(config.nodeId, out.code, out.message, out.status, out.details)); return; }
    res.json(success(config.nodeId, { changed: out.changed, reach: out.reach, started_agents: out.started_agents, released_tasks: out.released_tasks, incident_id: out.incident_id }));
  });

  router.get('/v1/admin/agent-stop', requireAuth(), requireOperator(storage), async (_req, res) => {
    res.json(success(config.nodeId, await nodeStopPicture(deps)));
  });
}
