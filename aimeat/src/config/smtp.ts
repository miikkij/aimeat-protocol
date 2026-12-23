/**
 * @file src/config/smtp.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The outgoing mail settings: the SMTP server the node sends through, and whether a new
 *   account must confirm its address. A pure move out of config.ts (max-file-lines), unchanged: the
 *   spread stands where the nine lines stood.
 * @structure EmailTransportKind · isValidTenantId · isValidClientId · EMAIL_TRANSPORTS · graphSettingsComplete() ·
 *   smtpDefaults() · mailServerReady() · mailIsOn() · followMailServer()
 * @usage
 *   import { smtpDefaults } from './smtp.js';
 *   const config = { ...smtpDefaults(), ... };
 * @version-history
 *   v1.5.0 — 2026-12-23 — mailIsOn(): whether the node sends mail is decided here, from the switch
 *     (AIMEAT_EMAIL_ENABLED, email.enabled) and the mail server, whichever source gave them. The switch
 *     had no effect from the environment, and a server saved on the Config page left mail off
 *     (security review portion 50, C3).
 *   v1.4.0 — 2026-12-09 — The transport choice (AIMEAT_EMAIL_TRANSPORT smtp | graph, default smtp) and
 *     the Microsoft Graph settings: AIMEAT_EMAIL_ENTRA_TENANT_ID, _CLIENT_ID, _CLIENT_SECRET,
 *     _CERTIFICATE_PATH, _AUTHORITY, AIMEAT_EMAIL_GRAPH_MAILBOX and AIMEAT_EMAIL_GRAPH_URL. With graph,
 *     emailEnabled follows those settings instead of the SMTP host.
 *   v1.3.0 — 2026-11-04 — smtpConnectTimeoutMs (AIMEAT_SMTP_CONNECT_TIMEOUT_MS, default 10 s) and
 *     smtpSocketTimeoutMs (AIMEAT_SMTP_SOCKET_TIMEOUT_MS, default 60 s), 0 the mail library's own
 *     (codebase analysis 2026-11-03, HA stage 1).
 *   v1.2.0 — 2026-11-02 — emailReportsPerSenderDay (AIMEAT_EMAIL_REPORTS_PER_SENDER_DAY): how many mails
 *     one agent or app may cause its owner in a day, default 10, 0 no limit (secaudit2026nov02d round 13).
 *   v1.1.0 — 2026-10-31 — smtpReplyTo (AIMEAT_SMTP_REPLY_TO): the Reply-To of an agent's or app's report
 *     mail to its owner (Jouni, 2026-10-31 20.14).
 *   v1.0.0 — 2026-10-20 — Moved from config.ts, unchanged.
 */
import type { EmailTransportKind, SmtpConfig } from './types-smtp.js';
export type { EmailTransportKind } from './types-smtp.js';

/** AIMEAT_EMAIL_REPORTS_PER_SENDER_DAY as a whole number of 0 or more, else the default 10. */
function reportsPerSenderDay(raw: string | undefined): number {
  const n = raw === undefined || raw.trim() === '' ? NaN : Number(raw);
  return Number.isInteger(n) && n >= 0 ? n : 10;
}

/** A time limit in ms from the environment: a whole number of 0 or more, else the default. */
function timeoutMs(raw: string | undefined, fallback: number): number {
  const n = raw === undefined || raw.trim() === '' ? NaN : Number(raw);
  return Number.isInteger(n) && n >= 0 ? n : fallback;
}

