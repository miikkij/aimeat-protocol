/**
 * @file src/services/docsign/email-party.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The identity of a signing request's email party (a party with no account on this
 *   node) and its masked form for the public lookup. Moved out of records.ts unchanged, for the
 *   file-length limit; records.ts exports both names as before.
 * @structure emailIdentity · maskEmailSigner
 * @usage import { emailIdentity, maskEmailSigner } from './email-party.js';
 * @version-history
 *   2026-12-05 — Initial: moved from records.ts (max-file-lines).
 */

/** The identity of an email party. */
export const emailIdentity = (email: string): string => `email:${email.trim().toLowerCase()}`;

/** `email:bob@example.com` as `email:b***@example.com`; any other signer as it is. */
export function maskEmailSigner(signer: string): string {
  if (!signer.startsWith('email:')) return signer;
  const at = signer.lastIndexOf('@');
  return at > 6 ? `email:${signer.slice(6, 7)}***${signer.slice(at)}` : 'email:***';
}
