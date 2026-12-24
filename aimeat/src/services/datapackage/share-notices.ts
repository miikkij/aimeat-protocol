/**
 * @file src/services/datapackage/share-notices.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The mail an outside party gets when the data package shared with it changes under it
 *   (plan doc-mvwxcas3dom3, D6.2):
 *     - withdrawn: every party whose share was live when the owner withdrew the package;
 *     - superseded: every party whose live share PINS the version a new one replaced. A share that
 *       pins no version reads the newest one by itself, so a new version is no news to it, and a
 *       daily product would otherwise mail its readers every day.
 *   Only when the party has a contact that is an e-mail address and the node can send mail; otherwise
 *   nothing is sent and nothing is queued. Best-effort: a failed send is logged and the publish or the
 *   withdrawal it follows stands. The mail names the package and the owner, and nothing else of the
 *   owner's.
 * @structure EMAIL_RE · mailPartyContact · SHARE_MAIL · mailParties · noticeSuperseded · noticeWithdrawn
 * @usage void noticeSuperseded(deps, ownerGhii, name, previousHash, newHash);
 * @version-history
 *   2026-12-23 — mailPartyContact: one counted mail to one party, for the notice of a paid product that
 *     ended (services/exchange/product-ended.ts; security review portion 36).
 *   v1.1.0 — 2026-12-23 — One mail per party and event, and each takes a turn of the account's mail
 *     allowance: three shares of one party gave it three mails, and nothing counted them (security
 *     review portion 37, coherence C5).
 *   v1.0.2 — 2026-12-23 — Both mails in the data owner's language (en, fi, es).
 *   2026-11-04 — The running mail service is read from nodeContext() (services/node-context.ts) in place of
 *     getActiveEmailService (codebase analysis 2026-11-03, item D-i).
 *   v1.0.1 — 2026-11-04 — A notice goes through mail-gate.ts sendMail as a third-party mail (codebase
 *     analysis 2026-11-03, item B3).
 *   v1.0.0 — 2026-11-01 — Initial (plan doc-mvwxcas3dom3, D6.2).
 */
import type { ConsentRecord, Storage } from '../../storage/interface.js';
import { bare } from './contract.js';
import { nodeContext } from '../node/context.js';
import { sendMail } from '../mail-gate.js';
import { takeMailSendOnNode } from '../account/limits.js';
import { recipientLocale } from '../notifications/recipient-words.js';
import type { Locale } from '../../i18n.js';
import { localAccountName } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
import { isLiveShare, packageOfPattern, shareMetaOf } from '../parties/shares.js';
import { readParties } from '../parties/store.js';
import type { PartyRecord } from '../parties/contract.js';

/** The store this needs; ./store.ts imports this file, so its StoreDeps is not imported back. */
type StoreDeps = { storage: Storage };

