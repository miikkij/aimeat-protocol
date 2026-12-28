/**
 * @file src/services/identity/internal/move-files.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The files of a home move (federation phase 4, 4.2): the person's stored files and
 *   their agents' move with the records, apps stay on the old home (decision of 2026-12-14). Both
 *   sides are here. The old home answers a page of files (filesPage): whole files while the page
 *   is under FILE_PAGE_BYTES, and a larger file in slices across pages. The new home takes the pages
 *   in turn (pullFiles) and writes each file once its last slice arrived, through writeStorageFile,
 *   so the new home's own limits hold: the per-file ceiling and the account's storage quota. A file
 *   the new home refuses is counted, never retried, and one whose key it holds already is not
 *   written over: both stay at the old home, named with the reason. A file shared with a group or a workspace of the
 *   old home is stored private: those audiences do not exist on the new home. The old home removes
 *   the files that moved with the records (move-home.ts purgeMoved, purgeMovedFiles here).
 *
 *   A file only a workspace or an organism reads is that place's: it is not sent and not removed. A
 *   file of the person's own that a shared place's record shows moves, and the old copy stays there.
 * @structure FILE_PAGE_BYTES · filesPage(deps, move, body) · pageBudget(principals, quotaMb) · quotaForMove(deps, move, which) · pullFiles(deps, peer, move, ownerOf) ·
 *   staysOf(page) · purgeMovedFiles(deps, owners, until, keep, inUse)
 * @usage
 *   const page = await filesPage(deps, move, msg.body);              // the old home
 *   const counts = await pullFiles(deps, peer, move, ownerOf);       // the new home
 * @version-history
 *   2026-12-28 — The bound on the pages counts from the account's own quota when the operator gave it a
 *     larger one (quotaForMove; security review portion 87).
 *   2026-12-25 — A file that is at the new home already under that key stays, and the moved one is named with
 *     its reason (security review, decisions of portions 53 and 54).
 *   2026-12-25 — No file is left for an account that was erased during the copy (security review portion 53, change-prover).
 *   2026-12-24 — A file is sized before its slices are kept, the pages come to an end (pageBudget), and a shared
 *     place's files stay at the old home (security review portion 53).
 *   v1.0.1 — 2026-12-23 — The content pipeline's own files (a kept text, a fingerprint's sections) are not
 *     taken over: only the pipeline writes them, and it makes them again here (security review portion 41).
 *   v1.0.0 — 2026-12-14 — Initial (federation phase 4, 4.2).
 */
import type { StorageFileRecord } from '../../../storage/interface.js';
import type { PeerInfo } from '../../federation.js';
import { logger } from '../../../utils/logger.js';
import { writeStorageFile } from '../../stored-files/write.js';
import { isPipelineFileKey } from '../../stored-files/own-files.js';
import { closedNodeLevel } from '../../closed-node-level.js';
import { limitsFor } from '../../quota-record/own-limits.js';
import { NOT_MOVED_SHOWN, assertMoving, type MoveDeps, type MoveIn, type MoveOut, type NotMoved } from '../../identity-record/move-store.js';
import { fileStays } from './moved-record.js';
import { sendMove } from '../../identity-record/move-wire.js';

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
): Promise<{ files: FileSlice[]; stays: NotMoved[]; next: FileCursor | null }> {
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
  // The files of a workspace or an organism stay with it (moved-record.ts fileStays); the person reads which.
  const stays: NotMoved[] = [];
  while (cur.source < sources.length) {
    const owner = sources[cur.source]!;
    if (cur.key) {
      // A file that did not fit the last page whole: its next slice.
      const f = await deps.storage.getStorageFileMeta(owner, cur.key);
      const end = f && !fileStays(f) ? await slice(owner, f, cur.offset) : -1;
      if (f && end >= 0 && end < f.size) return { files, stays, next: { ...cur, offset: end } };
      cur.after = cur.key; cur.key = null; cur.offset = 0;
      if (bytes >= FILE_PAGE_BYTES) return { files, stays, next: cur };
    }
    const list = await deps.storage.listStorageFilesPage(owner, { limit: LIST_PAGE, ...(cur.after ? { after: cur.after } : {}) });
    for (const f of list) {
      if (bytes >= FILE_PAGE_BYTES) return { files, stays, next: { ...cur } };
      if (fileStays(f)) stays.push({ owner, key: f.key, kind: 'file', why: 'place' });
      else {
        const end = await slice(owner, f, 0);
        if (end >= 0 && end < f.size) return { files, stays, next: { source: cur.source, after: cur.after, key: f.key, offset: end } };
      }
      cur.after = f.key;
    }
    if (list.length === LIST_PAGE) continue;
    cur.source += 1; cur.after = null;
  }
  return { files, stays, next: null };
}

