/**
 * @file src/services/organism/ownership.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who holds an organism, and the only place that changes it.
 *
 *   An organism used to have exactly one owner, stored in `creatorGhii`, and that column answered two
 *   different questions: who MADE this, which is history, and who HOLDS it, which is a role. A
 *   handover wrote both, so moving authority rewrote the past. Worse, a role only one account can
 *   hold has no way back: when that account becomes unreachable the organism is stuck, because an
 *   admin cannot remove, demote or replace an owner and only an owner can hand it on or delete it.
 *
 *   Ownership is plural now. `createdBy` is the fact and never moves. `owners` is the authority and
 *   is never empty — the last owner cannot be removed, only replaced. Adding an owner is additive, so
 *   nobody has to give anything up to bring somebody in, and the handover that started this incident
 *   is two visible steps rather than one irreversible one.
 *
 *   `creatorGhii` survives as a MIRROR of `owners[0]` for federation payloads, exports and v4
 *   clients. It is deprecated (removed in v5.0) and nothing here compares against it.
 *
 * @structure
 *   - organismOwners / isOrganismOwner: the read side, with the pre-split fallback
 *   - OwnershipOutcome: discriminated result; routes map `code` to an envelope
 *   - addOrganismOwner / removeOrganismOwner / handOverOwnership: the write side
 *   - repairOrganismOwnership: the operator's repair, for its REST route and its MCP tool
 *
 * @usage
 *   import { isOrganismOwner, addOrganismOwner } from './ownership.js';
 *   if (!isOrganismOwner(organism, callerName)) { …403… }
 *   const out = await addOrganismOwner(storage, config, organism, 'alice');
 *   if (!out.ok) { res.status(out.status).json(error(config.nodeId, out.code, out.message)); return; }
 *
 * @version-history
 *   2026-12-26 — A notice names whose words it repeats (notify.ts wordsBy; security review portion 80).
 *   2026-12-25 — addOrganismOwner reads and writes the membership row in the organism's member-list lock,
 *     so a repair beside a sign-in or a block decides on the row as it is (security review portion 61b, D2).
 *   2026-12-25 — A new owner is stored only while their account stands (security review portion 58, C1).
 *   2026-12-24 — organismOwners and isOrganismOwner moved to owners.ts, re-exported here.
 *   2026-12-23 — repairOrganismOwnership writes the operator trail for each owner the organism had, so
 *     REST and MCP both record who gave somebody else rights over it (security review portion 45,
 *     F-419b7b5afd).
 *   2026-12-16 — repairOrganismOwnership: the operator's repair moved out of POST
 *     /v1/admin/organisms/:id/ownership with its log line and its `organisms` event, so
 *     aimeat_admin_organism_owner_add emits the event too (portion 17 coherence remark 21).
 *   v2.3.0 — 2026-12-14 — An owner change adds or removes one name on the owner, member and admin
 *     lists as they are when the change runs (storage addOrganismOwnerName, removeOrganismOwnerName),
 *     instead of writing the three lists whole from the organism the caller read, so two owner or
 *     member changes at once both stay. The storage removal refuses one that would leave no owner,
 *     also when two run at once, and the caller answers LAST_OWNER.
 *   v2.2.0 — 2026-12-11 — removeOrganismOwner hands the organism-level meta records the owner's copy
 *     decides (the team record, the README, the gates) to the organism before the role changes, so an
 *     owner change keeps them (services/workspace/place-held.ts placeKeepsDemotedMeta).
 *   v2.1.0 — 2026-11-15 — The ownership notices open the shared place (wish-ilmoitus-vie-jonnekin-ja-sen-tekstin-voi-kopioida).
 *   v2.0.1 — 2026-11-14 — notify() passes i18n so the notification is written in its recipient's
 *     language (notiftext.organism_owner_added*, organism_owner_removed_you*).
 *   v2.0.0 — 2026-08-15 — Ownership is plural: owners[] + createdBy, add/remove as first-class
 *     operations, and the handover expressed as add-then-remove. creatorGhii becomes a mirror.
 *   v1.0.0 — 2026-08-15 — Extracted from the transfer route so the operator break-glass shares it.
 */
import { v4 as uuidv4 } from 'uuid';
import type { AimeatConfig } from '../../config.js';
import type { Storage, OrganismRecord } from '../../storage/interface.js';
import { notify } from '../notify.js';
import { organismLink } from '../notifications/links.js';
import { placeKeepsDemotedMeta } from '../workspace/place-held.js';
import { accountsNow } from '../account/late-write.js';
import { emitChange } from '../event-bus.js';
import { organismOwners } from '../place/owners.js';
import { inMemberListOrder } from '../organism-record/member-list-lock.js';
import { operatorActor, recordOperatorAction } from '../operator-record/access-audit.js';
import { logger } from '../../utils/logger.js';

export type OwnershipOutcome =
  | {
      ok: true;
      /** Everyone holding the organism after the change, in order. */
      owners: string[];
      /** Bare owner name added, when the call added one. */
      added?: string;
      /** Bare owner name that stopped holding it, when the call removed one. */
      removed?: string;
      /** True when the break-glass path had to seat the new owner as a member first. */
      membershipCreated: boolean;
    }
  | { ok: false; status: number; code: string; message: string };

