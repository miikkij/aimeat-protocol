/**
 * @file src/services/folder-share/internal/file-index.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which file of a list has this id? An id is a hash of the folder and the path
 *   (../contract.ts fileIdOf), so finding one means the hash of every path. A list never changes, a new
 *   version is a new list, so its hashes are computed once and kept beside it, at the joined AIMEAT and
 *   at the home computer. Eight bytes a file, in the order of the list.
 * @structure FileIndex · indexOf(folder, files) · indexNow(folder, files) · placeIn(index, id)
 * @usage const at = placeIn(await indexOf(folder, files), id); // -1 when no file has it
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (security review, portion 90).
 */
import { loopTurns } from '../../../utils/loop-turns.js';
import { FILE_ID_RE, fileIdOf, type FileEntry } from '../contract.js';

export type FileIndex = BigUint64Array;

/** Paths whose ids are computed before the event loop has its turn. */
const TURN = 1000;

// process-local: the ids of the lists that are in memory; one goes with its list. The list is the source.
const known = new WeakMap<readonly FileEntry[], FileIndex>();
const making = new WeakMap<readonly FileEntry[], Promise<FileIndex>>();

const asNumber = (id: string): bigint => BigInt(`0x${id}`);

/** The ids of a list, computed in parts the first time. */
export async function indexOf(folder: string, files: readonly FileEntry[]): Promise<FileIndex> {
  const has = known.get(files) ?? making.get(files);
  if (has) return has;
  const work = (async () => {
    const index = new BigUint64Array(files.length);
    const turn = loopTurns(TURN);
    for (const [i, f] of files.entries()) {
      index[i] = asNumber(fileIdOf(folder, f.p));
      if (turn.due(1)) await turn.take();
    }
    known.set(files, index);
    return index;
  })();
  making.set(files, work);
  return work;
}

/** The same in one run, for a caller that cannot wait. */
export function indexNow(folder: string, files: readonly FileEntry[]): FileIndex {
  const has = known.get(files);
  if (has) return has;
  const index = BigUint64Array.from(files, f => asNumber(fileIdOf(folder, f.p)));
  known.set(files, index);
  return index;
}

/** The place of the file in the list, or -1. */
export const placeIn = (index: FileIndex, id: string): number => (FILE_ID_RE.test(id) ? index.indexOf(asNumber(id)) : -1);
