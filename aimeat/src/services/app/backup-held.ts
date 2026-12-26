/**
 * @file src/services/app/backup-held.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the app backup routes hold in memory between an inspect and its restore, and how
 *   many archives are unpacked at once.
 *
 *   THE UPLOADED ARCHIVE IS HELD, NOT ITS CONTENT. An archive of a few megabytes may unpack to
 *   APPS_BACKUP_ZIP_LIMITS.maxTotalBytes (300 MB), and a held one waits up to half an hour for a person
 *   to choose. The restore unpacks it again. An account holds one, because the import dialog restores
 *   what it inspected last; and all held archives together stay under a total.
 *
 *   ONE IS UNPACKED AT A TIME on this process, and one account waits in that queue once, so an account
 *   that sends many takes one turn between the others'.
 * @structure HeldArchive · holdArchive(held, token, archive, opts) · dropExpired(held) · oneAtATime(ownerGhii, work)
 * @usage
 *   holdArchive(backupCache, token, { zip, ownerGhii, expires });
 *   const parsed = await oneAtATime(ownerGhii, () => parseAppsBackup(zip));
 * @version-history
 *   2026-12-26 — A held archive is measured by byteLength, which only a Buffer has (code scanning #1971, #1972).
 *   2026-12-26 — Initial (security review portion 63, F-24094596f3). The route held up to 20 unpacked
 *     archives of any account, with no bound on their bytes.
 */
import { serialByKey } from '../../utils/serial-by-key.js';

export interface HeldArchive { zip: Buffer; ownerGhii: string; expires: number }

/** All held archives together. Two of the largest uploads the route takes (128 MB) fit. */
const MAX_HELD_BYTES = 256 * 1024 * 1024;

/** Forget the archives whose token has ended. */
export function dropExpired(held: Map<string, HeldArchive>, now = Date.now()): void {
  for (const [token, a] of held) if (a.expires < now) held.delete(token);
}

/**
 * Hold `archive` under `token`: it replaces the account's earlier one. Over the total the largest go
 * first, so a small archive stays while large ones come and go; the new one is always held.
 */
export function holdArchive(
  held: Map<string, HeldArchive>, token: string, archive: HeldArchive, opts: { maxBytes?: number; now?: number } = {},
): void {
  dropExpired(held, opts.now);
  for (const [t, a] of held) if (a.ownerGhii === archive.ownerGhii) held.delete(t);
  let total = archive.zip.byteLength;
  for (const a of held.values()) total += a.zip.byteLength;
  for (const [t, a] of [...held].sort(([, a], [, b]) => b.zip.byteLength - a.zip.byteLength)) {
    if (total <= (opts.maxBytes ?? MAX_HELD_BYTES)) break;
    held.delete(t);
    total -= a.zip.byteLength;
  }
  held.set(token, archive);
}

/** Run `work`, which unpacks an archive, when no other archive is unpacked in this process. */
export function oneAtATime<T>(ownerGhii: string, work: () => Promise<T>): Promise<T> {
  return serialByKey(`apps-backup ${ownerGhii}`, () => serialByKey('apps-backup', work));
}
