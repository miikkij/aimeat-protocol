/**
 * @file src/services/email/server-notice.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Tells the operators when the node starts to give its mail password to another server.
 *   The server, the port and the encryption are settings an operator's agent may change, and that
 *   stays; the password is set by whoever runs the node, and follows them. So a change of any of them
 *   while a password is set opens one entry on the Security page, and the operators are told as of any
 *   other entry there. The node keeps the last server it used, so a change made while it was stopped is
 *   told at the start, and of several processes one tells it.
 * @structure MAIL_SERVER_INCIDENT_TYPE · MAIL_SERVER_KEY · noteMailServer(storage, config)
 * @usage void noteMailServer(storage, config); // each time a mail transport is made (services/email.ts)
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 50, F-ffd883bcca: the part that takes nothing away).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import { emitChange } from '../event-bus.js';
import { updateRecord, UNCHANGED } from '../record-cas.js';
import { recordSecurityIncident, securityOwner } from '../security-incident.js';

export const MAIL_SERVER_INCIDENT_TYPE = 'mail_server_changed';
/** Under system@<node>: the mail server the node used last. */
export const MAIL_SERVER_KEY = 'email.server-in-use';

type ServerConfig = Pick<AimeatConfig, 'nodeId' | 'emailTransport' | 'smtpHost' | 'smtpPort' | 'smtpSecure' | 'smtpRejectUnauthorized' | 'smtpPass'>;

/** Where the mail password goes and how it is protected on the way, in the names of the settings. */
const serverOf = (c: ServerConfig): string =>
  `${c.smtpHost}:${c.smtpPort} (smtp_secure=${c.smtpSecure}, smtp_reject_unauthorized=${c.smtpRejectUnauthorized})`;

/** Note the server in use, and open the Security page entry when it is another one than last time. Never throws. */
export async function noteMailServer(storage: Storage, config: ServerConfig): Promise<void> {
  if (config.emailTransport === 'graph' || !config.smtpHost) return;
  try {
    const now = serverOf(config);
    let before: string | null = null;
    await updateRecord<{ server?: string }>(storage, `system@${config.nodeId}`, MAIL_SERVER_KEY,
      v => (v && typeof v === 'object' ? v as { server?: string } : {}),
      (cur) => {
        before = cur.server === now ? null : cur.server ?? null;
        return cur.server === now ? UNCHANGED : { server: now };
      }, { tag: 'email' });
    if (!before || !config.smtpPass) return;
    const { recorded } = await recordSecurityIncident(storage, config, {
      type: MAIL_SERVER_INCIDENT_TYPE, code: 'MAIL_PASSWORD_GOES_ELSEWHERE', actorGhii: securityOwner(config.nodeId), source: 'mail-transport',
      detail: `The node's mail goes to ${now}, and went to ${before}. A mail password is set, so the node gives the mail user name and password to the new server. `
        + 'The operator trail names who changed the setting, when it was changed on the node. If nobody meant to change it, set the server back and change the mail password at the mail provider.',
      params: { from: before, to: now },
    });
    if (recorded) emitChange('security');
  } catch (err) {
    logger.warn('noteMailServer: the Security page entry for a changed mail server is best-effort', { error: String(err) });
  }
}
