/**
 * @file src/services/backup-computers/standing.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Is a computer still approved to back up its account, and the name an export it asked for
 *   carries. Apart from ops.ts because both sides read it: the check of the computer's key, and the
 *   download of an export (services/owner-export/ops.ts), whose link holds no key.
 * @structure computerPrincipal · computerOfPrincipal · computerStanding · recordComputerBackup
 * @usage if (await computerStanding(storage, ownerGhii, id) !== 'approved') refuse(…);
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (backup of an online account in AIMEAT Desktop).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { recordAccountEvent } from '../account/events.js';
import { ownerRefuses, recordIssuedAt } from '../../auth/credential-age.js';
import { localAccountName } from '../../utils/gaii.js';
import { backupComputers } from './internal/store.js';

/** `backup-computer:<owner>/<id>@<node>`: who asked for an export this computer asked for. */
export function computerPrincipal(owner: string, id: string, nodeId: string): string {
  return `backup-computer:${owner}/${id}@${nodeId}`;
}

/** The computer a principal names, or null when it names something else. */
export function computerOfPrincipal(principal: string): { ownerGhii: string; id: string } | null {
  const m = /^backup-computer:([^/]+)\/(bc_[0-9a-f]{16})@(.+)$/.exec(principal);
  return m ? { ownerGhii: `${m[1]}@${m[3]}`, id: m[2]! } : null;
}

/**
 * `approved`; `removed` when there is no such computer or it never took its key; `inactive` while the
 * account is deactivated, and when the account that now holds the name was made after the approval.
 */
export async function computerStanding(storage: Storage, ownerGhii: string, id: string): Promise<'approved' | 'removed' | 'inactive'> {
  const computer = await backupComputers(storage).get(ownerGhii, id);
  if (!computer?.key_hash) return 'removed';
  const owner = await storage.getOwner(localAccountName(ownerGhii));
  return ownerRefuses(owner, recordIssuedAt(computer.approved_at)) ? 'inactive' : 'approved';
}

/**
 * A backup that a computer asked for is ready: one line in the account's own events, with the
 * computer's name. The line stays when the computer is removed, so the person can always see that a
 * copy of their account was made and for which computer. A computer removed before this line gets
 * none: its export ended with it. False when no computer asked for the export.
 */
export async function recordComputerBackup(storage: Storage, config: AimeatConfig, principal: string): Promise<boolean> {
  const computer = computerOfPrincipal(principal);
  if (!computer) return false;
  const name = (await backupComputers(storage).get(computer.ownerGhii, computer.id))?.name;
  if (!name) return true;
  await recordAccountEvent(storage, {
    ownerGhii: computer.ownerGhii, kind: 'account_backed_up', actorGaii: principal, subject: computer.id,
    link: '/v1/profile#dataWallet', data: { name },
  }, config);
  return true;
}
