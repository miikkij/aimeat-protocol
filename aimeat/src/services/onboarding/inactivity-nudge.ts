/**
 * @file src/services/onboarding/inactivity-nudge.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One friendly email to somebody nobody has seen for a fortnight, carrying a prompt
 *   they can run the moment they read it.
 *
 *   **It adds no storage.** "Last seen" is not a column here, because the node already records
 *   three timestamps that each mean a person was alive, and the largest of the three is the
 *   answer: a browser session refreshing, an AI connector calling, or a plain sign-in. A new
 *   `lastActiveAt` column would have to be back-filled and would still say nothing about the
 *   fortnight before it existed. The nightly job pays for the reads instead — nightly is exactly
 *   where that trade is cheap.
 *
 *   Deliberately: **an agent that has been working counts as the person being alive.** Emailing
 *   somebody "we have not seen you" while their AI has been writing to their account all week is
 *   the failure mode worth designing against, not the one worth optimising.
 *
 *   Consent is the switch that already exists. `settings.email_notifications` has been written by
 *   the profile for a long time and read by nothing — every email footer promised a control that
 *   governed nothing. This job honours it, and so does the older rescue pass.
 *
 *   **Off unless the operator turns it on** (`AIMEAT_INACTIVITY_NUDGE=true`). It is unsolicited
 *   mail to real people; the default cannot be "starts sending".
 * @structure
 *   - lastSeenAt(storage, ghii): the max of the three existing signals
 *   - runInactivityNudgeJob(config, storage, opts?): the nightly pass
 *   - nudgeEmailContent(config, locale, prompt): the copy, en + fi + es
 * @usage
 *   // Registered as core handler 'inactivity-nudge' in services/core-jobs/core-jobs.ts.
 *   await runInactivityNudgeJob(config, storage);
 * @version-history
 *   2026-12-30 — The marker is read by the type of each field, and an account whose records cannot be read
 *     is logged and left out, so every other quiet account still gets its mail (security review portion 98).
 *   2026-12-26 — The account is read again before its mail, and the marker and the mail log are written
 *     only while it stands: an account erased, made anew under the name or deactivated during the pass
 *     gets no mail and no record (security review portion 64, F-422e67b79e).
 *   2026-12-23 — The mail in Spanish for a Spanish account, and the approved words in fi and en.
 *   2026-11-13 — ONBOARDING_KEYS comes from onboarding/markers.ts, not from onboarding-funnel.ts, which
 *     loads this file in its rescue pass (structure programme 2026-11, unit 4).
 *   2026-11-05 — The mail service is read from nodeContext(), the last service-locator call in src/
 *     (codebase analysis 2026-11-03, item D-i; Jouni 2026-11-05, decision 5).
 *   2026-11-04 — No plain setMemory for a storage without setMemoryIfVersion or createMemoryIfAbsent:
 *     both are required on Storage (codebase analysis 2026-11-03, item D-e).
 *   v1.0.4 — 2026-11-04 — The nudge goes through mail-gate.ts sendMail as an owner mail (codebase
 *     analysis 2026-11-03, item B3).
 *   v1.0.3 — 2026-11-04 — Mails only an address owner-mail-address.ts provenOwnerAddress proves, not
 *     any address of an account at level 1 or above: a change of address leaves the level (codebase
 *     analysis 2026-11-03, item A9).
 *   v1.0.2 — 2026-10-18 — The marker is written before the email, on the version the pass read
 *     (createMemoryIfAbsent / setMemoryIfVersion), and marked delivered after a send that worked.
 *   v1.0.1 — 2026-10-05 — HTML is escaped with escapeHtml (utils/html-escape.ts), which escapes all five characters (secaudit 2026-10, C8).
 *   v1.0.0 — 2026-08-07 — Initial.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { GHIIRecord } from '../../storage/types/identity.js';
import { nodeContext } from '../node/context.js';
import { emailTemplateLang, outboundEmailHtml } from '../email/templates.js';
import { readNotificationSettings, appendMailLog } from '../notifications/settings.js';
import { provenOwnerAddress } from '../email/owner-mail-address.js';
import { accountsNow } from '../account/late-write.js';
import { deactivatedSince } from '../account/deactivated.js';
import { sendMail } from '../mail-gate.js';
import { ONBOARDING_KEYS, whileHere } from './markers.js';
import { buildWelcomeMatPrompt } from '../welcome/mat-prompt.js';
import { logger } from '../../utils/logger.js';
import { escapeHtml } from '../../utils/html-escape.js';
import { dateValue, objectValue, wholeValue } from '../../utils/stored-value.js';

/** How long a silence has to last before it is worth a message. */
export const INACTIVITY_DAYS = 14;
/**
 * And how long before the same person may be nudged again. Without it a nightly job mails whoever
 * is still quiet every single night — the single most likely way this feature turns into spam.
 */
