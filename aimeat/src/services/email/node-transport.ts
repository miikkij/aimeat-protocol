/**
 * @file src/services/email/node-transport.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The node's own mail transport, built in one place for its one user: the email service
 *   (services/email.ts, every mail the mail gate sends). email.transport chooses it:
 *
 *   - `smtp` (default): the SMTP server in email.smtp_*, with a username and a password when set.
 *   - `graph`: Microsoft Graph as one Exchange Online mailbox (graph-transport.ts), with an app-only
 *     token from Entra ID (entra-app-token.ts), proven by a client secret or a certificate.
 *
 *   A Graph setting that is missing or unreadable throws a MailTransportError that names it; the
 *   email service records it for the admin Email page and runs without mail.
 * @structure smtpTransportOptions · graphSettingsMissing · nodeFromAddress · mailTransportStatus · createNodeTransport
 * @usage
 *   const { transporter, kind } = createNodeTransport(config);
 * @version-history
 *   2026-12-22 — addressOf exported for services/email.ts. The personal-node mail notice goes through the
 *     mail gate too, so this file has one user (security review portion 37, F-d9df1b509d).
 *   v1.0.0 — 2026-12-09 — Initial. smtpTransportOptions() moved here from services/email.ts unchanged,
 *     with the Graph transport beside it.
 */
import { createTransport, type Transporter } from 'nodemailer';
import type { AimeatConfig } from '../../config.js';
import type { EmailTransportKind } from '../../config/smtp.js';
import { entraTokenSource, loadEntraCertificate } from './entra-app-token.js';
import { graphScope, graphTransport } from './internal/graph-transport.js';
import { MailTransportError, mailTransportHealth } from './transport-health.js';

type SmtpConfig = Pick<AimeatConfig, 'smtpHost' | 'smtpPort' | 'smtpSecure' | 'smtpUser' | 'smtpPass'
  | 'smtpRejectUnauthorized' | 'smtpConnectTimeoutMs' | 'smtpSocketTimeoutMs'>;

type GraphConfig = Pick<AimeatConfig, 'entraTenantId' | 'entraClientId' | 'entraClientSecret' | 'entraCertificatePath'
  | 'graphMailbox' | 'entraAuthority' | 'graphUrl'>;

/**
 * The node's SMTP transport options. The time limits bound how long one attempt can hold its caller:
 * the mail library's own are 2 minutes to connect and 10 minutes of silence, so a mail server that
 * accepted the connection and then said nothing held a request that long, three times over with
 * the retries. 0 leaves the library's own limit in place.
 */
export function smtpTransportOptions(config: SmtpConfig) {
  const connect = config.smtpConnectTimeoutMs > 0 ? config.smtpConnectTimeoutMs : undefined;
  const socket = config.smtpSocketTimeoutMs > 0 ? config.smtpSocketTimeoutMs : undefined;
  return {
    host: config.smtpHost!,
    port: config.smtpPort,
    secure: config.smtpSecure,
    auth: config.smtpUser ? {
      user: config.smtpUser,
      pass: config.smtpPass ?? '',
    } : undefined,
    tls: {
      rejectUnauthorized: config.smtpRejectUnauthorized,
    },
    // The TCP connection, then the server's greeting, each within the connect limit.
    ...(connect ? { connectionTimeout: connect, greetingTimeout: connect } : {}),
    // Silence on an open connection.
    ...(socket ? { socketTimeout: socket } : {}),
  };
}

/** The environment variables the Graph transport still needs, in the order they are set. */
export function graphSettingsMissing(config: GraphConfig): string[] {
  const missing: string[] = [];
  if (!config.entraTenantId) missing.push('AIMEAT_EMAIL_ENTRA_TENANT_ID');
  if (!config.entraClientId) missing.push('AIMEAT_EMAIL_ENTRA_CLIENT_ID');
  if (!config.entraClientSecret && !config.entraCertificatePath) {
    missing.push('AIMEAT_EMAIL_ENTRA_CLIENT_SECRET or AIMEAT_EMAIL_ENTRA_CERTIFICATE_PATH');
  }
  if (!config.graphMailbox) missing.push('AIMEAT_EMAIL_GRAPH_MAILBOX');
  return missing;
}

/** "notifications@example.com" out of "Example <notifications@example.com>". */
export function addressOf(fromHeader: string): string {
  const inAngles = fromHeader.match(/<([^>]+)>/);
  return (inAngles ? inAngles[1]! : fromHeader).trim();
}

/**
 * The From the node's mail carries. Through Graph the mailbox sends, so an unset From (the built-in
 * `noreply@localhost`) becomes the mailbox's address under the same display name. A From the operator
 * set to another address is kept: it is theirs to choose, and it needs Send As on the mailbox.
 */
export function nodeFromAddress(config: Pick<AimeatConfig, 'smtpFrom' | 'emailTransport' | 'graphMailbox'>): string {
  if (config.emailTransport !== 'graph' || !config.graphMailbox) return config.smtpFrom;
  if (addressOf(config.smtpFrom).toLowerCase() !== 'noreply@localhost') return config.smtpFrom;
  const name = config.smtpFrom.match(/^\s*"?([^"<]*?)"?\s*</)?.[1]?.trim();
  return name ? `${name} <${config.graphMailbox}>` : config.graphMailbox;
}

/**
 * What the admin Email page shows about the transport (GET /v1/admin/email/status): which one, the
 * Graph settings that are not secrets, which credential the app proves itself with, what is still
 * missing, and the newest failure. Never the secret, never the certificate's contents.
 */
export function mailTransportStatus(config: Pick<AimeatConfig, 'emailTransport' | 'smtpFrom'> & GraphConfig) {
  const health = mailTransportHealth();
  return {
    transport: config.emailTransport,
    // The From the mail carries: through Graph an unset From is the mailbox (nodeFromAddress).
    from: nodeFromAddress(config),
    graph: config.emailTransport === 'graph' ? {
      tenant_id: config.entraTenantId,
      client_id: config.entraClientId,
      mailbox: config.graphMailbox,
      credential: config.entraCertificatePath ? 'certificate' as const : config.entraClientSecret ? 'secret' as const : null,
      authority: config.entraAuthority,
      graph_url: config.graphUrl,
      missing: graphSettingsMissing(config),
    } : null,
    last_failure: health.lastFailure,
    last_sent_at: health.lastSentAt,
  };
}

/**
 * Build the transport email.transport names. Throws a MailTransportError when a Graph setting is
 * missing, the certificate cannot be read, or an id is malformed; nothing is sent while building.
 */
export function createNodeTransport(config: AimeatConfig): { transporter: Transporter; kind: EmailTransportKind } {
  if (config.emailTransport !== 'graph') {
    return { transporter: createTransport(smtpTransportOptions(config)), kind: 'smtp' };
  }
  const missing = graphSettingsMissing(config);
  if (missing.length) {
    throw new MailTransportError('GRAPH_NOT_CONFIGURED',
      `Mail is set to go through Microsoft Graph (AIMEAT_EMAIL_TRANSPORT=graph), and these settings are missing: ${missing.join(', ')}.`);
  }
  const certificate = config.entraCertificatePath ? loadEntraCertificate(config.entraCertificatePath) : null;
  const tokenSource = entraTokenSource({
    tenantId: config.entraTenantId!,
    clientId: config.entraClientId!,
    clientSecret: config.entraClientSecret,
    certificate,
    authority: config.entraAuthority,
  }, graphScope(config.graphUrl));
  const transporter = createTransport(graphTransport({ mailbox: config.graphMailbox!, graphUrl: config.graphUrl, tokenSource }));
  return { transporter, kind: 'graph' };
}
