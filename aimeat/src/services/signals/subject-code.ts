/**
 * @file src/services/signals/subject-code.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The keyed code that says this node put a subject into a tracking address itself.
 *
 *   A tracking address is public: every recipient of a message holds one. The subject in it is any
 *   text the request carries, and one month record keeps at most MAX_SUBJECTS_PER_MONTH of them, so
 *   a request that makes subjects up can take the places of the real recipients. The node therefore
 *   adds this code to the image address it writes into a message, and a subject with a valid code
 *   keeps its place in the record (signal-service.ts, takeSubjectPlace).
 *
 *   The code covers the owner, the stream and the subject, so it is worth nothing on another stream
 *   or for another subject. A hit without one is counted exactly as before.
 * @structure SUBJECT_CODE_PARAM · normalSubject · subjectCode · isSubjectCode
 * @usage const code = await subjectCode(ownerGhii, streamId, subject);  // `&k=<code>` in the address
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 37, F-80ac8a1145).
 */
import { timingSafeEqual } from 'node:crypto';
import { getNodeCryptoKeys } from '../../auth/jwt.js';
import { nodeMac } from '../../auth/node-signer.js';
import { MAX_SUBJECT_LEN } from '../../models/signal-schemas.js';

/** The query field of the image address that carries the code. */
export const SUBJECT_CODE_PARAM = 'k';

/** The subject as the month record keys it, so the code is made and checked over the same text. */
export function normalSubject(raw: string): string {
  return raw.trim().slice(0, MAX_SUBJECT_LEN);
}

/** The code for one subject of one stream, or null when the node key gives no MAC key. */
export async function subjectCode(ownerGhii: string, streamId: string, subject: string): Promise<string | null> {
  return nodeMac('signal-subject', `${ownerGhii}\n${streamId}\n${normalSubject(subject)}`, getNodeCryptoKeys().privateKey);
}

/** Whether `code` is the one this node made for that subject of that stream. */
export async function isSubjectCode(
  ownerGhii: string, streamId: string, subject: string, code: string,
): Promise<boolean> {
  const expected = await subjectCode(ownerGhii, streamId, subject);
  if (!expected) return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(code);
  return a.length === b.length && timingSafeEqual(a, b);
}
