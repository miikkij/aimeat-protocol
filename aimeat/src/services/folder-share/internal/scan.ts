/**
 * @file src/services/folder-share/internal/scan.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Reads the disk of the home computer for a shared folder: which folders the Desktop app
 *   named, the list of the files that leave (./rules.ts), a watch on changes, and one file opened for
 *   somebody who takes it.
 *
 *   NOTHING OUTSIDE THE FOLDER. The walk follows no link. A file is opened by its entry in the list, its
 *   real place is checked to be below the folder's real place, and what is served is the opened file: its
 *   size and time of change have to be the asked ones.
 * @structure chosenFolders(config) · forgetChosen · walkFolder(root) · watchFolder · openShared
 * @usage const list = await walkFolder('C:\\Users\\alice\\Pictures\\Shared');
 * @version-history
 *   v1.1.0 — 2026-12-29 — A file or a folder with the hidden attribute of Windows is left out and counted
 *     (./windows-hidden.ts; security review portion 92, G-6).
 *   v1.0.1 — 2026-12-26 — A file the list cannot name is left out and counted (security review, portion 80).
 *   v1.0.0 — 2026-12-24 — Initial (a folder shared from the person's own computer).
 */
import { constants, watch } from 'node:fs';
import { lstat, open, readdir, readFile, realpath, rm, type FileHandle } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import type { AimeatConfig } from '../../../config.js';
import { logger } from '../../../utils/logger.js';
import { FileEntrySchema, FOLDER_ID_RE, FOLDER_LIMITS, versionOf, type FileEntry } from '../contract.js';
import { folderLeftOut, folderRefusal, leftOut, within, type FolderRefusal, type LeftOutWhy } from '../rules.js';
import { hiddenOnWindows } from './windows-hidden.js';

/** A folder the person picked in the Desktop app. */
export interface ChosenFolder {
  id: string;
  /** The folder's place on this computer. */
  path: string;
  chosen_at: string;
  /** Why it cannot be shared: the rule, or that it is not there now. */
  refusal?: FolderRefusal | 'missing';
}

type Places = Pick<AimeatConfig, 'sharedFoldersDir' | 'sqlitePath'>;

/** Does this AIMEAT run under the Desktop app, which is where a folder is picked? */
export const hasDesktop = (config: Pick<AimeatConfig, 'sharedFoldersDir'>): boolean => !!config.sharedFoldersDir;

const real = async (p: string): Promise<string | null> => {
  // eslint-disable-next-line aimeat/no-silent-catch -- a place that does not exist has no real path: null is the answer
  try { return await realpath(p); } catch { return null; }
};

/** The folders that are named now, oldest first. */
export async function chosenFolders(config: Places): Promise<ChosenFolder[]> {
  if (!config.sharedFoldersDir) return [];
  let names: string[];
  try { names = await readdir(config.sharedFoldersDir); } catch (err) {
    // The app makes the directory with the first folder.
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') logger.warn('folder-share: the list of picked folders could not be read, so none is shared', { error: String(err) });
    return [];
  }
  const appData = (await Promise.all([path.dirname(config.sharedFoldersDir), process.cwd(), ...(config.sqlitePath && config.sqlitePath !== ':memory:' ? [path.dirname(path.resolve(config.sqlitePath))] : [])].map(real)))
    .filter((p): p is string => !!p);
  const home = await real(homedir()) ?? homedir();
  const out: ChosenFolder[] = [];
  for (const name of names) {
    const id = name.replace(/\.json$/, '');
    if (!name.endsWith('.json') || !FOLDER_ID_RE.test(id)) continue;
    try {
      const said = JSON.parse(await readFile(path.join(config.sharedFoldersDir, name), 'utf8')) as { path?: unknown; chosen_at?: unknown };
      if (typeof said.path !== 'string' || !said.path) continue;
      const chosen_at = typeof said.chosen_at === 'string' ? said.chosen_at.slice(0, 40) : '';
      const early = folderRefusal(said.path, { home, appData });
      const place = early ? null : await real(said.path);
      // Again on the real place: a link may lead to a folder the rule refuses.
      const refusal = early ?? (place ? folderRefusal(place, { home, appData }) ?? undefined : 'missing');
      out.push({ id, path: place ?? said.path, chosen_at, ...(refusal ? { refusal } : {}) });
    } catch (err) {
      logger.warn('folder-share: the note of a chosen folder could not be read', { id, error: String(err) });
    }
  }
  return out.sort((a, b) => (a.chosen_at < b.chosen_at ? -1 : 1)).slice(0, FOLDER_LIMITS.folders);
}

/** The person ended the share: the app's note of the folder goes. The folder itself is not touched. */
export async function forgetChosen(config: Places, id: string): Promise<void> {
  if (config.sharedFoldersDir && FOLDER_ID_RE.test(id)) await rm(path.join(config.sharedFoldersDir, `${id}.json`), { force: true });
}

