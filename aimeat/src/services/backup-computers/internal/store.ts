/**
 * @file src/services/backup-computers/internal/store.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The computers a person approved to make backups of their account. One record per
 *   computer, `backup.computer.<id>`, in the account's service namespace (`svc:<owner>@<node>`), so
 *   no memory route lists it and the erasure of the account removes it.
 *
 *   NO SECRET IS KEPT. A record holds the SHA-256 of the computer's key, and before the key exists the
 *   SHA-256 of the one-time code and the challenge the computer sent.
 * @structure BackupComputer · backupComputers · isLive · CODE_SECONDS · MAX_COMPUTERS
 * @usage const computer = await backupComputers(storage).get(ghii, id);
 * @version-history
 *   2026-12-24 — Also for an account on a node whose id is a single word (`localhost`): a password change
 *     and a password reset there saved the password and then answered 500.
 *   v1.0.0 — 2026-12-23 — Initial (backup of an online account in AIMEAT Desktop).
 */
import type { Storage } from '../../../storage/interface.js';
import { serviceRecords, type ServiceRecords } from '../../service-records.js';

/** How long the one-time code of an approval works. */
export const CODE_SECONDS = 300;
/** Approved computers one account may have at a time. */
export const MAX_COMPUTERS = 10;

/** The part of an approval that waits for the computer to take its key. */
export interface PendingKey {
  /** SHA-256 of the one-time code, hex. */
  code_hash: string;
  /** base64url(SHA-256(verifier)): only the program that made the verifier can take the key. */
  challenge: string;
  expires_at: string;
}

export interface BackupComputer {
  id: string;
  /** The name the person saw when they approved it. */
  name: string;
  approved_at: string;
  /** SHA-256 of the key, hex. Absent until the computer has taken its key. */
  key_hash?: string;
  /** Present until the computer has taken its key. */
  pending?: PendingKey;
  /** When the computer last asked for a backup. */
  last_backup_at?: string;
}

const parse = (v: unknown): BackupComputer | null =>
  (v && typeof v === 'object' && typeof (v as BackupComputer).id === 'string' && typeof (v as BackupComputer).name === 'string'
    ? v as BackupComputer : null);

/** The records of approved computers. In the `svc:` namespace on every node (null), also one whose id is a single word. */
export function backupComputers(storage: Storage): ServiceRecords<BackupComputer> {
  return serviceRecords<BackupComputer>(storage, 'backup.computer.', { parse, ownNamespaceWithoutServiceOne: null });
}

/** A computer that holds a key, or whose one-time code still works at `now`. */
export function isLive(c: BackupComputer, now = Date.now()): boolean {
  return !!c.key_hash || (!!c.pending && Date.parse(c.pending.expires_at) > now);
}