export interface AddOwnerOptions {
  /**
   * Break-glass only. When the target is not an active member, seat them as one instead of refusing.
   * An ordinary add leaves this off: you hand authority to somebody already in the organism. A BANNED
   * target is refused on both paths — lifting the block is a separate, visible decision.
   */
  seatNonMember?: boolean;
  /** Who performed this, for the notification the other owners read. */
  performedBy?: string;
}

/**
 * Add `target` to the organism's owners. Additive: every existing owner keeps everything, which is
 * the whole point — bringing in a second pair of hands should not cost the first pair anything.
 */
export async function addOrganismOwner(
  storage: Storage,
  config: AimeatConfig,
  organism: OrganismRecord,
  target: string,
  opts: AddOwnerOptions = {},
): Promise<OwnershipOutcome> {
  const name = String(target || '').trim();
  if (!name) {
    return { ok: false, status: 400, code: 'INVALID_INPUT', message: 'A target owner name is required' };
  }
  const owners = organismOwners(organism);
  if (owners.includes(name)) {
    return { ok: false, status: 400, code: 'ALREADY_OWNER', message: `${name} already owns this organism` };
  }
  const accounts = await accountsNow(storage, null, [name]);
  if (!(await storage.getOwner(name))) {
    return { ok: false, status: 404, code: 'NOT_FOUND', message: `No owner named "${name}" on this node` };
  }

  // The row is read and written in the member-list lock. Read before it, a sign-in or a second repair at
  // the same moment made two rows on SQLite and a server error on PostgreSQL, and a block that landed
  // meanwhile was lifted.
  const seated = await inMemberListOrder(storage, config, organism.id, async (): Promise<Extract<OwnershipOutcome, { ok: false }> | { ok: true; after: OrganismRecord; membershipCreated: boolean }> => {
    const membership = await storage.getMembership(organism.id, name);
    if (membership?.status === 'banned') {
      return {
        ok: false, status: 400, code: 'MEMBER_BANNED',
        message: `${name} is blocked in this organism. Lift the block before making them an owner.`,
      };
    }
    if ((!membership || membership.status !== 'active') && !opts.seatNonMember) {
      return { ok: false, status: 404, code: 'NOT_MEMBER', message: 'Target must be an active member of this organism' };
    }
    const after = await accounts.write(async () => {
      if (membership) {
        await storage.updateMembership(membership.id, { role: 'creator', status: 'active' });
      } else {
        await storage.createMembership({
          id: uuidv4(), organismId: organism.id, ghii: name,
          role: 'creator', status: 'active', joinedAt: new Date().toISOString(),
        });
      }
      // One name onto the owner and member lists and off the admins list, as they are when the change
      // runs (organism.repository.ts addOrganismOwnerName): written whole from the organism the caller
      // read, an owner added or a member changed meanwhile was lost or put back.
      return storage.addOrganismOwnerName(organism.id, name);
    });
    if (!after) return { ok: false, status: 404, code: 'NOT_FOUND', message: 'Organism not found' };
    return { ok: true, after, membershipCreated: !membership };
  });
  if (!seated.ok) return seated;
  const { after, membershipCreated } = seated;
  const next = organismOwners(after);
  const before = next.filter(o => o !== name);

  await notify(storage, `${name}@${config.nodeId}`, {
    type: 'organism_ownership_transferred', wordsBy: opts.performedBy ?? null,
    title: `You are now an owner of "${organism.name}"`,
    link: organismLink(organism.id),
    i18n: { key: 'organism_owner_added_you', orgVars: { org: organism.id } },
  });
  // Everyone who already held it is told, because gaining a co-owner is not a private event.
  for (const existing of before) {
    await notify(storage, `${existing}@${config.nodeId}`, {
      type: 'organism_ownership_transferred',
      title: `${name} is now an owner of "${organism.name}"${opts.performedBy ? ` (${opts.performedBy})` : ''}`,
      link: organismLink(organism.id),
      i18n: { key: opts.performedBy ? 'organism_owner_added_by' : 'organism_owner_added', vars: { who: name, by: opts.performedBy ?? '' }, orgVars: { org: organism.id } },
    });
  }

  return { ok: true, owners: next, added: name, membershipCreated };
}

/**
 * Take `target` off the organism's owners, leaving them as an admin. The last owner cannot be
 * removed: an organism with no owner is the state nobody can repair from the inside, which is the
 * whole failure this file exists to end.
 */
