/**
 * @file src/services/quota/app-space.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The quota of an app's own space. Three limits, all operator settings:
 *   - `quota.app_space_mb` (AIMEAT_APP_SPACE_QUOTA_MB, 2048): one app's memory, files and rows, the
 *     live and the draft side together;
 *   - `quota.app_space_max_keys` (AIMEAT_APP_SPACE_MAX_KEYS, 10 000): one app's keys, both sides;
 *   - `quota.app_space_owner_mb` (AIMEAT_APP_SPACE_OWNER_QUOTA_MB, 10 240): every app space of one
 *     owner together;
 *   - `quota.app_space_organism_mb` (AIMEAT_APP_SPACE_ORGANISM_QUOTA_MB, 10 240): every app space of the
 *     apps bound to one organism together, in place of the owner's limit for such an app (spec §19,
 *     rule 8).
 *   The value size stays `quota.memory_max_value_size_kb` and the file size `quota.storage_max_file_size_mb`.
 *
 *   PAST A LIMIT A WRITE THAT ADDS IS REFUSED, whoever writes, with nothing stored and nobody paying
 *   (Jouni, 2026-12-22). A write that does not grow the space, a smaller replacement and a delete always
 *   pass, also over the limit. Past the key limit the remedy is to fold small keys into one record: a
 *   value can hold 1024 kB. services/quota/quota.ts asks this file for a file written in an app space; this
 *   file imports nothing from it (no cycle).
 *
 *   WHAT WAS DELETED COUNTS IN NONE OF THEM, and the node keeps it a while. The kept keys are held to the same
 *   limits a second time: each side of a space to the app's (services/app-space/memory.ts deletedKeysLimits),
 *   and all apps under one shared ceiling together to that ceiling (keepDeletedWithinSharedCeiling), so many
 *   apps do not each keep an app's full size of deleted keys (Jouni, 2026-12-29).
 * @structure appSpaceUsage · sharedAppSpaceUsage · keepDeletedWithinSharedCeiling · checkAppSpaceQuota · AppSpaceQuotaResult
 * @usage const q = await checkAppSpaceQuota(config, storage, { app, addBytes, replacingBytes, newKeys: 1 });
 * @version-history
 *   v1.6.0 — 2026-12-29 — keepDeletedWithinSharedCeiling (security review portion 92, N-1).
 *   v1.5.0 — 2026-12-27 — An owner's app spaces have the owner's own limit when the operator gave one (consumer accounts phase 6).
 *   v1.4.0 — 2026-12-22 — A write that adds past a limit is refused; it was let through against morsels
 *     from the app owner's balance (Jouni, 2026-12-22).
 *   v1.3.0 — 2026-12-09 — appSpaceUsage reads appSpaceTotalsFor, which counts only the space's own keys
 *     and files (the `appspace.` and `appspace/` prefixes); it read the space owner's memory totals and
 *     every file of the owner (app space phase 5).
 *   v1.2.0 — 2026-12-08 — An organism's app counts against the organism's ceiling (sharedAppSpaceUsage;
 *     app space phase 3b).
 *   v1.1.0 — 2026-12-08 — The rows of the app's row spaces count in its bytes (storage/types/app-rows.ts).
 *   v1.0.0 — 2026-12-08 — Initial (wish-sovelluksen-oma-tila-muisti-tiedostot-ja-rivit-ilman-laajenn).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { AppIdentityRow } from '../../storage/types/app-identity.js';
import { keepNewestOfSpaces } from './bin-room.js';
import { quotaFullWords } from './full-words.js';
import { limitsFor } from '../quota-record/own-limits.js';

const MB = 1024 * 1024;

/** What one app space holds: both sides, memory, files and rows. */
export interface AppSpaceUsage {
  memoryBytes: number;
  fileBytes: number;
  files: number;
  keys: number;
  rowBytes: number;
  rows: number;
  bytes: number;
}

/**
 * What one app space holds: only its own keys (`appspace.`) and files (`appspace/`), and its rows. A
 * key or a file the space owner holds outside the prefixes is not the space's and counts nowhere.
 */
export async function appSpaceUsage(storage: Storage, appId: string): Promise<AppSpaceUsage> {
  const [t] = await storage.appSpaceTotalsFor([appId]);
  if (!t) return { memoryBytes: 0, fileBytes: 0, files: 0, keys: 0, rowBytes: 0, rows: 0, bytes: 0 };
  return {
    memoryBytes: t.keyBytes, fileBytes: t.fileBytes, files: t.files, keys: t.keys,
    rowBytes: t.rowBytes, rows: t.rows, bytes: t.bytes,
  };
}

export interface AppSpaceQuotaResult {
  allowed: boolean;
  app: { bytes: number; quotaBytes: number; keys: number; maxKeys: number };
  owner: { bytes: number; quotaBytes: number };
  code?: 'QUOTA_EXCEEDED';
  reason?: string;
}

