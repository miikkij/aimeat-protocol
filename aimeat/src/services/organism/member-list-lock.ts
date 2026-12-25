/**
 * @file src/services/organism/member-list-lock.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One organism's membership decisions run one at a time. A writer used to read the
 *   organism, change its member list and write the list whole, so two writers at once lost one change:
 *   a join request approved while a member was removed wrote the removed member back into the list
 *   (secaudit 2026-12, portion 9, F-8af25e9954 and the change-prover of its fix). Since 2026-12-14
 *   every writer changes the owner, member and admin lists one name at a time in storage
 *   (addOrganismOwnerName, removeOrganismOwnerName, addOrganismMemberName, removeOrganismMemberName,
 *   changeOrganismAdmins), which needs no lock; the owner removal holds the last-owner rule in its
 *   own condition. This lock guards what is decided from a read around such a change: the request's
 *   status and the member count of a join request review, and the membership row of a removal. The
 *   writers that take it read again inside it.
 *
 *   The lock is the run lock of services/workflow/engine-lock.ts: in this process the changes of one
 *   organism wait in order, and across processes the holder also holds the lease
 *   `lease.wf-run.member-list.<organismId>`. It is not re-entrant: code inside it must not take it again.
 *
 *   Taken by: the join request review (services/organism-join-requests/requests.ts), the member removal
 *   (member-remove.ts), and every write of an invitation: its creation, change, answer and withdrawal
 *   (services/invitations.ts, services/invitation/email.ts and join.ts), an open join (lifecycle.ts),
 *   the account a code key makes (routes/organisms/workspace-access.ts), a new join request (requests.ts),
 *   a new owner (ownership.ts) and the membership a single sign-on makes (services/sso/membership.ts).
 * @structure inMemberListOrder
 * @usage const out = await inMemberListOrder(storage, config, organismId, async () => { ... });
 * @version-history
 *   v1.2.2 -- 2026-12-25 -- Taken by a new join request, a new owner and a single sign-on (portion 61b).
 *   v1.2.1 -- 2026-12-23 -- Taken by an open join and a code key too (security review portion 37).
 *   v1.2.0 -- 2026-12-22 -- Taken by the invitations too (security review portion 37).
 *   v1.1.0 -- 2026-12-14 -- The owner, member and admin lists change by name in storage; the lock now
 *     guards only the decisions around them in the join request review and the member removal.
 *   v1.0.0 -- 2026-12-14 -- Initial: moved from the join request review's own lock, and taken by the
 *     member removal too (secaudit 2026-12, portion 9).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { RunLock } from '../workflow/engine-lock.js';

const locks = new WeakMap<Storage, RunLock>();

/** Run `fn` while no other change of this organism's member list runs. */
export function inMemberListOrder<T>(storage: Storage, config: AimeatConfig, organismId: string, fn: () => Promise<T>): Promise<T> {
  let lock = locks.get(storage);
  if (!lock) {
    lock = new RunLock(storage, config);
    locks.set(storage, lock);
  }
  return lock.run(`member-list.${organismId}`, fn);
}