export interface FolderFiles {
  files: FileEntry[];
  bytes: number;
  version: string;
  left_out: Partial<Record<LeftOutWhy | 'link' | 'unreadable', number>>;
  /** The folder has more files than are listed. */
  too_many?: true;
}

/** Every file of the folder that is shared, in the order of their paths. */
export async function walkFolder(root: string, keep: ReadonlySet<string> = new Set(), max: number = FOLDER_LIMITS.files): Promise<FolderFiles> {
  const files: FileEntry[] = [];
  const left_out: FolderFiles['left_out'] = {};
  const leave = (why: keyof FolderFiles['left_out']): void => { left_out[why] = (left_out[why] ?? 0) + 1; };
  const waiting: string[] = [''];
  // Asked once, when the folder itself could be read.
  let hidden: ReadonlySet<string> | null = null;
  while (waiting.length && files.length <= max) {
    const dir = waiting.pop()!;
    let inside;
    try {
      inside = await readdir(path.join(root, dir), { withFileTypes: true });
    } catch (err) {
      // The shared folder itself: nothing can be said of it. A folder below it is counted and passed.
      if (!dir) throw err;
      leave('unreadable');
      continue;
    }
    hidden ??= await hiddenOnWindows(root);
    const names: string[] = [];
    for (const e of inside) {
      const p = dir ? `${dir}/${e.name}` : e.name;
      if (e.isSymbolicLink()) { leave('link'); continue; }
      if (e.isDirectory()) { if (folderLeftOut(e.name) || hidden.has(p)) leave('hidden'); else waiting.push(p); continue; }
      if (!e.isFile()) continue;
      const why = p.length > FOLDER_LIMITS.path || /[\p{Cc}\\]/u.test(e.name) ? 'unreadable' : leftOut(p) ?? (hidden.has(p) ? 'hidden' : null);
      if (why) leave(why); else names.push(p);
    }
    for (let at = 0; at < names.length; at += 64) {
      const facts = await Promise.all(names.slice(at, at + 64).map(async (p): Promise<FileEntry | null> => {
        // eslint-disable-next-line aimeat/no-silent-catch -- the file went away while the folder was read: it is not in the list
        try { const s = await lstat(path.join(root, p)); return s.isFile() ? { p, s: s.size, m: Math.floor(s.mtimeMs) } : null; } catch { return null; }
      }));
      for (const f of facts) {
        if (!f) continue;
        // The reader refuses a whole page for one entry it cannot take: a time before 1970, a name such as "C: x".
        if (!FileEntrySchema.safeParse(f).success) { leave('unreadable'); continue; }
        files.push(keep.has(f.p) ? { ...f, k: 1 } : f);
      }
    }
  }
  const too_many = files.length > max;
  files.sort((a, b) => (a.p < b.p ? -1 : a.p > b.p ? 1 : 0));
  if (too_many) files.length = max;
  return { files, bytes: files.reduce((n, f) => n + f.s, 0), version: versionOf(files), left_out, ...(too_many ? { too_many } : {}) };
}

/** Call `changed` some seconds after the last change in the folder. Returns the end of the watch. */
export function watchFolder(root: string, changed: () => void, quietMs = 2_000): () => void {
  let timer: NodeJS.Timeout | null = null;
  try {
    const w = watch(root, { recursive: true, persistent: false }, () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(changed, quietMs);
      timer.unref();
    });
    w.on('error', (err) => { logger.warn('folder-share: the watch on a shared folder ended; the next connection reads the folder again', { error: String(err) }); w.close(); });
    return () => { if (timer) clearTimeout(timer); w.close(); };
  } catch (err) {
    logger.warn('folder-share: a shared folder is not watched; the next connection reads it again', { error: String(err) });
    return () => undefined;
  }
}

/** The file of `entry`, opened for reading, or null when it is not there, is another file now, or is not one that leaves. */
export async function openShared(root: string, entry: Pick<FileEntry, 'p'> & Partial<Pick<FileEntry, 's' | 'm'>>): Promise<{ handle: FileHandle; size: number; modified: number } | null> {
  if (leftOut(entry.p)) return null;
  const top = await real(root);
  const place = top ? await real(path.join(top, entry.p)) : null;
  // A link anywhere on the way has another real place than the one the list names.
  if (!top || !place || !within(top, place) || path.relative(path.join(top, entry.p), place) !== '') return null;
  let handle: FileHandle;
  try { handle = await open(place, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)); } catch (err) {
    logger.debug('folder-share: a listed file is gone or locked by another program', { error: String(err) });
    return null;
  }
  try {
    const s = await handle.stat();
    const modified = Math.floor(s.mtimeMs);
    if (s.isFile() && (entry.s === undefined || entry.s === s.size) && (entry.m === undefined || entry.m === modified)) return { handle, size: s.size, modified };
  } catch (err) {
    logger.debug('folder-share: a file could not be read', { error: String(err) });
  }
  await handle.close();
  return null;
}
