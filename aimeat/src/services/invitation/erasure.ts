/**
 * @file src/services/invitation/erasure.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The invitations an erased account had sent and nobody has answered. They name the account
 *   as the person who invites, and its name is free for the next person who takes it, so they end with
 *   the account (security review portion 37, coherence C4): an emailed invitation to an organism is
 *   cancelled and stays in the organism's records, an invitation of the person's own (a contact, an app)
 *   is deleted with the address it was sent to, and a waiting named invitation is deleted, because the
 *   waiting row is the invitation. The people a named invitation was for are told, as when an admin
 *   withdraws one. A provisioned-code key is not here: its account exists already, and the organism's
 *   owners hold the key (services/owner/key-credentials.ts).
 *
 *   The accept asks the same thing on its own (services/invitation/standing.ts), so an invitation this
 *   step missed does not open either.
 *   The erasure runs it twice: in its transaction, and once more after the commit with `sentUpTo`
 *   (services/owner/internal/erasure-sweeps.ts), for an invitation that was being written beside it.
 * @structure endInvitationsSentBy(storage, nodeId, name, sentUpTo?)
 * @usage const ended = await endInvitationsSentBy(storage, nodeId, name);   // the count, in the account erasure
 * @version-history
 *   v1.1.0 — 2026-12-23 — sentUpTo: only what was sent up to that time, for the sweep after the commit.
 *     An invitation an accept holds at this moment ends too (security review portion 37, change-prover).
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 37).
 */
import type { Storage } from '../../storage/interface.js';
import { localAccountName } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
import { emitChange } from '../event-bus.js';
import { notify } from '../notify.js';

/**
 * End what the account `name` had sent and nobody answered, all of it or only what was sent up to
 * `sentUpTo`. Answers how many invitations that was.
 */
export async function endInvitationsSentBy(storage: Storage, nodeId: string, name: string, sentUpTo?: string): Promise<number> {
  const inviters = [name, `${name}@${nodeId}`];
  const emailed = await storage.endInvitationsOf(inviters, sentUpTo);
  const named = await storage.deleteInvitedMembershipsOf(inviters, sentUpTo);
  for (const row of named) {
    const organism = await storage.getOrganism(row.organismId);
    if (!organism) continue;
    const target = `${localAccountName(row.ghii)}@${nodeId}`;
    // The invitation has ended by now: a notice that cannot be written does not stop the erasure.
    await notify(storage, target, {
      type: 'organism_invitation_cancelled',
      title: `Your invitation to "${organism.name}" was withdrawn`,
      link: '/v1/profile#organisms',
      i18n: { key: 'organism_invitation_cancelled', orgVars: { org: organism.id } },
    }).catch((err: unknown) => logger.warn('invitation erasure: the notice could not be written', { error: String(err) }));
    emitChange('notifications', target);
  }
  if (emailed + named.length > 0) emitChange('organisms');
  return emailed + named.length;
}