export interface SharedCeiling { quotaBytes: number; quotaMb: number; setting: string; whose: string; organismId: string | null }

/**
 * The shared ceiling an app counts against with the apps beside it: its organism's when it is bound to
 * one (quota.app_space_organism_mb), its owner's otherwise (quota.app_space_owner_mb), and the words a
 * refusal names it with.
 */
async function sharedAppSpaceCeiling(config: AimeatConfig, storage: Storage, app: AppIdentityRow): Promise<SharedCeiling> {
  if (app.organismId) {
    return {
      quotaBytes: config.appSpaceOrganismQuotaMb * MB, quotaMb: config.appSpaceOrganismQuotaMb,
      setting: 'quota.app_space_organism_mb', whose: 'the organism\'s app spaces', organismId: app.organismId,
    };
  }
  const { appSpaceOwnerQuotaMb } = await limitsFor({ storage, config }, app.ownerGhii);
  return {
    quotaBytes: appSpaceOwnerQuotaMb * MB, quotaMb: appSpaceOwnerQuotaMb,
    setting: 'quota.app_space_owner_mb', whose: 'the owner\'s app spaces', organismId: null,
  };
}

/** The shared ceiling, with the bytes the apps under it hold together. */
export async function sharedAppSpaceUsage(config: AimeatConfig, storage: Storage, app: AppIdentityRow): Promise<SharedCeiling & { bytes: number }> {
  const u = app.organismId ? await storage.sumAppSpaceUsageOfOrganism(app.organismId) : await storage.sumAppSpaceUsageOfOwner(app.ownerGhii);
  return { bytes: u.bytes, ...await sharedAppSpaceCeiling(config, storage, app) };
}

/**
 * Hold the deleted keys of every app under the app's shared ceiling, both sides, to that ceiling again,
 * after the delete of `newest` (./bin-room.ts keepNewestOfSpaces). Runs in the transaction of the delete,
 * under the ceiling's write lock (../app-space-record/write-lock.ts). Answers the keys that went.
 */
export async function keepDeletedWithinSharedCeiling(
  config: AimeatConfig, storage: Storage, app: AppIdentityRow, newest: { ownerGaii: string; key: string },
): Promise<Map<string, string[]>> {
  const { quotaBytes } = await sharedAppSpaceCeiling(config, storage, app);
  return keepNewestOfSpaces(storage, app.organismId ? { organismId: app.organismId } : { ownerGhii: app.ownerGhii }, newest, quotaBytes);
}

/**
 * Would this write fit? `addBytes` is the size written, `replacingBytes` the size it replaces (an
 * update of a key or of a file), `newKeys` the keys it adds.
 */
export async function checkAppSpaceQuota(
  config: AimeatConfig, storage: Storage,
  ask: { app: AppIdentityRow; addBytes: number; replacingBytes?: number; newKeys?: number },
): Promise<AppSpaceQuotaResult> {
  const [usage, ownerUsage] = await Promise.all([
    appSpaceUsage(storage, ask.app.appId), sharedAppSpaceUsage(config, storage, ask.app),
  ]);
  const delta = ask.addBytes - (ask.replacingBytes ?? 0);
  const appQuota = config.appSpaceQuotaMb * MB;
  const ownerQuota = ownerUsage.quotaBytes;
  const base = {
    app: { bytes: usage.bytes, quotaBytes: appQuota, keys: usage.keys, maxKeys: config.appSpaceMaxKeys },
    owner: { bytes: ownerUsage.bytes, quotaBytes: ownerQuota },
  };
  const newKeys = ask.newKeys ?? 0;
  if (newKeys > 0 && usage.keys + newKeys > config.appSpaceMaxKeys) {
    return {
      ...base, allowed: false, code: 'QUOTA_EXCEEDED',
      reason: `This app space holds ${usage.keys} keys and may hold ${config.appSpaceMaxKeys} (the operator setting quota.app_space_max_keys). One value may hold ${config.memoryMaxValueSizeKb} kB, so fold small keys into one record, put large content in a file, or delete keys the app no longer needs.`,
    };
  }
  // What adds nothing passes, also over a limit: a smaller value, a replacement, a delete.
  if (delta <= 0) return { ...base, allowed: true };
  if (usage.bytes + delta > appQuota) {
    return {
      ...base, allowed: false, code: 'QUOTA_EXCEEDED',
      reason: quotaFullWords('App space quota exceeded for this app', usage.bytes, config.appSpaceQuotaMb, delta, 'quota.app_space_mb'),
    };
  }
  if (ownerUsage.bytes + delta > ownerQuota) {
    return {
      ...base, allowed: false, code: 'QUOTA_EXCEEDED',
      reason: quotaFullWords(`App space quota exceeded for ${ownerUsage.whose} together`, ownerUsage.bytes, ownerUsage.quotaMb, delta, ownerUsage.setting),
    };
  }
  return { ...base, allowed: true };
}
