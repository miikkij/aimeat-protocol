/**
 * @file apps-backup/export.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Export the owner's whole app catalog as one ZIP: EVERY published
 *   app with EVERY stored version (the version history is part of the property),
 *   plus the owner's installed cortex extensions (manifest + lib files). Mirrors
 *   the organism/workspace export-bundle conventions (archiver, versioned
 *   manifest, folder-per-item layout). The backup contains content + metadata
 *   only — never access codes, tokens or keys.
 * @structure APPS_BACKUP_VERSION; exportAppsBackup(storage, config, opts);
 *   exportAppsBackupToStorage(storage, config, ownerGhii, ownerName) — the same ZIP kept as a
 *   private storage file, for a caller that cannot take a download (an agent).
 * @usage import { exportAppsBackup, exportAppsBackupToStorage } from './export.js';
 * @version-history
 *   v1.0.0 — 2026-06-12 — Initial: owner app-catalog backup (apps + versions + extensions)
 *   v1.0.1 — 2026-06-13 — archiver v8: archiver('zip') -> new ZipArchive()
 *   v1.1.0 — 2026-09-27 — exportAppsBackupToStorage(): writes the ZIP as the private file
 *     backups/apps-<owner>-<date>.zip through writeStorageFile (key fence, size limit, quota,
 *     overage, change events) and answers the key, size and counts. An agent may export now.
 *   2026-12-18 — app.json records `access`, who may open the app ('signed-in' or 'organism:<id>';
 *     absent for anyone), so a restore keeps it (security review portion 24, the owner's decision).
 *   2026-12-22 — A backup refused for a full storage names the download, which stores nothing (security
 *     review portion 34).
 *   2026-12-26 — A cortex that was never switched on takes its library files along, so it can be
 *     restored (security review portion 63).
 *   2026-12-25 — An extension stored as `<owner>/<name>` is in the backup, under its short name; it was
 *     left out.
 */
import { ZipArchive } from 'archiver';
import type { Storage, AppRecord } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import { writeStorageFile, type StorageWriteRefusal } from '../stored-files/write.js';
import { appAccessOf } from '../app-record/access-facts.js';
import { shortNameOf } from '../component-address/address.js';
import { logger } from '../../utils/logger.js';

export const APPS_BACKUP_VERSION = '1.0';

/** Folder/entry name segments must be plain — anything else is skipped, not mangled. */
const SAFE_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

function versionFileName(v: AppRecord): string {
  return `v${v.versionNumber}.${v.mimeType.startsWith('text/html') ? 'html' : 'bin'}`;
}

export interface AppsBackupResult {
  /** Full ZIP when no sink was given; empty Buffer when streamed to a sink. */
  buffer: Buffer;
  filename: string;
  apps: number;
  versions: number;
  extensions: number;
}

/**
 * Builds the backup ZIP. When `sink` is given (e.g. the HTTP response) the
 * archive is streamed into it as it is built — backups can be large; otherwise
 * the full ZIP is returned as a Buffer.
 */