export async function removeOrganismOwner(
  storage: Storage,
  config: AimeatConfig,
  organism: OrganismRecord,
  target: string,
  opts: { performedBy?: string } = {},
): Promise<OwnershipOutcome> {
  const name = String(target || '').trim();
  const owners = organismOwners(organism);
  if (!owners.includes(name)) {
    return { ok: false, status: 400, code: 'NOT_OWNER', message: `${name} does not own this organism` };
  }
  if (owners.length === 1) {
    return {
      ok: false, status: 400, code: 'LAST_OWNER',
      message: 'An organism always has an owner. Add another one first, or delete the organism.',
    };
  }

  const membership = await storage.getMembership(organism.id, name);
  // What this owner's copy decides for the organism (the team record first of all, which only an
  // owner's copy decides) stays the organism's, before the role changes (place-held.ts).
  await placeKeepsDemotedMeta({ storage, config }, organism.id, name, 'admin');
  // One name off the owner list as it is when the change runs, and only while another owner remains
  // (organism.repository.ts removeOrganismOwnerName); the departing owner keeps a seat as admin in the
  // same change. Of two owners removed at once from the list read before, the later write put back the
  // owner the other change had removed; now the storage condition refuses the one that would leave no
  // owner, and the answer still names the owner, which is LAST_OWNER here.
  const after = await storage.transaction(async () => {
    const out = await storage.removeOrganismOwnerName(organism.id, name, { keepAsAdmin: true });
    if (out && !organismOwners(out).includes(name) && membership) await storage.updateMembership(membership.id, { role: 'admin' });
    return out;
  });
  if (!after) return { ok: false, status: 404, code: 'NOT_FOUND', message: 'Organism not found' };
  if (organismOwners(after).includes(name)) {
    return {
      ok: false, status: 400, code: 'LAST_OWNER',
      message: 'An organism always has an owner. Add another one first, or delete the organism.',
    };
  }
  const next = organismOwners(after);

  await notify(storage, `${name}@${config.nodeId}`, {
    type: 'organism_ownership_transferred', wordsBy: opts.performedBy ?? null,
    title: `You are no longer an owner of "${organism.name}"${opts.performedBy ? ` (${opts.performedBy})` : ''}`,
    // The departing owner keeps an admin seat, so the place still opens for them.
    link: organismLink(organism.id),
    i18n: { key: opts.performedBy ? 'organism_owner_removed_you_by' : 'organism_owner_removed_you', vars: { by: opts.performedBy ?? '' }, orgVars: { org: organism.id } },
  });

  return { ok: true, owners: next, removed: name, membershipCreated: false };
}

/**
 * Hand the organism from `from` to `to` in one call: the old shape of ownership, kept because
 * POST /v1/organisms/:id/transfer means exactly this and clients depend on it. It is now add then
 * remove, and the intermediate state is legal, so the same thing can be done in two steps with a
 * look in between — which is what the UI offers.
 */
export async function handOverOwnership(
  storage: Storage,
  config: AimeatConfig,
  organism: OrganismRecord,
  to: string,
  from: string,
  opts: AddOwnerOptions = {},
): Promise<OwnershipOutcome> {
  const added = await addOrganismOwner(storage, config, organism, to, opts);
  if (!added.ok) return added;

  // Re-read: the add rewrote owners/admins/members, and removing from a stale copy would put them back.
  const fresh = await storage.getOrganism(organism.id);
  if (!fresh) return { ok: false, status: 404, code: 'NOT_FOUND', message: 'Organism not found' };
  const removed = await removeOrganismOwner(storage, config, fresh, from, opts);
  if (!removed.ok) return removed;

  return {
    ok: true, owners: removed.owners, added: added.added, removed: removed.removed,
    membershipCreated: added.membershipCreated,
  };
}

/**
 * The operator's repair (break-glass): install `target` as an owner of the organism `organismId`,
 * seating them as a member when they are not one. One function for POST
 * /v1/admin/organisms/:id/ownership and aimeat_admin_organism_owner_add, which each ask the operator
 * question first: it writes the log line of a cross-account write and tells the open pages that the
 * organisms changed. The MCP tool did neither of the last two in the same way before 2026-12-16, so
 * the operator's open page did not refresh after a repair made from a chat (portion 17 coherence remark 21).
 */
export async function repairOrganismOwnership(
  storage: Storage,
  config: AimeatConfig,
  organismId: string,
  target: string,
  /** The principal that asked, for the notices and the log line. */
  performedBy: string,
): Promise<OwnershipOutcome> {
  const organism = await storage.getOrganism(organismId);
  if (!organism) return { ok: false, status: 404, code: 'NOT_FOUND', message: 'Organism not found' };
  const outcome = await addOrganismOwner(storage, config, organism, target, {
    seatNonMember: true,
    performedBy: `operator repair by ${performedBy}`,
  });
  if (!outcome.ok) return outcome;
  // A cross-account write leaves a line in the log whatever else it leaves: the caller is not the
  // affected account and never was.
  logger.warn('[operator-organism-repair] owner installed', {
    organism: organismId, added: outcome.added, owners: outcome.owners,
    seated: outcome.membershipCreated, by: performedBy,
  });
  // The people whose organism it was read it on their account feed (security review portion 45, F-419b7b5afd).
  const actor = operatorActor(performedBy.includes('@') ? performedBy : `${performedBy}@${config.nodeId}`);
  for (const holder of organismOwners(organism)) {
    await recordOperatorAction(storage, config, {
      ...actor, ownerOf: `${holder}@${config.nodeId}`, area: 'organism', action: 'owner-add', subject: organism.name,
      data: { organism: organismId, added: outcome.added ?? target },
    });
  }
  emitChange('organisms');
  return outcome;
}
