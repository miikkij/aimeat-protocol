/**
 * @file src/services/outbound/outbound-error.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The error every customer-mail endpoint and tool answers, and what of it a caller who
 *   does not see accounts may read.
 *
 *   Only the owner in person learns which addresses have an account on this node (routes/outbound.ts
 *   seesAccounts). A refusal by the recipient's inbox (BLOCKED, RECIPIENT_NOT_FOUND) can only come
 *   from an account, so its reason carries that fact beside `channel`. For every other caller such a
 *   refusal reads as the mail channel's own refusal does, in the reason, the sentence and the log
 *   row's `error`: the message was not delivered. The stored row keeps the real reason for the owner.
 * @structure SendAttemptDetails · OutboundError · loggedRefusal · sendFailedError · NOT_DELIVERED ·
 *   refusalWithoutAccounts · logRowWithoutAccounts
 * @usage throw sendFailedError(log, false);
 * @version-history
 *   v1.0.1 — 2026-12-25 — A mailbox send nobody confirmed says that it may have gone out (security review portion 54).
 *   v1.0.0 — 2026-12-22 — Moved out of outbound-service.ts unchanged; refusalWithoutAccounts and
 *     logRowWithoutAccounts are new (security review portion 37, F-1b9b1f6d47).
 */
import type { OutboundChannel, OutboundMessageRecord, OutboundStatus } from '../../models/outbound-schemas.js';

/**
 * Where a refused or failed attempt was recorded, so a caller can find it again.
 *
 * Carried on every OutboundError thrown AFTER a send-log row was written, and on no other: a refusal
 * that wrote nothing (an unknown contact, a daily allowance that is used up) has no row to name, and
 * inventing an id would send somebody looking for a record that does not exist.
 */
export interface SendAttemptDetails {
  /** The send-log row, as GET /v1/outbound/log lists it. */
  message_id: string;
  status: OutboundStatus;
  channel: OutboundChannel;
  /** The code or the provider's own words, exactly as the row's `error` holds it. */
  reason: string;
}

export class OutboundError extends Error {
  constructor(
    public readonly code: string,
    public readonly statusCode: number,
    message: string,
    public readonly details?: SendAttemptDetails,
  ) {
    super(message);
    this.name = 'OutboundError';
  }
}

/** The error a logged refusal throws: the row it wrote, in `details`. */
export function loggedRefusal(code: string, statusCode: number, message: string, log: OutboundMessageRecord): OutboundError {
  return new OutboundError(code, statusCode, message, {
    message_id: log.id, status: log.status, channel: log.channel, reason: log.error ?? log.status,
  });
}

function notSentText(reason: string, messageId: string, noTransport: boolean): string {
  if (reason === 'MAILBOX_UNCONFIRMED') {
    return `Not confirmed (${reason}). The mailbox did not say whether it took the message, so it may have gone out; the attempt is in the send log as ${messageId}. Look in that mailbox's Sent folder before you send it again.`;
  }
  const repair = noTransport
    ? 'This server has no mail transport set up: send through a connected mailbox (connection_id) or a company with its own mail server, or ask whoever runs the server to configure one.'
    : 'The channel refused or failed it: read the reason before sending again, because a refusal from the recipient\'s side does not change on a retry.';
  return `Not sent (${reason}). Nothing reached the recipient; the attempt is in the send log as ${messageId}. ${repair}`;
}

/**
 * A send that reached channel selection and did not go out, as the error every door answers.
 *
 * THE MAPPING, decided by the developer on 2026-09-13. Code SEND_FAILED on both, and the HTTP status
 * says which of the two things the send log can tell apart happened:
 *
 *   503: this node had NOTHING TO SEND THROUGH. No shared transport, and neither a company server
 *        nor a connected mailbox was named. Retrying changes nothing until someone configures one;
 *        the fix is on the node or in the request, never at the recipient. Reason EMAIL_DISABLED.
 *   502: the channel that carries the message REFUSED OR FAILED it. The node's SMTP server
 *        (SMTP_SEND_FAILED), a company's own server (its words), a connected mailbox's provider
 *        (MAILBOX_*), or the recipient's AIMEAT inbox on this node (BLOCKED, RECIPIENT_NOT_FOUND).
 *        The node did its part and the channel said no.
 *
 * It used to be a result with status 'failed', which every door then had to remember to read. The
 * REST route did not, and answered 200 for a message nobody received; the three tool doors each
 * carried their own copy of the check. Thrown from the one function every door calls, it cannot be
 * forgotten.
 */
export function sendFailedError(log: OutboundMessageRecord, noTransport: boolean): OutboundError {
  return loggedRefusal('SEND_FAILED', noTransport ? 503 : 502, notSentText(log.error ?? log.status, log.id, noTransport), log);
}

/** What a refusal by the recipient's side reads as for a caller who does not see accounts. */
export const NOT_DELIVERED = 'SMTP_SEND_FAILED';

/** The same refusal without what tells whether the address has an account here. */
export function refusalWithoutAccounts(e: OutboundError): { message: string; details?: Omit<SendAttemptDetails, 'channel'> } {
  if (!e.details) return { message: e.message };
  const { channel, ...details } = e.details;
  if (e.code !== 'SEND_FAILED' || channel !== 'inbox') return { message: e.message, details };
  return { message: notSentText(NOT_DELIVERED, details.message_id, false), details: { ...details, reason: NOT_DELIVERED } };
}

/** A send-log row without what tells whether the address has an account here. */
export function logRowWithoutAccounts(m: OutboundMessageRecord): Record<string, unknown> {
  const { channel, ...row } = m;
  return channel === 'inbox' && row.status === 'failed' ? { ...row, error: NOT_DELIVERED } : row;
}