/** An Entra tenant id: the directory's GUID or one of its domains. Never `common` or `organizations`. */
export function isValidTenantId(v: unknown): v is string {
  if (typeof v !== 'string') return false;
  if (/^(common|organizations|consumers)$/i.test(v)) return false;
  return /^[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$/.test(v);
}

/** An Entra application (client) id: a GUID. */
export function isValidClientId(v: unknown): v is string {
  return typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
}

/** How the node's own mail leaves it: an SMTP server, or Microsoft Graph as one mailbox. */
export const EMAIL_TRANSPORTS: readonly EmailTransportKind[] = ['smtp', 'graph'];

/** AIMEAT_EMAIL_TRANSPORT as one of the transports; anything else is the default, smtp. */
function transportOf(raw: string | undefined): EmailTransportKind {
  const v = (raw ?? '').trim().toLowerCase();
  return (EMAIL_TRANSPORTS as readonly string[]).includes(v) ? v as EmailTransportKind : 'smtp';
}

/** The Microsoft Graph settings, from the environment (services/email/node-transport.ts reads them). */
function graphDefaults() {
  const s = (v: string | undefined): string | null => v?.trim() || null;
  return {
    emailTransport: transportOf(process.env.AIMEAT_EMAIL_TRANSPORT),
    entraTenantId: s(process.env.AIMEAT_EMAIL_ENTRA_TENANT_ID),
    entraClientId: s(process.env.AIMEAT_EMAIL_ENTRA_CLIENT_ID),
    // Secrets: from the environment only, never shown, never set from the admin API.
    entraClientSecret: s(process.env.AIMEAT_EMAIL_ENTRA_CLIENT_SECRET),
    entraCertificatePath: s(process.env.AIMEAT_EMAIL_ENTRA_CERTIFICATE_PATH),
    graphMailbox: s(process.env.AIMEAT_EMAIL_GRAPH_MAILBOX),
    // Where the secret is sent and where the mail goes. A national cloud (or a test server) names its own.
    entraAuthority: s(process.env.AIMEAT_EMAIL_ENTRA_AUTHORITY) ?? 'https://login.microsoftonline.com',
    graphUrl: s(process.env.AIMEAT_EMAIL_GRAPH_URL) ?? 'https://graph.microsoft.com',
  };
}

/**
 * True when the Graph transport has what it needs to try: a tenant, an app, a mailbox and either a
 * secret or a certificate. Whether those are right is told by the first send.
 */
export function graphSettingsComplete(g: Pick<SmtpConfig, 'entraTenantId' | 'entraClientId' | 'graphMailbox' | 'entraClientSecret' | 'entraCertificatePath'>): boolean {
  return !!(g.entraTenantId && g.entraClientId && g.graphMailbox && (g.entraClientSecret || g.entraCertificatePath));
}

type MailServerSettings = Pick<SmtpConfig, 'emailTransport' | 'smtpHost' | 'entraTenantId' | 'entraClientId' | 'graphMailbox' | 'entraClientSecret' | 'entraCertificatePath'>;

/** True when the chosen transport has its settings: a server named for smtp, the Graph settings for graph. */
export function mailServerReady(c: MailServerSettings): boolean {
  return c.emailTransport === 'graph' ? graphSettingsComplete(c) : !!c.smtpHost;
}

/** Whether this node sends mail: the switch is on and the transport has its settings. Every reader asks this. */
export function mailIsOn(c: MailServerSettings & Pick<SmtpConfig, 'emailEnabled'>): boolean {
  return c.emailEnabled && mailServerReady(c);
}

/**
 * An `email.enabled` nobody set follows the mail server on the running config, so a server that arrives
 * later (the database, Consul, the Config page) turns mail on as one in the environment does. A value
 * written to it from any of them is the operator's choice, and stands from then on.
 */
export function followMailServer(config: SmtpConfig): void {
  let chosen = switchFromEnv();
  Object.defineProperty(config, 'emailEnabled', {
    enumerable: true, configurable: true,
    get: () => chosen ?? mailServerReady(config),
    set: (v: boolean | null) => { chosen = v; },
  });
}

/** AIMEAT_EMAIL_ENABLED, or null when it is unset. The start wrote the clear spellings as true or false (config/start-check.ts). */
function switchFromEnv(): boolean | null {
  const v = process.env.AIMEAT_EMAIL_ENABLED?.trim();
  return v ? v === 'true' : null;
}

/**
 * The outgoing mail settings, from the environment. `emailEnabled` is the switch, and what
 * mailServerReady says of these settings when the switch is unset.
 */
export function smtpDefaults() {
  const graph = graphDefaults();
  const smtpHost = process.env.AIMEAT_SMTP_HOST || null;
  return {
    ...graph,
    smtpHost,
    smtpPort: parseInt(process.env.AIMEAT_SMTP_PORT ?? '587', 10),
    smtpUser: process.env.AIMEAT_SMTP_USER ?? null,
    smtpPass: process.env.AIMEAT_SMTP_PASS ?? null,
    smtpFrom: process.env.AIMEAT_SMTP_FROM ?? 'AIMEAT <noreply@localhost>',
    // Where a reply goes to the report an agent or an app mails its owner (Reply-To); null: the From.
    smtpReplyTo: process.env.AIMEAT_SMTP_REPLY_TO?.trim() || null,
    // How many mails one agent or app may cause its owner in a day (its reports and the results of
    // its delivering schedules); 0: no limit.
    emailReportsPerSenderDay: reportsPerSenderDay(process.env.AIMEAT_EMAIL_REPORTS_PER_SENDER_DAY),
    smtpSecure: process.env.AIMEAT_SMTP_SECURE === 'true',
    smtpRejectUnauthorized: process.env.AIMEAT_SMTP_REJECT_UNAUTHORIZED !== 'false',
    // How long one send attempt waits for the mail server to connect and greet, and how long an open
    // connection may stay silent; 0: the mail library's own limits (2 minutes, 10 minutes).
    smtpConnectTimeoutMs: timeoutMs(process.env.AIMEAT_SMTP_CONNECT_TIMEOUT_MS, 10_000),
    smtpSocketTimeoutMs: timeoutMs(process.env.AIMEAT_SMTP_SOCKET_TIMEOUT_MS, 60_000),
    emailConfirmationRequired: process.env.AIMEAT_EMAIL_CONFIRMATION_REQUIRED === 'true',
    emailEnabled: switchFromEnv() ?? mailServerReady({ ...graph, smtpHost }),
  };
}
