/**
 * @file src/services/organism/member-list-lock.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One organism's member list changes one at a time. The organism record holds its member
 *   list as an array, and a writer reads the organism, changes the list and writes it whole, so two
 *   writers at once lose one change: a join request approved while a member was removed wrote the
 *   removed member back into the list (secaudit 2026-12, portion 9, F-8af25e9954 and the change-prover
 *   of its fix). The writers that take this lock read the organism again inside it.
 *
 *   The lock is the run lock of services/workflow/engine-lock.ts: in this process the changes of one
 *   organism wait in order, and across processes the holder also holds the lease
 *   `lease.wf-run.member-list.<organismId>`.
 *
 *   Taken by: the join request review (services/organism-join-requests/requests.ts) and the member
 *   removal (member-remove.ts). The other writers of the list (an accepted invitation, a direct add,
 *   single sign-on, ownership changes, erasure) do not take it yet.
 * @structure inMemberListOrder
 * @usage const out = await inMemberListOrder(storage, config, organismId, async () => { ... });
 * @version-history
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
