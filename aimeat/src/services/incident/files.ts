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
 *   - the node keeps at most FILES_NODE_BYTES in all, until an operator deletes an incident.
 *   The incident itself is always recorded, with the file's size and SHA-256 and the reason when the
 *   file was not kept.
 * @structure keepIncidentFile · isZip · NotKept · FILES_PER_PERSON_A_DAY · FILES_NODE_BYTES ·
 *   SECURITY_QUARANTINE_PREFIX
 * @usage const f = await keepIncidentFile(storage, securityOwner(nodeId), id, actorGhii, body);
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 45, F-be8aec3479). The write of the file moved
 *     here from security-incident.ts.
 */
import { createHash } from 'node:crypto';
import type { Storage } from '../../storage/interface.js';
import { ownerGhiiOf } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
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
  const person = ownerGhiiOf(actor);
  let counted = false;
  try {
    if ((await storage.sumStorageBytesForOwners([owner])).bytes + data.length > FILES_NODE_BYTES) return no('node_limit');
    // The place is taken before the write, so uploads refused at the same moment do not all fit.
    const now = Date.now();
    const { count } = await perPerson.bump(person, { windowMs: DAY_MS, now, staleBefore: now });
    counted = true;
    if (count > FILES_PER_PERSON_A_DAY) return no('person_limit');
    const key = `${SECURITY_QUARANTINE_PREFIX}${id}`;
    await storage.createStorageFile({
      key, ownerGaii: owner, visibility: 'private', mimeType: 'application/zip', size: data.length, data, createdAt: new Date(now).toISOString(),
    });
    return { key, sha256 };
  } catch (err) {
    logger.warn('incident: the refused upload could not be kept; the incident is recorded without it', { id, error: String(err) });
    if (counted) await perPerson.release(person).catch((e: unknown) => logger.debug('incident: a place in the daily count was not given back', { error: String(e) }));
    return no('store_error');
  }
}
