/**
 * @file src/storage/types/app-space-stats.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What an app's own space holds, read for the surfaces that show it (app space phase 4,
 *   Development doc-mxf77ak15bjx): the parts of one space grouped by their first key segment or
 *   folder, the totals of many apps at once for the operator's Apps page, and the last read and write
 *   of a space with the mark of a space nobody read in 12 months (spec §13). Every read is one
 *   grouped statement, never a statement per app or per key.
 * @structure AppSpaceGroup · AppSpaceTotals · AppsOfOneCeiling · BinnedSpaceKey · AppSpaceStatsRepository
 * @usage const groups = await storage.appSpaceKeyGroups(appSpaceOwner(appId, 'live'));
 * @version-history
 *   v1.3.0 — 2026-12-29 — sumBinnedAppSpaces and listBinnedAppSpaces: the deleted keys of the apps that
 *     share one ceiling (security review portion 92, N-1).
 *   v1.2.0 — 2026-12-22 — lockAppSpaceWrites: a write's count and its write are one step (security
 *     review portion 30, F-4dedf8a1b9, F-448cf789ee).
 *   v1.1.0 — 2026-12-09 — The totals count only the space's own keys and files (the `appspace.` and
 *     `appspace/` prefixes), and name the bytes of each kind (app space phase 5).
 *   v1.0.0 — 2026-12-08 — Initial (app space phase 4).
 */
import type { AppIdentityRow } from './app-identity.js';

/** One group of an app space side: the keys under one first segment, or the files in one folder. */
export interface AppSpaceGroup {
  /** The first key segment (`levels`), or the first folder (`art`); '' for a file at the top. */
  name: string;
  count: number;
  bytes: number;
  /** The newest write in the group (ISO 8601), or null. */
  changedAt: string | null;
}

/**
 * One app's space in figures, both sides together. Only the space's own content counts: the keys
 * under `appspace.` and the files under `appspace/` (services/app-space-record/prefixes.ts), and the rows.
 * `keys` counts the live keys; `keyBytes` every stored version of them, as the memory totals count bytes.
 */
export interface AppSpaceTotals {
  appId: string;
  bytes: number;
  keys: number;
  files: number;
  rows: number;
  keyBytes: number;
  fileBytes: number;
  rowBytes: number;
}

/**
 * The apps that share one ceiling (services/quota/app-space.ts): one owner's apps not bound to an
 * organism, or one organism's apps.
 */
export type AppsOfOneCeiling = { ownerGhii: string } | { organismId: string };

/** A deleted key of an app space, still in the bin: its space owner, the stored key and what it counts. */
export interface BinnedSpaceKey { ownerGaii: string; key: string; byteSize: number }

export interface AppSpaceStatsRepository {
  /**
   * The bytes of the deleted keys still in the bin of every app space of these apps, both sides, under
   * `appspace.`. An archived row counts none, as in listBinnedMemory. One aggregate.
   */
  sumBinnedAppSpaces(apps: AppsOfOneCeiling): Promise<number>;
  /** Those deleted keys, the oldest delete first: at most `limit` rows, after the first `skip`. */
  listBinnedAppSpaces(apps: AppsOfOneCeiling, opts: { limit: number; skip?: number }): Promise<BinnedSpaceKey[]>;
  /**
   * The live keys of one space owner (`app:<id>` or `app:<id>~draft`) that start with `prefix`
   * (services/app-space-record/prefixes.ts SPACE_KEY_PREFIX), grouped by the first segment after it, at most
   * 200 groups.
   */
  appSpaceKeyGroups(spaceOwner: string, prefix: string): Promise<AppSpaceGroup[]>;
  /**
   * The files of one space owner whose key starts with `prefix` (services/app-space-record/prefixes.ts
   * SPACE_FILE_PREFIX), grouped by the first folder after it, at most 200 groups.
   */
  appSpaceFileGroups(spaceOwner: string, prefix: string): Promise<AppSpaceGroup[]>;
  /** The totals of many apps' spaces, both sides, at most 2000 apps a call. Apps holding nothing are left out. */
  appSpaceTotalsFor(appIds: string[]): Promise<AppSpaceTotals[]>;
  /** The identities of the apps of these owners, at most `limit` (5000 at most): one read for a listing page. */
  listAppIdentitiesOfOwners(ownerGhiis: string[], limit: number): Promise<AppIdentityRow[]>;
  /**
   * Record that the space was read or written at `at` (ISO 8601). A read also clears the unused mark.
   * The caller writes at most once a day per app (services/app-space/internal/touch.ts).
   */
  touchAppSpace(appId: string, kind: 'read' | 'write', at: string): Promise<void>;
  /**
   * The spaces not marked unused whose last read (or, never read, creation) is before `before`, at
   * most `limit` (200 at most) after `after`, in id order.
   */
  listAppSpacesUnreadSince(before: string, opts: { limit: number; after?: string }): Promise<AppIdentityRow[]>;
  /** Mark a space as unused at `at`. Whether the app has a stable id. */
  markAppSpaceUnused(appId: string, at: string): Promise<boolean>;
  /**
   * Hold the write lock of every app space that shares the ceiling `scope` names, until the open
   * transaction ends: a write counts what the spaces hold and then adds to it, and two at one moment
   * would both count the total from before either. PostgreSQL takes a transaction-scoped advisory
   * lock; on SQLite the open transaction is that lock. Called inside `transaction()` only
   * (services/app-space-record/write-lock.ts, and services/quota/room.ts for one holder's memory or files).
   */
  lockAppSpaceWrites(scope: string): Promise<void>;
}
