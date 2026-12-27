/**
 * @file email.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Email service -- the node's own mail, through SMTP or Microsoft Graph
 *   (services/email/node-transport.ts, email.transport), with retry logic, template support,
 *   and privacy-first logging (never logs email addresses). Supports verification codes,
 *   magic links, notifications, invitations, access keys and raw HTML emails.
 * @structure
 *   - EmailService interface (sendVerificationCode, sendMagicLink, sendNotification, sendInvite, sendKeyInvite, sendKeyCredentials, sendRaw, sendWithAttachments)
 *   - the retries: services/email/outbox.ts createMailSender (stored outbox, unchanged schedule)
 *   - createDisabledService() stub for when no transport is configured
 *   - smtpTransportOptions() re-exported from services/email/node-transport.ts
 *   - createEmailService() factory (builds the transport email.transport names)
 * @usage
 *   import { createEmailService } from '../services/email.js';
 *   const email = createEmailService(config);
 *   await email.sendVerificationCode(to, code, 'en');
 * @version-history
 *   2026-12-23 -- The service follows the running mail settings: a mail server saved on the Config page is
 *     used from the next mail on, and turning mail off or on applies at once (services/email/live-transport.ts;
 *     security review portion 50, C3).
 *   v1.0.0 -- 2026-04-10 -- Initial email service with SMTP transport
 *   v1.1.0 -- 2026-05-01 -- Add retry logic, match suggestion emails, raw send
 *   v1.2.0 -- 2026-05-21 -- Add stats counter instrumentation (email_sent, email_failed, email_retried)
 *   v1.3.0 -- 2026-06-15 -- Add a process-wide active-service handle (set/getActiveEmailService) so the
 *     agent-task completion hook (B6) can reuse the configured transport without re-threading it.
 *   v1.4.0 -- 2026-07-04 -- Add sendInvite() for email invitations to unregistered users.
 *   v1.5.0 -- 2026-07-07 -- Add sendKeyInvite()/sendKeyCredentials() for provisioned-code access keys
 *     and the first-login durable-credentials email (TARGET-011).
 *   v1.6.0 -- 2026-08-06 -- Add sendWithAttachments() (invoice PDFs via the outbound door) with
 *     reply-to + display-name support: the envelope sender stays the node's own address
 *     (SPF/DKIM), the business's name and reply address ride on top.
 *   v1.7.0 -- 2026-09-08 -- sendWithAttachments() passes opts.headers to sendMail(). It had taken
 *     the parameter and dropped it since v1.6.0, so an AI disclosure declared on POST
 *     /v1/outbound/send never reached a message sent through the node's own transport, while the
 *     mailbox and company-SMTP paths carried it. Found by test/e2e-email-delivery.ts, the first
 *     suite to run this service at all. Same commit removes sendMatchSuggestion(), which had no
 *     caller anywhere in src/.
 *   2026-10-25 -- sendNotification() renders through textNotificationEmailHtml(): the subject and
 *     body are escaped and line breaks kept (secaudit2026oct22).
 *   2026-10-31 -- sendNotification() takes `replyTo`, which the owner's report mail sets from
 *     email.reply_to (Jouni, 2026-10-31 20.14).
 *   2026-11-04 -- createEmailService(config, storage): with storage, a mail whose first attempt failed
 *     keeps its retries in the stored outbox, so a restart resumes them (email-outbox.ts; codebase
 *     analysis 2026-11-03, HA stage 1 item 1.5). withRetry moved there unchanged in schedule.
 *   2026-11-04 -- smtpTransportOptions(): the connect and socket time limits
 *     (email.smtp_connect_timeout_ms, email.smtp_socket_timeout_ms; codebase analysis 2026-11-03,
 *     HA stage 1).
 *   2026-11-04 -- The active mail service is held by services/node-context.ts; set/getActiveEmailService
 *     write and read it there (codebase analysis 2026-11-03, item D-i).
 *   2026-12-09 -- The transport is built by services/email/node-transport.ts: SMTP, or Microsoft Graph
 *     with an app-only Entra token (email.transport = graph). A Graph setting that is missing or wrong
 *     leaves the service disabled and is recorded for the admin Email page (email/transport-health.ts).
 *     Through Graph an unset From becomes the mailbox's address. smtpTransportOptions() moved there.
 *   2026-12-23 -- The two sign-in subjects come from the template table, so a Spanish reader gets Spanish.
 *   2026-12-22 -- sendWithAttachments() gives the display name and the address as two fields. Joined
 *     into one string, a configured From with a name of its own put ">" at the end of the caller's
 *     name, and a name that ends in a backslash broke the address (security review portion 37).
 */

