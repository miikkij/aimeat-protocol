/**
 * @file src/services/export-files/folders.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The folders a data export is written into on the node's disk:
 *   `<exportDir>/aimeat-data-exports/<owner>/<job>`. Every path is built here from names the node made
 *   (the account name and a job id it drew), and checked to stay inside the export folder, so no
 *   request can name a path of its own. Also how much the waiting exports take and how much the disk
 *   has free, which decide whether a new export starts.
 *
 *   ONLY THE NODE'S OWN FOLDERS ARE REMOVED. The operator may choose a folder that holds other data
 *   (the setting asks for the data disk), so the exports have a subfolder with a fixed name, and each
 *   job folder has a marker file that names this node and the job. A folder is listed, counted or
 *   removed only when it is a job's: its marker says so, or it has no marker and holds nothing but
 *   export ZIP files (an older version's folder, or one whose marker was not written before a stop). Two
 *   nodes that share the folder need two node ids: a folder that names this node's id and a job its
 *   database does not hold is removed by the sweep.
 *   Everything else under the chosen folder is left as it is, and a link is never taken for a job folder.
 *
 *   ALL FOLDERS THAT WERE IN USE. The setting can change while exports wait, so each function takes the
 *   node's list of export folders (export-roots.ts). Without it, only the folder in use is looked at.
 * @structure EXPORTS_FOLDER · EXPORT_MARKER · exportFolderPath · findVolume · ensureExportFolder ·
 *   removeExportFolder · accountFolderName · removeAccountFolder · exportDiskUse · freeDiskBytes · listJobFolders
 * @usage const dir = await ensureExportFolder(config, job.folder, await exportRoots(storage, config));
 * @version-history
 *   v2.0.2 — 2026-12-30 — An export cancelled while its file is written is removed on Windows too, where the
 *     folder stays until the file is closed: the request answered 500 (found by test/e2e-garbage-in-mcp.ts).
 *   v2.0.1 — 2026-12-26 — The sweep, the erasure and the disk count take a folder with no marker only when
 *     it has stood for ten minutes: another node that shares the disk may be about to write the marker.
 *   v2.0.0 — 2026-12-23 — The fixed subfolder, the marker and the list of folders that were in use: the
 *     sweep and the erasure removed every second-level folder under the chosen one, and missed the
 *     exports of a folder used before (security review portion 50, F-9f64360749 and F-34e806e9c1). A
 *     plain file among the folders no longer stops the listing, and a folder used before that cannot be
 *     read any more no longer stops the exports of the folder in use, nor one job folder the sweep of the
 *     others. A download from a folder that cannot be read is not answered as a file that is gone.
 *   v1.0.0 — 2026-11-26 — Initial (wish-owner-data-export-as-a-chosen-parts-background-job).
 */
import { mkdir, readdir, readFile, rm, rmdir, stat, statfs, writeFile } from 'node:fs/promises';
import type { Dirent } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import type { AimeatConfig } from '../../config.js';
import { logger } from '../../utils/logger.js';
import { exportRootOf, type ExportRoot } from './export-roots.js';
import { JOB_ID_PATTERN } from './job-store.js';

type FolderConfig = Pick<AimeatConfig, 'exportDir' | 'nodeId'>;

/** The subfolder of the chosen folder that holds the exports, and nothing else. */
export const EXPORTS_FOLDER = 'aimeat-data-exports';
/** The file in each job folder that says which node and which job it belongs to. */
export const EXPORT_MARKER = '.aimeat-export.json';
/** A folder is made and its marker written right after it; far longer than the slowest disk needs between the two. */
const NO_MARKER_YET_MS = 10 * 60_000;

const codeOf = (err: unknown): string => (err as NodeJS.ErrnoException | null)?.code ?? '';

/** For a `.catch()`: null when the file or folder is not there; any other failure passes on. */
export function notThere(err: unknown): null {
  if (codeOf(err) === 'ENOENT') return null;
  throw err;
}

/** A folder or file name the node made: letters, digits, dot, dash, underscore, `@`. */
const SAFE = /^[A-Za-z0-9._@-]+$/;
const isSafe = (name: string): boolean => SAFE.test(name) && name !== '.' && name !== '..';
/** The name of one volume of an export. */
const VOLUME = /^aimeat-export-[A-Za-z0-9._@-]+-\d{2,}\.zip$/;
const JOB_ID = new RegExp(`^${JOB_ID_PATTERN}$`);

/** The folder in use, for a caller that has no list. */
const inUse = (config: FolderConfig): ExportRoot[] => [{ dir: exportRootOf(config), older: true }];

