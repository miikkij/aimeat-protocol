/**
 * @file sharing-groups.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description REST endpoints for Sharing Group CRUD and member management
 * @structure
 *   - POST   /v1/groups              -- Create group
 *   - GET    /v1/groups              -- List own + member-of groups
 *   - GET    /v1/groups/:id          -- Get group detail
 *   - PATCH  /v1/groups/:id          -- Update group
 *   - DELETE /v1/groups/:id          -- Delete group
 *   - POST   /v1/groups/:id/members  -- Add member
 *   - PATCH  /v1/groups/:id/members/:identifier -- Update member permissions
 *   - DELETE /v1/groups/:id/members/:identifier -- Remove member
 *   - POST   /v1/groups/:id/shares   -- Share a key space with this group
 *   - GET    /v1/groups/:id/shares   -- What this group can reach
 *   - GET    /v1/shares              -- What I have shared, and to whom
 *   - GET    /v1/shares/incoming     -- What has been shared WITH me
 *   - DELETE /v1/shares/:shareId     -- Stop sharing
 * @version-history
 *   2027-01-02 — The comment at the shares says which role an agent's token has (`agent` alone).
 *   2026-12-25 -- PATCH /v1/groups/:id: a comment only; the storage writes the named fields (security
 *     review portion 58, coherence C3).
 *   2026-12-25 -- PATCH and DELETE of a group the caller's account has no part in answer 404, as on a
 *     missing group (services/sharing-groups/reach.ts knowsSharingGroup).
 *   2026-12-14 -- GET /v1/shares says why an owner's agent lists the owner's shares without
 *     consent:groups (kept by the developer's decision, portion 9 C7).
 *   2026-12-14 -- GET /v1/groups/:id/shares asks services/sharing-groups/group-shares.ts groupSharesFor: the owner's
 *     view for the owner in person and an agent with consent:groups, a member's view (live shares, no
 *     note, no creating principal) for a member whose read permission is on; an owner's agent without
 *     consent:groups and a member whose read permission is off are refused (F-bf2f13f229). A reader's
 *     share carries no note and no created_by on any list (F-598250ef6e). PATCH of a member's
 *     permissions calls the service, and PATCH /v1/groups/:id runs in the group's lock, so two
 *     changes of one group at once both stay (coherence review m10, C8).
 *   2026-11-13 -- GET /v1/groups and GET /v1/groups/:id ask services/sharing-groups/reach.ts, as
 *     aimeat_group_list and aimeat_group_get do: an agent holding consent:groups sees its owner's
 *     groups, without it only its own (developer ruling 2026-11-13; structure programme 2026-11, unit 7).
 *   2026-11-05 -- PATCH /v1/groups/:id/members/:identifier admits the owner's agent holding
 *     consent:groups, as DELETE of the same member does, and acts on groups owned by the owner's GHII
 *     (codebase analysis 2026-11-03, decision 13a of 2026-11-05: the looser of a path's verbs decides).
 *   2026-10-16 -- POST /v1/groups, POST /v1/groups/:id/members and DELETE /v1/groups/:id/members/:identifier
 *     admit the owner's agent holding consent:groups, the word aimeat_group_create, _add_member and
 *     _remove_member declare, and act on groups owned by the OWNER's GHII, as the MCP tools do: the node
 *     MCP, the connector MCP and /local/call (which call these routes) give one answer. requireRole('agent')
 *     keeps an app grant and an ecosystem app out (QA audit D2-02).
 *   v1.2.1 -- 2026-10-05 -- The account holder in person is asked with isOwnerInPerson (utils/gaii.ts;
 *     secaudit 2026-10, C4).
 *   v1.2.0 -- 2026-08-11 -- Key-space shares. A group could only ever be pointed at one record at a
 *     time (`visibility:'group'` + one `groupId` on the record), which meant a subscription had to
 *     re-share every new key and could not hand anyone a space that does not exist yet. A share is
 *     now (owner, group, key pattern), the record stays private, and both list directions exist —
 *     including the reader's, whose absence is why nobody could find what they had been given.
 *   v1.1.0 -- 2026-08-11 -- Create, add-member and remove-member call
 *     services/sharing-groups/sharing-group-members.ts, which aimeat_group_create and friends now call too. This
 *     router keeps the envelope and the status codes and nothing else of those three.
 *   v1.0.0 -- 2026-05-21 -- Initial creation for Agent Dashboard Phase 1
 */

