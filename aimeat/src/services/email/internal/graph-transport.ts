/**
 * @file src/services/email/internal/graph-transport.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A nodemailer transport that sends the node's own mail through Microsoft Graph as one
 *   mailbox: POST <graph>/v1.0/users/{mailbox}/sendMail with the whole message in MIME form (the body
 *   base64, Content-Type text/plain). Only HTTPS port 443 is needed, and no SMTP AUTH.
 *
 *   WHY A NODEMAILER TRANSPORT. The email service hands every message to a nodemailer transporter,
 *   and the stored outbox retries a failed attempt (services/email/outbox.ts). A transport in the same
 *   shape leaves the service, the outbox, its retries and every caller of the mail gate as they are:
 *   only the last step changes.
 *
 *   WHY MIME AND NOT GRAPH'S JSON MESSAGE. The JSON form takes only headers whose names begin with
 *   x-, so the List-Unsubscribe pair a newsletter carries would be dropped (send-mail.ts
 *   graphMessageHeaders). The MIME form keeps every header the message was built with, and the
 *   message is built by the same library that builds it for SMTP, so both transports put the same
 *   bytes in the recipient's inbox.
 *
 *   THE STATUSES ARE TOLD APART. 401 means Graph did not accept the app's token: the transport fetches
 *   a new token once and tries again, and only a second 401 is an error. 403 means the token is valid
 *   but the app may not send from this mailbox. 404 means there is no such mailbox. Each error carries
 *   its own GRAPH_* code and the sentence that names the fix; the admin Email page shows it.
 *
 *   SIZE. Graph takes at most 4 MB in one request. A larger message would need an upload session,
 *   which this transport does not make; it refuses the message with GRAPH_MESSAGE_TOO_LARGE before
 *   sending anything.
 * @structure graphTransport({ mailbox, graphUrl, tokenSource }) · GRAPH_MAX_REQUEST_BYTES · DEFAULT_GRAPH_URL
 * @usage
 *   const transporter = createTransport(graphTransport({ mailbox, graphUrl, tokenSource }));
 *   await transporter.sendMail({ from, to, subject, html, text });
 * @version-history
 *   v1.0.0 — 2026-12-09 — Initial.
 */
import type { MailMessage, NodemailerError, SentMessageInfo, Transport } from 'nodemailer';
import { safeFetch } from '../../../utils/url-validator.js';
import { readText } from '../../../utils/read-capped.js';
import { logger } from '../../../utils/logger.js';
import type { EntraTokenSource } from '../entra-app-token.js';
import { MailTransportError } from '../transport-health.js';

/** Graph's public-cloud address. A national cloud has its own (AIMEAT_EMAIL_GRAPH_URL). */
export const DEFAULT_GRAPH_URL = 'https://graph.microsoft.com';

/** Graph refuses a request body over 4 MB; the base64 MIME is the whole body. */
export const GRAPH_MAX_REQUEST_BYTES = 4 * 1024 * 1024;
const SEND_TIMEOUT_MS = 30_000;
/** Graph's error body is a small JSON object; only its code and first sentence are kept. */
const ERROR_BODY_MAX_BYTES = 64 * 1024;

export interface GraphTransportOptions {
  /** The mailbox the app sends as: its address or its user id. */
  mailbox: string;
  /** Origin of Graph; DEFAULT_GRAPH_URL when absent. */
  graphUrl?: string;
  tokenSource: EntraTokenSource;
  /** Tests only. */
  fetchImpl?: typeof safeFetch;
}

/** The scope a Graph token is asked for: Graph's own origin and `/.default`. */
export function graphScope(graphUrl?: string): string {
  return `${(graphUrl || DEFAULT_GRAPH_URL).replace(/\/+$/, '')}/.default`;
}

/** Graph's own error code and sentence, from its JSON error body, for the message and the log. */
async function graphError(res: Response): Promise<{ code: string; message: string }> {
  const text = await readText(res, ERROR_BODY_MAX_BYTES).catch((err: unknown) => `(the body could not be read: ${String(err)})`);
  let code = '';
  let message: string;
  try {
    const body = JSON.parse(text) as { error?: { code?: unknown; message?: unknown } };
    code = typeof body.error?.code === 'string' ? body.error.code : '';
    message = typeof body.error?.message === 'string' ? body.error.message : '';
  } catch (err) {
    // Not JSON: a proxy's page or an empty body. The status still decides; the start of the text is kept.
    message = `${text.slice(0, 160)} (${(err as Error).name})`;
  }
  return { code, message: message.split(/\r?\n/)[0]!.slice(0, 240) };
}