/** A contact the node mails: one address, nothing around it. */
export const EMAIL_RE = /^[^\s@<>()",;]+@[^\s@<>()",;]+\.[^\s@<>()",;]+$/;

interface ShareMail { subject: string; body: (partyName: string) => string }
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

/**
 * The two mails. A party has no stored language, so they are in the owner's: the owner wrote the
 * package's name and knows the reader. `old` and `now` are the first characters of the versions' hashes.
 */
export const SHARE_MAIL: Record<Locale, {
    superseded: (name: string, owner: string, old: string, now: string) => ShareMail;
    withdrawn: (name: string, owner: string) => ShareMail;
}> = {
    en: {
        superseded: (name, owner, old, now) => ({
            subject: `A newer version of the data "${name}" is available`,
            body: who => `Hello ${who},\n\n${owner} published a new version of the data package "${name}" (sha256:${now}). `
                + `Your access covers the earlier version sha256:${old}, and that is what you keep reading. `
                + `Ask ${owner} to share the new version with you if you need it.\n`,
        }),
        withdrawn: (name, owner) => ({
            subject: `The data "${name}" is no longer shared with you`,
            body: who => `Hello ${who},\n\n${owner} withdrew the data package "${name}", and your access to it ended. `
                + 'New reads are refused. Copies you already have stay with you.\n',
        }),
    },
    fi: {
        superseded: (name, owner, old, now) => ({
            subject: `Datasta "${name}" on uusi versio`,
            body: who => `Hei ${who},\n\n${owner} julkaisi datapaketista "${name}" uuden version (sha256:${now}). `
                + `Sinulla on pääsy aiempaan versioon sha256:${old}, ja luet edelleen sitä. `
                + `Jos tarvitset uuden version, pyydä, että ${owner} jakaa sen sinulle.\n`,
        }),
        withdrawn: (name, owner) => ({
            subject: `Dataa "${name}" ei enää jaeta sinulle`,
            body: who => `Hei ${who},\n\n${owner} poisti datapaketin "${name}" jaosta, ja pääsysi siihen päättyi. `
                + 'Et voi enää lukea sitä. Kopiot, jotka sinulla jo on, jäävät sinulle.\n',
        }),
    },
    es: {
        superseded: (name, owner, old, now) => ({
            subject: `Hay una versión nueva de los datos "${name}"`,
            body: who => `Hola, ${who}:\n\n${owner} publicó una versión nueva del paquete de datos "${name}" (sha256:${now}). `
                + `Tu acceso es a la versión anterior, sha256:${old}, y es la que sigues leyendo. `
                + `Si necesitas la versión nueva, pide a ${owner} que la comparta contigo.\n`,
        }),
        withdrawn: (name, owner) => ({
            subject: `Los datos "${name}" ya no se comparten contigo`,
            body: who => `Hola, ${who}:\n\n${owner} retiró el paquete de datos "${name}" y tu acceso terminó. `
                + 'Ya no puedes leerlo. Las copias que ya tienes se quedan contigo.\n',
        }),
    },
};

/**
 * Mail each party of `shares` once, however many of the shares are its own. Answers how many mails
 * were sent. Each mail takes a turn of the account's mail allowance, as the party link does
 * (parties/invite.ts sendShareLink): the contact is an address the owner typed. With no turn left the
 * rest are not mailed and the log says how many (security review portion 37, C5).
 */
async function mailParties(
    deps: StoreDeps, ownerGhii: string, shares: ConsentRecord[], subject: string, body: (partyName: string) => string,
): Promise<number> {
    const mail = nodeContext().email;
    if (!mail?.enabled || !shares.length) return 0;
    const uids = new Set(shares.map(share => shareMetaOf(share).partyUid));
    const parties = (await readParties(deps.storage, ownerGhii)).parties
        .filter(p => uids.has(p.uid) && EMAIL_RE.test(p.contact?.trim() ?? ''));
    let sent = 0;
    for (const [i, party] of parties.entries()) {
        try {
            const turn = await takeMailSendOnNode(ownerGhii);
            if (!turn.ok) {
                logger.warn('datapackage share notice: the account has used its mail allowance, the rest are not mailed', { owner: ownerGhii, notMailed: parties.length - i });
                break;
            }
            if (await sendMail(mail, { kind: 'third-party', to: party.contact!.trim(), count: { turn } },
                { form: 'notification', subject, body: body(party.displayName || party.name) }) === 'sent') sent++;
        } catch (err) {
            logger.warn('datapackage share notice: a mail could not be sent', { owner: ownerGhii, party: party.name, error: String(err) });
        }
    }
    return sent;
}

/** Tell the parties whose live share pins `previousHash` that a new version replaced it. */
export async function noticeSuperseded(deps: StoreDeps, ownerGhii: string, name: string, previousHash: string, newHash: string): Promise<number> {
    const owner = localAccountName(ownerGhii);
    const consents = await deps.storage.listConsents(ownerGhii, { status: 'active' });
    const pinned = consents.filter(c => c.recipient.startsWith('party:') && packageOfPattern(c.dataPattern) === name && isLiveShare(c)
        && bare(shareMetaOf(c).pinnedVersion ?? '') === bare(previousHash));
    const words = SHARE_MAIL[await recipientLocale(deps.storage, ownerGhii)].superseded(name, owner, bare(previousHash).slice(0, 12), bare(newHash).slice(0, 12));
    return mailParties(deps, ownerGhii, pinned, words.subject, words.body);
}

/** Tell the parties of the shares a withdrawal ended. `ended` is the shares as they were before. */
export async function noticeWithdrawn(deps: StoreDeps, ownerGhii: string, name: string, ended: ConsentRecord[]): Promise<number> {
    const owner = localAccountName(ownerGhii);
    const words = SHARE_MAIL[await recipientLocale(deps.storage, ownerGhii)].withdrawn(name, owner);
    return mailParties(deps, ownerGhii, ended, words.subject, words.body);
}
