/**
 * @file src/services/identity/move-files.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The files of a home move (federation phase 4, 4.2): the person's stored files and
 *   their agents' move with the records, apps stay on the old home (decision of 2026-12-14). Both
 *   sides are here. The old home answers a page of files (filesPage): whole files while the page
 *   is under FILE_PAGE_BYTES, and a larger file in slices across pages. The new home takes the pages
 *   in turn (pullFiles) and writes each file once its last slice arrived, through writeStorageFile,
 *   so the new home's own limits hold: the per-file ceiling and the account's storage quota. A file
 *   the new home refuses is counted, never retried. A file shared with a group or a workspace of the
 *   old home is stored private: those audiences do not exist on the new home. The old home removes
 *   the files that moved with the records (move-home.ts purgeMoved, purgeMovedFiles here).
 * @structure FILE_PAGE_BYTES · filesPage(deps, move, body) · pullFiles(deps, peer, move, ownerOf) · purgeMovedFiles(deps, owners, until)
 * @usage
 *   const page = await filesPage(deps, move, msg.body);              // the old home
 *   const counts = await pullFiles(deps, peer, move, ownerOf);       // the new home
 * @version-history
 *   v1.0.1 — 2026-12-23 — The content pipeline's own files (a kept text, a fingerprint's sections) are not
 *     taken over: only the pipeline writes them, and it makes them again here (security review portion 41).
 *   v1.0.0 — 2026-12-14 — Initial (federation phase 4, 4.2).
 */
import type { StorageFileRecord } from '../../storage/interface.js';
import type { PeerInfo } from '../federation.js';
import { logger } from '../../utils/logger.js';
import { writeStorageFile } from '../stored-files/write.js';
import { isPipelineFileKey } from '../content/own-files.js';
import type { MoveDeps } from './move-home.js';
import type { KeptBack, MoveIn, MoveOut } from './move-store.js';
import { sendMove } from './move-wire.js';

/** One page's bytes, under the move answer cap (move-wire.ts MOVE_ANSWER_MAX_BYTES) once in base64. */
export const FILE_PAGE_BYTES = 2 * 1024 * 1024;
const LIST_PAGE = 50;

interface FileCursor { source: number; after: string | null; key: string | null; offset: number }
interface FileSlice {
  owner: string; key: string; size: number; mime_type: string; visibility: string; tags: string[];
  created_at: string; start: number; data: string;
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0);

/** The old home: the next page of the moved person's files and their agents'. */
export async function filesPage(
  deps: Pick<MoveDeps, 'storage'>, m: MoveOut, body: Record<string, unknown>,
): Promise<{ files: FileSlice[]; next: FileCursor | null }> {
  const sources = [m.ghii, ...(m.agents ?? []).map(a => a.from)];
  const cur: FileCursor = { source: num(body.source), after: str(body.after) || null, key: str(body.key) || null, offset: num(body.offset) };
  const files: FileSlice[] = [];
  let bytes = 0;
  const slice = async (owner: string, f: StorageFileRecord, start: number): Promise<number> => {
    const length = Math.min(f.size - start, Math.max(1, FILE_PAGE_BYTES - bytes));
    const data = f.size === 0 ? Buffer.alloc(0) : await deps.storage.readStorageFileRange(owner, f.key, start, length);
    if (!data) return -1;
    files.push({
      owner, key: f.key, size: f.size, mime_type: f.mimeType, visibility: f.visibility, tags: f.tags ?? [],
      created_at: f.createdAt, start, data: data.toString('base64'),
    });
    bytes += data.length;
    return start + data.length;
  };
  while (cur.source < sources.length) {
    const owner = sources[cur.source]!;
    if (cur.key) {
      // A file that did not fit the last page whole: its next slice.
      const f = await deps.storage.getStorageFileMeta(owner, cur.key);
      const end = f ? await slice(owner, f, cur.offset) : -1;
      if (f && end >= 0 && end < f.size) return { files, next: { ...cur, offset: end } };
      cur.after = cur.key; cur.key = null; cur.offset = 0;
      if (bytes >= FILE_PAGE_BYTES) return { files, next: cur };
    }
    const list = await deps.storage.listStorageFilesPage(owner, { limit: LIST_PAGE, ...(cur.after ? { after: cur.after } : {}) });
    for (const f of list) {
      if (bytes >= FILE_PAGE_BYTES) return { files, next: { ...cur } };
      const end = await slice(owner, f, 0);
      if (end >= 0 && end < f.size) return { files, next: { source: cur.source, after: cur.after, key: f.key, offset: end } };
      cur.after = f.key;
    }
    if (list.length === LIST_PAGE) continue;
    cur.source += 1; cur.after = null;
  }
  return { files, next: null };
}

