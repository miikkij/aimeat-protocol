/**
 * @file src/services/owner-export/export-roots.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which folders of the host this node has written data exports into. One record of the
 *   node, `export.folders` under `system@<node>`: the folder in use (setting storage.export_dir) and
 *   every folder that was in use before. The setting applies at once, and an export stays where it was
 *   written, so the download, the hourly sweep, the disk limit and an account's erasure go through all
 *   of them. The list is the node's, not the job's: a job record goes with the account it belongs to,
 *   before its files are removed, and the person's own export carries it, where a path of the host
 *   does not belong.
 *
 *   `older` marks a folder that a version before this record may have written straight into
 *   (`<folder>/<owner>/<job>`): the folder in use at the first start with this record, and the one the
 *   environment names. Only there is that older place looked at (folders.ts).
 *
 *   An entry is never dropped: a disk that is not mounted now can hold exports again later.
 * @structure ExportRoot · exportRootOf · exportRoots
 * @usage const roots = await exportRoots(storage, config);
 *   await removeExportFolder(config, job.folder, roots);
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial: a changed export folder left the earlier exports on the disk, also
 *     after the account was erased (security review portion 50, F-34e806e9c1).
 */
import { resolve } from 'node:path';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { nodeLimitsDefaults } from '../../config/node-limits.js';
import { updateRecord, UNCHANGED } from '../record-cas.js';

export const EXPORT_FOLDERS_KEY = 'export.folders';

/** One folder of the host the node's exports are, or were, written into. */
export interface ExportRoot {
  /** Absolute. */
  dir: string;
  /** An older version may have written `<dir>/<owner>/<job>` here. */
  older?: boolean;
}

interface Stored { folders: ExportRoot[] }

const parse = (v: unknown): Stored => {
  const list = (v as Stored | null)?.folders;
  return { folders: Array.isArray(list) ? list.filter(r => !!r && typeof r.dir === 'string' && r.dir !== '') : [] };
};

/** The folder in use now, absolute. */
export function exportRootOf(config: Pick<AimeatConfig, 'exportDir'>): string {
  return resolve(config.exportDir);
}

/**
 * Every folder this node's exports may be in, the one in use first. The folder in use is written into
 * the record before this answers, so no export is written into a folder the record does not name.
 */
export async function exportRoots(storage: Storage, config: Pick<AimeatConfig, 'exportDir' | 'nodeId'>): Promise<ExportRoot[]> {
  const now = exportRootOf(config);
  const { folders } = await updateRecord<Stored>(storage, `system@${config.nodeId}`, EXPORT_FOLDERS_KEY, parse, cur => {
    if (cur.folders.some(r => r.dir === now)) return UNCHANGED;
    if (cur.folders.length) return { folders: [...cur.folders, { dir: now }] };
    // The first time: a saved setting may have replaced the folder the environment names, and an
    // older version wrote into that one until then.
    const atStart = resolve(nodeLimitsDefaults().exportDir);
    return { folders: [...new Set([now, atStart])].map(dir => ({ dir, older: true })) };
  }, { tag: 'export' });
  return [...folders].sort((a, b) => Number(b.dir === now) - Number(a.dir === now));
}
