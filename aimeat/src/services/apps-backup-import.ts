/**
 * @file apps-backup-import.ts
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
 * @usage import { parseAppsBackup, restoreAppsBackup } from '../services/apps-backup-import.js';
 * @version-history
 *   2026-12-25 — A restored cortex keeps whether its parts take its visibility (services/cortex/parts.ts).
 *   2026-12-25 — A restored cortex counts against the account's own limit too (install/quotas.ts).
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
 *   2026-12-21 — A restored cortex reserves its name with the ceiling's count (install/quotas.ts
 *     `reserve`; security review portion 29, F-5b86eef8f8).
 *   2026-12-19 — A restored cortex whose manifest asks for the node's own shelf of libraries is
 *     refused to anyone but an operator, and such a library's files are bounded by the node's file
 *     size (services/cortex/library.ts).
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
 *     (services/packages/install/package-managed.ts); `copy` still restores it beside the app.
 *   2026-10-16 — A restore applies the publish and install refusals it skipped (QA audit F10b-01): a new
 *     app counts against the per-owner app quota; an appended version carries the live app's access
 *     code, listing, forking, operator hide and search block, and its search settings, as a publish
 *     does; a new app keeps no operator's search approval from the ZIP. An extension is rebuilt from
 *     its manifest with parseCortexManifest, in a namespace the caller owns, under the cortex ceiling
 *     and the lib size limit, with every lib it declares present.
 */
import type { Storage, AppManifest, AppRecord, CortexExtensionRecord } from '../storage/interface.js';
import type { AimeatConfig } from '../config.js';
import { safeUnzip, BACKUP_ZIP_LIMITS, type SafeZipLimits } from './safe-zip.js';
import { APPS_BACKUP_VERSION } from './apps-backup-export.js';
import { AccountGoneError, accountsNow, type AccountsNow } from './account/late-write.js';
import { managedChangeRefusal } from './packages/install/package-managed.js';
import { parseCortexManifest, validateNamespaceOwnership } from './cortex/manifest.js';
import { cortexInstallRefusal } from './install/quotas.js';
import { accountGoneRefusal, libsWithoutContent, missingLibsMessage } from './cortex/lifecycle.js';
import { managedIntakeForms } from './app/intake-forms.js';
import { appFilenameCandidates } from './app/app-ref.js';
import { firstStoreExposure } from './app/publish-gate.js';
import { shelfRefusal, shelfAsked, libFileLimitKb, libFileSizeKb } from './cortex/library.js';
import { carriedState } from './app/publish-carry.js';
import { generateAccessCode } from './app/publish-exposure.js';
import { parseAppAccessInput } from './app/access.js';
import { settleOwnerOnlyRecords } from './app/owner-only-records.js';
import { appAccessMembershipRefusal } from './app/settings.js';
import { placeCortexInstall, settleReclaimed, type Installer } from './component/address.js';
import { noteCortexHolderChange } from './cortex/holder-change.js';
import { localAccountName } from '../utils/gaii.js';

const APP_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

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