export async function exportAppsBackup(
  storage: Storage,
  config: AimeatConfig,
  opts: { owner: string; ownerGhii: string; exportedAt: string },
  sink?: NodeJS.WritableStream,
): Promise<AppsBackupResult> {
  const { owner, ownerGhii, exportedAt } = opts;

  const archive = new ZipArchive({ zlib: { level: 6 } });
  const chunks: Buffer[] = [];
  const done = new Promise<Buffer>((resolve, reject) => {
    archive.on('error', reject);
    if (sink) {
      sink.on('error', reject);
      archive.on('end', () => resolve(Buffer.alloc(0)));
      archive.pipe(sink);
    } else {
      archive.on('data', (c: Buffer) => chunks.push(c));
      archive.on('end', () => resolve(Buffer.concat(chunks)));
    }
  });

  const manifest: Record<string, unknown> = {
    aimeatAppsBackup: APPS_BACKUP_VERSION,
    exportedAt,
    source: { nodeId: config.nodeId, owner },
    apps: [] as Array<{ filename: string; name: string; folder: string; versions: number[] }>,
    extensions: [] as Array<{ name: string; folder: string }>,
  };

  // Subdomain mappings are included as informational metadata only (they are an
  // operator-managed resource; restore never recreates them).
  const subdomainByTarget = new Map<string, { subdomain: string; enabled: boolean }>();
  for (const s of await storage.listSubdomainSites()) {
    if (s.kind === 'app') subdomainByTarget.set(s.target, { subdomain: s.subdomain, enabled: s.enabled });
  }

  // ── Apps: every app in the owner's canonical bucket, every version ──
  let appCount = 0;
  let versionCount = 0;
  const { apps } = await storage.listApps({ ownerGaii: ownerGhii, limit: 100000 });
  for (const latest of apps) {
    if (!SAFE_SEGMENT.test(latest.filename)) continue; // publish validation makes this unreachable
    const versions = (await storage.listAppVersions(ownerGhii, latest.filename))
      .sort((a, b) => a.versionNumber - b.versionNumber);
    if (versions.length === 0) continue;

    const folder = `apps/${latest.filename}`;
    const versionMeta: Array<Record<string, unknown>> = [];
    for (const v of versions) {
      const file = versionFileName(v);
      // Prisma (Mongo/Postgres) returns Bytes columns as Uint8Array; archiver
      // accepts only Buffer/string/stream.
      const data = Buffer.isBuffer(v.data) ? v.data : Buffer.from(v.data);
      archive.append(data, { name: `${folder}/versions/${file}` });
      versionMeta.push({
        version: v.versionNumber,
        file: `versions/${file}`,
        mimeType: v.mimeType,
        size: v.size,
        createdAt: v.createdAt,
        manifest: v.manifest,
      });
      versionCount++;
    }

    const appJson = {
      filename: latest.filename,
      name: latest.manifest.name,
      mimeType: latest.mimeType,
      downloads: await storage.getAppDownloads(ownerGhii, latest.filename),
      protected: !!latest.accessCode,                       // flag only — the code itself is never exported
      // Who may open it, when not anyone: 'signed-in', 'organism:<id>' or 'owner'. A restore keeps it while the
      // owner may still set it (services/apps-backup/import.ts newAppExposure).
      ...(appAccessOf(latest) !== 'anyone' ? { access: appAccessOf(latest) } : {}),
      subdomain: subdomainByTarget.get(`${owner}/${latest.filename}`) ?? null,
      versions: versionMeta,
    };
    archive.append(JSON.stringify(appJson, null, 2), { name: `${folder}/app.json` });
    (manifest.apps as Array<Record<string, unknown>>).push({
      filename: latest.filename,
      name: latest.manifest.name,
      folder,
      versions: versions.map(v => v.versionNumber),
    });
    appCount++;
  }

  // ── Cortex extensions installed by this owner ──
  let extCount = 0;
  const exts = await storage.listCortexExtensions({ installedBy: owner });
  const plain = new Set(exts.map(e => e.name));
  for (const ext of exts) {
    // `<owner>/<name>` goes in under its short name, which a restore places again for its account. One
    // that stands beside the account's own plain record of the name has no place of its own in the ZIP.
    const name = shortNameOf(ext.name);
    if (!SAFE_SEGMENT.test(name) || (name !== ext.name && plain.has(name))) {
      logger.warn('apps backup: an extension is not in the backup, its name has no place there', { extension: ext.name });
      continue;
    }
    const folder = `extensions/${name}`;
    archive.append(JSON.stringify({ ...ext, name }, null, 2), { name: `${folder}/ext.json` });
    archive.append(ext.manifest ?? '', { name: `${folder}/manifest.yaml` });
    // The files the manifest names and the ones an activation recorded: a cortex never switched on has
    // none of the latter, and without its files the restore refuses it.
    const libNames = new Set([
      ...(ext.activationArtifacts?.libFiles ?? []), ...ext.components.flatMap(c => (c.type === 'lib' ? [c.filename] : [])),
    ]);
    for (const lib of libNames) {
      if (!SAFE_SEGMENT.test(lib)) continue;
      const content = await storage.getCortexLibFile(ext.name, lib);
      if (content !== null) archive.append(content, { name: `${folder}/libs/${lib}` });
    }
    (manifest.extensions as Array<Record<string, unknown>>).push({ name, folder });
    extCount++;
  }

  archive.append(JSON.stringify(manifest, null, 2), { name: 'backup-manifest.json' });
  archive.finalize();
  const buffer = await done;

  const date = exportedAt.slice(0, 10);
  const safeOwner = owner.replace(/[^a-z0-9_-]+/gi, '-').slice(0, 40) || 'owner';
  return {
    buffer,
    filename: `aimeat-apps-${safeOwner}-${date}.zip`,
    apps: appCount,
    versions: versionCount,
    extensions: extCount,
  };
}

/** What exportAppsBackupToStorage answers when the file is stored. */
export interface AppsBackupStored {
  ok: true;
  /** The storage key, readable by the owner through GET /v1/storage/{key}. */
  storage_key: string;
  size_bytes: number;
  apps: number;
  versions: number;
  extensions: number;
}

/**
 * Builds the backup ZIP and keeps it as a PRIVATE storage file under the owner's GHII, key
 * `backups/apps-<owner>-<YYYY-MM-DD>.zip`. A second export on the same day replaces the first.
 * The write goes through writeStorageFile, so the per-file limit and the account quota
 * apply exactly as on POST /v1/storage; a refusal from there is returned (one for a full storage also
 * names the download) and nothing is stored.
 *
 * `ownerGhii` is the caller's resolved owner bucket (resolveGhii), never a raw token subject: an
 * agent's `sub` is its GAII, and the file must land where the owner lists their own files.
 */
export async function exportAppsBackupToStorage(
  storage: Storage,
  config: AimeatConfig,
  ownerGhii: string,
  ownerName: string,
): Promise<AppsBackupStored | StorageWriteRefusal> {
  const exportedAt = new Date().toISOString();
  const result = await exportAppsBackup(storage, config, { owner: ownerName, ownerGhii, exportedAt });
  const safeOwner = ownerName.replace(/[^a-z0-9_-]+/gi, '-').slice(0, 40) || 'owner';
  const key = `backups/apps-${safeOwner}-${exportedAt.slice(0, 10)}.zip`;
  const written = await writeStorageFile({ storage, config }, ownerGhii, {
    key, data: result.buffer, mimeType: 'application/zip', visibility: 'private',
  });
  // A person whose files are full still takes their apps with them: the download stores nothing.
  if (!written.ok && written.code === 'QUOTA_EXCEEDED') {
    return { ...written, message: `${written.message} The same backup can be downloaded without storing it here: on the App Catalog page, or with GET /v1/apps/backup.` };
  }
  if (!written.ok) return written;
  return {
    ok: true,
    storage_key: key,
    size_bytes: result.buffer.length,
    apps: result.apps,
    versions: result.versions,
    extensions: result.extensions,
  };
}
