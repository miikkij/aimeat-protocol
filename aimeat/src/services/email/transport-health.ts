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
 *   mailTransportFails · mailTransportHealth · resetMailTransportHealth
 * @usage
 *   noteMailFailure(err, mail.to);     // in the outbox attempt's catch
 *   const { lastFailure } = mailTransportHealth();
 * @version-history
 *   v1.1.1 — 2026-12-30 — A recipient the mail library itself refuses (nodemailer 11) counts as a refused
 *     recipient, not as a transport that fails.
 *   v1.1.0 — 2026-12-23 — mailTransportFails: one recipient its server refuses is not a transport that
 *     fails (security review portion 45, F-8a7c9dd474).
 *   v1.0.1 — 2026-12-22 — The kept message has no e-mail address in it (security review portion 37,
 *     F-6b897f4a05).
 *   v1.0.0 — 2026-12-09 — Initial, with the Microsoft Graph transport.
 */

import { createHash } from 'node:crypto';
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

/** Recipients refused in a row, with no mail sent in between, after which the transport itself is in doubt (a relay that is denied refuses every recipient). */
const REFUSED_RECIPIENTS = 3;

// process-local: what this process's own transport did since its last sent mail, as `health` above. The refused recipients are digests, so no address is kept.
let sinceSent: { transportFailed: boolean; refused: Set<string> } = { transportFailed: false, refused: new Set() };

/**
 * This one recipient was refused: by the mail server, which took the connection and the sender, or by
 * the mail library before any connection (`command: 'API'`), which lists the refused recipients in
 * `rejected`. The library's refusal of the sender has no such list and is a transport that fails.
 */
function isRecipientRefusal(e: { command?: unknown; responseCode?: unknown; rejected?: unknown }): boolean {
  if (e.command === 'RCPT TO') return true;
  if (e.command === 'API') return Array.isArray(e.rejected) && e.rejected.length > 0;
  return e.command === undefined && typeof e.responseCode === 'number' && e.responseCode >= 550 && e.responseCode <= 553;
}

/**
 * Record a failed send or a failed start. The newest one replaces the one before. `to` is the mail's
 * recipient, when there was one: a refusal of a single recipient does not say that the transport fails.
 */
export function noteMailFailure(err: unknown, to?: string): MailTransportFailure {
  const e = (err ?? {}) as { code?: unknown; message?: unknown; status?: unknown; responseCode?: unknown; command?: unknown; rejected?: unknown };
  if (to !== undefined && isRecipientRefusal(e)) {
    if (sinceSent.refused.size < REFUSED_RECIPIENTS) sinceSent.refused.add(createHash('sha256').update(to.trim().toLowerCase()).digest('hex'));
  } else sinceSent.transportFailed = true;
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
  sinceSent = { transportFailed: false, refused: new Set() };
}

/**
 * Whether the transport fails now: since the last sent mail, a send failed for another reason than a
 * refused recipient, or REFUSED_RECIPIENTS different recipients were refused. The operators' alert
 * reads this (notifications/node-state-watch.ts); the Email page shows every failure.
 */
export function mailTransportFails(): boolean {
  return sinceSent.transportFailed || sinceSent.refused.size >= REFUSED_RECIPIENTS;
}

/** What the admin page shows: the newest failure, and when the last mail went out. */
export function mailTransportHealth(): Readonly<Health> {
  return health;
}

/** For tests: forget everything. */
export function resetMailTransportHealth(): void {
  health = { lastFailure: null, lastSentAt: null };
  sinceSent = { transportFailed: false, refused: new Set() };
}