export const NUDGE_COOLDOWN_DAYS = 60;

/**
 * Accounts that went quiet BEFORE this shipped are left alone. Someone who drifted away months ago
 * getting "we have not seen you in a while" reads as a system that has been watching, not helping
 * — the same reasoning the onboarding rescue states for its own epoch.
 */
export const NUDGE_FEATURE_EPOCH = '2026-08-07T00:00:00Z';

const DAY_MS = 24 * 3600 * 1000;

/** Largest of a set of ISO timestamps, as epoch millis; 0 when none parse. */
function maxTime(...values: Array<string | null | undefined>): number {
    let best = 0;
    for (const v of values) {
        if (!v) continue;
        const t = Date.parse(v);
        if (Number.isFinite(t) && t > best) best = t;
    }
    return best;
}

/**
 * When this person was last demonstrably alive, from signals the node already keeps:
 *   - a browser session's `lastUsedAt`, bumped on every refresh-token rotation,
 *   - a chat instance's `lastSeen`, bumped on every MCP call their AI makes,
 *   - `lastLoginAt`, which alone is far too coarse: with a 30-day idle refresh window a daily user
 *     can carry a month-old value, so it is the floor rather than the answer.
 * Returns 0 when nothing is known, which the caller treats as "cannot tell" rather than "gone".
 */
export async function lastSeenAt(storage: Storage, g: GHIIRecord): Promise<number> {
    let best = maxTime(g.lastLoginAt, g.createdAt);
    try {
        const sessions = await storage.listActiveSessions(g.ownerName);
        best = Math.max(best, maxTime(...sessions.map(s => s.lastUsedAt)));
    } catch (err) {
        logger.warn('inactivity-nudge: session read failed', { owner: g.ownerName, error: String(err) });
    }
    try {
        const instances = await storage.listChatInstances({ ownerName: g.ownerName });
        best = Math.max(best, maxTime(...instances.map(i => i.lastSeen)));
    } catch (err) {
        logger.warn('inactivity-nudge: chat instance read failed', { owner: g.ownerName, error: String(err) });
    }
    return best;
}

/**
 * May the node send this person a non-transactional email?
 *
 * Reads `settings.email_notifications`, the key the profile's notification tab has been writing
 * all along.
 *
 * `defaultWhenAbsent` exists because the two callers genuinely differ, and getting it wrong is
 * visible to the user either way:
 *
 *   - The NUDGE passes **false**. The toggle in the profile renders unchecked when nothing is
 *     stored, so somebody who looks at it sees "off". Sending anyway would make the switch a lie
 *     in exactly the way this work set out to fix.
 *   - The onboarding RESCUE passes **true**, preserving what it does today. Flipping it would
 *     silently switch off a working feature for every account that has never opened the tab, which
 *     is not a change to make as a side effect.
 */
export async function mayEmailOwner(
    storage: Storage, ghii: string, defaultWhenAbsent = false,
): Promise<boolean> {
    try {
        // The Email page (2026-08-30) writes the decision into notifications.settings; an owner who
        // decided there is answered from there. One who never did falls through to the old switch.
        const settings = await readNotificationSettings(storage, ghii);
        if (typeof settings.email.nudge === 'boolean') return settings.email.nudge;
        const rec = await storage.getMemory(ghii, 'settings.email_notifications');
        if (!rec) return defaultWhenAbsent;
        const v = rec.value as { enabled?: boolean } | boolean | undefined;
        if (typeof v === 'boolean') return v;
        if (v && typeof v === 'object' && typeof v.enabled === 'boolean') return v.enabled;
        return defaultWhenAbsent;
    } catch (err) {
        // A read failure must not become a send: silence is recoverable, an unwanted email is not.
        logger.warn('inactivity-nudge: consent read failed', { ghii, error: String(err) });
        return false;
    }
}

