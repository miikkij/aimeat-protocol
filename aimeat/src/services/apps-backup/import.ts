/**
 * @file apps-backup/import.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Parse, inspect and selectively restore an app-catalog backup ZIP
 *   (produced by apps-backup-export). Two-phase UX mirrors the organism import:
 *   parse/inspect first WITHOUT writing anything, then restore only the selected
 *   apps/versions with an explicit per-app conflict mode — skip (default),
 *   append-versions, or import-as-copy. NOTHING is ever silently overwritten.
 *   Restore always writes into the CALLER's ownership; the manifest's owner may
 *   differ (node-to-node transfer is a use case). All ZIP parsing goes through
 *   safeUnzip (zip-slip / zip-bomb / format-allowlist hardening).
 * @structure parseAppsBackup; inspectAppsBackup; restoreAppsBackup; types
 * @usage import { parseAppsBackup, restoreAppsBackup } from './import.js';
 * @version-history
 *   2026-12-27 — The app limit is asked of quota/install-quotas.ts, as a publish asks it (consumer accounts phase 6).
 *   2026-12-27 — An app restored under the name of one removed with its package opens that app's tool list
 *     again (./app/removed-app-tools.ts).
 *   2026-12-26 — Security review portion 63. An archive entry is read once: an app or extension listed
 *     twice, and a file two versions share, are refused; one restore takes an app or extension once.
 *     A restored version's manifest is checked and its node-decided facts are decided here
 *     (services/app/restored-manifest.ts), and its time is never in the future. A cortex is restored by
 *     installCortex itself, with the name rules an install has. A restore that changed an app's live
 *     version runs the follow-up steps of a publish that the live version needs (liveVersionChanged).
 *   2026-12-26 — A cortex is not restored while the operator has cortex turned off: each one asked for is
 *     named in `errors`, and the apps are restored (security review portion U8).
 *   2026-12-25 — A restored cortex keeps whether its parts take its visibility (services/cortex/parts.ts).
 *   2026-12-25 — A restored cortex counts against the account's own limit too (quota/install-quotas.ts).
 *   2026-12-25 — An extension is restored under the name an install by the caller takes: a plain name
 *     another account holds or released becomes `<owner>/<name>` (it was skipped, or stored under the
 *     released name). The extensions are restored before the apps that call them.
 *   2026-12-26 — A cortex refused because the account is gone frees its reserved place at once (security
 *     review portion 60).
 *   2026-12-25 — An app version and a cortex are restored only while the caller's account stands
 *     (services/account/late-write.ts): one erased while the restore ran answers 410 ACCOUNT_GONE for the
 *     whole restore, not an entry in errors (security review portion 60).
 *   2026-12-25 — A restored manifest without a valid tags list is stored with an empty one (security review
 *     portion 60, F-0bf231ced5).
 *   2026-12-21 — A restored cortex reserves its name with the ceiling's count (quota/install-quotas.ts
 *     `reserve`; security review portion 29, F-5b86eef8f8).
 *   2026-12-19 — A restored cortex whose manifest asks for the node's own shelf of libraries is
 *     refused to anyone but an operator, and such a library's files are bounded by the node's file
 *     size (services/cortex-record/library.ts).
 *   2026-12-26 — An app restored with the access `owner` keeps it, and the sale records an earlier app of
 *     its name left public leave public reach (./app/owner-only-records.ts).
 *   2026-12-18 — An app the restore creates keeps who may open it (app.json `access`) when the owner may
 *     still set it, asked as the settings route asks; otherwise it is stored unlisted and named in the
 *     answer's `access_not_kept`. A backup without the field restores as before (security review
 *     portion 24, the owner's decision).
 *   2026-12-17 — An append reads the app with getAppForWrite and stores its versions in one transaction,
 *     so a change made to the app meanwhile is carried, not undone; an app gone meanwhile gets no
 *     version and an entry in errors (F-34f87f51fd).
 *   2026-12-17 — carriedState moved to services/app/publish-carry.ts, the one list a publish reads too
 *     (coherence review portion 25, C3). Same columns.
 *   2026-12-17 — An app the restore creates (free name or copy) takes the exposure a first publish
 *     takes: the node's new-app defaults and the label's audience cap (newAppExposure; secaudit 2026-12,
 *     portion 24, C1). It was stored listed and open to anyone. An app the archive marks `protected`
 *     gets a fresh access code, named in the answer's `access_codes` (decided 2026-12-17).
 *   2026-12-07 — A restore selection names an app of the archive without `.html` too
 *     (wish-app-name-without-html-close-it-for-good-every-input-a-covera).
 *   2026-11-04 — The preview counts an app's existing versions with listAppVersionSizes, not with every
 *     version's content (codebase analysis 2026-11-03, item A1).
 *   2026-10-27 — A restored version keeps only the intake forms the caller manages; each form left out
 *     is named in errors (secaudit2026oct26, restoredManifest:archive-intake-declaration-kept).
 *   2026-10-17 — A restored version keeps the app's access setting (who may open it), as it keeps the listing.
 *   v1.0.0 — 2026-06-12 — Initial: selective app-catalog restore with conflict modes
 *   v1.1.0 — 2026-09-28 — `append` onto an app a managed package install owns is refused per app
 *     (services/managed-install/package-managed.ts); `copy` still restores it beside the app.
 *   2026-10-16 — A restore applies the publish and install refusals it skipped (QA audit F10b-01): a new
 *     app counts against the per-owner app quota; an appended version carries the live app's access
 *     code, listing, forking, operator hide and search block, and its search settings, as a publish
 *     does; a new app keeps no operator's search approval from the ZIP. An extension is rebuilt from
 *     its manifest with parseCortexManifest, in a namespace the caller owns, under the cortex ceiling
 *     and the lib size limit, with every lib it declares present.
 */
