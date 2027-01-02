/**
 * @file src/services/node-backup/files.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The files whose bytes the node keeps in a file store of its own (a bucket or a
 *   container) instead of the database: into the backup, and back into the store after a restore.
 *
 *   A file store a PERSON connected is theirs: its bytes stay in their own storage, the restored
 *   database holds the connection as before, and the files are read from there again.
 *
 *   BACK INTO THE STORE. A restore puts the bytes beside the backups first, and the started node hands
 *   each file to its store. An object that is still there is left alone. A file whose store does not
 *   answer waits on the disk and is tried again at the next start, so no byte of a backup is dropped.
 *   A file that no row of the database names any more is not put back: the account it was of was erased again
 *   at the start (storage/backup/erased-accounts.ts), or the file was deleted since.
 *   A restore that fails takes away the files it put there, and only those: a file somebody removed
 *   after the backup must not go back into the store when the database did not go back.
 * @structure writeFiles · receiveFiles · waitingFiles · returnFiles
 * @usage await writeFiles(config, counts, sink);   // while the backup is made
 *   await returnFiles({ storage, config });          // after listen, at every start
 * @version-history
 *   v1.0.3 — 2027-01-02 — A waiting file that no row names goes away in place of into its store.
 *   v1.0.2 — 2026-12-26 — A large file goes back into its store in pieces. It was read whole into memory
 *     first, and a file over 2 GiB could not be read that way at all, so it waited on the disk for good.
 *   v1.0.1 — 2026-12-25 — A start only reads the backup folder. It made it, and a node that may not
 *     write there (the Docker image) did not start.
 *   v1.0.0 — 2026-12-24 — Initial: the node backup that holds everything and restores.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, rmdirSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { createHash, randomBytes } from 'node:crypto';
import { join } from 'node:path';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { PIECE_BYTES, putInPieces } from '../../storage/blob/blob-pieces.js';
import type { BlobStore } from '../../storage/blob/blob-types.js';
import { parseBlobRef } from '../../storage/blob/blob-types.js';
import type { BackupSink, DatabaseCounts, RecordAt } from '../../storage/backup/pg-backup.js';
import type { RestoreSource } from '../../storage/backup/pg-restore.js';
import { storeTargetOf } from '../file-store/file-store-resolver.js';
import { NODE_STORES_KEY } from '../file-store/node-file-stores.js';
import { FILE_STORE_PRINCIPAL } from '../file-store/owner-file-store.js';
import { writePrivateFile } from '../../utils/private-file.js';
import { logger } from '../../utils/logger.js';
import { backupDir, backupFolder } from './folder.js';

const PIECE = 8 * 1024 * 1024;
const FOLDER = 'files-to-return';

export const nodeStoresRecord = (nodeId: string): RecordAt => ({ owner: FILE_STORE_PRINCIPAL(nodeId), key: NODE_STORES_KEY });

/**
 * A storage that answers one record: the node's file stores, as the snapshot had them. The backup may
 * run from the command line with no node around it, and the resolver asks for nothing else of `node:` stores.
 */
function storageWith(record: unknown): Storage {
  return { getMemory: async () => (record === null ? null : { value: record }) } as unknown as Storage;
}

/** Write the bytes of every file in the node's own stores. A file whose object is gone is named, not skipped in silence. */
export async function writeFiles(config: AimeatConfig, counts: DatabaseCounts, sink: BackupSink, onFile: (done: number, of: number) => void): Promise<{ files: number; bytes: number; missing: string[] }> {
  const ctx = { config, storage: storageWith(counts.record) };
  const stores = new Map<string, BlobStore>();
  const missing: string[] = [];
  let files = 0;
  let bytes = 0;
  for (const [i, f] of counts.elsewhere.entries()) {
    onFile(i, counts.elsewhere.length);
    const at = parseBlobRef(f.ref);
    if (!at) continue;
    let store = stores.get(at.storeId);
    if (!store) {
      store = (await storeTargetOf(ctx, at.storeId))?.store;
      if (!store) throw new Error(`The file store ${at.storeId} holds ${counts.elsewhere.length} file(s) of this server and cannot be opened with the present settings. A backup without them would not be whole. Check the file store on the admin page, then make the backup again.`);
      stores.set(at.storeId, store);
    }
    let first = await store.getRange(at.objectKey, 0, PIECE);
    if (first === null) { missing.push(f.ref); continue; }
    await sink.entry({ t: 'file', ref: f.ref, type: f.type });
    let size = 0;
    while (first && first.length > 0) {
      await sink.bytes(first);
      size += first.length;
      if (first.length < PIECE) break;
      first = await store.getRange(at.objectKey, size, PIECE);
      if (first === null) throw new Error(`The file ${f.ref} was removed from its store while the backup read it. Make the backup again.`);
    }
    await sink.entry({ t: 'file-end', size });
    files++;
    bytes += size;
  }
  return { files, bytes, missing };
}

const nameOf = (ref: string) => createHash('sha256').update(ref).digest('hex').slice(0, 40);