/** Unzip + validate the backup. Throws ZipSecurityError / Error — writes nothing. */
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

  const apps: ParsedBackupApp[] = [];
  for (const entry of manifest.apps ?? []) {
    const filename = String(entry.filename ?? '');
    if (!APP_SEGMENT.test(filename)) throw new Error(`Invalid app filename in manifest: "${filename}"`);
    const folder = `apps/${filename}`;
    const appJsonBuf = files.get(`${folder}/app.json`);
    if (!appJsonBuf) throw new Error(`${folder}/app.json missing`);
    const appJson = JSON.parse(appJsonBuf.toString('utf8')) as {
      filename?: string; name?: string; protected?: unknown; access?: unknown;
      versions?: Array<{ version?: number; file?: string; mimeType?: string; size?: number; createdAt?: string; manifest?: AppManifest }>;
    };

    const versions: ParsedBackupVersion[] = [];
    for (const v of appJson.versions ?? []) {
      const num = Number(v.version);
      if (!Number.isInteger(num) || num < 1) throw new Error(`Invalid version number in ${folder}/app.json`);
      const file = String(v.file ?? '');
      if (!/^versions\/v\d+\.(html|bin)$/.test(file)) throw new Error(`Invalid version file reference in ${folder}/app.json`);
      const data = files.get(`${folder}/${file}`);
      if (!data) throw new Error(`${folder}/${file} missing`);
      versions.push({
        version: num,
        mimeType: typeof v.mimeType === 'string' ? v.mimeType : 'text/html',
        size: data.length,
        createdAt: typeof v.createdAt === 'string' ? v.createdAt : new Date().toISOString(),
        manifest: (v.manifest && typeof v.manifest === 'object') ? v.manifest : { name: filename, description: '', version: '1.0.0', category: 'tool', tags: [], authorDisplay: '', usesCortex: [] },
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

  const extensions: ParsedBackupExtension[] = [];
  for (const entry of manifest.extensions ?? []) {
    const name = String(entry.name ?? '');
    if (!APP_SEGMENT.test(name)) throw new Error(`Invalid extension name in manifest: "${name}"`);
    const folder = `extensions/${name}`;
    const extJsonBuf = files.get(`${folder}/ext.json`);
    if (!extJsonBuf) throw new Error(`${folder}/ext.json missing`);
    const record = JSON.parse(extJsonBuf.toString('utf8')) as CortexExtensionRecord;
    if (record.name !== name) throw new Error(`Extension name mismatch in ${folder}/ext.json`);
    const libs = new Map<string, string>();
    for (const [path, buf] of files) {
      const m = path.match(/^extensions\/([A-Za-z0-9][A-Za-z0-9._-]*)\/libs\/([A-Za-z0-9][A-Za-z0-9._-]*)$/);
      if (m && m[1] === name) libs.set(m[2], buf.toString('utf8'));
    }
    extensions.push({ record, libs });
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
  /** `stored_as`: the name a restore stores it under, when that is not the backup's (component/address.ts). */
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

/** The place of a copy: the first `<name>-restored` that neither the account nor a plain record has. */
async function uniqueCopyExtPlace(storage: Storage, by: Installer, name: string): Promise<{ name: string; nameSince?: string }> {
  for (let i = 1; i < 100; i++) {
    const candidate = i === 1 ? `${name}-restored` : `${name}-restored-${i}`;
    if (await storage.getCortexExtension(candidate)) continue;
    const place = await placeCortexInstall(storage, by, { name: candidate });
    if (!place.existing) return place;
  }
  throw new Error(`Could not find a free copy name for extension "${name}"`);
}

/**
 * The manifest a restored version is stored with. The author is the caller. The search settings are
 * the live app's when the version stacks on one, as a publish carries them (services/app/publish.ts);
 * a new app keeps the owner's own search switches from the ZIP but no operator's approval, which only
 * the operator's review sets (routes/admin/seo.ts).
 */
function restoredManifest(manifest: AppManifest, owner: string, live: AppRecord | null): AppManifest {
  // A manifest from an edited or older archive may have no tags list, and every reader expects one.
  const tags: unknown = manifest.tags;
  const out: AppManifest = { ...manifest, tags: Array.isArray(tags) ? tags.filter((t): t is string => typeof t === 'string') : [], authorDisplay: owner };
  if (live) {
    if (live.manifest?.seo) out.seo = live.manifest.seo;
    else delete out.seo;
  } else if (out.seo) {
    const ownersPart = { ...out.seo };
    delete ownersPart.approvedBy;
    delete ownersPart.approvedAt;
    out.seo = ownersPart;
  }
  return out;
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
async function appQuotaRefusal(
  storage: Storage, ownerGhii: string, config: Pick<AimeatConfig, 'maxAppsPerAgent'>,
): Promise<string | null> {
  if (!(config.maxAppsPerAgent > 0)) return null;
  const { total } = await storage.listApps({ ownerGaii: ownerGhii, limit: 1 });
  return total >= config.maxAppsPerAgent
    ? `QUOTA_EXCEEDED: You have reached the maximum of ${config.maxAppsPerAgent} published apps. Delete an app you no longer need, then restore this one.`
    : null;
}

/**
 * The extension record a restore creates, built from the backup's manifest with the refusals
 * installCortex makes: the lib size limit, the cortex ceiling, a manifest that validates, a
 * namespace the caller owns (the backup's own owner name becomes the caller's), and every declared
 * lib present. Throws with the reason, which the restore reports per item.
 */
async function restoredExtension(
  storage: Storage,
  config: AimeatConfig,
  ext: ParsedBackupExtension,
  name: string,
  owner: string,
  sourceOwner: string,
  isOperator: boolean,
): Promise<CortexExtensionRecord> {
  const libs = Object.fromEntries(ext.libs);
  const backupManifest = typeof ext.record.manifest === 'string' ? ext.record.manifest : '';
  // The node's own shelf of libraries is the operator's to fill, in a restore as in an install
  // (services/cortex/library.ts): a backup whose manifest asks for it is refused to anyone else,
  // before anything is written, and only then does the shelf's larger file size apply.
  const shelf = shelfRefusal(backupManifest, isOperator);
  if (shelf) throw new Error(`${shelf.code}: ${shelf.message}`);
  const fileLimitKb = libFileLimitKb(config, shelfAsked(backupManifest) === 'node');
  for (const [lib, content] of ext.libs) {
    if (libFileSizeKb(lib, content) > fileLimitKb) {
      throw new Error(`QUOTA_EXCEEDED: The library "${lib}" is larger than this server allows (${fileLimitKb} KB).`);
    }
  }
  // The name is reserved with the count, so a second restore or install at once counts it (F-5b86eef8f8).
  const ceiling = await cortexInstallRefusal({ storage, config }, true, { owner, isOperator }, { reserve: name });
  if (ceiling) throw new Error(`${ceiling.code}: ${ceiling.message}`);

  const manifest = typeof ext.record.manifest === 'string' ? ext.record.manifest : '';
  const parsedManifest = parseCortexManifest(manifest, owner, ext.libs.size > 0 ? libs : undefined);
  if (!parsedManifest.ok || !parsedManifest.extension) {
    throw new Error(`INVALID_MANIFEST: The extension's manifest in the backup does not pass this server's checks: ${(parsedManifest.errors ?? []).join('; ')}`);
  }
  const fromManifest = parsedManifest.extension;
  const namespace = fromManifest.namespace === sourceOwner ? owner : fromManifest.namespace;
  if (!isOperator && !validateNamespaceOwnership(namespace, owner)) {
    throw new Error(`NAMESPACE_DENIED: The extension belongs to "${namespace}", which is not yours. Restore it under your own name "${owner}" or "community".`);
  }
  const missing = libsWithoutContent(fromManifest.components, libs);
  if (missing.length) throw new Error(`INVALID_MANIFEST: ${missingLibsMessage(missing)}`);

  return {
    ...fromManifest,
    name,
    namespace,
    installedBy: owner,
    // A cortex backed up before the mark is that cortex again: its parts stay public (cortex/parts.ts).
    partsFollowVisibility: ext.record.partsFollowVisibility === true,
    // Restored inactive: activation derives its artifacts in this node's context.
    status: 'inactive',
    activatedAt: undefined,
    installedAt: new Date().toISOString(),
  };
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

  for (const asked of selections) {
    // `notes` selects the archive's `notes.html`, in the rule's order (services/app/app-ref.ts): the
    // name as given first. Everything below reads the archive's own filename.
    const sel = { ...asked, filename: appFilenameCandidates(asked.filename).find(c => byFilename.has(c)) ?? asked.filename };
    try {
      const app = byFilename.get(sel.filename);
      if (!app) { summary.errors.push({ item: sel.filename, message: 'Not present in the backup' }); continue; }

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
        for (const v of versions) {
          const versionNumber = renumberFrom !== undefined ? ++next : v.version;
          // Ownership transfers to the caller; the operator-owned parts of the manifest do not.
          const manifest = restoredManifest(v.manifest, owner, live ?? null);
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
        const quota = await appQuotaRefusal(storage, ownerGhii, config);
        if (quota) { summary.errors.push({ item: sel.filename, message: quota }); continue; }
        await writeVersions(sel.filename);                 // free name — keep original numbering
        // An app of this name that was deleted while open left its sale records public.
        if (app.access === 'owner') await settleOwnerOnlyRecords(storage, ownerGhii, { ownerName: owner, filename: sel.filename }, true);
        summary.apps_created.push(sel.filename);
        continue;
      }

      const mode: AppConflictMode = sel.conflict ?? 'skip';
      if (mode === 'skip') {
        summary.apps_skipped.push(sel.filename);
      } else if (mode === 'append') {
        // Stacking a backup on an app a managed package install owns would replace the package's
        // code (services/packages/install/package-managed.ts). `copy` restores it beside the app instead.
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
      } else if (mode === 'copy') {
        const quota = await appQuotaRefusal(storage, ownerGhii, config);
        if (quota) { summary.errors.push({ item: sel.filename, message: quota }); continue; }
        const copyName = await uniqueCopyFilename(storage, ownerGhii, sel.filename);
        await writeVersions(copyName);                      // keep original numbering under the new name
        summary.apps_copied.push({ from: sel.filename, to: copyName });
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
 * (services/component/address.ts placeCortexInstall): a name another account holds is stored as
 * `<owner>/<name>`, where it was skipped. A copy asked for by name is made as before.
 */
async function restoreExtensions(
  storage: Storage, opts: Parameters<typeof restoreAppsBackup>[1], summary: RestoreSummary, accounts: AccountsNow,
): Promise<void> {
  const { owner, ownerGhii, parsed, config } = opts;
  const by: Installer = { owner, operator: opts.isOperator === true };
  const extByName = new Map(parsed.extensions.map(x => [x.record.name, x]));
  for (const sel of opts.extensions ?? []) {
    try {
      const ext = extByName.get(sel.name);
      if (!ext) { summary.errors.push({ item: sel.name, message: 'Not present in the backup' }); continue; }

      const writeExt = async (place: { name: string; nameSince?: string }) => {
        // The record is rebuilt from the manifest the ZIP carries, with the checks installCortex
        // makes, never taken from ext.json: a hand-made ext.json could name any namespace and any
        // components, and skip the ceiling and the lib size limit (QA audit F10b-01).
        const record = await restoredExtension(storage, config, ext, place.name, owner, parsed.source.owner, opts.isOperator === true);
        if (place.nameSince) record.nameSince = place.nameSince;
        try {
          const stored = await accounts.write(() => storage.createCortexExtension(record));
          // As installCortex: the apps that loaded a freed name's earlier library ask first, and a plain
          // name its holder takes back is no longer released.
          await noteCortexHolderChange({ storage, config }, stored, ownerGhii);
          await settleReclaimed(storage, 'cortex', stored.name);
          await accounts.write(async () => {
            for (const [lib, content] of ext.libs) await storage.setCortexLibFile(place.name, lib, content);
          });
        } catch (e) {
          await accountGoneRefusal(e, storage, place.name);   // frees the reserved name, and throws any other error
          throw e;
        }
      };

      const place = await placeCortexInstall(storage, by, { name: sel.name });
      if (sel.conflict === 'copy' && (place.existing || await storage.getCortexExtension(sel.name))) {
        const copy = await uniqueCopyExtPlace(storage, by, sel.name);
        await writeExt(copy);
        summary.extensions_copied.push({ from: sel.name, to: copy.name });
      } else if (!place.existing) {
        await writeExt(place);
        summary.extensions_created.push(place.name);
      } else {
        summary.extensions_skipped.push(sel.name);
      }
    } catch (e) {
      if (e instanceof AccountGoneError) throw e;
      summary.errors.push({ item: sel.name, message: (e as Error).message });
    }
  }
}