/** The GRAPH_* error for a refused send, by its status. */
function refused(status: number, said: { code: string; message: string }): MailTransportError {
  const graph = said.code ? ` Graph said ${said.code}${said.message ? `: ${said.message}` : ''}.` : (said.message ? ` Graph said: ${said.message}.` : '');
  if (status === 401) return new MailTransportError('GRAPH_TOKEN_REJECTED',
    `Microsoft Graph did not accept the app's token (401), also after a new one was fetched.${graph} `
    + 'The app registration must belong to the mailbox\'s tenant, and AIMEAT_EMAIL_GRAPH_URL must be the Graph of that cloud.', status);
  if (status === 403) return new MailTransportError('GRAPH_MAILBOX_FORBIDDEN',
    `The app may not send from the configured mailbox (403).${graph} `
    + 'Grant the app the Microsoft Graph application permission Mail.Send with admin consent; when an application access policy '
    + 'or RBAC for Applications limits the app, the mailbox must be in its scope.', status);
  if (status === 404) return new MailTransportError('GRAPH_MAILBOX_NOT_FOUND',
    `Graph found no mailbox with the configured address (404).${graph} Check AIMEAT_EMAIL_GRAPH_MAILBOX: `
    + 'it must be a mailbox in Exchange Online in the same tenant (a shared mailbox works).', status);
  if (status === 413) return new MailTransportError('GRAPH_MESSAGE_TOO_LARGE',
    `Graph refused the message as too large (413).${graph}`, status);
  if (status === 429 || status >= 500) return new MailTransportError('GRAPH_UNAVAILABLE',
    `Graph could not take the message now (${status}).${graph} The send is tried again.`, status);
  return new MailTransportError('GRAPH_MESSAGE_REFUSED', `Graph refused the message (${status}).${graph}`, status);
}

/** The transport. Hand it to nodemailer's createTransport(). */
export function graphTransport(opts: GraphTransportOptions): Transport<SentMessageInfo> {
  const base = (opts.graphUrl || DEFAULT_GRAPH_URL).replace(/\/+$/, '');
  const url = `${base}/v1.0/users/${encodeURIComponent(opts.mailbox)}/sendMail`;
  const allowOrigins = base === DEFAULT_GRAPH_URL ? undefined : [new URL(base).origin];
  const doFetch = opts.fetchImpl ?? safeFetch;

  async function post(body: string, token: string): Promise<Response> {
    try {
      return await doFetch(url, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'text/plain' },
        body,
        signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
        ...(allowOrigins ? { allowOrigins } : {}),
      });
    } catch (err) {
      throw new MailTransportError('GRAPH_UNREACHABLE',
        `Microsoft Graph could not be reached at ${new URL(base).host}: ${(err as Error).message}. Outbound HTTPS to it must be open.`);
    }
  }

  async function send(mail: MailMessage<SentMessageInfo>): Promise<SentMessageInfo> {
    // Graph reads the recipients from the MIME headers, so a Bcc must stay in them.
    mail.message.keepBcc = true;
    const envelope = mail.message.getEnvelope();
    const messageId = mail.message.messageId();
    const raw = await mail.message.build();
    const body = raw.toString('base64');
    if (Buffer.byteLength(body) > GRAPH_MAX_REQUEST_BYTES) {
      throw new MailTransportError('GRAPH_MESSAGE_TOO_LARGE',
        `The message is ${Math.ceil(Buffer.byteLength(body) / 1024)} kB as Graph receives it, and Graph takes at most 4 MB in one request. `
        + 'Send the attachment as a link, or send through SMTP.');
    }
    let res = await post(body, await opts.tokenSource.getToken());
    if (res.status === 401) {
      // A token Graph does not accept can be one Entra revoked or rotated early: fetch a new one once.
      await res.body?.cancel();
      logger.info('Graph mail: the token was refused, fetching a new one');
      res = await post(body, await opts.tokenSource.getToken({ renew: true }));
    }
    if (res.status !== 202 && !res.ok) {
      const e = refused(res.status, await graphError(res));
      logger.warn(`Graph mail: send refused, ${e.code}`, { status: res.status });
      throw e;
    }
    await res.body?.cancel();
    // 202 means Graph took the message; delivery is Exchange's from here, as "250" is the relay's for SMTP.
    return { envelope, messageId, accepted: envelope.to, rejected: [], response: `${res.status} Accepted` };
  }

  return {
    name: 'MicrosoftGraph',
    version: '1.0.0',
    send(mail, callback) {
      send(mail).then(info => callback(null, info), (err: unknown) => callback(err as NodemailerError));
    },
  };
}