import { setImmediate as nextTurn } from 'node:timers/promises';
import type { Storage, AppManifest, AppRecord, CortexExtensionRecord } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import { safeUnzip, BACKUP_ZIP_LIMITS, type SafeZipLimits } from '../compression/safe-zip.js';
import { APPS_BACKUP_VERSION } from './export.js';
import { appQuotaRefusal } from '../quota/install-quotas.js';
import { ACCOUNT_GONE, AccountGoneError, accountsNow, type AccountsNow } from '../account/late-write.js';
import { managedChangeRefusal } from '../managed-install/package-managed.js';
import { installCortex } from '../cortex/lifecycle.js';
import { placeCortexInstall, type Installer } from '../component-address/address.js';
import { managedIntakeForms } from '../internet-opening/intake-forms.js';
import { appFilenameCandidates } from '../app-record/app-ref.js';
import { firstStoreExposure } from '../app/publish-gate.js';
import { carriedState } from '../app/publish-carry.js';
import { generateAccessCode } from '../app/publish-exposure.js';
import { parseAppAccessInput } from '../app-access/access.js';
import { settleOwnerOnlyRecords } from '../app/owner-only-records.js';
import { reopenToolsOfReturnedApp } from '../app/removed-app-tools.js';
import { appAccessMembershipRefusal } from '../app/settings.js';
import { archivedManifest, pastTime, restoredManifest, restoreFactsOf } from '../app/restored-manifest.js';
import { onAppVersionPublished } from '../internet-opening/opening-version.js';
import { watchAppPublished } from '../usage-watch/app-signal.js';
import { refreshAppDependencies } from '../dependency-map.js';
import { emitAppVersion } from '../event-bus.js';
import { invalidateProtectionCache } from '../../utils/app-protect.js';
import { featureOff } from '../feature-switch/switch.js';
import { localAccountName } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';

const APP_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const LIB_ENTRY = /^extensions\/([A-Za-z0-9][A-Za-z0-9._-]*)\/libs\/([A-Za-z0-9][A-Za-z0-9._-]*)$/;
const MEDIA_TYPE = /^[A-Za-z0-9.+-]{1,60}\/[A-Za-z0-9.+-]{1,60}(;\s*charset=[A-Za-z0-9._-]{1,40})?$/;
/** Far above any version line, and far enough below the column's 32-bit limit that the next publish fits. */
const MAX_VERSION_NUMBER = 1_000_000_000;

/** Format allowlist — any entry outside this layout rejects the whole ZIP. */
function allowName(name: string): boolean {
  return name === 'backup-manifest.json'
    || /^apps\/[A-Za-z0-9][A-Za-z0-9._-]*\/app\.json$/.test(name)
    || /^apps\/[A-Za-z0-9][A-Za-z0-9._-]*\/versions\/v\d+\.(html|bin)$/.test(name)
    || /^extensions\/[A-Za-z0-9][A-Za-z0-9._-]*\/ext\.json$/.test(name)
    || /^extensions\/[A-Za-z0-9][A-Za-z0-9._-]*\/manifest\.yaml$/.test(name)
    || /^extensions\/[A-Za-z0-9][A-Za-z0-9._-]*\/libs\/[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name);
}

export const APPS_BACKUP_ZIP_LIMITS: SafeZipLimits = { ...BACKUP_ZIP_LIMITS, allowName };