/** `<owner>/<id>` under `base`, refused when it would leave it. */
function under(base: string, folder: string): string {
  const parts = folder.split('/');
  if (parts.length !== 2 || !parts.every(isSafe)) throw new Error(`Not an export folder: ${folder}`);
  const path = resolve(base, ...parts);
  if (!path.startsWith(base.endsWith(sep) ? base : base + sep)) throw new Error(`Not an export folder: ${folder}`);
  return path;
}

/** The folders that hold account folders, in every export folder: the subfolder, and the older place. */
function accountParents(roots: readonly ExportRoot[]): string[] {
  return roots.flatMap(r => [join(r.dir, EXPORTS_FOLDER), ...(r.older ? [r.dir] : [])]);
}

/** The absolute path a job's folder (`<owner>/<id>`) is made at now. */
export function exportFolderPath(config: FolderConfig, folder: string): string {
  return under(join(exportRootOf(config), EXPORTS_FOLDER), folder);
}

/** What a folder holds, links included as links; empty when it is not there or is no folder. */
async function entriesOf(dir: string): Promise<Dirent[]> {
  return readdir(dir, { withFileTypes: true }).catch((err: unknown) => {
    if (codeOf(err) === 'ENOTDIR') return [];
    return notThere(err) ?? [];
  });
}

/**
 * Whether the folder at `path` is this node's folder of job `<owner>/<id>` (see the file header). `listed`
 * says that the folder was found on the disk and not asked for by its job: without a marker it can then
 * be one another node has just made, so it counts only when nothing changed in it for NO_MARKER_YET_MS.
 */
async function isJobFolder(config: FolderConfig, path: string, folder: string, { listed = false } = {}): Promise<boolean> {
  const text = await readFile(join(path, EXPORT_MARKER), 'utf8').catch(notThere);
  if (text !== null) {
    try {
      const marker = JSON.parse(text) as { node?: unknown; folder?: unknown } | null;
      if (marker) return marker.node === config.nodeId && marker.folder === folder;
    } catch (err) {
      // A marker cut short by a stop: the contents decide below.
      logger.debug('owner export: the marker of an export folder is no JSON', { folder: path, error: String(err) });
    }
  }
  if (listed) {
    const s = await stat(path).catch(notThere);
    if (!s || Date.now() - s.mtimeMs < NO_MARKER_YET_MS) return false;
  }
  return (await entriesOf(path)).every(e => e.isFile() && (e.name === EXPORT_MARKER || VOLUME.test(e.name)));
}

/**
 * Where job `<owner>/<id>` has a folder of this node's, in any export folder. One that cannot be read is
 * passed over: the sweep lists the folders on the disk, so it removes what is there once it can read it.
 * `unread` is the first such failure, for a caller whose answer depends on every folder.
 */
async function placesOf(config: FolderConfig, folder: string, roots: readonly ExportRoot[]): Promise<{ paths: string[]; unread: unknown }> {
  const [owner, id] = folder.split('/');
  const paths: string[] = [];
  let unread: unknown = null;
  for (const parent of accountParents(roots)) {
    const path = under(parent, folder);
    try {
      const there = (await entriesOf(join(parent, owner))).some(e => e.name === id && e.isDirectory());
      if (there && await isJobFolder(config, path, folder)) paths.push(path);
    } catch (err) {
      unread ??= err;
      logger.warn('owner export: an export folder could not be read', { folder: parent, error: String(err) });
    }
  }
  return { paths, unread };
}

/** The path and size of one volume of a job, or null when no export folder has it. Throws when one that could not be read may have it. */
export async function findVolume(config: FolderConfig, folder: string, file: string, roots: readonly ExportRoot[] = inUse(config)): Promise<{ path: string; size: number } | null> {
  if (!VOLUME.test(file)) return null;
  const { paths, unread } = await placesOf(config, folder, roots);
  for (const dir of paths) {
    const path = join(dir, file);
    const s = await stat(path).catch(notThere);
    if (s?.isFile()) return { path, size: s.size };
  }
  if (unread) throw unread;
  return null;
}

/** Make a job's folder, empty but for its marker; what an earlier run of the job wrote is removed. */
export async function ensureExportFolder(config: FolderConfig, folder: string, roots?: readonly ExportRoot[]): Promise<string> {
  await removeExportFolder(config, folder, roots);
  const path = exportFolderPath(config, folder);
  // Made only when it is not there: a folder that is not the job's own is never written into.
  const make = async (): Promise<void> => {
    await mkdir(resolve(path, '..'), { recursive: true });
    await mkdir(path);
  };
  // The removal of the account's last other export may take the account folder between the two calls.
  await make().catch((err: unknown) => { notThere(err); return make(); });
  await writeFile(join(path, EXPORT_MARKER), JSON.stringify({ what: 'A data export of an AIMEAT node. The node removes this folder.', node: config.nodeId, folder }), { flag: 'wx' });
  return path;
}

