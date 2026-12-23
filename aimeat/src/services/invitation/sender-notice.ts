/**
 * @file src/services/invitation/sender-notice.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Tells the person who sent an invitation that it was accepted. The one place that writes
 *   this notice, for an invitation by address and by name.
 *
 *   ONLY TO THE PERSON WHO SENT IT. The invitation names its sender by account name, and the sender's
 *   account can be erased while an accept runs. A notice written then waited under the free name, and the
 *   next person who registered it read who joined which organism. So the notice is written only when the
 *   account that holds the name now is the one that sent the invitation (account/instance.ts).
 * @structure tellInvitationSender(storage, nodeId, sent, notice)
 * @usage await tellInvitationSender(storage, config.nodeId, sentByEmail(inv), { type, title, link, i18n });
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 37, third proof round).
 */
import type { Storage } from '../../storage/interface.js';
import { localAccountName } from '../../utils/gaii.js';
import { nameHeldSince } from '../account/instance.js';
import { emitChange } from '../event-bus.js';
import { notify, type NotifyInput } from '../notify.js';
import type { SentInvitation } from './standing.js';

/** Write `notice` to the sender of an invitation, when that person still has the account. */
export async function tellInvitationSender(storage: Storage, nodeId: string, sent: SentInvitation, notice: NotifyInput): Promise<void> {
  // A sender the node wrote itself (`node:agent-door`) is no person to tell.
  if (!sent.invitedBy || sent.invitedBy.includes(':')) return;
  const name = localAccountName(sent.invitedBy);
  if (!await nameHeldSince(storage, name, sent.at)) return;
  await notify(storage, `${name}@${nodeId}`, { ...notice, existingAccountOnly: true });
  emitChange('notifications');
}
