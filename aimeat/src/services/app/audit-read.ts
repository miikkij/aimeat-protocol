/**
 * @file audit-read.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The owner's own read of an app's audit log, with the archived years.
 * @structure ownerAppAudit
 * @usage import { ownerAppAudit } from '../app/audit-read.js';
 * @version-history
 *   v1.0.0 — 2026-12-27 — Moved from app-audit/audit.ts unchanged (folder boundaries, phase 4).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { resolveAppOwnerScope } from '../app-rights/owner-scope.js';
import { effectiveKeep, listArchives, readArchiveYear } from '../app-audit/audit-archive.js';
import { type AppAuditEntry, type AppChangeRecord, readAppAudit, APP_AUDIT_MAX, changeRecord } from '../app-audit/audit.js';

/**
 * The agent-shaped read: the caller's own identity and an app name, the newest `limit` entries
 * newest first. The lookup and the refusals live here so the MCP door renders what comes back and
 * touches no storage of its own.
 */
export async function ownerAppAudit(
  storage: Storage,
  config: AimeatConfig,
  args: { callerGaii: string; filename: string; limit?: number; year?: string },
): Promise<{
  ownerName: string;
  total: number; entries: AppAuditEntry[]; archives: Array<{ year: string; entries: number }>;
  keep: { keep: number; source: 'owner' | 'node' }; year?: string;
  changes?: AppChangeRecord;
} | { error: string }> {
  const scope = await resolveAppOwnerScope(storage, config, args.callerGaii);
  if (!scope) return { error: 'This connection is not acting for an owner, so it has no app to read the log of.' };
  const app = await storage.getApp(scope.ownerGhii, args.filename);
  if (!app) return { error: `No app named "${args.filename}" in your catalogue.` };
  if (args.year !== undefined && !/^\d{4}$/.test(args.year)) return { error: 'year must be four digits, e.g. "2026".' };
  // With `year`, the archived entries of that year instead of the active log.
  const all = args.year
    ? await readArchiveYear<AppAuditEntry>(storage, scope.ownerGhii, args.filename, args.year)
    : await readAppAudit(storage, scope.ownerGhii, args.filename);
  const limit = Math.min(APP_AUDIT_MAX, Math.max(1, Math.floor(args.limit ?? 50)));
  const entries = all.slice(Math.max(0, all.length - limit)).reverse();
  return {
    ownerName: scope.ownerName,
    total: all.length, entries,
    archives: await listArchives(storage, scope.ownerGhii, args.filename),
    keep: await effectiveKeep(storage, scope.ownerGhii),
    ...(args.year ? { year: args.year } : { changes: changeRecord(await storage.listAppVersionSummaries(app.ownerGaii, args.filename), all) }),
  };
}
