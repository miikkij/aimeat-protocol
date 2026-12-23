/**
 * @file src/services/incident/files.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The refused upload an incident keeps for the operator to look at, and how much of it the
 *   node keeps. The file is stored under the node's own system owner, which has no storage quota, so
 *   the bound is here (security review portion 45, F-be8aec3479):
 *   - only a ZIP archive is kept: a body that is not one shows an operator nothing its size and its
 *     SHA-256 do not;
 *   - an account's refused uploads are kept at most FILES_PER_PERSON_A_DAY times in a day, their
 *     agents counted with them;
 *   - the node keeps at most FILES_NODE_BYTES in all, until an operator deletes an incident. A process keeps
 *     one file at a time. The total is read before the write and again after it, and a file that went over
 *     it because another process stored one meanwhile is removed again. Two processes that take the last
 *     free bytes at the same moment can both go without; below the total every file is kept.
 *   The incident itself is always recorded, with the file's size and SHA-256 and the reason when the
 *   file was not kept.
 * @structure keepIncidentFile · isZip · NotKept · FILES_PER_PERSON_A_DAY · FILES_NODE_BYTES ·
 *   SECURITY_QUARANTINE_PREFIX
 * @usage const f = await keepIncidentFile(storage, securityOwner(nodeId), id, actorGhii, body);
 * @version-history
 *   v1.0.3 — 2026-12-23 — One file at a time in a process, and the total read again after the write in place
 *     of a record of claims, which lost files below the total (change-prover, round 4).
 *   v1.0.2 — 2026-12-23 — The claims of one process take turns, so uploads refused at the same moment do
 *     not lose their file to each other below the total (change-prover, round 2).
 *   v1.0.1 — 2026-12-23 — The node's total holds for uploads refused at the same moment (change-prover,
 *     security review portion 45).
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 45, F-be8aec3479). The write of the file moved
 *     here from security-incident.ts.
 */
import { createHash } from 'node:crypto';
import type { Storage } from '../../storage/interface.js';
import { ownerGhiiOf } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
import { serialByKey } from '../../utils/serial-by-key.js';
import { windowCounter } from '../ephemeral-claims.js';

export const SECURITY_QUARANTINE_PREFIX = 'security.quarantine.';

/** The largest file kept: a multi-gigabyte archive is recorded and not stored. */
const FILE_MAX_BYTES = 10 * 1024 * 1024;
/** Refused uploads of one account that are kept in a day. Somebody whose own archive is refused tries
 *  it once or twice; the later ones are recorded without the file. */
export const FILES_PER_PERSON_A_DAY = 3;
/** What the node keeps in all: ten files of the largest size. */
export const FILES_NODE_BYTES = 100 * 1024 * 1024;
const DAY_MS = 24 * 60 * 60 * 1000;

const perPerson = windowCounter('incident-file');

/** Why an incident has no file: the words of its `file_not_kept`. `erased` is written by the account erasure. */
export type NotKept = 'not_zip' | 'too_large' | 'person_limit' | 'node_limit' | 'store_error' | 'erased';

export interface IncidentFile {
  /** The storage key of the kept file, or null. */
  key: string | null;
  sha256: string;
  notKept?: NotKept;
}

const LOCAL_HEADER = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
const END_OF_DIRECTORY = Buffer.from([0x50, 0x4b, 0x05, 0x06]);
/** An archive's end record stands within its last 22 bytes and a comment of at most 65 535. */
const END_WITHIN = 22 + 65_535;

/**
 * Whether the bytes are a ZIP archive, whole or damaged: they start as one, or hold the record every
 * archive ends with where a reader looks for it (an archive with something put in front of it).
 */
export function isZip(data: Buffer): boolean {
  return data.subarray(0, 4).equals(LOCAL_HEADER) || data.subarray(Math.max(0, data.length - END_WITHIN)).includes(END_OF_DIRECTORY);
}

/** Whether what the node keeps, with `more` bytes beside it, is within the total. */
const fitsOnNode = async (storage: Storage, owner: string, more = 0): Promise<boolean> =>
  (await storage.sumStorageBytesForOwners([owner])).bytes + more <= FILES_NODE_BYTES;

/**
 * Keep the refused upload of incident `id` under the system owner, when the bounds above let it.
 * Never throws: an incident is recorded with or without its file. The caller removes the file again
 * when it could not write the incident that names it.
 */
export async function keepIncidentFile(storage: Storage, owner: string, id: string, actor: string, data: Buffer): Promise<IncidentFile> {
  const sha256 = createHash('sha256').update(data).digest('hex');
  const no = (notKept: NotKept): IncidentFile => ({ key: null, sha256, notKept });
  if (data.length > FILE_MAX_BYTES) return no('too_large');
  if (!isZip(data)) return no('not_zip');
  return serialByKey(`incident-file ${owner}`, () => keepOne(storage, owner, id, ownerGhiiOf(actor), data, sha256));
}

/** The file of one incident: its place in the person's day, its place on the node, and the write. */
async function keepOne(storage: Storage, owner: string, id: string, person: string, data: Buffer, sha256: string): Promise<IncidentFile> {
  const no = (notKept: NotKept): IncidentFile => ({ key: null, sha256, notKept });
  let counted = false;
  const giveBack = () => perPerson.release(person)
    .catch((e: unknown) => logger.debug('incident: a place in the daily count was not given back', { error: String(e) }));
  try {
    // The place is taken before the write: another process can keep a file of the same person now.
    const now = Date.now();
    const { count } = await perPerson.bump(person, { windowMs: DAY_MS, now, staleBefore: now });
    counted = true;
    if (count > FILES_PER_PERSON_A_DAY) return no('person_limit');
    if (!await fitsOnNode(storage, owner, data.length)) { await giveBack(); return no('node_limit'); }
    const key = `${SECURITY_QUARANTINE_PREFIX}${id}`;
    await storage.createStorageFile({
      key, ownerGaii: owner, visibility: 'private', mimeType: 'application/zip', size: data.length, data, createdAt: new Date(now).toISOString(),
    });
    if (await keptWithinTotal(storage, owner, key)) return { key, sha256 };
    await giveBack();
    return no('node_limit');
  } catch (err) {
    logger.warn('incident: the refused upload could not be kept; the incident is recorded without it', { id, error: String(err) });
    if (counted) await giveBack();
    return no('store_error');
  }
}

/**
 * Whether the file just stored stays: the total still holds, or the file could not be read against it or
 * removed, and then the incident names it, so an operator can delete it.
 */
async function keptWithinTotal(storage: Storage, owner: string, key: string): Promise<boolean> {
  try {
    if (await fitsOnNode(storage, owner)) return true;
    await storage.deleteStorageFile(owner, key);
    return false;
  } catch (err) {
    logger.warn('incident: a kept file could not be held to the total', { key, error: String(err) });
    return true;
  }
}