export interface ParsedBackupVersion {
  version: number;
  mimeType: string;
  size: number;
  createdAt: string;
  manifest: AppManifest;
  data: Buffer;
}

export interface ParsedBackupApp {
  filename: string;
  name: string;
  versions: ParsedBackupVersion[];   // ascending by version number
  /** The app had an access code when it was exported (app.json `protected`); the code itself is never in the archive. */
  protected: boolean;
  /** Who could open it when it was exported (app.json `access`): 'signed-in', 'organism:<id>' or 'owner'.
   *  Absent for anyone, and in a backup made before 2026-12-18. */
  access?: string;
}

export interface ParsedBackupExtension {
  record: CortexExtensionRecord;
  libs: Map<string, string>;          // libName → content
}

export interface ParsedAppsBackup {
  source: { nodeId: string; owner: string };
  exportedAt: string;
  apps: ParsedBackupApp[];
  extensions: ParsedBackupExtension[];
}

/**
 * Unzip + validate the backup. Throws ZipSecurityError / Error — writes nothing.
 *
 * Every entry is read once, so the work is bounded by the archive's own size: the list may name an app,
 * an extension and a version's file one time each. Other requests get a turn between the entries.
 */
export async function parseAppsBackup(zip: Buffer): Promise<ParsedAppsBackup> {
  const files = await safeUnzip(zip, APPS_BACKUP_ZIP_LIMITS);

  const manifestBuf = files.get('backup-manifest.json');
  if (!manifestBuf) throw new Error('backup-manifest.json missing — not an AIMEAT apps backup');
  const manifest = JSON.parse(manifestBuf.toString('utf8')) as {
    aimeatAppsBackup?: string;
    exportedAt?: string;
    source?: { nodeId?: string; owner?: string };
    apps?: Array<{ filename?: string; folder?: string }>;
    extensions?: Array<{ name?: string; folder?: string }>;
  };
  if (manifest.aimeatAppsBackup !== APPS_BACKUP_VERSION) {
    throw new Error(`Unsupported backup format version (expected ${APPS_BACKUP_VERSION})`);
  }

  const listed = (list: unknown): Array<Record<string, unknown>> =>
    (Array.isArray(list) ? list : []).filter((e): e is Record<string, unknown> => typeof e === 'object' && e !== null);

  const apps: ParsedBackupApp[] = [];
  const appNames = new Set<string>();
  for (const entry of listed(manifest.apps)) {
    await nextTurn();
    const filename = String(entry.filename ?? '');
    if (!APP_SEGMENT.test(filename)) throw new Error(`Invalid app filename in manifest: "${filename}"`);
    if (appNames.has(filename)) throw new Error(`The app "${filename}" is in the backup's list more than once`);
    appNames.add(filename);
    const folder = `apps/${filename}`;
    const appJsonBuf = files.get(`${folder}/app.json`);
    if (!appJsonBuf) throw new Error(`${folder}/app.json missing`);
    const appJson = JSON.parse(appJsonBuf.toString('utf8')) as {
      filename?: string; name?: string; protected?: unknown; access?: unknown; versions?: unknown;
    } | null;
    if (typeof appJson !== 'object' || appJson === null) throw new Error(`${folder}/app.json holds no app`);

    const versions: ParsedBackupVersion[] = [];
    const versionFiles = new Set<string>();
    for (const v of listed(appJson.versions)) {
      const num = Number(v.version);
      if (!Number.isInteger(num) || num < 1 || num > MAX_VERSION_NUMBER) throw new Error(`Invalid version number in ${folder}/app.json`);
      const file = String(v.file ?? '');
      if (!/^versions\/v\d+\.(html|bin)$/.test(file)) throw new Error(`Invalid version file reference in ${folder}/app.json`);
      if (versionFiles.has(file)) throw new Error(`Two versions in ${folder}/app.json name the same file ${file}; each version has a file of its own`);
      versionFiles.add(file);
      const data = files.get(`${folder}/${file}`);
      if (!data) throw new Error(`${folder}/${file} missing`);
      versions.push({
        version: num,
        mimeType: typeof v.mimeType === 'string' && MEDIA_TYPE.test(v.mimeType) ? v.mimeType
          : file.endsWith('.html') ? 'text/html' : 'application/octet-stream',
        size: data.length,
        createdAt: pastTime(v.createdAt),
        manifest: archivedManifest(v.manifest, filename),
        data,
      });
    }
    versions.sort((a, b) => a.version - b.version);
    if (new Set(versions.map(v => v.version)).size !== versions.length) {
      throw new Error(`Duplicate version numbers for app "${filename}"`);
    }
    apps.push({
      filename, name: String(appJson.name ?? filename), versions, protected: appJson.protected === true,
      ...(typeof appJson.access === 'string' && appJson.access !== 'anyone' ? { access: appJson.access } : {}),
    });
  }

  // The library files by extension, in one pass over the archive.
  const libFiles = new Map<string, Array<[string, Buffer]>>();
  for (const [path, buf] of files) {
    const m = LIB_ENTRY.exec(path);
    if (!m) continue;
    const of = libFiles.get(m[1]!);
    if (of) of.push([m[2]!, buf]); else libFiles.set(m[1]!, [[m[2]!, buf]]);
  }
  const extensions: ParsedBackupExtension[] = [];
  const extNames = new Set<string>();
  for (const entry of listed(manifest.extensions)) {
    await nextTurn();
    const name = String(entry.name ?? '');
    if (!APP_SEGMENT.test(name)) throw new Error(`Invalid extension name in manifest: "${name}"`);
    if (extNames.has(name)) throw new Error(`The extension "${name}" is in the backup's list more than once`);
    extNames.add(name);
    const folder = `extensions/${name}`;
    const extJsonBuf = files.get(`${folder}/ext.json`);
    if (!extJsonBuf) throw new Error(`${folder}/ext.json missing`);
    const record = JSON.parse(extJsonBuf.toString('utf8')) as CortexExtensionRecord | null;
    if (record?.name !== name) throw new Error(`Extension name mismatch in ${folder}/ext.json`);
    extensions.push({ record, libs: new Map((libFiles.get(name) ?? []).map(([lib, buf]) => [lib, buf.toString('utf8')])) });
  }

  return {
    source: { nodeId: String(manifest.source?.nodeId ?? ''), owner: String(manifest.source?.owner ?? '') },
    exportedAt: String(manifest.exportedAt ?? ''),
    apps,
    extensions,
  };
}