/** A file shared with a group or a workspace of the old home: those audiences are not on the new home. */
const levelHere = (config: MoveDeps['config'], v: string): StorageFileRecord['visibility'] => (v === 'public' ? closedNodeLevel(config, 'public' as const, 'members' as const).level : 'private');

/** The least a page counts for, so a run of pages that bring nothing comes to an end as well. */
const PAGE_FLOOR_BYTES = 4096;
const BUDGET_FLOOR_BYTES = 200 * 1024 * 1024;

/**
 * The new home's bound on the pages of a move, asked with the cursor before each page and with what
 * the page brought after it. The old home names the next cursor, so it could name them for ever: a
 * cursor that comes back ends the copy, and so does more than ten times what `principals` accounts of
 * this node may hold (`quotaMb` each), counting what is refused as well. An honest account is far
 * under it, also one that held more at its old home than it may here. A thrown error stops the copy,
 * and the old home keeps everything.
 */
export function pageBudget(principals: number, quotaMb: number): { ask(cursor: object): void; took(page: unknown): void } {
  const most = Math.max(BUDGET_FLOOR_BYTES, principals * quotaMb * 10 * 1024 * 1024);
  const seen = new Set<string>();
  let total = 0;
  return {
    ask(cursor) {
      const at = JSON.stringify(cursor);
      if (seen.has(at)) throw new Error('MOVE_PAGES: the old home sent the same page again, so the copy stopped. Everything is still there.');
      seen.add(at);
    },
    took(page) {
      total += Math.max(PAGE_FLOOR_BYTES, JSON.stringify(page).length);
      if (total > most) throw new Error('MOVE_TOO_LARGE: the old home sent far more than an account holds here, so the copy stopped. Everything is still there.');
    },
  };
}

/**
 * The quota pageBudget counts from: the number the operator gave the person's account here, and never
 * less than the node's, so an account that was given less still brings what fits it.
 */
export async function quotaForMove(deps: MoveDeps, move: MoveIn, which: 'memoryQuotaMb' | 'storageQuotaMb'): Promise<number> {
  return Math.max(deps.config[which], (await limitsFor(deps, move.ghii))[which]);
}

