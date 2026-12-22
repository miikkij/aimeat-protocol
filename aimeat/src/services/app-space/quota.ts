/**
 * @file src/services/app-space/quota.ts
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
 *     rule 8). The excess is still billed to the app's owner, its responsible person and named payer.
 *   The value size stays `quota.memory_max_value_size_kb` and the file size `quota.storage_max_file_size_mb`.
 *
 *   PAST A BYTE LIMIT, THE APP'S OWNER PAYS for what the write adds there, in morsels at the storage
 *   overage rate (`storageOverageMorselsPerGbMonth`, per GB started; ../quota/overage-units.ts), from the
 *   owner's own balance; a write the balance cannot cover is refused. The key limit is a wall: a value can hold 1024 kB, so the remedy is to
 *   fold small keys into one record, and nothing is billed. The payer is the app's owner as the
 *   identity row names it, never the space owner string, which is no account (services/quota.ts
 *   payingAccountOf would find nobody). services/quota.ts asks this file for a file written in an app
 *   space and its chargeOverage bills the app's owner; this file imports nothing from it (no cycle).
 * @structure appSpaceUsage · sharedAppSpaceUsage · checkAppSpaceQuota · AppSpaceQuotaResult
 * @usage const q = await checkAppSpaceQuota(config, storage, { app, addBytes, replacingBytes, newKeys: 1 });
 * @version-history
 *   v1.4.0 — 2026-12-22 — A write pays for what it adds past a limit; each one paid the whole excess
 *     again (Jouni, 2026-12-22). `billed` says that a write lies past a limit where the owner pays,
 *     also when it starts no new GB.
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
import { localAccountOf } from '../../utils/gaii.js';
import { startedUnits } from '../quota/overage-units.js';

const MB = 1024 * 1024;
const GB = 1024 * MB;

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
  /** Morsels billed to the app's owner for the write: for the GB it starts past a limit, else 0. */
  overageMorsels: number;
  /**
   * The write grows the space past a byte limit where the owner pays, whether or not it starts a new
   * GB. Only the app's builders write there (./rows.ts).
   */
  billed: boolean;
  app: { bytes: number; quotaBytes: number; keys: number; maxKeys: number };
  owner: { bytes: number; quotaBytes: number };
  code?: 'QUOTA_EXCEEDED';
  reason?: string;
}

/**
 * Would this write fit? `addBytes` is the size written, `replacingBytes` the size it replaces (an
 * update of a key or of a file), `newKeys` the keys it adds.
 */
/**
 * The shared ceiling an app counts against with the apps beside it: its organism's when it is bound to
 * one (quota.app_space_organism_mb), its owner's otherwise (quota.app_space_owner_mb). Its bytes, the
 * ceiling, and the words a refusal names it with.
 */
export async function sharedAppSpaceUsage(config: AimeatConfig, storage: Storage, app: AppIdentityRow): Promise<{
  bytes: number; quotaBytes: number; quotaMb: number; setting: string; whose: string; organismId: string | null;
}> {
  if (app.organismId) {
    const u = await storage.sumAppSpaceUsageOfOrganism(app.organismId);
    return {
      bytes: u.bytes, quotaBytes: config.appSpaceOrganismQuotaMb * MB, quotaMb: config.appSpaceOrganismQuotaMb,
      setting: 'quota.app_space_organism_mb', whose: 'the organism\'s app spaces', organismId: app.organismId,
    };
  }
  const u = await storage.sumAppSpaceUsageOfOwner(app.ownerGhii);
  return {
    bytes: u.bytes, quotaBytes: config.appSpaceOwnerQuotaMb * MB, quotaMb: config.appSpaceOwnerQuotaMb,
    setting: 'quota.app_space_owner_mb', whose: 'the owner\'s app spaces', organismId: null,
  };
}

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
      ...base, allowed: false, overageMorsels: 0, billed: false, code: 'QUOTA_EXCEEDED',
      reason: `This app space holds ${usage.keys} keys and may hold ${config.appSpaceMaxKeys} (the operator setting quota.app_space_max_keys). One value may hold ${config.memoryMaxValueSizeKb} kB, so fold small keys into one record, put large content in a file, or delete keys the app no longer needs.`,
    };
  }
  if (delta <= 0) return { ...base, allowed: true, overageMorsels: 0, billed: false };
  // The limit the space is further past decides, before the write and after it.
  const before = Math.max(usage.bytes - appQuota, ownerUsage.bytes - ownerQuota);
  if (before + delta <= 0) return { ...base, allowed: true, overageMorsels: 0, billed: false };

  const billed = config.storageOverageMorselsPerGbMonth > 0;
  const overageMorsels = startedUnits(before, before + delta, GB) * config.storageOverageMorselsPerGbMonth;
  if (overageMorsels === 0) return { ...base, allowed: true, overageMorsels: 0, billed };
  const payer = localAccountOf(ask.app.ownerGhii);
  const balance = payer ? (await storage.getGHIIByOwner(payer))?.morselBalance ?? 0 : 0;
  if (!payer || balance < overageMorsels) {
    const which = usage.bytes + delta > appQuota
      ? `this app's space would hold ${(usage.bytes + delta) / MB | 0} MB of the ${config.appSpaceQuotaMb} MB one app may hold (quota.app_space_mb)`
      : `${ownerUsage.whose} would hold ${(ownerUsage.bytes + delta) / MB | 0} MB of the ${ownerUsage.quotaMb} MB they may hold together (${ownerUsage.setting})`;
    return {
      ...base, allowed: false, overageMorsels, billed, code: 'QUOTA_EXCEEDED',
      reason: `App space quota exceeded: ${which}. What this write adds past it costs the app's owner ${overageMorsels} morsels and the balance is ${balance}. Delete what the app no longer needs, or ask the operator to raise the setting.`,
    };
  }
  return { ...base, allowed: true, overageMorsels, billed };
}