// ── Inspect ──────────────────────────────────────────────────────────

export interface BackupInspection {
  source: { nodeId: string; owner: string };
  exported_at: string;
  apps: Array<{
    filename: string;
    name: string;
    exists: boolean;                 // caller already has an app with this filename
    existing_versions: number;
    versions: Array<{ version: number; size: number; created_at: string; semver: string }>;
  }>;
  /** `stored_as`: the name a restore stores it under, when that is not the backup's (component-address/address.ts). */
  extensions: Array<{ name: string; exists: boolean; stored_as?: string }>;
  totals: { apps: number; versions: number; extensions: number };
}

/** Pure read — reports what the backup contains and what would conflict. */
export async function inspectAppsBackup(
  storage: Storage,
  ownerGhii: string,
  parsed: ParsedAppsBackup,
  isOperator = false,
): Promise<BackupInspection> {
  const apps = [];
  let versionTotal = 0;
  for (const app of parsed.apps) {
    const latest = await storage.getLatestVersionNumber(ownerGhii, app.filename);
    versionTotal += app.versions.length;
    apps.push({
      filename: app.filename,
      name: app.name,
      exists: latest > 0,
      // A count: the size line, never every version's content.
      existing_versions: latest > 0 ? (await storage.listAppVersionSizes(ownerGhii, app.filename)).length : 0,
      versions: app.versions.map(v => ({
        version: v.version, size: v.size, created_at: v.createdAt, semver: v.manifest.version,
      })),
    });
  }
  const extensions = [];
  for (const ext of parsed.extensions) {
    // What the restore would meet: another account's extension of the name is not in the way.
    const place = await placeCortexInstall(storage, { owner: localAccountName(ownerGhii), operator: isOperator }, { name: ext.record.name });
    extensions.push({
      name: ext.record.name, exists: !!place.existing,
      ...(place.existing || place.name === ext.record.name ? {} : { stored_as: place.name }),
    });
  }
  return {
    source: parsed.source,
    exported_at: parsed.exportedAt,
    apps,
    extensions,
    totals: { apps: parsed.apps.length, versions: versionTotal, extensions: parsed.extensions.length },
  };
}

// ── Restore ──────────────────────────────────────────────────────────

export type AppConflictMode = 'skip' | 'append' | 'copy';
export type ExtConflictMode = 'skip' | 'copy';

export interface AppSelection {
  filename: string;
  versions?: number[];               // default: all versions in the backup
  conflict?: AppConflictMode;        // default: skip
}

export interface ExtSelection {
  name: string;
  conflict?: ExtConflictMode;        // default: skip
}

