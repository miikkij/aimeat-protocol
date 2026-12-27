/**
 * @file contact-mail.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Mail to the contact address of an outside party, for every caller that has something to
 *     tell it.
 * @structure EMAIL_RE · mailPartyContact
 * @usage import { EMAIL_RE } from '../parties/contact-mail.js';
 * @version-history
 *   v1.0.0 — 2026-12-27 — Moved from datapackage/share-notices.ts unchanged (folder boundaries, phase 4).
 */
import { nodeContext } from '../node/context.js';
import { sendMail } from '../mail-gate.js';
import { takeMailSendOnNode } from '../account/limits.js';
import { logger } from '../../utils/logger.js';
import type { PartyRecord } from './contract.js';

/** A contact the node mails: one address, nothing around it. */
export const EMAIL_RE = /^[^\s@<>()",;]+@[^\s@<>()",;]+\.[^\s@<>()",;]+$/;

/**
 * Mail one party of `ownerGhii` at its contact, one turn of the owner's mail allowance. False when the contact is
 * no address, the node sends no mail, no turn is left, or the send failed.
 */
export async function mailPartyContact(ownerGhii: string, party: PartyRecord, subject: string, body: string): Promise<boolean> {
    const mail = nodeContext().email;
    const to = party.contact?.trim();
    if (!mail?.enabled || !to || !EMAIL_RE.test(to)) return false;
    try {
        const turn = await takeMailSendOnNode(ownerGhii);
        if (!turn.ok) {
            logger.warn('datapackage share notice: the account has used its mail allowance, the party is not mailed', { owner: ownerGhii, party: party.name });
            return false;
        }
        return await sendMail(mail, { kind: 'third-party', to, count: { turn } }, { form: 'notification', subject, body }) === 'sent';
    } catch (err) {
        logger.warn('datapackage share notice: a mail could not be sent', { party: party.name, error: String(err) });
        return false;
    }
}
