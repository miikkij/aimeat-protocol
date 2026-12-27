/**
 * @file src/services/incident/more-refused.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One notice that counts an account's refused uploads after the first ones of a day (security
 *   review portion 72, item 6; Jouni, 2026-12-27). Every refused upload had a notice of its own, so one
 *   account could fill the Security page and push the other notices out of its list. The first
 *   NOTICES_PER_PERSON_A_DAY keep a notice each, and so does every upload whose file is kept. The rest of
 *   the day is one notice: how many, and the last one's code, time, size and SHA-256. The log has each.
 *
 *   ONE NOTICE FROM EVERY PROCESS. The record's key is a keyed hash of the account, the time it was
 *   registered and the day, so two processes that count at the same moment write the same record, each on
 *   the version it read. The key of the hash is the node's own (pseudonymKey), so an id does not say whose
 *   it was after an erasure has renamed the notice, and a later holder of the name has another one.
 *
 *   WHAT THE OPERATOR DID STAYS DONE. A notice the operator deleted is made again with the next refusal and
 *   counts from one. A resolved one keeps counting and opens again each time the count doubles.
 *
 *   A leaf: it imports nothing of security-incident.ts, which calls it.
 * @structure NOTICES_PER_PERSON_A_DAY · MORE_REFUSED · ownNoticeToday(person) · countRefused(storage, in)
 * @usage const day = await ownNoticeToday(person); if (!day.own) await countRefused(storage, { … });
 * @version-history
 *   v1.0.0 — 2026-12-27 — Initial (security review portion 72, item 6).
 */
import { createHmac } from 'node:crypto';
import type { Storage } from '../../storage/interface.js';
import type { SecurityIncidentValue } from '../security-incident.js';
import { logger } from '../../utils/logger.js';
import { windowCounter } from '../ephemeral-claims.js';
import { updateMemoryRecord } from '../record-cas.js';
import type { IncidentFile } from './files.js';

/** Refused uploads of one account that have a notice each in a day, its agents counted with it. */
export const NOTICES_PER_PERSON_A_DAY = 3;
/** The code of the notice that counts the rest. */
export const MORE_REFUSED = 'MORE_REFUSED';
const DAY_MS = 24 * 60 * 60 * 1000;

const perPerson = windowCounter('incident-notice');

/** Whether this refused upload of `person` (a full identity) is one of the day's first; `dayStart` begins the day it counts in. */
export async function ownNoticeToday(person: string): Promise<{ own: boolean; dayStart: string }> {
  const now = Date.now();
  try {
    const { count, expiresAt } = await perPerson.bump(person, { windowMs: DAY_MS, now, staleBefore: now });
    return { own: count <= NOTICES_PER_PERSON_A_DAY, dayStart: new Date(expiresAt - DAY_MS).toISOString() };
  } catch (err) {
    logger.warn('incident: the refused uploads of the day were not counted; this one has a notice of its own', { error: String(err) });
    return { own: true, dayStart: new Date(now).toISOString() };
  }
}

export interface RefusedUpload {
  /** The server's own key, so the notice's address does not tell whose it is. */
  serverKey: () => Promise<Buffer>;
  /** The system owner the incidents stand under, and the start of their keys. */
  owner: string;
  prefix: string;
  /** Whose upload it was: the person's full identity. */
  person: string;
  /** When the account was registered; empty when it is not one of this node's or was not read. */
  since: string;
  dayStart: string;
  type: string;
  code: string;
  source: string;
  size: number;
  file: IncidentFile;
}

/** The sentence for the log and an AI; the Security page says it in the reader's language with `params`. */
const detailOf = (n: number, up: RefusedUpload, now: string): string =>
  `${n} more refused ${n === 1 ? 'upload' : 'uploads'} of this account since ${up.dayStart}, after the first ${NOTICES_PER_PERSON_A_DAY}, `
  + `which have a notice each. The last one: ${up.code} at ${now}, ${up.size} bytes, SHA-256 ${up.file.sha256}. The server's log has each of them.`;

/**
 * Count one refused upload on the account's notice of the day. Answers the notice's id and key, and
 * whether this call made it. Null when it could not be written, and then the caller records the upload
 * as a notice of its own, so none is lost.
 */
export async function countRefused(storage: Storage, up: RefusedUpload): Promise<{ id: string; key: string; made: boolean } | null> {
  try {
    const hash = createHmac('sha256', await up.serverKey())
      .update(['incident-more', up.person, up.since, up.dayStart].join('\u0000')).digest('hex');
    // The form every incident's id has.
    const id = [hash.slice(0, 8), hash.slice(8, 12), hash.slice(12, 16), hash.slice(16, 20), hash.slice(20, 32)].join('-');
    const key = `${up.prefix}${up.dayStart}.${id.slice(0, 8)}`;
    let made = false;
    await updateMemoryRecord(storage, up.owner, key, rec => {
      const now = new Date().toISOString();
      const cur = (rec?.value as SecurityIncidentValue | undefined) ?? null;
      const count = Number(cur?.params?.count ?? 0) + 1;
      made = !cur;
      const last = {
        code: MORE_REFUSED, detail: detailOf(count, up, now), source: up.source, size_bytes: up.size, sha256: up.file.sha256,
        ...(up.file.notKept ? { file_not_kept: up.file.notKept } : {}),
        params: { count: String(count), limit: String(NOTICES_PER_PERSON_A_DAY) },
      };
      if (!cur) {
        const value: SecurityIncidentValue = { id, type: up.type, actor: up.person, actor_name: '', quarantine_key: null, status: 'open', createdAt: now, ...last };
        return { value, tags: ['security'] };
      }
      // The operator resolved it and it goes on: it opens again as the count doubles, not on each one.
      const opens = cur.status !== 'open' && Number.isInteger(Math.log2(count));
      return { value: { ...cur, ...last, ...(opens ? { status: 'open', resolvedAt: undefined, resolvedBy: undefined } : {}) } };
    });
    logger.warn('incident: one more refused upload of an account, counted on its notice of the day', {
      id, code: up.code, source: up.source, size: up.size, sha256: up.file.sha256,
    });
    return { id, key, made };
  } catch (err) {
    logger.warn('incident: a refused upload could not be counted; it has a notice of its own', { error: String(err) });
    return null;
  }
}