export interface RestoreSummary {
  apps_created: string[];
  apps_appended: string[];
  apps_copied: Array<{ from: string; to: string }>;
  apps_skipped: string[];
  versions_restored: number;
  extensions_created: string[];
  extensions_copied: Array<{ from: string; to: string }>;
  extensions_skipped: string[];
  errors: Array<{ item: string; message: string }>;
  /**
   * Each app the restore created (a free name or a copy) that has an access code, with the code: a
   * fresh one for an app the archive marks `protected`, or the node's default code. The old code is
   * never in the archive, so this answer is where the owner learns the new one.
   */
  access_codes: Array<{ filename: string; access_code: string }>;
  /**
   * Each app the restore created whose archive limited who may open it ('signed-in' or
   * 'organism:<id>'), and the owner may not set that now (they left the organism, or the value is not
   * one the settings take). The app is stored unlisted, with the node's new-app access, and `reason`
   * says why; the owner sets who may open it in the app's settings.
   */
  access_not_kept: Array<{ filename: string; access: string; reason: string }>;
}

/** "name.html" → "name-restored.html" (then -restored-2, -3, … until free). */
async function uniqueCopyFilename(storage: Storage, ownerGhii: string, filename: string): Promise<string> {
  const dot = filename.lastIndexOf('.');
  const base = dot > 0 ? filename.slice(0, dot) : filename;
  const ext = dot > 0 ? filename.slice(dot) : '';
  for (let i = 1; i < 100; i++) {
    const candidate = i === 1 ? `${base}-restored${ext}` : `${base}-restored-${i}${ext}`;
    if (await storage.getLatestVersionNumber(ownerGhii, candidate) === 0) return candidate;
  }
  throw new Error(`Could not find a free copy name for "${filename}"`);
}

/** The plain name of a copy: the first `<name>-restored` that neither the account nor a plain record has. */
async function uniqueCopyExtName(storage: Storage, by: Installer, name: string): Promise<string> {
  for (let i = 1; i < 100; i++) {
    const candidate = i === 1 ? `${name}-restored` : `${name}-restored-${i}`;
    if (await storage.getCortexExtension(candidate)) continue;
    if (!(await placeCortexInstall(storage, by, { name: candidate })).existing) return candidate;
  }
  throw new Error(`Could not find a free copy name for extension "${name}"`);
}

/**
 * The exposure of an app the restore creates (a free name or a copy), as a first publish of the same
 * bytes takes it (services/app/publish-gate.ts firstStoreExposure): the node's new-app defaults for
 * listing, who may open it and a default access code, narrowed to the label's audience cap. The owner
 * restores in person, so no publish gate is asked. A new app took none of this before 2026-12-17 and
 * was stored listed and open to anyone (secaudit 2026-12, portion 24, C1).
 *
 * An app the archive marks `protected` (it had an access code when exported) gets a fresh code, since
 * the old one is never exported; the restore's answer names it (`access_codes`), and the owner reads or
 * changes it as for any app (decided 2026-12-17).
 *
 * WHO MAY OPEN IT. An archive that records `access` ('signed-in', 'organism:<id>' or 'owner') keeps it when
 * the owner may still set it, asked as the settings route asks (services/app/settings.ts
 * parseAppAccessInput and appAccessMembershipRefusal: an organism needs the owner as an active member).
 * All are as narrow as the node's new-app access or narrower, so keeping one never widens the app.
 * Otherwise the app is stored unlisted and `notKept` says why (decided 2026-12-18). An archive without
 * the field restores as before.
 */
async function newAppExposure(
  storage: Storage, config: AimeatConfig, ownerGhii: string, owner: string, filename: string,
  archived: Pick<ParsedBackupApp, 'protected' | 'access'>,
): Promise<{ state: Partial<AppRecord>; notKept?: string }> {
  const gated = await firstStoreExposure({ storage, config }, ownerGhii, filename, { mode: 'carry' }, null);
  // With nobody to ask the gate never refuses; a refusal here would be a change in that rule.
  if ('refusal' in gated) throw new Error(`${gated.refusal.code}: ${gated.refusal.message}`);
  const e = gated.exposure;
  const accessCode = e.accessCode ?? (archived.protected ? generateAccessCode() : undefined);
  const state: Partial<AppRecord> = {
    parked: e.parked, community: e.community, access: e.access, forkable: e.forkable,
    ...(accessCode ? { accessCode } : {}),
  };
  if (!archived.access) return { state };
  const parsed = parseAppAccessInput(archived.access);
  let why: string;
  if ('refusal' in parsed) why = parsed.refusal;
  else if (!parsed.store) return { state };
  else {
    const refused = await appAccessMembershipRefusal(storage, owner, parsed.store);
    if (!refused) return { state: { ...state, access: parsed.store } };
    why = refused.message;
  }
  return { state: { ...state, parked: true, community: false }, notKept: why };
}

