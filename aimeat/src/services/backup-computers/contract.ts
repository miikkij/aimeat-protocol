/**
 * @file src/services/backup-computers/contract.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The names a computer's backup key is recognised by, in a file with no imports: the
 *   global credential check (auth/middleware.ts) reads them on every request.
 * @structure BACKUP_KEY_PREFIX · OWNER_RE · ID_RE · takesBackupKey
 * @usage if (token.startsWith(BACKUP_KEY_PREFIX) && !takesBackupKey(req.path)) refuse(…);
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (backup of an online account in AIMEAT Desktop).
 */

/** A computer's key starts with this, so a leaked one is recognised for what it is. */
export const BACKUP_KEY_PREFIX = 'aimeat_bkp_';

export const OWNER_RE = /^[a-z0-9][a-z0-9_.-]{0,63}$/;
export const ID_RE = /^bc_[0-9a-f]{16}$/;

/** In any letter case, as Express routes a path. */
const COMPUTER_PATH_RE = /^\/v1\/backup-computers\/[^/]+\/bc_[0-9a-f]{16}(?:\/|$)/i;

/** Is this an endpoint of one computer, which takes that computer's key and no session? */
export function takesBackupKey(path: string): boolean {
  return COMPUTER_PATH_RE.test(path);
}
