/**
 * @file src/routes/organisms/groups.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The groups of an organism: named sets of its members, which a workspace workflow's
 *   question may be put to. Every rule is in services/organism/groups.ts, which the MCP tools
 *   aimeat_organism_groups, aimeat_organism_group_save and aimeat_organism_group_delete call too.
 *
 *   GET    /v1/organisms/:id/groups           — every group with its active members. organism:read.
 *   PUT    /v1/organisms/:id/groups/:groupId  — create or replace one; the creator or an admin. organism:write.
 *   DELETE /v1/organisms/:id/groups/:groupId  — the creator or an admin. organism:write.
 * @structure registerOrganismGroupRoutes
 * @usage registerOrganismGroupRoutes(router, config, storage) — from routes/organisms.ts
 * @version-history
 *   v1.0.0 -- 2026-12-05 -- Initial.
 */
import type { Router, Response } from 'express';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { success, error } from '../../middleware/envelope.js';
import { requireAuth, requireScope } from '../../auth/middleware.js';
import { callerOf } from '../../middleware/caller.js';
import { emitChange } from '../../services/event-bus.js';
import { listOrganismGroups, saveOrganismGroup, deleteOrganismGroup, type GroupRefusal } from '../../services/organism/groups.js';

export function registerOrganismGroupRoutes(router: Router, config: AimeatConfig, storage: Storage): void {
  const deps = { storage, config };
  const refused = (res: Response, r: GroupRefusal): void => { res.status(r.status).json(error(config.nodeId, r.code, r.message, undefined, r.details)); };

  router.get('/v1/organisms/:id/groups', requireAuth(), requireScope('organism:read'), async (req, res) => {
    const id = req.params.id as string;
    const out = await listOrganismGroups(deps, callerOf(req, config.nodeId, storage), id);
    if (!out.ok) { refused(res, out); return; }
    res.json(success(config.nodeId, { organism_id: id, groups: out.data.groups, count: out.data.groups.length }));
  });

  router.put('/v1/organisms/:id/groups/:groupId', requireAuth(), requireScope('organism:write'), async (req, res) => {
    const id = req.params.id as string;
    const groupId = req.params.groupId as string;
    const out = await saveOrganismGroup(deps, callerOf(req, config.nodeId, storage), id, groupId, {
      name: req.body?.name, description: req.body?.description, members: req.body?.members,
    });
    if (!out.ok) { refused(res, out); return; }
    emitChange('organisms');
    res.status(out.data.created ? 201 : 200).json(success(config.nodeId, { organism_id: id, ...out.data }, [
      { description: 'Every group of the organism', method: 'GET', url: `/v1/organisms/${encodeURIComponent(id)}/groups` },
    ]));
  });

  router.delete('/v1/organisms/:id/groups/:groupId', requireAuth(), requireScope('organism:write'), async (req, res) => {
    const id = req.params.id as string;
    const out = await deleteOrganismGroup(deps, callerOf(req, config.nodeId, storage), id, req.params.groupId as string);
    if (!out.ok) { refused(res, out); return; }
    emitChange('organisms');
    res.json(success(config.nodeId, { organism_id: id, ...out.data }));
  });
}