/** The per-owner app quota a publish applies to a new app, as a sentence, or null. */
async function appQuotaWords(
  storage: Storage, ownerGhii: string, config: AimeatConfig,
): Promise<string | null> {
  const refusal = await appQuotaRefusal({ storage, config }, ownerGhii);
  return refusal ? `${refusal.code}: ${refusal.message}. Delete an app you no longer need, then restore this one.` : null;
}

/**
 * Install one extension of the backup under `name`, by the install itself (services/cortex/lifecycle.ts
 * installCortex): the shelf, the sizes, the node's and the account's ceilings, the namespace, the place
 * (`<owner>/<name>` when another account holds the plain name) and every rule about names are asked
 * there and nowhere else, and the record is built from the manifest the ZIP carries, never from
 * ext.json, which could name any namespace and any components (QA audit F10b-01). Of ext.json only the
 * mark that says whether its parts take its visibility is read. It is installed inactive. Answers the
 * name it is stored under; throws with the reason, which the restore reports.
 */
async function restoreExtension(
  storage: Storage, config: AimeatConfig, ext: ParsedBackupExtension, name: string,
  caller: { owner: string; ownerGhii: string; sourceOwner: string; isOperator: boolean; accounts: AccountsNow },
): Promise<string> {
  const out = await installCortex(
    { storage, config },
    { ownerName: caller.owner, gaii: caller.ownerGhii, isOperator: caller.isOperator },
    {
      manifest: ext.record.manifest, libs: Object.fromEntries(ext.libs), accounts: caller.accounts,
      // A cortex backed up before the mark is that cortex again: its parts stay public (cortex/parts.ts).
      restoreAs: { name, sourceOwner: caller.sourceOwner, partsFollowVisibility: ext.record.partsFollowVisibility === true },
    },
  );
  if (out.ok) return out.value.record.name;
  const { code, message, details } = out.refusal;
  // The account was erased meanwhile: the whole restore ends, as for an app version.
  if (code === ACCOUNT_GONE) throw new AccountGoneError();
  const errors = (details as { errors?: unknown } | undefined)?.errors;
  throw new Error(`${code}: ${message}${Array.isArray(errors) && errors.length ? ` (${errors.slice(0, 10).join('; ')})` : ''}`);
}

/**
 * An app's live version changed by a restore: what a publish tells the rest of the node about a new
 * version (services/app/publish.ts), after the versions are stored. The served copy kept for a
 * protected app is dropped, the dependency map follows the live bytes, open pages and the operators of
 * an app opened to the internet hear of the version, and the usage watch reads the page. None of it
 * changes the restore's answer.
 */
async function liveVersionChanged(
  storage: Storage, config: AimeatConfig, owner: string, ownerGhii: string, filename: string,
): Promise<void> {
  try {
    invalidateProtectionCache(owner, filename);
    const live = await storage.getApp(ownerGhii, filename);
    if (!live) return;
    await refreshAppDependencies(storage, live);
    emitAppVersion(owner, filename, live.versionNumber);
    await onAppVersionPublished({ storage, config }, {
      ownerName: owner, filename, version: live.versionNumber, by: ownerGhii, intake: live.manifest.intake ?? [],
    });
    if (/html/i.test(live.mimeType)) {
      watchAppPublished({ ownerGhii, callerGaii: ownerGhii, ownerName: owner, filename, html: Buffer.from(live.data).toString('utf8') });
    }
  } catch (err) {
    logger.warn('restoreAppsBackup: a follow-up step of the restored version failed', { filename, owner, error: String(err) });
  }
}

/**
 * Restores the selected apps/extensions into the CALLER's account. Conflicts
 * are resolved per item with an explicit mode; the default is skip — an
 * existing app is never touched without an explicit choice.
 */