/** A file shared with a group or a workspace of the old home: those audiences are not on the new home. */
const levelHere = (v: string): StorageFileRecord['visibility'] => (v === 'public' ? 'public' : 'private');

/** The new home: take every page of files and write each file once it is whole. */
export async function pullFiles(
  deps: MoveDeps, peer: PeerInfo, move: MoveIn, ownerOf: ReadonlyMap<string, string>,
): Promise<{ files: number; refused: number; keptBack: KeptBack[] }> {
  let cursor: FileCursor | null = { source: 0, after: null, key: null, offset: 0 };
  let files = 0;
  let refused = 0;
  const keptBack: KeptBack[] = [];
  let open: { owner: string; key: string; size: number; parts: Buffer[]; got: number; slice: FileSlice } | null = null;
  const finish = async (): Promise<void> => {
    if (!open) return;
    const f = open;
    open = null;
    const owner = ownerOf.get(f.owner);
    if (!owner || f.got !== f.size) { refused++; keptBack.push({ owner: f.owner, key: f.key, kind: 'file' }); return; }
    // What the old home read from another file: this node makes its own when it reads that file.
    if (isPipelineFileKey(f.key)) return;
    const written = await writeStorageFile({ storage: deps.storage, config: deps.config }, owner, {
      key: f.key, data: Buffer.concat(f.parts), mimeType: f.slice.mime_type || 'application/octet-stream',
      visibility: levelHere(f.slice.visibility), tags: f.slice.tags.filter(t => typeof t === 'string').slice(0, 50),
    });
    if (written.ok) files++;
    else { refused++; keptBack.push({ owner: f.owner, key: f.key, kind: 'file' }); logger.warn('A moved file was not taken here', { person: move.ghii, key: f.key, code: written.code }); }
  };
  while (cursor) {
    const page = await sendMove(deps, peer, 'move-files', { request_id: move.request_id, person_id: move.person_id, ...cursor });
    if (!page.ok) throw new Error(`${page.code}: ${page.message}`);
    for (const s of (Array.isArray(page.data.files) ? page.data.files : []) as FileSlice[]) {
      const key = str(s.key);
      const owner = str(s.owner);
      const start = num(s.start);
      if (!open || open.key !== key || open.owner !== owner || start !== open.got) {
        await finish();
        if (start !== 0) { refused++; continue; }
        open = { owner, key, size: num(s.size), parts: [], got: 0, slice: s };
      }
      const data = Buffer.from(str(s.data), 'base64');
      open.parts.push(data);
      open.got += data.length;
      if (open.got >= open.size) await finish();
    }
    cursor = (page.data.next as FileCursor | null) ?? null;
  }
  await finish();
  return { files, refused, keptBack };
}

/** The old home: remove the files that moved, as they were at the confirmation. */
export async function purgeMovedFiles(deps: Pick<MoveDeps, 'storage'>, owners: readonly string[], until: number, keep: ReadonlySet<string> = new Set()): Promise<void> {
  for (const owner of owners) {
    let after: string | undefined;
    for (;;) {
      const list = await deps.storage.listStorageFilesPage(owner, { limit: LIST_PAGE * 4, ...(after ? { after } : {}) });
      for (const f of list) if (Date.parse(f.createdAt) <= until && !keep.has(`file ${owner} ${f.key}`)) await deps.storage.deleteStorageFile(owner, f.key);
      if (list.length < LIST_PAGE * 4) break;
      after = list[list.length - 1]!.key;
    }
  }
}
