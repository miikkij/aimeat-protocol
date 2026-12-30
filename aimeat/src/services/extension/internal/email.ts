/**
 * @file src/services/extension/internal/email.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The sandbox's `ctx.email` capability: the tiered rule for who an extension may email,
 *   and the stand-in for a road that cannot send mail. Moved out of services/extension/internal/ctx.ts by pure
 *   extraction (max-file-lines); extension-ctx.ts re-exports both names, so every importer resolves
 *   unchanged.
 * @structure buildExtensionEmail() · MULTI_RECIPIENT_REFUSAL · isSingleRecipient() · unavailableEmail()
 * @usage email: buildExtensionEmail({ storage, config, extName, extConfig, ownerName, emailService })
 * @version-history
 *   2026-12-30 — isSingleRecipient refuses a `to` that nodemailer 11 reads no address from.
 *   2026-12-24 — A mail to somebody else is refused while the usage watch blocks the account's mail sending;
 *     a mail to the owner's own address still goes (security review, item 49.4; Jouni, 2026-12-24).
 *   2026-12-17 — isSingleRecipient blanks the quoted names with utils/quoted-runs.ts in one pass; the
 *     pattern it replaces cost the square of a `to` of unclosed escaped quotes, which a script passes
 *     at up to its memory limit (128 kB: 2.5 s on the event loop; secaudit 2026-12, portion 24). Same answers.
 *   v1.1.3 — 2026-11-04 — A send goes through mail-gate.ts sendMail: the owner's own address as an owner
 *     mail, any other as a third-party mail bounded by the hourly allowance (codebase analysis
 *     2026-11-03, item B3).
 *   v1.1.2 — 2026-11-04 — The owner's own address is asked of owner-mail-address.ts provenOwnerAddress,
 *     which also compares it with the proven hash (codebase analysis 2026-11-03, item A9).
 *   v1.1.1 — 2026-10-27 — isSingleRecipient also asks the transport's own parser (nodemailer
 *     addressparser) for exactly one recipient, so a quote inside a comment no longer hides a list
 *     (secaudit2026oct26).
 *   v1.1.0 — 2026-10-25 — One message names one recipient: a `to` with several addresses is refused
 *     with a sentence telling the script to send one per recipient, so each recipient passes its own
 *     tier check. A send the tiers allow draws on the account's hourly allowance, the operator setting
 *     extensions.email_per_hour (200 by default, 0 no limit); past it the send is refused naming the
 *     setting (secaudit2026oct22, lead 325).
 *   v1.0.0 — 2026-10-25 — Moved from services/extension-ctx.ts. Tier 1 asks extensionConsentHolds
 *     (services/extension-consent.ts): the consent counts only when granted at or after the current
 *     extension's install and not expired, so a new install of a freed name inherits no earlier
 *     consent (secaudit2026oct22, extension-uninstall:name-keyed-consents-survive-reinstall).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import type { ExtensionCtx } from '../runtime.js';
import type { EmailService } from '../../email.js';
import addressparser from 'nodemailer/lib/addressparser';
import { logger } from '../../../utils/logger.js';
import { extensionConsentHolds } from './consent.js';
import { provenOwnerAddress } from '../../email/owner-mail-address.js';
import { mailHeld } from '../../account/limits.js';
import { sendMail, type MailIntent } from '../../mail-gate.js';
import { rateBuckets } from '../../rate-buckets.js';
import { EXT_EMAIL_PER_HOUR_DEFAULT } from '../../../config/extension-load.js';
import { blankQuotedRuns } from '../../../utils/quoted-runs.js';

/**
 * The tiered email capability, which is the one place a sandboxed script can reach a stranger.
 * Three ways to be allowed, checked in this order:
 *   Tier 2 — the operator set `emailPolicy: 'unrestricted'` on this extension's config. Only the
 *            operator can write that, and manifest config strips `__` keys, so a guest cannot.
 *   Tier 0 — the recipient IS the owner's own verified notification address.
 *   Tier 1 — the owner granted an `extension_email` consent naming this extension.
 * Anything else is refused and logged. Written once here because it was written three times before,
 * and a rule about who may be emailed is not a thing to keep re-deriving.
 */