export async function restoreAppsBackup(
  storage: Storage,
  opts: {
    owner: string;
    ownerGhii: string;
    parsed: ParsedAppsBackup;
    selections: AppSelection[];
    extensions?: ExtSelection[];
    /** The app quota, the cortex ceiling and the lib size limit come from here. */
    config: AimeatConfig;
    /** The operator may restore an extension into any namespace, as installCortex lets them. */
    isOperator?: boolean;
  },
): Promise<RestoreSummary> {
  const { owner, ownerGhii, parsed, selections, config } = opts;
  const accounts = await accountsNow(storage, ownerGhii);
  const summary: RestoreSummary = {
    apps_created: [], apps_appended: [], apps_copied: [], apps_skipped: [],
    versions_restored: 0,
    extensions_created: [], extensions_copied: [], extensions_skipped: [],
    errors: [], access_codes: [], access_not_kept: [],
  };

  // The extensions first: an app made after its owner's own extension means that one by the plain name.
  await restoreExtensions(storage, opts, summary, accounts);

  const byFilename = new Map(parsed.apps.map(a => [a.filename, a]));
  const takenApps = new Set<string>();

  for (const asked of selections) {
    // `notes` selects the archive's `notes.html`, in the rule's order (services/app-record/app-ref.ts): the
    // name as given first. Everything below reads the archive's own filename.
    const sel = { ...asked, filename: appFilenameCandidates(asked.filename).find(c => byFilename.has(c)) ?? asked.filename };
    try {
      const app = byFilename.get(sel.filename);
      if (!app) { summary.errors.push({ item: sel.filename, message: 'Not present in the backup' }); continue; }
      if (takenApps.has(sel.filename)) {
        summary.errors.push({ item: sel.filename, message: 'Selected more than once; a restore takes each app once. Restore again to make another copy.' });
        continue;
      }
      takenApps.add(sel.filename);
      await nextTurn();

      let versions = app.versions;
      if (sel.versions && sel.versions.length > 0) {
        const wanted = new Set(sel.versions);
        versions = app.versions.filter(v => wanted.has(v.version));
        if (versions.length !== wanted.size) {
          summary.errors.push({ item: sel.filename, message: 'Selection references versions not present in the backup' });
          continue;
        }
      }
      if (versions.length === 0) { summary.apps_skipped.push(sel.filename); continue; }

      // `live` is the app the versions stack on (append), whose moderation and exposure state they
      // carry as a publish carries it; a new app (free name, copy) starts with none of the moderation
      // state and with the exposure a first publish takes (newAppExposure), the same for every version.
      const writeVersions = async (filename: string, renumberFrom?: number, live?: AppRecord | null) => {
        const fresh = live ? null : await newAppExposure(storage, config, ownerGhii, owner, filename, app);
        const state = fresh ? fresh.state : carriedState(live!);
        if (fresh && state.accessCode) summary.access_codes.push({ filename, access_code: state.accessCode });
        if (fresh?.notKept) summary.access_not_kept.push({ filename, access: app.access!, reason: fresh.notKept });
        let next = renumberFrom ?? 0;
        const named = new Set<string>();
        const facts = await restoreFactsOf(storage, { owner, ownerGhii, filename });
        for (const v of versions) {
          await nextTurn();
          const versionNumber = renumberFrom !== undefined ? ++next : v.version;
          // Ownership transfers to the caller; the operator-owned parts of the manifest and the facts
          // the node states itself do not come from the archive (services/app/restored-manifest.ts).
          const { manifest, leftOut } = restoredManifest(facts, v, live ?? null);
          for (const message of leftOut) {
            if (named.has(message)) continue;
            named.add(message);
            summary.errors.push({ item: sel.filename, message });
          }
          // The archive's intake-form list keeps only the forms the caller manages, the rule a publish
          // applies; each one left out is named once, and the app is restored (secaudit2026oct26).
          if (manifest.intake !== undefined) {
            const { kept, dropped } = await managedIntakeForms(storage, owner, manifest.intake);
            if (kept.length) manifest.intake = kept; else delete manifest.intake;
            for (const d of dropped) {
              if (named.has(d.form)) continue;
              named.add(d.form);
              summary.errors.push({ item: sel.filename, message: `The intake form ${d.form} was left out of the restored app: ${d.why}` });
            }
          }
          await accounts.write(() => storage.createApp({
            ownerGaii: ownerGhii,
            ownerName: owner,
            filename,
            versionNumber,
            manifest,
            mimeType: v.mimeType,
            size: v.data.length,
            data: v.data,
            createdAt: v.createdAt,
            ...state,
          }));
          summary.versions_restored++;
        }
      };

      const latest = await storage.getLatestVersionNumber(ownerGhii, sel.filename);
      if (latest === 0) {
        const quota = await appQuotaWords(storage, ownerGhii, config);
        if (quota) { summary.errors.push({ item: sel.filename, message: quota }); continue; }
        await writeVersions(sel.filename);                 // free name — keep original numbering
        await reopenToolsOfReturnedApp(storage, config, ownerGhii, sel.filename);
        // An app of this name that was deleted while open left its sale records public.
        if (app.access === 'owner') await settleOwnerOnlyRecords(storage, ownerGhii, { ownerName: owner, filename: sel.filename }, true);
        summary.apps_created.push(sel.filename);
        await liveVersionChanged(storage, config, owner, ownerGhii, sel.filename);
        continue;
      }

      const mode: AppConflictMode = sel.conflict ?? 'skip';
      if (mode === 'skip') {
        summary.apps_skipped.push(sel.filename);
      } else if (mode === 'append') {
        // Stacking a backup on an app a managed package install owns would replace the package's
        // code (services/managed-install/package-managed.ts). `copy` restores it beside the app instead.
        const managed = await managedChangeRefusal(storage, owner, 'app', sel.filename, 'code');
        if (managed) { summary.errors.push({ item: sel.filename, message: `${managed.code}: ${managed.message}` }); continue; }
        // Backup versions stack on top of the app as it is at the write: read under its write lock
        // (storage getAppForWrite) and stored in the same transaction, so a setting, an operator hide,
        // a delete or a transfer made meanwhile is carried or reaches the new rows (F-34f87f51fd).
        // The account is held before the app's write lock, in the order a publish takes them.
        const stacked = await storage.transaction(() => accounts.write(async () => {
          const live = await storage.getAppForWrite(ownerGhii, sel.filename);
          if (!live) return false;
          await writeVersions(sel.filename, live.versionNumber, live);
          return true;
        }));
        if (!stacked) {
          summary.errors.push({ item: sel.filename, message: 'The app left your apps (moved to another owner or deleted) while the backup was being restored, so no version was stacked on it' });
          continue;
        }
        summary.apps_appended.push(sel.filename);
        await liveVersionChanged(storage, config, owner, ownerGhii, sel.filename);
      } else if (mode === 'copy') {
        const quota = await appQuotaWords(storage, ownerGhii, config);
        if (quota) { summary.errors.push({ item: sel.filename, message: quota }); continue; }
        const copyName = await uniqueCopyFilename(storage, ownerGhii, sel.filename);
        await writeVersions(copyName);                      // keep original numbering under the new name
        await reopenToolsOfReturnedApp(storage, config, ownerGhii, copyName);
        summary.apps_copied.push({ from: sel.filename, to: copyName });
        await liveVersionChanged(storage, config, owner, ownerGhii, copyName);
      } else {
        summary.errors.push({ item: sel.filename, message: `Unknown conflict mode "${String(mode)}"` });
      }
    } catch (e) {
      if (e instanceof AccountGoneError) throw e;
      summary.errors.push({ item: sel.filename, message: (e as Error).message });
    }
  }

  return summary;
}