/** The files of one restore on their way to the store. */
export interface ReceivedFiles {
  /** Put one file on the disk. */
  receive(entry: Record<string, unknown>, source: RestoreSource): Promise<void>;
  /** Every file is here: from now on the started node hands them to their store. */
  complete(): void;
  /** Take away what this restore received. */
  undo(): void;
}

/** Receive the files of a backup beside the backups. Each restore has names of its own, so a file that still waits from an earlier one is not touched. */
export function receiveFiles(config: Pick<AimeatConfig, 'backupDir'>): ReceivedFiles {
  const dir = join(backupDir(config), FOLDER);
  const run = randomBytes(4).toString('hex');
  const received: Array<{ path: string; about: string | null }> = [];
  return {
    async receive(entry, source) {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const ref = String(entry.ref);
      const file = { path: join(dir, `${nameOf(ref)}-${run}`), about: null as string | null };
      received.push(file);
      const fh = await open(file.path, 'w', 0o600);
      let size = 0;
      try {
        for (;;) {
          const f = await source.next();
          if (!f) throw new Error('a file of the backup is not whole');
          if (f.kind === 'entry') {
            if (f.value.t !== 'file-end' || f.value.size !== size) throw new Error('a file of the backup is not whole');
            break;
          }
          await fh.writeFile(f.data);
          size += f.data.length;
        }
      } finally { await fh.close(); }
      file.about = JSON.stringify({ ref, type: String(entry.type ?? 'application/octet-stream'), size });
    },
    // A file without its description is not handed to a store: the restore did not get this far.
    complete() { for (const f of received) if (f.about) writePrivateFile(`${f.path}.json`, f.about); },
    undo() {
      for (const f of received) for (const end of ['.json', '']) rmSync(f.path + end, { force: true });
      if (existsSync(dir) && readdirSync(dir).length === 0) rmdirSync(dir);
    },
  };
}

/** How many files wait for their store. */
export function waitingFiles(config: Pick<AimeatConfig, 'backupDir'>): number {
  const dir = join(backupFolder(config), FOLDER);
  return existsSync(dir) ? readdirSync(dir).filter(n => n.endsWith('.json')).length : 0;
}

/** Write one file of the disk to its store, a large one in pieces (storage/blob/blob-pieces.ts). */
async function putFile(store: BlobStore, key: string, path: string, it: { type: string; size: number }): Promise<void> {
  if (it.size > PIECE_BYTES) {
    const fh = await open(path, 'r');
    try {
      const read = async (start: number, length: number) => {
        const piece = Buffer.alloc(length);
        let got = 0;
        while (got < length) {
          const { bytesRead } = await fh.read(piece, got, length - got, start + got);
          if (bytesRead === 0) break;
          got += bytesRead;
        }
        return piece.subarray(0, got);
      };
      if (await putInPieces(store, key, { size: it.size, read }, it.type)) return;
    } finally { await fh.close(); }
  }
  await store.put(key, readFileSync(path), it.type);
}

/** Hand every waiting file to its store. Answers how many went back and how many still wait. */
export async function returnFiles(ctx: { storage: Storage; config: AimeatConfig }): Promise<{ returned: number; waiting: number }> {
  const dir = join(backupFolder(ctx.config), FOLDER);
  if (!existsSync(dir)) return { returned: 0, waiting: 0 };
  let returned = 0;
  let waiting = 0;
  for (const name of readdirSync(dir).filter(n => n.endsWith('.json'))) {
    const path = join(dir, name.slice(0, -'.json'.length));
    try {
      const it = JSON.parse(readFileSync(join(dir, name), 'utf8')) as { ref: string; type: string; size: number };
      const at = parseBlobRef(it.ref);
      if (at && !(await ctx.storage.storageFileBlobRefsIn([it.ref])).length) {
        rmSync(path, { force: true });
        rmSync(join(dir, name), { force: true });
        continue;
      }
      const store = at && (await storeTargetOf(ctx, at.storeId))?.store;
      if (!at || !store) throw new Error(`the file store ${at?.storeId ?? it.ref} is not connected`);
      const there = await store.getRange(at.objectKey, Math.max(0, it.size - 1), 1);
      // An object of another size under the name is not this file; an empty file has no last byte to ask.
      if (!there || (it.size > 0 && there.length !== 1)) await putFile(store, at.objectKey, path, it);
      rmSync(path, { force: true });
      rmSync(join(dir, name), { force: true });
      returned++;
    } catch (err) {
      waiting++;
      if (waiting === 1) logger.error('node restore: a file of the restored backup could not be put back into its file store. It waits in the backup folder and is tried again at the next start', { folder: dir, error: String(err) });
    }
  }
  // What is left has no description: a restore that was stopped in the middle wrote it.
  if (waiting === 0) rmSync(dir, { recursive: true, force: true });
  if (returned > 0) logger.info(`node restore: ${returned} file(s) are in their file store again`);
  return { returned, waiting };
}
