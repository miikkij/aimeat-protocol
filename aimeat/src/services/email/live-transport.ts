/**
 * @file src/services/email/live-transport.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The mail transport of the running settings. The Config page says a saved mail server
 *   applies at once, while the transport was made once at start and the mail went on to the server the
 *   node started with. This one compares the settings the transport reads each time it is asked, and
 *   makes a new one when they changed, whichever source changed them (the page, chat, Consul, another
 *   process of the node). A setting that takes effect at the next start is not in the running config
 *   until then, so it changes nothing here either.
 * @structure LiveTransport · liveTransport(config, onServer)
 * @usage const mail = liveTransport(config); if (mail.current()) await mail.sendMail(message);
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 50, C3).
 */
import type { SendMailOptions, Transporter } from 'nodemailer';
import type { AimeatConfig } from '../../config.js';
import { mailIsOn, mailServerReady } from '../../config/smtp.js';
import { logger } from '../../utils/logger.js';
import { createNodeTransport, graphSettingsMissing } from './node-transport.js';
import { noteMailFailure } from './transport-health.js';

export interface LiveTransport {
  /** The transport the running settings give, or null when they give none. */
  current(): Transporter | null;
  sendMail(message: SendMailOptions): Promise<unknown>;
}

/** What the transport is made from (services/email/node-transport.ts). A changed one makes a new transport. */
const madeFrom = (c: AimeatConfig): string => JSON.stringify([
  c.emailEnabled, c.emailTransport, c.smtpHost, c.smtpPort, c.smtpSecure, c.smtpRejectUnauthorized, c.smtpUser, c.smtpPass,
  c.smtpConnectTimeoutMs, c.smtpSocketTimeoutMs, c.entraTenantId, c.entraClientId, c.entraClientSecret, c.entraCertificatePath,
  c.graphMailbox, c.entraAuthority, c.graphUrl,
]);

/** `onServer` is told of each transport that is made, the first one included. */
export function liveTransport(config: AimeatConfig, onServer?: () => void): LiveTransport {
  let from: string | null = null;
  let transporter: Transporter | null = null;

  const make = (): Transporter | null => {
    // Graph chosen with a setting missing is not "mail is off": it is a mistake the Email page names,
    // so createNodeTransport() is asked and its refusal recorded below.
    const graphIncomplete = config.emailTransport === 'graph' && graphSettingsMissing(config).length > 0;
    if (!mailIsOn(config) && !graphIncomplete) {
      // A mail server with the switch off sends nothing, sign-in mail included. Until 2026-12-23 the switch
      // in the environment did nothing, so a node that has both must hear of it at its first start since.
      if (mailServerReady(config)) logger.warn('Email service disabled: a mail server is set, and email.enabled (AIMEAT_EMAIL_ENABLED) is false. No mail is sent, sign-in mail included');
      else logger.info('Email service disabled (no mail transport configured)');
      return null;
    }
    try {
      const made = createNodeTransport(config).transporter;
      logger.info(`Email service sends through ${config.emailTransport === 'graph' ? 'Microsoft Graph' : 'SMTP'}`);
      return made;
    } catch (err) {
      const f = noteMailFailure(err);
      logger.error(`Email service disabled: ${f.code}: ${f.message}`);
      return null;
    }
  };

  const current = (): Transporter | null => {
    const now = madeFrom(config);
    if (now !== from) {
      from = now;
      transporter = make();
      if (transporter) onServer?.();
    }
    return transporter;
  };

  return {
    current,
    async sendMail(message) {
      const t = current();
      if (!t) throw new Error('no mail transport is configured');
      return t.sendMail(message);
    },
  };
}