/**
 * Restore the selected extensions, each under the name an install by this account takes
 * (services/component-address/address.ts placeCortexInstall): a name another account holds is stored as
 * `<owner>/<name>`, where it was skipped. A copy asked for by name is made as before.
 */
async function restoreExtensions(
  storage: Storage, opts: Parameters<typeof restoreAppsBackup>[1], summary: RestoreSummary, accounts: AccountsNow,
): Promise<void> {
  const { owner, ownerGhii, parsed, config } = opts;
  const by: Installer = { owner, operator: opts.isOperator === true };
  const extByName = new Map(parsed.extensions.map(x => [x.record.name, x]));
  const takenExts = new Set<string>();
  for (const sel of opts.extensions ?? []) {
    try {
      const off = featureOff(config, 'cortex');
      if (off) { summary.errors.push({ item: sel.name, message: off.message }); continue; }
      const ext = extByName.get(sel.name);
      if (!ext) { summary.errors.push({ item: sel.name, message: 'Not present in the backup' }); continue; }
      if (takenExts.has(sel.name)) {
        summary.errors.push({ item: sel.name, message: 'Selected more than once; a restore takes each extension once. Restore again to make another copy.' });
        continue;
      }
      takenExts.add(sel.name);
      await nextTurn();

      // By its plain name: the install places it by the same rule as `place` here, and answers where.
      const writeExt = (name: string) => restoreExtension(storage, config, ext, name,
        { owner, ownerGhii, sourceOwner: parsed.source.owner, isOperator: by.operator === true, accounts });

      const place = await placeCortexInstall(storage, by, { name: sel.name });
      if (sel.conflict === 'copy' && (place.existing || await storage.getCortexExtension(sel.name))) {
        const copyName = await writeExt(await uniqueCopyExtName(storage, by, sel.name));
        summary.extensions_copied.push({ from: sel.name, to: copyName });
      } else if (!place.existing) {
        summary.extensions_created.push(await writeExt(sel.name));
      } else {
        summary.extensions_skipped.push(sel.name);
      }
    } catch (e) {
      if (e instanceof AccountGoneError) throw e;
      summary.errors.push({ item: sel.name, message: (e as Error).message });
    }
  }
}
