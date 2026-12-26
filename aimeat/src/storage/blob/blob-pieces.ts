/**
 * @file src/storage/blob/blob-pieces.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Writes one object to a store in pieces, so a file of several gigabytes never lies whole
 *   in the node's memory: a piece is read from the source, written to the store, and dropped before
 *   the next one is read. A move between stores (file-store-wrap.ts) and the files a restored backup
 *   brings back (services/node-backup/files.ts) use it.
 *
 *   NOTHING IS THERE UNTIL EVERYTHING IS. The pieces become an object only with the last request (S3's
 *   CompleteMultipartUpload, Azure's Put Block List), and the store is then asked for the object's
 *   size. Any error before that point aborts the upload, which removes the pieces, and is thrown.
 *
 *   THE SOURCE KEEPS ITS WORD. It said how many bytes there are: a piece of another length than was
 *   asked for, or a byte after the last one, is refused (SIZE_MISMATCH).
 *
 *   WHEN THE PROCESS STOPS IN THE MIDDLE. Nobody aborts the upload then. On S3 the pieces are billed
 *   until they are removed: the daily sweep aborts the uploads in the node's own folder that are older
 *   than a day (services/file-store/file-store-sweep.ts). Azure removes blocks that no block list
 *   committed after a week, by itself. An upload is therefore never older than PIECES_MAX_MS plus one
 *   piece, so the sweep takes no upload that still runs. S3 also dates the finished object by the
 *   moment the upload began, which the sweep's rule for objects of a day needs in the same way.
 * @structure PIECE_BYTES · PIECES_MAX_MS · PieceSource · putInPieces
 * @usage const written = await putInPieces(store, key, { size, read }, 'video/mp4');   // false: no pieces here
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (a file moves between stores in pieces).
 */
import { BlobStoreError, type BlobStore } from './blob-types.js';
import { logger } from '../../utils/logger.js';

/**
 * One piece, and the largest file that is still read and written whole: a file of this size would be
 * one piece anyway. S3 takes 5 MiB to 5 GiB a part and at most 10 000 parts, so 16 MiB holds 156 GiB,
 * far over the 5 GiB a file here may have.
 */
export const PIECE_BYTES = 16 * 1024 * 1024;

/** How long one upload in pieces may take. Half a day, so it has ended when the sweep looks for
 *  uploads that are a day old. */
export const PIECES_MAX_MS = 12 * 60 * 60 * 1000;

/** The bytes of one object: how many there are, and any part of them. */
export interface PieceSource {
  size: number;
  /** `length` bytes from `start`; shorter at the end, empty past it, null when there is no source any more. */
  read(start: number, length: number): Promise<Buffer | null>;
}

function sizeMismatch(size: number, found: string): BlobStoreError {
  return new BlobStoreError(`The file was said to have ${size} bytes, but ${found}. Nothing was moved.`, 0, 'SIZE_MISMATCH');
}

/**
 * Write `source` to `store` under `key` in pieces of PIECE_BYTES. Answers false, with nothing written,
 * when the store cannot take pieces; the caller then writes the object whole. `onPiece` sees each piece
 * in order. When this throws, nothing is left at the target, or the log says what is.
 */
export async function putInPieces(
  store: BlobStore, key: string, source: PieceSource, contentType: string, onPiece?: (piece: Buffer) => void,
): Promise<boolean> {
  const upload = await store.startPieces?.(key, contentType);
  if (!upload) return false;
  const endAt = Date.now() + PIECES_MAX_MS;
  try {
    for (let at = 0; at < source.size; at += PIECE_BYTES) {
      if (Date.now() >= endAt) throw new BlobStoreError(`Writing an object of ${source.size} bytes to ${store.describe()} took more than ${PIECES_MAX_MS / 3_600_000} hours, so it was stopped`, 0, 'TOO_SLOW');
      const want = Math.min(PIECE_BYTES, source.size - at);
      const piece = await source.read(at, want);
      if (piece?.length !== want) throw sizeMismatch(source.size, piece ? `they ended at byte ${at + piece.length}` : 'they were gone before the end');
      onPiece?.(piece);
      await upload.put(piece);
    }
    if ((await source.read(source.size, 1))?.length) throw sizeMismatch(source.size, 'there are more');
    await upload.complete();
    const there = store.head ? await store.head(key) : { size: source.size };
    if (there?.size !== source.size) throw sizeMismatch(source.size, `${store.describe()} holds ${there?.size ?? 'none'} of them after the last piece`);
  } catch (err) {
    await upload.abort().catch((e: unknown) => logger.warn('file store: an upload that did not finish could not be aborted. On S3 its pieces are billed until the daily sweep aborts it, for which the key needs the right to list and abort multipart uploads', {
      where: store.describe(), objectKey: key, error: e instanceof Error ? e.message : String(e),
    }));
    throw err;
  }
  return true;
}