interface NudgeCopy { subject: string; heading: string; paragraphs: string[]; closing: string }

/**
 * The words. Short, not disappointed in anyone, and the prompt is IN the message — the point is
 * that reading the email and doing the thing are the same action.
 */
export function nudgeEmailContent(config: AimeatConfig, locale: string, displayName: string): NudgeCopy {
    const url = config.baseUrl;
    if (locale === 'fi') {
        return {
            subject: 'AIMEAT-tilisi on yhä käytössä',
            heading: `Hei ${displayName}`,
            paragraphs: [
                'Et ole käynyt AIMEATissa vähään aikaan. Tilisi on yhä käytössä, ja kaikki tekemäsi on tallessa.',
                'Jos sinulla on hetki aikaa, alla on kehote, jonka voit kopioida sellaisenaan omaan tekoälykeskusteluusi. Se päivittää esittelysivusi eli sen sivun, jonka muut näkevät sinusta.',
            ],
            closing: `Koti-sivusi osoite: ${url}/v1/home`,
        };
    }
    if (locale === 'es') {
        return {
            subject: 'Tu cuenta de AIMEAT sigue disponible',
            heading: `Hola, ${displayName}`,
            paragraphs: [
                'Hace tiempo que no entras en AIMEAT. Tu cuenta sigue disponible y todo lo que hiciste está guardado.',
                'Si tienes unos minutos, copia el prompt de abajo tal cual en el chat de tu propia IA. Actualiza tu página de presentación, la que ven los demás cuando te buscan.',
            ],
            closing: `La dirección de tu página de Inicio: ${url}/v1/home`,
        };
    }
    return {
        subject: 'Your AIMEAT account is still active',
        heading: `Hello ${displayName}`,
        paragraphs: [
            'You have not visited AIMEAT in a while. Your account is still active, and everything you made is saved.',
            'If you have a few minutes, the prompt below can be copied straight into your own AI chat. It refreshes your introduction page, the page other people see when they look you up.',
        ],
        closing: `The address of your Home page: ${url}/v1/home`,
    };
}

/**
 * The nightly pass. One email per quiet account, at most once every cooldown.
 *
 * Order matters and is the same order the rescue uses, for the same reason: eligibility, then
 * CONSENT, then marker, then send. Writing the marker before the consent check would mean someone
 * who later turns notifications back on is never reached again; writing it before the send means
 * two passes at once send once.
 */