/** The new home: take every page of files and write each file once it is whole. */
export async function pullFiles(
  deps: MoveDeps, peer: PeerInfo, move: MoveIn, ownerOf: ReadonlyMap<string, string>, running: () => Promise<void> = async () => undefined,
): Promise<{ files: number; keptBack: NotMoved[]; stays: NotMoved[] }> {
  let cursor: FileCursor | null = { source: 0, after: null, key: null, offset: 0 };
  let files = 0;
  const largest = deps.config.storageMaxFileSizeMb * 1024 * 1024;
  const budget = pageBudget(ownerOf.size, await quotaForMove(deps, move, 'storageQuotaMb'));
  const refused = new Map<string, NotMoved>();
  const stays: NotMoved[] = [];
  const refuse = (owner: string, key: string, why: 'refused' | 'held' = 'refused'): void => { refused.set(`${owner} ${key}`, { owner, key, kind: 'file', why }); };
  let open: { owner: string; key: string; size: number; parts: Buffer[]; got: number; slice: FileSlice } | null = null;
  const finish = async (): Promise<void> => {
    if (!open) return;
    const f = open;
    open = null;
    const owner = ownerOf.get(f.owner);
    if (!owner || f.got !== f.size) { refuse(f.owner, f.key); return; }
    // What the old home read from another file: this node makes its own when it reads that file.
    if (isPipelineFileKey(f.key)) return;
    const data = Buffer.concat(f.parts);
    // A file of that key here already: the one here stays, and the one at the old home stays there,
    // as a record does. The same bytes are the file this copy took before it stopped and started again.
    // Asked right before the write, so a file the person stored while the slices came is found too.
    const here = await deps.storage.getStorageFileMeta(owner, f.key);
    if (here) {
      if (here.size === data.length && (await deps.storage.getStorageFile(owner, f.key))?.data?.equals(data)) files++;
      else refuse(f.owner, f.key, 'held');
      return;
    }
    const written = await writeStorageFile({ storage: deps.storage, config: deps.config }, owner, {
      key: f.key, data, mimeType: str(f.slice.mime_type) || 'application/octet-stream',
      visibility: levelHere(deps.config, str(f.slice.visibility)), tags: (Array.isArray(f.slice.tags) ? f.slice.tags : []).filter(t => typeof t === 'string').slice(0, 50),
    });
    if (written.ok) {
      await assertMoving(deps.storage, move, () => deps.storage.deleteStorageFile(owner, f.key));
      files++;
    } else { refuse(f.owner, f.key); logger.warn('A moved file was not taken here', { person: move.ghii, key: f.key, code: written.code }); }
  };
  while (cursor) {
    budget.ask(cursor);
    await running();
    const page = await sendMove(deps, peer, 'move-files', { request_id: move.request_id, person_id: move.person_id, ...cursor });
    if (!page.ok) throw new Error(`${page.code}: ${page.message}`);
    await assertMoving(deps.storage, move);
    budget.took(page.data);
    stays.push(...staysOf(page.data));
    for (const s of (Array.isArray(page.data.files) ? page.data.files : []) as FileSlice[]) {
      const key = str(s.key);
      const owner = str(s.owner);
      const start = num(s.start);
      const size = num(s.size);
      if (refused.has(`${owner} ${key}`)) continue;
      if (!open || open.key !== key || open.owner !== owner || start !== open.got) {
        await finish();
        // Sized before a slice of it is kept: a file this node does not take is never held in memory.
        if (start !== 0 || size > largest || !ownerOf.has(owner)) { refuse(owner, key); continue; }
        open = { owner, key, size, parts: [], got: 0, slice: s };
      }
      const raw = str(s.data);
      // Three bytes in every four characters: more than the file's own size is no part of it.
      if (open.got + Math.floor(raw.length / 4) * 3 > open.size + 3) { open = null; refuse(owner, key); continue; }
      const data = Buffer.from(raw, 'base64');
      open.parts.push(data);
      open.got += data.length;
      if (open.got >= open.size) await finish();
    }
    cursor = (page.data.next as FileCursor | null) ?? null;
  }
  await finish();
  return { files, keptBack: [...refused.values()], stays };
}

/** What the old home says stays there, from a page's answer (an older node says nothing). At most NOT_MOVED_SHOWN are kept of one page. */
export function staysOf(page: Record<string, unknown>): NotMoved[] {
  return (Array.isArray(page.stays) ? page.stays as Array<Record<string, unknown>> : []).slice(0, NOT_MOVED_SHOWN).flatMap(s => {
    const why = (['secret', 'place'] as const).find(w => w === s?.why);
    const key = str(s?.key).slice(0, 512);
    return why && key ? [{ owner: str(s.owner).slice(0, 300), key, kind: s.kind === 'file' ? 'file' as const : 'record' as const, why }] : [];
  });
}

/**
 * The old home: remove the files that moved, as they were at the confirmation. A file of a workspace
 * or an organism stays, and so does one `inUse` names: a shared place's records show it.
 */
export async function purgeMovedFiles(
  deps: Pick<MoveDeps, 'storage'>, owners: readonly string[], until: number, keep: ReadonlySet<string> = new Set(),
  inUse: (owner: string, key: string) => boolean = () => false,
): Promise<void> {
  for (const owner of owners) {
    let after: string | undefined;
    for (;;) {
      const list = await deps.storage.listStorageFilesPage(owner, { limit: LIST_PAGE * 4, ...(after ? { after } : {}) });
      for (const f of list) {
        if (Date.parse(f.createdAt) > until || keep.has(`file ${owner} ${f.key}`) || fileStays(f) || inUse(owner, f.key)) continue;
        await deps.storage.deleteStorageFile(owner, f.key);
      }
      if (list.length < LIST_PAGE * 4) break;
      after = list[list.length - 1]!.key;
    }
  }
}
