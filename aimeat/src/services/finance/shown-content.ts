/**
 * @file src/services/finance/shown-content.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The hash of what a person was shown before they approved a send. An agent may rewrite a
 *   reminder, a draft or a quote between the read and the press, so an approval that names only the id
 *   approves whatever stands there by then. The read answers the hash, the approval sends it back, and
 *   the send compares it with the content it is about to send.
 *
 *   The hash is over the content alone, with object keys sorted (utils/stable-json.ts), so it is the
 *   same on both databases. `kind` keeps the hash of one kind of document from fitting another.
 *   It is no secret and no signature: the caller is already allowed to send, and a send that names no
 *   hash works as before.
 * @structure shownContentHash · sameAsShown
 * @usage
 *   const textHash = shownContentHash('payment-reminder', { subject, message, to });
 *   if (!sameAsShown(textHash, req.body.text_hash)) throw new FinanceError('REMINDER_CHANGED', 409, …);
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 43, F-43cc347b92).
 */
import { createHash } from 'node:crypto';
import { stableStringify } from '../../utils/stable-json.js';

/** The hash of one document's content as it is shown, 64 hex characters. */
export function shownContentHash(kind: string, content: unknown): string {
  return createHash('sha256').update(`${kind}\n${stableStringify(content)}`, 'utf8').digest('hex');
}

/** Whether the content is the one the caller was shown. True when the caller names no hash. */
export function sameAsShown(hash: string, shown: string | undefined): boolean {
  return shown === undefined || shown === hash;
}