export function buildExtensionEmail(deps: {
    storage: Storage;
    config: AimeatConfig;
    extName: string;
    extConfig: Record<string, unknown> | undefined;
    /** Bare owner name whose consents and verified address decide the answer. */
    ownerName: string;
    emailService: EmailService | undefined;
}): NonNullable<ExtensionCtx['email']> {
    const { storage, config, extName, extConfig, ownerName, emailService } = deps;
    const ownerGhii = ownerName.includes('@') ? ownerName : `${ownerName}@${config.nodeId}`;
    // A send the tier rule allowed: the account's allowance first, then the mail gate (mail-gate.ts).
    const send = async (intent: MailIntent, subject: string, body: string): Promise<boolean> => {
        const held = intent.kind === 'third-party' ? mailHeld(ownerGhii) : null;
        if (held) throw new Error(`${held.code}: ${held.message}`);
        takeExtensionEmail(config, ownerGhii);
        return await sendMail(emailService, intent, { form: 'notification', subject, body }) === 'sent';
    };
    const stranger = (to: string): MailIntent => ({ kind: 'third-party', to, count: { uncounted: STRANGER_BOUND, account: ownerGhii } });
    return async (to, subject, body) => {
        // One message names one recipient, so each recipient passes its own tier check below
        // (secaudit2026oct22, lead 325). Refused before anything else, with what to do instead.
        if (!isSingleRecipient(to)) throw new Error(MULTI_RECIPIENT_REFUSAL);
        if (!emailService?.enabled) {
            logger.warn(`[ext:${extName}] Email not available (SMTP not configured)`);
            return false;
        }
        if (extConfig?.emailPolicy === 'unrestricted') {
            return send(stranger(to), subject, body);
        }
        const account = await storage.getGHII(ownerGhii);
        const own = provenOwnerAddress(account);
        if (own && own === to) {
            return send({ kind: 'owner', account }, subject, body);
        }
        // A consent to the extension installed under this name now, unexpired: an earlier install's
        // consent does not pass to the next one (services/extension/internal/consent.ts; secaudit2026oct22).
        if (await extensionConsentHolds(storage, ownerGhii, 'extension_email', extName)) {
            return send(stranger(to), subject, body);
        }
        logger.warn(`[ext:${extName}] Email blocked: no authorization for recipient`);
        return false;
    };
}

/** What bounds an extension's mail to an address other than the owner's (mail-gate.ts third-party). */
const STRANGER_BOUND = 'The operator set emailPolicy unrestricted, or the owner granted this extension an extension_email '
    + 'consent; every send draws on the account\'s hourly extension mail allowance (extensions.email_per_hour, takeExtensionEmail).';

/** What a script is told when its `to` names more than one recipient, or none that can be read. */
export const MULTI_RECIPIENT_REFUSAL = 'INVALID_INPUT: ctx.email sends one message to one recipient, and "to" names several or is not a valid address. '
    + 'Send one message per recipient: call ctx.email once for each address, as alice@example.com or Alice <alice@example.com>.';

/**
 * Whether `to` names exactly one address, the way a mail library splits a recipient list: quoted
 * display names and comments set aside, no list separator (`,` `;`), no group (`:`), no line break,
 * and one `@`. `"Smith, John" <john@example.com>` is one recipient.
 *
 * The transport's own parser has the last word: `to` passes only when nodemailer's addressparser
 * also reads exactly one recipient from it. The two regexes alone disagreed with that parser on a
 * double quote inside a comment, which it treats as comment text (secaudit2026oct26). An entry it
 * reads no address from (`a@example.com Alice`) has an empty `address`, and the send would fail.
 */
export function isSingleRecipient(to: unknown): boolean {
    if (typeof to !== 'string') return false;
    // The quoted names are blanked in one pass: `/"(?:[^"\\]|\\.)*"/g` read to the end of `to` from
    // every quote of an unclosed run, the square of a `to` the script chose (utils/quoted-runs.ts).
    const bare = blankQuotedRuns(to, { '"': false }).replace(/\([^()]*\)/g, '');
    if (/[,;:\r\n]/.test(bare) || (bare.match(/@/g)?.length ?? 0) !== 1) return false;
    const read = addressparser(to, { flatten: true });
    return read.length === 1 && !!read[0].address;
}

/** One fixed one-hour window per account, the arithmetic every limiter on this node shares. */
const emailHour = rateBuckets(60 * 60_000);

/**
 * Count one ctx.email send against the account, or throw the refusal that names the setting. The
 * allowance is the operator setting extensions.email_per_hour (200 by default, 0 no limit), shared by
 * every extension that sends for the account (secaudit2026oct22, lead 325).
 */
function takeExtensionEmail(config: AimeatConfig, accountGhii: string): void {
    const max = config.extensionEmailPerHour ?? EXT_EMAIL_PER_HOUR_DEFAULT;
    if (max <= 0) return;
    const counted = emailHour(accountGhii, max);
    if (!counted.ok) {
        throw new Error(`RATE_LIMITED: this account's extensions have sent ${max} emails in the last hour, the most this server allows `
            + `(the operator setting extensions.email_per_hour). Try again in ${counted.retryAfterSec} seconds, or ask the operator to raise the setting.`);
    }
}

/** An email capability for a road that genuinely cannot send one. Returns false rather than being
 *  absent, so a script that calls `ctx.email(…)` gets the answer it always got instead of a
 *  TypeError. MCP uses this. */
export function unavailableEmail(extName: string, reason: string): NonNullable<ExtensionCtx['email']> {
    return async () => {
        logger.warn(`[ext:${extName}] Email not available (${reason})`);
        return false;
    };
}
