/**
 * @file src/config/types-smtp.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The outgoing mail settings (config/smtp.ts smtpDefaults()). Mixed into AimeatConfig,
 *   which had reached the 800-line ceiling; the fields moved here verbatim, beside the two SMTP time
 *   limits that pushed it over.
 * @structure EmailTransportKind · SmtpConfig
 * @usage export interface AimeatConfig extends SmtpConfig { … }
 * @version-history
 *   v1.1.0 — 2026-12-09 — emailTransport and the Microsoft Graph settings (entra*, graphMailbox, graphUrl).
 *   v1.0.0 — 2026-11-04 — Extracted from config-types.ts (max-file-lines), with smtpConnectTimeoutMs and
 *     smtpSocketTimeoutMs (codebase analysis 2026-11-03, HA stage 1).
 */

/** How the node's own mail leaves it: an SMTP server, or Microsoft Graph as one mailbox. */
export type EmailTransportKind = 'smtp' | 'graph';

export interface SmtpConfig {
  /** email.transport: 'smtp' (default) or 'graph'. Read once at start. */
  emailTransport: EmailTransportKind;
  /** The Entra directory (tenant) id or domain that owns the mailbox (email.entra_tenant_id). */
  entraTenantId: string | null;
  /** The app registration's application (client) id (email.entra_client_id). */
  entraClientId: string | null;
  /** The app's client secret: environment only, never shown (email.entra_client_secret). */
  entraClientSecret: string | null;
  /** A PEM file with the app's certificate and private key: environment only (email.entra_certificate_path). */
  entraCertificatePath: string | null;
  /** The mailbox the node sends as through Graph (email.graph_mailbox). */
  graphMailbox: string | null;
  /** Origin of Entra's sign-in host: environment only, the public cloud by default (email.entra_authority). */
  entraAuthority: string;
  /** Origin of Microsoft Graph: environment only, the public cloud by default (email.graph_url). */
  graphUrl: string;
  // Email / SMTP (Phase 1.1)
  smtpHost: string | null;
  smtpPort: number;
  smtpUser: string | null;
  smtpPass: string | null;
  smtpFrom: string;
  /** The Reply-To of a report an agent or an app mails its owner; null: replies go to the From. */
  smtpReplyTo: string | null;
  /** Mails one agent or app may cause its owner in 24 hours (notification-create.ts mailOwnerFrom); 0: no limit. */
  emailReportsPerSenderDay: number;
  smtpSecure: boolean;
  smtpRejectUnauthorized: boolean;
  /** How long one SMTP attempt waits to connect, and again for the greeting, in ms; 0: the library's own 2 minutes. */
  smtpConnectTimeoutMs: number;
  /** How long an open SMTP connection may stay silent, in ms; 0: the library's own 10 minutes. */
  smtpSocketTimeoutMs: number;
  emailConfirmationRequired: boolean;
  emailEnabled: boolean;
}