/** Remove job folders of the node's own; one that cannot be removed does not stop the others. */
async function removeAll(paths: readonly string[]): Promise<void> {
  let failed: unknown = null;
  for (const path of paths) {
    try {
      // On Windows a file that is being written keeps its folder until it is closed: ask again for some seconds.
      await rm(path, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
      // The account folder goes with its last export; rmdir removes an empty folder only.
      await rmdir(resolve(path, '..')).catch((err: unknown) => {
        if (!['ENOENT', 'ENOTEMPTY', 'EEXIST', 'EPERM', 'EACCES', 'EBUSY'].includes(codeOf(err))) throw err;
      });
    } catch (err) {
      failed ??= err;
    }
  }
  if (failed) throw failed;
}

/** Remove a job's folder with its files, wherever it was written; an absent folder is not an error. */
export async function removeExportFolder(config: FolderConfig, folder: string, roots: readonly ExportRoot[] = inUse(config)): Promise<void> {
  await removeAll((await placesOf(config, folder, roots)).paths);
}

/** The folder name an account's exports are written under. */
export function accountFolderName(owner: string): string {
  return owner.replace(/[^A-Za-z0-9._@-]/g, '_');
}

/** Every job folder of this node's in the export folders, of one account or of all. */
async function jobFolders(config: FolderConfig, roots: readonly ExportRoot[], account?: string): Promise<Array<{ folder: string; path: string }>> {
  const out: Array<{ folder: string; path: string }> = [];
  for (const parent of accountParents(roots)) {
    try {
      const accounts = account !== undefined ? [account] : (await entriesOf(parent)).filter(e => e.isDirectory() && isSafe(e.name)).map(e => e.name);
      for (const owner of accounts) {
        const jobs = await entriesOf(join(parent, owner)).catch((err: unknown) => {
          // Another program's folder beside the exports, which this process may not read.
          if (['EACCES', 'EPERM'].includes(codeOf(err))) return [];
          throw err;
        });
        for (const e of jobs) {
          const folder = `${owner}/${e.name}`;
          if (!e.isDirectory() || !JOB_ID.test(e.name)) continue;
          const mine = await isJobFolder(config, join(parent, owner, e.name), folder, { listed: true }).catch((err: unknown) => {
            // One job folder that cannot be read leaves the others to be swept.
            logger.warn('owner export: an export could not be read', { folder: join(parent, owner, e.name), error: String(err) });
            return false;
          });
          if (mine) out.push({ folder, path: join(parent, owner, e.name) });
        }
      }
    } catch (err) {
      // One folder that cannot be read (a disk with a fault) leaves the others to be swept.
      logger.warn('owner export: an export folder could not be read', { folder: parent, error: String(err) });
    }
  }
  return out;
}

/** Remove every export of one account (its erasure). */
export async function removeAccountFolder(config: FolderConfig, owner: string, roots: readonly ExportRoot[] = inUse(config)): Promise<void> {
  const name = accountFolderName(owner);
  if (!isSafe(name)) return;
  await removeAll((await jobFolders(config, roots, name)).map(j => j.path));
}

/** Bytes the exports take, in every export folder. */
export async function exportDiskUse(config: FolderConfig, roots: readonly ExportRoot[] = inUse(config)): Promise<number> {
  let sum = 0;
  for (const { path } of await jobFolders(config, roots)) {
    for (const e of await entriesOf(path)) {
      // A file the sweep removed meanwhile is simply not counted.
      if (e.isFile()) sum += (await stat(join(path, e.name)).catch(notThere))?.size ?? 0;
    }
  }
  return sum;
}

/** Bytes free on the disk of the export folder (of its nearest existing parent). */
export async function freeDiskBytes(config: Pick<AimeatConfig, 'exportDir'>): Promise<number> {
  // The export folder may not exist yet (no export was made): the disk is its nearest existing parent's.
  let dir = exportRootOf(config);
  for (;;) {
    const fs = await statfs(dir).catch(notThere);
    if (fs) return fs.bavail * fs.bsize;
    const up = resolve(dir, '..');
    if (up === dir) throw new Error(`No folder of ${exportRootOf(config)} exists to measure its disk.`);
    dir = up;
  }
}

/** Every `<owner>/<id>` folder of the node's exports, for the sweep. */
export async function listJobFolders(config: FolderConfig, roots: readonly ExportRoot[] = inUse(config)): Promise<string[]> {
  return [...new Set((await jobFolders(config, roots)).map(j => j.folder))];
}
