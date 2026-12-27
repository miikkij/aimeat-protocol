/**
 * @file src/routes/organisms/groups.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The groups of an organism: named sets of its members, which a workspace workflow's
 *   question may be put to, kept by hand or following a group of the identity provider's directory.
 *   Every rule is in services/organism-groups/groups.ts, which the MCP tools aimeat_organism_groups,
 *   aimeat_organism_group_save, aimeat_organism_group_delete and aimeat_organism_groups_settings call too.
 *
 *   GET    /v1/organisms/:id/groups           — every group with its members now; the creator and admins
 *                                                also read `directory`. organism:read.
 *   PATCH  /v1/organisms/:id/groups           — the directory settings: mode, dismiss or restore a
 *                                                suggestion (the creator or an admin), or remove a
 *                                                bound SSO connection (an owner). organism:write.
 *   PUT    /v1/organisms/:id/groups/:groupId  — create or replace one (members, or directory_group); the
 *                                                creator or an admin. organism:write.
 *   DELETE /v1/organisms/:id/groups/:groupId  — the creator or an admin. organism:write.
 * @structure registerOrganismGroupRoutes
 * @usage registerOrganismGroupRoutes(router, config, storage) — from routes/organisms.ts
 * @version-history
 *   v1.2.0 -- 2026-12-15 -- PATCH takes detach_connection: an owner removes an SSO connection bound to the organism (F-dd4309bf83).
 *   v1.1.1 -- 2026-12-05 -- PUT and PATCH check the body's shape and bounds with a schema (check:write-validation).
 *   v1.1.0 -- 2026-12-05 -- PUT takes directory_group; GET answers the directory part to the creator and admins;
 *     PATCH /v1/organisms/:id/groups for the directory settings.
 *   v1.0.0 -- 2026-12-05 -- Initial.
 */
import type { Router, Response } from 'express';
import { z } from 'zod';
import type { AimeatConfig } from '../../config.js';
import { validateBody } from '../../models/schemas.js';
import { INPUT_LIMITS, safeText } from '../../models/input-limits.js';
import type { Storage } from '../../storage/interface.js';
import { success, error } from '../../middleware/envelope.js';
import { requireAuth, requireScope } from '../../auth/middleware.js';
import { callerOf } from '../../middleware/caller.js';
import { emitChange } from '../../services/event-bus.js';
import {
  listOrganismGroups, saveOrganismGroup, deleteOrganismGroup, setGroupsDirectorySettings, GROUP_MEMBERS_MAX, type GroupRefusal,
} from '../../services/organism-groups/groups.js';

/**
 * The body's shape and its bounds. The rules (a name's length, an account of the organism, members or
 * directory_group and not both) stay in services/organism-groups/groups.ts, which the MCP tools call too.
 */
const GroupSaveBody = z.object({
  name: safeText(INPUT_LIMITS.name).optional(),
  description: safeText(INPUT_LIMITS.description).nullable().optional(),
  members: z.array(z.string().max(INPUT_LIMITS.id)).max(GROUP_MEMBERS_MAX).optional(),
  directory_group: z.string().max(INPUT_LIMITS.id).nullable().optional(),
});
const GroupsSettingsBody = z.object({
  directory_mode: z.string().max(INPUT_LIMITS.id).optional(),
  dismiss_suggestion: z.string().max(INPUT_LIMITS.id).optional(),
  restore_suggestion: z.string().max(INPUT_LIMITS.id).optional(),
  detach_connection: z.string().max(INPUT_LIMITS.id).optional(),
});

export function registerOrganismGroupRoutes(router: Router, config: AimeatConfig, storage: Storage): void {
  const deps = { storage, config };
  const refused = (res: Response, r: GroupRefusal): void => { res.status(r.status).json(error(config.nodeId, r.code, r.message, undefined, r.details)); };

  router.get('/v1/organisms/:id/groups', requireAuth(), requireScope('organism:read'), async (req, res) => {
    const id = req.params.id as string;
    const out = await listOrganismGroups(deps, callerOf(req, config.nodeId, storage), id);
    if (!out.ok) { refused(res, out); return; }
    res.json(success(config.nodeId, { organism_id: id, groups: out.data.groups, count: out.data.groups.length, ...(out.data.directory ? { directory: out.data.directory } : {}) }));
  });

  router.patch('/v1/organisms/:id/groups', requireAuth(), requireScope('organism:write'), validateBody(GroupsSettingsBody, config.nodeId), async (req, res) => {
    const id = req.params.id as string;
    const out = await setGroupsDirectorySettings(deps, callerOf(req, config.nodeId, storage), id, {
      directory_mode: req.body?.directory_mode, dismiss_suggestion: req.body?.dismiss_suggestion, restore_suggestion: req.body?.restore_suggestion,
      detach_connection: req.body?.detach_connection,
    });
    if (!out.ok) { refused(res, out); return; }
    emitChange('organisms');
    res.json(success(config.nodeId, { organism_id: id, ...out.data }, [
      { description: 'Every group of the organism', method: 'GET', url: `/v1/organisms/${encodeURIComponent(id)}/groups` },
    ]));
  });

  router.put('/v1/organisms/:id/groups/:groupId', requireAuth(), requireScope('organism:write'), validateBody(GroupSaveBody, config.nodeId), async (req, res) => {
    const id = req.params.id as string;
    const groupId = req.params.groupId as string;
    const out = await saveOrganismGroup(deps, callerOf(req, config.nodeId, storage), id, groupId, {
      name: req.body?.name, description: req.body?.description, members: req.body?.members, directory_group: req.body?.directory_group,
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