import type { AimeatConfig } from '../config.js';
import { addressOf, nodeFromAddress } from './email/node-transport.js';
import { mailServerReady } from '../config/smtp.js';
import { liveTransport } from './email/live-transport.js';
import { noteMailServer } from './email/server-notice.js';
import { logger } from '../utils/logger.js';
import { nodeContext, provideNodeService } from './node/context.js';
import type { Storage } from '../storage/interface.js';
import { setNodeEmailFooter } from './email/templates.js';
import { createMailSender, type MailPayload } from './email/outbox.js';
import {
  emailText,
  verificationEmailHtml,
  magicLinkEmailHtml,
  textNotificationEmailHtml,
  inviteEmailHtml,
  inviteEmailSubject,
  keyInviteEmailHtml,
  keyInviteEmailSubject,
  keyCredentialsEmailHtml,
  keyCredentialsEmailSubject,
} from './email/templates.js';

declare module './node/context.js' {
  interface NodeContext { readonly email: EmailService | null }
}

// Declared beside the sender that stores it (email-outbox.ts), so the two files do not import each other.
export type { EmailAttachment } from './email/outbox.js';
import type { EmailAttachment } from './email/outbox.js';

export interface EmailService {
  readonly enabled: boolean;
  sendVerificationCode(to: string, code: string, locale?: string): Promise<boolean>;
  sendMagicLink(to: string, loginUrl: string, locale?: string): Promise<boolean>;
  /** `replyTo`: where a reply goes, when not the From address (email.reply_to on an owner's report). */
  sendNotification(to: string, subject: string, body: string, opts?: { replyTo?: string | null }): Promise<boolean>;
  sendInvite(to: string, args: import('./email/templates.js').InviteEmailArgs, locale?: string): Promise<boolean>;
  sendKeyInvite(to: string, args: import('./email/templates.js').KeyInviteEmailArgs, locale?: string): Promise<boolean>;
  sendKeyCredentials(to: string, args: import('./email/templates.js').KeyCredentialsEmailArgs, locale?: string): Promise<boolean>;
  sendRaw(to: string, subject: string, html: string, text: string): Promise<boolean>;
  /** Attachment-carrying send (outbound door / invoice PDFs). Envelope from stays the node's; fromName + replyTo carry the business identity. */
  sendWithAttachments(to: string, subject: string, html: string, text: string, attachments: EmailAttachment[], opts?: { replyTo?: string; fromName?: string; headers?: Record<string, string> }): Promise<boolean>;
}

/**
 * The node's mail service is `nodeContext().email` (services/node/context.ts), set once during service
 * init. These two stay for the unit and E2E tests that put a test transport in its place, and for the
 * one caller a unit test reaches by mocking this module (services/onboarding/inactivity-nudge.ts).
 */
export function setActiveEmailService(svc: EmailService): void { provideNodeService('email', svc); }
export function getActiveEmailService(): EmailService | null { return nodeContext().email; }

// ── Retries ──────────────────────────────────────────────
// The retry schedule is unchanged (1 s, 3 s, 9 s; four attempts). The retries run through the stored
// outbox (services/email/outbox.ts) when the service has storage and the node an encryption key, so
// a restart inside the 13 s resumes them; otherwise in memory as before.

// ── Transport options ────────────────────────────────────
// The SMTP options and the Graph transport are built in services/email/node-transport.ts. Re-exported
// for the callers that import it here.
export { smtpTransportOptions } from './email/node-transport.js';

// ── Factory ──────────────────────────────────────────────

