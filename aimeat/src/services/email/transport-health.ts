/**
 * @file src/services/email/transport-health.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The last thing the node's mail transport said: the newest failure with its code and
 *   the sentence that names the fix, and when the last mail went out. The admin Email page and the
 *   test mail read it (GET /v1/admin/email/status, POST /v1/admin/email/test), so an operator sees
 *   why mail stopped without reading the node log. One per process, held in memory: it describes the
 *   transport this process built, and a restart builds a new one.
 *
 *   A failure carries a stable `code` when the transport set one (graph-transport.ts and
 *   entra-app-token.ts set theirs on every error they throw); an SMTP error carries the mail
 *   library's code (EAUTH, ECONNECTION, ETIMEDOUT) or none.
 *
 *   NO ADDRESS IS KEPT. A mail server commonly quotes the recipient in its refusal, and this message is
 *   shown on the Email page and written to the node log, so every address in it is replaced before it
 *   is kept. The code, the status and the rest of the server's sentence stay: they name the fault.
 * @structure MailTransportError · MailTransportFailure · withoutAddresses · noteMailFailure · noteMailSent ·
 *   mailTransportHealth · resetMailTransportHealth
 * @usage
 *   noteMailFailure(err);              // in the outbox attempt's catch
 *   const { lastFailure } = mailTransportHealth();
 * @version-history
 *   v1.0.1 — 2026-12-22 — The kept message has no e-mail address in it (security review portion 37,
 *     F-6b897f4a05).
 *   v1.0.0 — 2026-12-09 — Initial, with the Microsoft Graph transport.
 */

import { scrubEmails } from '../decide/scrub-detect.js';

/** `text` with every e-mail address replaced, `<bob@host>` without a top-level domain included. */
export function withoutAddresses(text: string): string {
  return scrubEmails(text, () => '[address]').replace(/<[^<>\s]*@[^<>\s]*>/g, '<[address]>');
}

/** An error a mail transport throws: a stable code, the sentence that names the fix, the far end's status. */
export class MailTransportError extends Error {
  readonly code: string;
  readonly status: number | null;
  constructor(code: string, message: string, status: number | null = null) {
    super(message);
    this.name = 'MailTransportError';
    this.code = code;
    this.status = status;
  }
}

export interface MailTransportFailure {
  /** A stable code: GRAPH_*, ENTRA_* or the mail library's own (EAUTH, ECONNECTION). 'UNKNOWN' when none. */
  code: string;
  /** What went wrong and what fixes it. Never an address or a secret. */
  message: string;
  /** The HTTP or SMTP status the far end answered, when there was one. */
  status: number | null;
  at: string;
}

interface Health {
  lastFailure: MailTransportFailure | null;
  lastSentAt: string | null;
}

// process-local: the newest failure and last send of this process's own transport; with a second process the Email page shows what the process that answered it saw, and the mail itself is not affected.
let health: Health = { lastFailure: null, lastSentAt: null };

/** Record a failed send or a failed start. The newest one replaces the one before. */
export function noteMailFailure(err: unknown): MailTransportFailure {
  const e = (err ?? {}) as { code?: unknown; message?: unknown; status?: unknown; responseCode?: unknown };
  const status = typeof e.status === 'number' ? e.status : typeof e.responseCode === 'number' ? e.responseCode : null;
  const failure: MailTransportFailure = {
    code: typeof e.code === 'string' && e.code ? e.code : 'UNKNOWN',
    message: withoutAddresses(typeof e.message === 'string' && e.message ? e.message : String(err)),
    status,
    at: new Date().toISOString(),
  };
  health = { ...health, lastFailure: failure };
  return failure;
}

/** Record a mail the transport accepted. The last failure stays, so the page can still show it. */
export function noteMailSent(): void {
  health = { ...health, lastSentAt: new Date().toISOString() };
}

/** What the admin page shows: the newest failure, and when the last mail went out. */
export function mailTransportHealth(): Readonly<Health> {
  return health;
}

/** For tests: forget everything. */
export function resetMailTransportHealth(): void {
  health = { lastFailure: null, lastSentAt: null };
}
