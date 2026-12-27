/**
 * @file src/services/email/outbox.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One mail through the node's own transport (SMTP or Microsoft Graph), with its retries kept in the stored
 *   outbox (services/webhook/outbox.ts) so a restart inside the retry window resumes them. The schedule
 *   (1 s, 3 s, 9 s) and the counters (email_sent, email_retried, email_failed) are the ones
 *   services/email.ts had in withRetry. The log lines name the mail's type, never its subject or an address.
 *
 *   THE STORED MAIL IS ENCRYPTED. A waiting mail can hold a sign-in link or a verification code, so
 *   it is stored only as ciphertext bound to its outbox entry (encryption.ts encryptBound), and only
 *   while it waits: the entry is deleted when the mail is sent or the last attempt failed. A node
 *   without an encryption key, or a service made without storage, retries in memory as before.
 * @structure EmailAttachment · MailPayload · createMailSender
 * @usage
 *   const sendMail = createMailSender(transporter, { config, storage });
 *   const ok = await sendMail({ from, to, subject, html, text, type: 'notification' });
 * @version-history
 *   2026-12-23 -- The sender takes anything that sends (services/email/live-transport.ts), so a retry goes
 *     through the mail server the node uses by then (security review portion 50, C3).
 *   2026-12-23 -- A failed attempt hands its recipient to transport-health.ts, which tells one refused
 *     address from a transport that is down (security review portion 45, F-8a7c9dd474).
 *   v1.1.1 -- 2026-12-22 -- The log lines carry the mail's type in place of its subject, and the error
 *     has no address in it (security review portion 37, F-6b897f4a05).
 *   v1.1.0 -- 2026-12-09 -- Each attempt records its outcome for the admin Email page (transport-health.ts),
 *     and the last error carries the transport's code. The schedule and the retries are unchanged.
 *   v1.0.1 -- 2026-11-05 -- contextOf exported for the data key's re-encrypt job (codebase analysis
 *     2026-11-03, decision 4a of 2026-11-05).
 *   v1.0.0 -- 2026-11-04 -- Initial (codebase analysis 2026-11-03, HA stage 1 item 1.5).
 */
import type { SendMailOptions } from 'nodemailer';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import { getStats } from '../stats.js';
import { encryptBound, decryptBound, getEncryptionKey } from '../encryption.js';
import { deliverWithRetries, registerOutboxHandler } from '../webhook/outbox.js';
import { noteMailFailure, noteMailSent } from './transport-health.js';

const RETRY_DELAYS = [1_000, 3_000, 9_000]; // exponential backoff: 1s, 3s, 9s

/** Long enough for nodemailer's own timeouts on one attempt, so a slow send is not taken over. */
const MAIL_LEASE_MS = 3 * 60_000;

/** A file attached to a mail (services/email.ts sendWithAttachments re-exports this type). */
export interface EmailAttachment {
    filename: string;
    content: Buffer;
    contentType: string;
}

export interface MailPayload {
    from: string | { name: string; address: string };
    to: string;
    subject: string;
    html: string;
    text: string;
    /** The counter's type (verification, notification, outbound, ...). */
    type: string;
    replyTo?: string | null;
    headers?: Record<string, string>;
    attachments?: EmailAttachment[];
    /** The last attempt's error, for the final log line. Not stored. */
    lastError?: string;
}

interface SealedAttachment { filename: string; contentType: string; content: string }

/** The context a stored mail is bound to; the data key's re-encrypt job reseals it with it. */
export const contextOf = (id: string) => `outbox:mail:${id}`;

/**
 * The send function of one email service. With `storage`, the retries are kept in the stored outbox;
 * without it (a service made for one request) they run in memory.
 */
export function createMailSender(
    transporter: { sendMail(message: SendMailOptions): Promise<unknown> }, deps: { config: AimeatConfig; storage?: Storage | null },
): (mail: MailPayload) => Promise<boolean> {
    const key = getEncryptionKey(deps.config);
    registerOutboxHandler<MailPayload>('mail', {
        delays: RETRY_DELAYS,
        leaseMs: MAIL_LEASE_MS,
        async attempt(m) {
            try {
                await transporter.sendMail({
                    from: m.from, to: m.to, subject: m.subject, html: m.html, text: m.text,
                    ...(m.replyTo ? { replyTo: m.replyTo } : {}),
                    ...(m.headers && Object.keys(m.headers).length ? { headers: m.headers } : {}),
                    ...(m.attachments ? { attachments: m.attachments.map(a => ({ filename: a.filename, content: a.content, contentType: a.contentType })) } : {}),
                });
            } catch (err) {
                // A failed attempt: the retry's own log line follows (onRetry), or the final one. The
                // admin Email page shows the newest failure with its code (transport-health.ts).
                const failure = noteMailFailure(err, m.to);
                m.lastError = `${failure.code}: ${failure.message}`;
                logger.debug(`Email attempt failed: ${m.type}`, { error: m.lastError });
                return false;
            }
            noteMailSent();
            // No address and no subject in the log: the subject can be somebody's own words. The type
            // says which kind of mail it was, and transport-health.ts takes addresses out of the error.
            logger.info(`Email sent successfully: ${m.type}`);
            getStats()?.incrementTyped('email_sent', m.type);
            return true;
        },
        onRetry(m, attemptNo, delay) {
            logger.warn(`Email send failed (${m.type}), retry ${attemptNo}/${RETRY_DELAYS.length} in ${delay}ms`);
            getStats()?.incrementTyped('email_retried', m.type);
        },
        async onExhausted(m) {
            logger.error(`Email send failed after retries: ${m.type}`, { error: m.lastError });
            getStats()?.incrementTyped('email_failed', m.type);
        },
        seal(m, id) {
            if (!key) return null;
            const rest: Partial<MailPayload> = { ...m };
            delete rest.lastError;
            delete rest.attachments;
            const attachments = m.attachments;
            const sealedAttachments: SealedAttachment[] | undefined = attachments?.map(a => ({
                filename: a.filename, contentType: a.contentType, content: a.content.toString('base64'),
            }));
            return { sealed: encryptBound(JSON.stringify({ ...rest, ...(sealedAttachments ? { attachments: sealedAttachments } : {}) }), key, contextOf(id)) };
        },
        open(stored, id) {
            if (!key) throw new Error('no encryption key to open a stored mail');
            const sealed = (stored as { sealed?: unknown } | null)?.sealed;
            if (typeof sealed !== 'string') throw new Error('not a stored mail');
            const { attachments, ...plain } = JSON.parse(decryptBound(sealed, key, contextOf(id))) as Omit<MailPayload, 'attachments'> & { attachments?: SealedAttachment[] };
            return {
                ...plain,
                ...(attachments ? { attachments: attachments.map(a => ({ filename: a.filename, contentType: a.contentType, content: Buffer.from(a.content, 'base64') })) } : {}),
            };
        },
    });
    return (mail) => deliverWithRetries(deps.storage ?? null, deps.config.nodeId, 'mail', mail);
}
