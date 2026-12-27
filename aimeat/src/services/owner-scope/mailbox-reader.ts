/**
 * @file src/services/owner-scope/mailbox-reader.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who may read an owner's mailbox: the one decision, with no read in it, so that a module
 *   the mailbox reads themselves import may ask it too (services/notifications/withheld.ts asks it for
 *   the notices that quote a message). services/owner/mailbox-reads.ts holds the reads and why there are
 *   three readers, and exports these names as before.
 * @structure MESSAGES_READ_AS_OWNER_SCOPE · MailboxPrincipal · MailboxReaderKind · MailboxReader ·
 *   mailboxReaderOf
 * @usage const reader = mailboxReaderOf(req.auth!, config.nodeId); if (!reader) → 403
 * @version-history
 *   v1.0.0 — 2026-12-22 — Moved from mailbox-reads.ts, unchanged (security review portion 32, F-70a23f8c4b).
 */
import { scopeIsCovered } from '../../utils/scope-coverage.js';
import { isForeignPrincipal } from '../../utils/gaii.js';

/**
 * Read the owner's mailbox as the owner. Outside every wildcard (utils/scope-coverage.ts): "Full
 * access" is one click, and nobody clicking it is deciding that an agent may read every conversation
 * they have.
 */
export const MESSAGES_READ_AS_OWNER_SCOPE = 'messages:read-as-owner';

/** What a principal's session says, and only the fields this decision reads. */
export interface MailboxPrincipal {
  sub: string;
  owner: string;
  roles: string[];
  scopes?: string[];
  federated?: boolean;
}

export type MailboxReaderKind = 'owner' | 'app' | 'delegate';

/** Somebody the mailbox endpoints serve, and the mailbox they reach. */
export interface MailboxReader {
  kind: MailboxReaderKind;
  /** The mailbox: always the principal's OWN owner, derived from the session. */
  ownerGhii: string;
  ownerName: string;
  /** Who is actually reading, for the audit line. */
  actor: string;
}

/**
 * Who is reading, or null when the principal is none of the three readers.
 *
 * The mailbox is `${owner}@${nodeId}` in every case. `owner` names the account, never the principal,
 * so it decides WHOSE mailbox is read and nothing about whether it is; the roles and the word do
 * that.
 */
export function mailboxReaderOf(auth: MailboxPrincipal, nodeId: string): MailboxReader | null {
  const roles = auth.roles ?? [];
  const scopes = auth.scopes ?? [];
  const at = (kind: MailboxReaderKind): MailboxReader => ({
    kind, ownerGhii: `${auth.owner}@${nodeId}`, ownerName: auth.owner, actor: auth.sub,
  });
  if (isForeignPrincipal(auth)) return null;
  const isApp = roles.includes('app');
  const actsForSomeone = isApp || roles.includes('agent') || roles.includes('ecosystem');
  if (!actsForSomeone && (roles.includes('owner') || roles.includes('operator'))) return at('owner');
  if (isApp) return scopeIsCovered(scopes, 'messages:read') ? at('app') : null;
  if (scopeIsCovered(scopes, MESSAGES_READ_AS_OWNER_SCOPE)) return at('delegate');
  return null;
}