export function createEmailService(config: AimeatConfig, storage?: Storage | null): EmailService {
  // The operator's own mail foot, read from the live config at each render (operator.email_footer).
  setNodeEmailFooter(() => config.operator?.emailFooter ?? '');
  // The operators are told when the server the mail password goes to is another one (services/email/server-notice.ts).
  const transport = liveTransport(config, () => { if (storage) void noteMailServer(storage, config); });

  // One attempt, its retries and their log lines and counters (services/email/outbox.ts). Made when the
  // node first has a transport, so a node without one leaves the stored retries of another process alone.
  let sender: ReturnType<typeof createMailSender> | null = null;
  const enabled = (): boolean => {
    if (!transport.current()) return false;
    sender ??= createMailSender(transport, { config, storage });
    return true;
  };
  const sendMail = async (mail: MailPayload): Promise<boolean> => {
    if (enabled()) return sender!(mail);
    logger.warn(`Email service disabled: a mail of the type ${mail.type} was not sent, because ${mailServerReady(config) ? 'email.enabled is false' : 'no mail transport is configured'}`);
    return false;
  };
  enabled();

  async function send(to: string, subject: string, html: string, text: string, type: string, replyTo?: string | null): Promise<boolean> {
    return sendMail({ from: nodeFromAddress(config), to, subject, html, text, type, ...(replyTo ? { replyTo } : {}) });
  }

  return {
    get enabled() { return enabled(); },

    async sendVerificationCode(to: string, code: string, locale?: string): Promise<boolean> {
      const { html, text } = verificationEmailHtml(code, locale);
      const subject = emailText(locale, 'verificationSubject');
      return send(to, subject, html, text, 'verification');
    },

    async sendMagicLink(to: string, loginUrl: string, locale?: string): Promise<boolean> {
      const { html, text } = magicLinkEmailHtml(loginUrl, locale);
      const subject = emailText(locale, 'magicLinkSubject');
      return send(to, subject, html, text, 'magic_link');
    },

    async sendNotification(to: string, subject: string, body: string, opts?: { replyTo?: string | null }): Promise<boolean> {
      // Plain text from an extension, an agent or a workflow: escaped, line breaks kept.
      const { html, text } = textNotificationEmailHtml(subject, body);
      return send(to, subject, html, text, 'notification', opts?.replyTo);
    },

    async sendInvite(to: string, args: import('./email/templates.js').InviteEmailArgs, locale?: string): Promise<boolean> {
      const { html, text } = inviteEmailHtml(args, locale);
      const subject = inviteEmailSubject(args.orgName, locale);
      return send(to, subject, html, text, 'invitation');
    },

    async sendKeyInvite(to: string, args: import('./email/templates.js').KeyInviteEmailArgs, locale?: string): Promise<boolean> {
      const { html, text } = keyInviteEmailHtml(args, locale);
      const subject = keyInviteEmailSubject(args.orgName, locale);
      return send(to, subject, html, text, 'key_invitation');
    },

    async sendKeyCredentials(to: string, args: import('./email/templates.js').KeyCredentialsEmailArgs, locale?: string): Promise<boolean> {
      const { html, text } = keyCredentialsEmailHtml(args, locale);
      const subject = keyCredentialsEmailSubject(args.orgName, locale);
      return send(to, subject, html, text, 'key_credentials');
    },

    async sendRaw(to: string, subject: string, rawHtml: string, rawText: string): Promise<boolean> {
      return send(to, subject, rawHtml, rawText, 'group_send');
    },

    async sendWithAttachments(to: string, subject: string, html: string, text: string, attachments: EmailAttachment[], opts?: { replyTo?: string; fromName?: string; headers?: Record<string, string> }): Promise<boolean> {
      // The caller's name with the node's own address, as two fields: the mail library quotes the name.
      // The configured From can carry a name of its own ("AIMEAT <noreply@...>"), so only its address is used.
      const from = nodeFromAddress(config);
      const fromField = opts?.fromName ? { name: opts.fromName, address: addressOf(from) } : from;
      return sendMail({
        from: fromField, to, subject, html, text, type: 'outbound',
        ...(opts?.replyTo ? { replyTo: opts.replyTo } : {}),
        // The disclosure header rides here. It was accepted in the signature and dropped before
        // the wire until 2026-09-08, so a caller that declared AI authorship on the outbound
        // door got a message with no mark on it, and the two other send paths (a person's own
        // mailbox, a company's SMTP) carried the same header correctly. A disclosure that
        // appears on some paths and not others is worse than none, because it makes the
        // messages without it look human-written.
        ...(opts?.headers && Object.keys(opts.headers).length ? { headers: opts.headers } : {}),
        attachments,
      });
    },
  };
}
