/**
 * @file src/services/invitation/grants.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The workspace roles an invitation carries, applied when it becomes a membership. Moved
 *   from services/invitations.ts unchanged, so the shared activation of a membership
 *   (services/organism/seat-member.ts) and the join request review can apply them without importing the
 *   invitation service, which imports both.
 * @structure findWorkspaceEntry(storage, orgId, ws) · applyInvitationWorkspaceGrants(storage, config, args)
 * @usage const granted = await applyInvitationWorkspaceGrants(storage, config, { orgId, grants, grantee, invitedBy });
 * @version-history
 *   v1.0.0 — 2026-12-22 — Moved from services/invitations.ts (pure extraction; security review portion 37).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { InvitationWorkspaceGrant } from '../../storage/repositories/invitation.repository.js';
import { grantWorkspaceRole } from '../workspace/roles.js';
import { findWorkspaceRegistration } from '../workspace/meta-read.js';
import { localAccountName } from '../../utils/gaii.js';

/** Find a workspace's registry entry across every member's registry copy (one key per creator).
 *  Standalone twin of services/organism/gate.ts findWsEntry, kept as it was written when that
 *  helper lived in a route file. */
export async function findWorkspaceEntry(
  storage: Storage, orgId: string, ws: string,
): Promise<{ id: string; name?: string; createdBy?: string; ownerGaii: string } | null> {
  // The registry copy that counts (workspace-meta-read.ts), not the first in store order (secaudit2026oct26).
  const reg = await findWorkspaceRegistration(storage, orgId, ws, { archived: 'exclude' });
  return reg ? { ...reg.entry, ownerGaii: reg.record.ownerGaii } : null;
}

/** The bare owner behind a memory record's owner identity (`agent#owner@node` / `owner@node` → `owner`). */
function bareOwnerOf(gaii: string): string {
  return localAccountName(gaii);
}

/**
 * Apply a set of invite-time workspace grants to a grantee: resolve each workspace's creator (= the
 * consent owner) and grant the role with source 'invite'. Skips a deleted workspace and the case
 * where the grantee IS the creator. The ONE code path behind email-invite accept, code-invite mint,
 * name-invite accept, and direct add. Returns the workspace ids actually granted.
 */
export async function applyInvitationWorkspaceGrants(
  storage: Storage,
  config: AimeatConfig,
  args: { orgId: string; grants: InvitationWorkspaceGrant[]; grantee: string; invitedBy: string },
): Promise<string[]> {
  const granted: string[] = [];
  for (const g of args.grants) {
    const entry = await findWorkspaceEntry(storage, args.orgId, g.ws);
    if (!entry) continue; // workspace deleted since the invite — skip
    const createdBy = entry.createdBy ?? bareOwnerOf(entry.ownerGaii);
    if (createdBy === args.grantee) continue; // the creator already has full access
    await grantWorkspaceRole(storage, config, {
      creatorGhii: `${createdBy}@${config.nodeId}`, orgId: args.orgId, ws: g.ws,
      grantee: args.grantee, role: g.role, source: 'invite', grantedBy: args.invitedBy,
    });
    granted.push(g.ws);
  }
  return granted;
}