export async function runInactivityNudgeJob(
    config: AimeatConfig,
    storage: Storage,
    /** Test seam: freeze the clock and the epoch. Production callers pass nothing. */
    opts: { now?: number; epoch?: number } = {},
): Promise<{ sent: number; considered: number }> {
    if (!config.inactivityNudge) return { sent: 0, considered: 0 };
    const email = nodeContext().email;
    if (!email || !email.enabled) return { sent: 0, considered: 0 };

    const now = opts.now ?? Date.now();
    const epoch = opts.epoch ?? Date.parse(NUDGE_FEATURE_EPOCH);
    const startedAt = new Date().toISOString();
    const ghiis = await storage.listGHIIs();
    let sent = 0;
    let considered = 0;

    const nudgeOne = async (g: GHIIRecord): Promise<void> => {
        // Proven address only: an unproven notificationEmail can be somebody else's address, and the
        // account's level stays when the address changes (owner-mail-address.ts).
        const to = provenOwnerAddress(g);
        if (!to) return;
        if (g.username.startsWith('uxtest-')) return;   // measurement accounts stay out of this

        const seen = await lastSeenAt(storage, g);
        if (!seen) return;                              // nothing known: not evidence of absence
        // Epoch compared on the SILENCE, not on account age: an old account that went quiet
        // yesterday is exactly who this is for; one that went quiet last spring is not.
        if (seen < epoch) return;
        // Compare epoch millis, never formatted dates — core jobs run in server-local time and a
        // calendar-date comparison in a nightly job is how a pipeline goes quietly dead.
        if (now - seen < INACTIVITY_DAYS * DAY_MS) return;
        considered++;

        // The marker is a memory record the account can write itself, so each field is read by its type;
        // a time of another form counts as no earlier mail.
        const marker = await storage.getMemory(g.ghii, ONBOARDING_KEYS.inactivityNudge);
        const held = objectValue(marker?.value);
        const prev = dateValue(held?.sentAt);
        const prevAt = prev ? Date.parse(prev) : 0;
        if (prevAt && now - prevAt < NUDGE_COOLDOWN_DAYS * DAY_MS) return;

        if (!await mayEmailOwner(storage, g.ghii)) return;

        // The list was read when the pass began, and the pass can run for minutes. The account is
        // read once more here: one erased, made anew under the same name or deactivated since then
        // gets nothing, and the mail goes to the address the account has now.
        const accounts = await accountsNow(storage, g.ghii, [], { startedAt });
        const account = await storage.getGHII(g.ghii);
        if (!account || !provenOwnerAddress(account) || await deactivatedSince(storage, g.ghii)) return;

        const locale = emailTemplateLang(account.locale);
        const displayName = account.displayName || account.username;
        const c = nudgeEmailContent(config, locale, displayName);
        const prompt = buildWelcomeMatPrompt(config, { lang: locale, variant: 'short', displayName });
        const bodyHtml = c.paragraphs.map(p => `<p>${escapeHtml(p)}</p>`).join('')
            + `<pre style="white-space:pre-wrap;font-family:ui-monospace,Menlo,Consolas,monospace;font-size:13px;line-height:1.5;background:#f6f6f4;border:1px solid #e2e2de;border-radius:8px;padding:14px">${escapeHtml(prompt)}</pre>`
            + `<p>${escapeHtml(c.closing)}</p>`;
        const textBody = [...c.paragraphs, '', prompt, '', c.closing].join('\n');
        const { html, text } = outboundEmailHtml(c.heading, bodyHtml, textBody, locale);

        // Recorded BEFORE the send and even when delivery then fails, and OVERWRITING the previous
        // marker rather than writing once: this is a repeatable event, and the cooldown is measured
        // from the last attempt. A bouncing address must not be retried nightly. The marker is
        // written on the version read above, so of two passes at once (a manual run beside a
        // scheduled one) only the one whose marker landed sends.
        const at = new Date(now).toISOString();
        const history = wholeValue(held?.count) ?? 0;
        const value = { sentAt: at, delivered: false, count: history + 1, quietSince: new Date(seen).toISOString() };
        const claim = {
            key: ONBOARDING_KEYS.inactivityNudge,
            ownerGaii: g.ghii,
            value,
            visibility: 'private' as const,
            tags: ['onboarding-funnel'],
            ttlHours: null,
            version: (marker?.version ?? 0) + 1,
            createdAt: marker?.createdAt ?? at,
            updatedAt: at,
        };
        const landed = await whileHere(accounts, async () => (!marker
            ? !!await storage.createMemoryIfAbsent(claim)
            : !!await storage.setMemoryIfVersion(claim, marker.version)));
        if (!landed) return;

        const ok = await sendMail(email, { kind: 'owner', account }, { form: 'html', subject: c.subject, html, text }).then(r => r === 'sent', err => {
            logger.warn('inactivity-nudge: send failed', { owner: g.ownerName, error: String(err) });
            return false;
        });
        if (ok) {
            sent++;
            await whileHere(accounts, () => storage.setMemoryIfVersion({ ...claim, value: { ...value, delivered: true }, version: claim.version + 1, updatedAt: new Date().toISOString() }, claim.version));
            // After the marker, on purpose: the marker is the record the cooldown reads, and the
            // owner's mail log (the Email page's "last email from here") is the second write.
            await whileHere(accounts, () => appendMailLog(storage, g.ghii, { kind: 'nudge', subject: c.subject }));
        }
    };

    for (const g of ghiis) {
        try {
            await nudgeOne(g);
        } catch (err) {
            // One account's failed read or write is that account's alone; the pass goes on to the next.
            logger.warn('inactivity-nudge: account skipped', { owner: g.ownerName, error: String(err) });
        }
    }

    // Core job successes are not written to the execution log — only errors are. Without this line
    // a nightly mailer leaves no trace of what it did.
    if (considered > 0) logger.info(`Inactivity nudge: ${sent} sent of ${considered} quiet account(s)`);
    return { sent, considered };
}