import { Router, type Request } from 'express';
import { randomUUID } from 'node:crypto';
import {
  createSharingGroup,
  addSharingGroupMember,
  removeSharingGroupMember,
  setSharingGroupMemberPermissions,
  inGroupOrder,
} from '../services/sharing-groups/sharing-group-members.js';
import {
  createShare,
  revokeShare,
  listOutgoingShares,
  listIncomingShares,
  groupSharesFor,
  type ReaderShare,
} from '../services/sharing-groups/group-shares.js';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { success, error } from '../middleware/envelope.js';
import { requireAuth, requireRole, requireScope } from '../auth/middleware.js';
import { resolveIdentity } from '../utils/gaii.js';
import { emitChange } from '../services/event-bus.js';
import { callerOf } from '../middleware/caller.js';
import { knowsSharingGroup, sharingGroupsFor, sharingGroupFor } from '../services/sharing-groups/reach.js';
import { SharingGroupUpdateSchema, SharingGroupUpdateMemberSchema } from '../models/sharing-group-schemas.js';

export function sharingGroupsRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();

  /** Resolve effective identity -- owner sessions use GHII, agents use GAII */
  const resolve = (req: Express.Request) => resolveIdentity(req.auth!, config.nodeId);

  /** The account a group write acts in: the owner's GHII, for the owner in person and for their agent
   *  alike, which is the identity aimeat_group_create and its siblings have always used. */
  const groupOwner = (req: Request) => callerOf(req, config.nodeId, storage).ownerGhii;

  /* WHO. The owner in person, or their agent holding consent:groups, the word aimeat_group_create
   * declares; the group belongs to the owner whoever creates it (QA audit D2-02). */
  router.post('/v1/groups', requireAuth(), requireRole('agent'), requireScope('consent:groups'), async (req, res) => {
    const ownerGaii = groupOwner(req);

    // Validation, the 50-group ceiling, the member's stored address, the record and the change
    // event are services/sharing-groups/sharing-group-members.ts, because aimeat_group_create decides them too.
    const created = await createSharingGroup({ storage, config }, ownerGaii, req.body);
    if (!created.ok) {
      res.status(created.status).json(error(config.nodeId, created.code, created.message));
      return;
    }

    const record = created.group;
    res.status(201).json(success(config.nodeId, { group: record }, [
      { description: 'View group', method: 'GET', url: `/v1/groups/${record.id}` },
      { description: 'Add member', method: 'POST', url: `/v1/groups/${record.id}/members` },
    ]));
  });

  /* ── GET /v1/groups -- List own + member-of groups ── */
  // Which groups a caller sees is services/sharing-groups/reach.ts, which aimeat_group_list and
  // aimeat_group_get ask too: the owner in person their own and their memberships; an agent holding
  // consent:groups the same plus its own memberships; any other caller its own (ruling 2026-11-13).
  router.get('/v1/groups', requireAuth(), requireScope('memory:read'), async (req, res) => {
    const groups = await sharingGroupsFor(storage, callerOf(req, config.nodeId, storage));
    res.json(success(config.nodeId, { groups, total: groups.length }));
  });

  /* ── GET /v1/groups/:id -- Get group detail ── */
  router.get('/v1/groups/:id', requireAuth(), requireScope('memory:read'), async (req, res) => {
    const found = await sharingGroupFor(storage, callerOf(req, config.nodeId, storage), req.params.id as string);
    if (!found.ok) {
      if (found.code === 'NOT_FOUND') res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Sharing group not found'));
      else res.status(403).json(error(config.nodeId, 'ACCESS_DENIED', 'You are not a member of this group'));
      return;
    }
    res.json(success(config.nodeId, { group: found.group }));
  });

  /* ── PATCH /v1/groups/:id -- Update group ── */
  router.patch('/v1/groups/:id', requireAuth(), requireRole('owner'), async (req, res) => {
    const id = req.params.id as string;
    const ownerGaii = resolve(req);

    // In the group's lock, as a member change is (services/sharing-groups/sharing-group-members.ts inGroupOrder). The
    // storage writes only the fields named here, so the member list stays as it is stored.
    await inGroupOrder({ storage, config }, id, async () => {
      const group = await storage.getSharingGroup(id);
      if (!group || !knowsSharingGroup(group, ownerGaii, ownerGaii)) {
        res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Sharing group not found'));
        return;
      }

      if (group.ownerGaii !== ownerGaii) {
        res.status(403).json(error(config.nodeId, 'ACCESS_DENIED', 'Only the group owner can update'));
        return;
      }

      const parsed = SharingGroupUpdateSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json(error(config.nodeId, 'INVALID_INPUT', parsed.error.issues.map(i => i.message).join(', ')));
        return;
      }

      const updates: Record<string, unknown> = { updatedAt: new Date().toISOString() };
      if (parsed.data.name !== undefined) updates.name = parsed.data.name.trim();
      if (parsed.data.description !== undefined) updates.description = parsed.data.description.trim();
      if (parsed.data.default_permissions !== undefined) updates.defaultPermissions = parsed.data.default_permissions;

      const updated = await storage.updateSharingGroup(id, updates);
      if (!updated) {
        res.status(500).json(error(config.nodeId, 'INTERNAL', 'Failed to update group'));
        return;
      }

      res.json(success(config.nodeId, { group: updated }));
      emitChange('groups');
    });
  });

  /* ── DELETE /v1/groups/:id -- Delete group ── */
  router.delete('/v1/groups/:id', requireAuth(), requireRole('owner'), async (req, res) => {
    const id = req.params.id as string;
    const ownerGaii = resolve(req);

    const group = await storage.getSharingGroup(id);
    if (!group || !knowsSharingGroup(group, ownerGaii, ownerGaii)) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Sharing group not found'));
      return;
    }

    if (group.ownerGaii !== ownerGaii) {
      res.status(403).json(error(config.nodeId, 'ACCESS_DENIED', 'Only the group owner can delete'));
      return;
    }

    // Check if any memory entries reference this group
    const refCount = await storage.countEntriesReferencingGroup(id);

    // The group's shares go with it. A share whose audience no longer exists grants nothing anyway,
    // and leaving the rows behind would make "what have I shared" list access that nobody holds.
    const droppedShares = await storage.deleteGroupSharesByGroup(id);
    await storage.deleteSharingGroup(id);

    res.json(success(config.nodeId, {
      deleted: true,
      shares_revoked: droppedShares,
      warning: refCount > 0
        ? `${refCount} memory entries referenced this group and will fall back to private visibility`
        : undefined,
    }));
    emitChange('groups');
  });

  /* ── POST /v1/groups/:id/members -- Add member ── */
  // WHO. As POST /v1/groups: the owner, or their agent holding consent:groups, on the owner's groups.
  router.post('/v1/groups/:id/members', requireAuth(), requireRole('agent'), requireScope('consent:groups'), async (req, res) => {
    const id = req.params.id as string;
    const ownerGaii = groupOwner(req);

    // Ownership, the ceiling, the duplicate test, the member's stored address and the write are
    // services/sharing-groups/sharing-group-members.ts, because aimeat_group_add_member decides them too.
    const added = await addSharingGroupMember({ storage, config }, ownerGaii, id, req.body);
    if (!added.ok) {
      res.status(added.status).json(error(config.nodeId, added.code, added.message));
      return;
    }

    res.status(201).json(success(config.nodeId, { group: added.group, added: added.member }));
  });

  /* ── PATCH /v1/groups/:id/members/:identifier -- Update member permissions ── */
  // WHO. As DELETE below: the owner, or their agent holding consent:groups, on the owner's groups
  // (codebase analysis 2026-11-03, decision 13a of 2026-11-05: the looser of a path's verbs decides).
  router.patch('/v1/groups/:id/members/:identifier', requireAuth(), requireRole('agent'), requireScope('consent:groups'), async (req, res) => {
    // Ownership, the member and the write are services/sharing-groups/sharing-group-members.ts, inside the group's
    // lock, so this change and an add or a remove at the same moment both stay.
    const parsed = SharingGroupUpdateMemberSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', parsed.error.issues.map(i => i.message).join(', ')));
      return;
    }
    const updated = await setSharingGroupMemberPermissions({ storage, config }, groupOwner(req),
      req.params.id as string, req.params.identifier as string, parsed.data);
    if (!updated.ok) {
      res.status(updated.status).json(error(config.nodeId, updated.code, updated.message));
      return;
    }
    res.json(success(config.nodeId, { group: updated.group }));
  });

  /* ── DELETE /v1/groups/:id/members/:identifier -- Remove member ── */
  // WHO. As POST /v1/groups: the owner, or their agent holding consent:groups, on the owner's groups.
  router.delete('/v1/groups/:id/members/:identifier', requireAuth(), requireRole('agent'), requireScope('consent:groups'), async (req, res) => {
    const id = req.params.id as string;
    const identifier = req.params.identifier as string;
    const ownerGaii = groupOwner(req);

    const removed = await removeSharingGroupMember({ storage, config }, ownerGaii, id, identifier);
    if (!removed.ok) {
      res.status(removed.status).json(error(config.nodeId, removed.code, removed.message));
      return;
    }

    res.json(success(config.nodeId, { group: removed.group, removed: removed.identifier }));
  });

  // ── Key-space shares ────────────────────────────────────────────────────────
  // A share is (owner, group, key pattern). It is what actually grants a cross-owner read; the
  // group is only the audience. Both list directions are here because the table answers two
  // different people's questions, and the reader's half is the one whose absence made groups
  // unusable: without it you have to be handed the owner identity and the exact key out of band.

  // A share as one caller may see it: a reader's view (services/sharing-groups/group-shares.ts shareForReader) has
  // no note and no creating principal, and answers both as null.
  const shareApi = (share: ReaderShare) => ({
    id: share.id,
    group_id: share.groupId,
    owner_gaii: share.ownerGaii,
    key_pattern: share.keyPattern,
    note: share.note ?? null,
    expires_at: share.expiresAt ?? null,
    created_at: share.createdAt,
    created_by: share.createdBy ?? null,
  });

  /** The caller as the share layer sees them: which owner it lands under, and who is acting. */
  const shareCaller = (req: Express.Request) => ({
    ownerGaii: `${req.auth!.owner}@${config.nodeId}`,
    principal: resolve(req),
    scopes: req.auth!.scopes ?? [],
    roles: req.auth!.roles,
  });

  // The write check for shares is in services/sharing-groups/group-shares.ts and nowhere else, so this route and
  // the MCP tool refuse for the same reason. It is not a `requireRole('owner')` here, because an agent
  // that was granted `share:manage` may share too, and an agent's token has the role `agent` alone
  // (routes/auth.ts). The service passes the person's own session and asks every other caller for the scope.

  /* ── POST /v1/groups/:id/shares -- share a key space with this group ── */
  router.post('/v1/groups/:id/shares', requireAuth(), requireScope('share:manage'), async (req, res) => {
    const { key_pattern, note, expires_at } = req.body ?? {};
    const created = await createShare(
      { storage, newId: () => randomUUID(), now: () => new Date().toISOString() },
      shareCaller(req),
      { groupId: req.params.id as string, keyPattern: key_pattern, note, expiresAt: expires_at ?? null },
    );
    if (!created.ok) {
      res.status(created.status).json(error(config.nodeId, created.code, created.message));
      return;
    }
    res.status(201).json(success(config.nodeId, { share: shareApi(created.value) }, [
      { description: 'What you have shared', method: 'GET', url: '/v1/shares' },
      { description: 'Stop sharing this', method: 'DELETE', url: `/v1/shares/${created.value.id}` },
    ]));
    emitChange('groups');
  });

  /* ── GET /v1/groups/:id/shares -- what this group can reach ── */
  // The owner's view or a member's view, decided in services/sharing-groups/group-shares.ts groupSharesFor by the
  // rules the other read paths ask: the group reach rule for the owner's side (an agent with
  // consent:groups), the member's read permission for the member's side. Anyone else learns nothing,
  // not even that the group exists.
  router.get('/v1/groups/:id/shares', requireAuth(), requireScope('memory:read'), async (req, res) => {
    const found = await groupSharesFor(storage, callerOf(req, config.nodeId, storage), req.params.id as string);
    if (!found.ok) {
      res.status(found.status).json(error(config.nodeId, found.code, found.message));
      return;
    }
    res.json(success(config.nodeId, { shares: found.value.map(shareApi), total: found.value.length }));
  });

  /* ── GET /v1/shares -- what I have shared, and to whom ── */
  // An owner's agent lists its owner's outgoing shares with memory:read alone, without consent:groups,
  // which GET /v1/groups/:id/shares asks. Kept by the developer's decision of 2026-12-14 (secaudit
  // 2026-12, portion 9, C7): the list is the owner's own, and the agent acts in the owner's name.
  router.get('/v1/shares', requireAuth(), requireScope('memory:read'), async (req, res) => {
    const shares = await listOutgoingShares(storage, `${req.auth!.owner}@${config.nodeId}`);
    res.json(success(config.nodeId, { shares: shares.map(shareApi), total: shares.length }));
  });

  /* ── GET /v1/shares/incoming -- what has been shared WITH me ── */
  // MUST stay above any /v1/shares/:param route (Express matches top-to-bottom).
  router.get('/v1/shares/incoming', requireAuth(), requireScope('memory:read'), async (req, res) => {
    // Resolved identity, not the raw sub: an owner session carries a bare account name, and every
    // membership is keyed under the GHII. This is the same trap that made group reads fail for
    // humans while working for their agents.
    const shares = await listIncomingShares(storage, resolve(req));
    res.json(success(config.nodeId, { shares: shares.map(shareApi), total: shares.length }, [
      { description: 'Read a shared key', method: 'GET', url: '/v1/memory/{owner_gaii}/{key}' },
    ]));
  });

  /* ── DELETE /v1/shares/:shareId -- stop sharing ── */
  router.delete('/v1/shares/:shareId', requireAuth(), requireScope('share:manage'), async (req, res) => {
    const revoked = await revokeShare({ storage }, shareCaller(req), req.params.shareId as string);
    if (!revoked.ok) {
      res.status(revoked.status).json(error(config.nodeId, revoked.code, revoked.message));
      return;
    }
    res.json(success(config.nodeId, { revoked: true, share: shareApi(revoked.value) }));
    emitChange('groups');
  });

  return router;
}
