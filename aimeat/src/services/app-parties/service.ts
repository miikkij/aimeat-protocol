/**
 * @file src/services/app-parties/service.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The party's side of an app's own users (plan doc-mvwxcas3dom3, D4.2): sign up with an
 *   e-mail address, open the mailed link (verify), sign in again with a new link, read "me", sign out.
 *   The routes /v1/apps/:owner/:filename/parties/... and the browser library AIMEAT.parties reach these.
 *
 *   THE SIGNUP. Refused unless the node's setting and the app's own signup allow it (./store.ts): 403
 *   PARTY_REGISTRATION_OFF or PARTY_REGISTRATION_CLOSED, and 503 MAIL_NOT_CONFIGURED on a node that
 *   sends no mail, since nobody could open the link. A new address makes a `pending` person party of the
 *   app's owner bound to the app and mails a verify link; an address already there gets a new link
 *   (verify while pending, sign-in once active). The answer is the same 202 for each, so it does not say
 *   which addresses are registered, a full app answers 429 for every address, and the mail goes out
 *   after the answer. A pending signup holds its place in the app's cap
 *   (consent.app_party_max) for consent.app_party_pending_hours after its last link; the next new signup
 *   drops the ones past it, in the transaction that counts the places (storage insertAppPartyCapped).
 *   One network address may sign up consent.app_party_signups_per_hour times an hour (routes/app-parties.ts).
 *
 *   THE LINK is 32 bytes only the node can derive (linkToken), mailed to the app's own address as
 *   `?aimeat_party_link=`, kept as its SHA-256 on the party, good for 30 minutes after the last mail and
 *   once. It is mailed at most once a minute to one person, and rate_limits.sign_in_link_recipient times
 *   an hour to one address over the node (services/email/sign-in-mail-limit.ts). A request made while a
 *   link is open mails the same link again, so nobody ends a link a person has just received.
 *   Opening it activates a pending party, puts it on
 *   the app's roster with the registration's role (services/app-members/members.ts; no exchange grant, since a
 *   party has no account to carry), and answers the session: a purpose token naming the app and the
 *   party's epoch. Only that first opening makes the roster row; a later sign-in link leaves the roster
 *   as the owner or a manager left it. A password-free passkey sign-in can join here later as a second way to answer
 *   verifyLink with a session (EXTENSION POINT: signInWith); nothing of it is built.
 *
 *   EVERY REQUEST RE-READS THE PARTY (appPartyFromRequest): the token must name this app, the party
 *   must be active with the token's epoch, the node's setting must not be off, the app's owner must
 *   not be deactivated, and an Origin header, when the browser sends one, must be the app's own
 *   address or the node's.
 *
 *   WHOSE LINK IT IS, BEFORE IT OPENS (previewLink). Anybody can ask for a link to an address of their
 *   own and send it to another person, whose page would then sign in as the sender and keep what that
 *   person writes in the sender's records. So the page asks first: the answer names the app and the
 *   masked address and spends nothing. The browser that asked for a link keeps the SHA-256 of the address
 *   it typed (emailHashOf) and sends it as `asked`; the answer's `asked: true` says that this link went to
 *   that address.
 * @structure AppPartyCtx · signUp · signIn · previewLink · verifyLink · partyMe · signOut · appPartyFromRequest · signInWith
 * @usage const out = await signUp(deps, { owner, filename }, body);
 * @version-history
 *   2026-12-25 — A signup is stored only while the account that has the app stands, 410 ACCOUNT_GONE
 *     (services/account/late-write.ts; security review portion 60).
 *   v1.7.0 — 2026-12-25 — previewLink says whose link it is without spending it (security review portion
 *     56, F-3c5988a471).
 *   v1.6.1 — 2026-12-23 — The link mail's words are corrected in Finnish, English and Spanish.
 *   v1.6.0 — 2026-12-22 — Security review portion 30: links per address have the node's hourly count, and
 *     a repeated request mails the open link again (F-818fd414cd); the mail goes out after the answer
 *     (F-3db9a36fee); a full app answers every address alike (F-941d1b66ac); a hidden app answers as a
 *     missing one, and a deactivated owner's app takes no signup, link or verify (F-b11eeb15a8).
 *   v1.5.0 — 2026-12-01 — An app's own addresses (services/app-domains/): a party's sign-in is accepted
 *     from them, and the link mail opens the app's primary own address when it has one.
 *   v1.4.1 — 2026-11-20 — The app name comes from services/app-record/app-ref.ts (appDisplayName) instead
 *     of a regex of this file's own; no change in behaviour.
 *   v1.4.0 — 2026-11-15 — The parties are rows (storage AppParty): a signup inserts under the node's cap
 *     in one transaction, a link is found by its hash's index and a request reads its one row, never the
 *     app's whole list. TOO_MANY_PARTIES names the cap.
 *   v1.3.0 — 2026-11-08 — appPartyFromRequest answers 403 ACCOUNT_DISABLED while the app's owner is
 *     deactivated, and admits again after reactivation (secaudit2026nov08 round 14, older item O3).
 *   2026-11-04 — The running mail service is read from nodeContext() (services/node-context.ts) in place of
 *     getActiveEmailService (codebase analysis 2026-11-03, item D-i).
 *   v1.2.1 — 2026-11-04 — The link mail goes through mail-gate.ts sendMail as sign-in mail (codebase
 *     analysis 2026-11-03, item B3).
 *   v1.2.0 — 2026-11-02 — secaudit2026nov02d round 13: a pending signup past
 *     consent.app_party_pending_hours no longer counts toward MAX_APP_PARTIES, and the next new signup
 *     drops it (with any roster row the owner gave it).
 *   v1.1.0 — 2026-11-02 — secaudit2026nov02d round 13: verifyLink makes the roster row only at the first
 *     verification of a pending party, so a removal by the owner or a manager holds across sign-ins.
 *   v1.0.0 — 2026-11-01 — Initial (plan doc-mvwxcas3dom3, D4.2; lead decisions L1 to L3).
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Storage } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import { UNCHANGED } from '../record-cas.js';
import { emitChange } from '../event-bus.js';
import { isValidEmail } from '../../utils/email-validator.js';
import { escapeHtml } from '../../utils/html-escape.js';
import { nodeContext } from '../node/context.js';
import { sendMail } from '../mail-gate.js';
import { resolveAppUrls } from '../app-address/urls.js';
import { primaryDomainOf, servedDomainsOf } from '../app-domains-record/registry.js';
import { resolveGhii } from '../../utils/ghii-resolver.js';
import { logger } from '../../utils/logger.js';
import { getMember, putMember, removeMember } from '../app-members/members.js';
import { newPartyUid } from '../parties/keys.js';
import { partyRefOf, PARTY_TOKEN_PREFIX } from '../parties/contract.js';
import { mintPartyToken, verifyPartyToken } from '../parties/token.js';
import {
    APP_PARTY_PREFIX, APP_PARTY_SESSION_SECONDS, LINK_TTL_MS, appPartyMaxOf, appPartyView, emailHashOf, liveRuleOf, toPartyRow,
    type AppPartyRecord,
} from './contract.js';
import { appIdOf, changeAppParty, findParty, partyLimit, readAppParties, readParty, registrationMode, signupOpen } from './store.js';
import { deactivatedSince } from '../account/deactivated.js';
import { accountsNow } from '../account/late-write.js';
import { appClosedNow } from '../app-access/access.js';
import { takeSignInLinkMail } from '../email/sign-in-mail-limit.js';
import { pseudonymKey } from '../security/pseudonym-key.js';
import { appDisplayName } from '../app-record/app-ref.js';
import { emailIdentity, maskEmailSigner } from '../docsign/email-party.js';

export type AppPartyAnswer<T> = { ok: true; status?: number; data: T } | { ok: false; status: number; code: string; message: string };
type Refusal = Extract<AppPartyAnswer<never>, { ok: false }>;
const refuse = (status: number, code: string, message: string): Refusal => ({ ok: false, status, code, message });
type Deps = { storage: Storage; config: AimeatConfig };
export interface AppRef { owner: string; filename: string }

/** A verified app party on this request. */
export interface AppPartyCtx {
    owner: string; ownerGhii: string; appId: string; filename: string;
    party: AppPartyRecord; partyRef: string;
}

/** The least time between two links mailed to one person. */
const RESEND_MS = 60_000;
const OWNER_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;
const FILENAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/;
const sha = (s: string): string => createHash('sha256').update(s, 'utf8').digest('hex');
const same = (a: string, b: string): boolean => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/**
 * The app's owner GHII, or the refusal for a malformed name or an app that does not exist. An app the
 * operator hid answers as one that does not exist, as its page does (services/app-access/access.ts): its people
 * and what they keep stay, and all of it works again when the app is shown again.
 */
async function appOf(deps: Deps, ref: AppRef): Promise<{ ok: true; ownerGhii: string; appId: string } | Refusal> {
    if (!OWNER_RE.test(ref.owner) || !FILENAME_RE.test(ref.filename)) return refuse(400, 'INVALID_INPUT', 'Invalid app.');
    const ownerGhii = await resolveGhii(deps.storage, ref.owner, deps.config);
    const app = await deps.storage.getApp(ownerGhii, ref.filename);
    // Kept as it was: test/fixtures/credential-strategies/table.json holds this answer byte for byte.
    if (!app || await appClosedNow(deps.storage, app)) return refuse(404, 'NOT_FOUND', 'No such app.');
    return { ok: true, ownerGhii, appId: appIdOf(ref.owner, ref.filename) };
}

/** The refusal while the app's owner is deactivated, or null: nothing is deleted, and all works again on reactivation. */
async function ownerWaits(deps: Deps, ownerGhii: string, what: string): Promise<Refusal | null> {
    const since = await deactivatedSince(deps.storage, ownerGhii);
    return since ? refuse(403, 'ACCOUNT_DISABLED', `The account that owns this app was deactivated on ${since}, so ${what}`) : null;
}
const NO_SIGN_INS = 'the app does not take sign-ins now. Your registration stays and works again if the operator of this server reactivates the account.';

/** The link mail, in the party's language when the app names one. */
function linkMail(lang: string, app: string, url: string, signin: boolean): { subject: string; html: string; text: string } {
    const t = lang === 'fi'
        ? { subject: signin ? `Kirjaudu sovellukseen ${app}` : `Vahvista rekisteröitymisesi sovellukseen ${app}`, line: signin ? 'Kirjaudu sisään tästä linkistä:' : 'Vahvista sähköpostiosoitteesi ja kirjaudu sisään tästä linkistä:', note: 'Linkki on voimassa 30 minuuttia ja toimii yhden kerran. Jos et pyytänyt tätä, voit jättää viestin huomiotta.' }
        : lang === 'es'
            ? { subject: signin ? `Inicia sesión en ${app}` : `Confirma tu registro en ${app}`, line: signin ? 'Inicia sesión con este enlace:' : 'Confirma tu dirección e inicia sesión con este enlace:', note: 'El enlace sirve durante 30 minutos y una sola vez. Si no lo pediste, ignora este mensaje.' }
            : { subject: signin ? `Sign in to ${app}` : `Confirm your registration to ${app}`, line: signin ? 'Sign in with this link:' : 'Confirm your address and sign in with this link:', note: 'The link is valid for 30 minutes and works once. If you did not ask for it, ignore this message.' };
    return {
        subject: t.subject,
        html: `<p>${escapeHtml(t.line)}</p><p><a href="${escapeHtml(url)}">${escapeHtml(url)}</a></p><p>${escapeHtml(t.note)}</p>`,
        text: `${t.line}\n\n${url}\n\n${t.note}\n`,
    };
}

/**
 * The token of a link: 256 bits derived from the link's stored seed with a key of the node, so the row
 * alone (its hash and its seed) opens nothing, and a request made while the link is open mails the same
 * link again. A fresh token for every request ended the link a person had just received.
 */
async function linkKey(deps: Deps): Promise<Buffer> {
    return createHmac('sha256', await pseudonymKey(deps.storage, deps.config.nodeId)).update('app-party-link').digest();
}
const linkToken = (key: Buffer, uid: string, seed: string): string => createHmac('sha256', key).update(`${uid}|${seed}`).digest('base64url');

/** Mail the party its open link again, or a new one when none is open. False when the mail did not leave. */
async function sendLink(deps: Deps, ref: AppRef, ownerGhii: string, appId: string, party: AppPartyRecord, email: string, lang: string): Promise<boolean> {
    const mail = nodeContext().email;
    if (!mail?.enabled) return false;
    const key = await linkKey(deps);
    // The address the person registered with; one typed in another letter case finds the same party.
    const to = party.contact || email;
    let token = '';
    let purpose: 'verify' | 'signin' = 'signin';
    let counted = false as boolean;
    // Both limits are asked on the version that is written, so requests sent together mail one link.
    const stored = await changeAppParty(deps.storage, ownerGhii, appId, party.uid, cur => {
        token = '';
        const now = Date.now();
        const ends = cur.link ? Date.parse(cur.link.expiresAt) : 0;
        // One mail a minute per person: a signup repeated for somebody else's address does not flood it.
        if (cur.status === 'stopped' || (cur.link && ends - LINK_TTL_MS + RESEND_MS > now)) return UNCHANGED;
        // And the node's hourly count of sign-in links to one address, over every app and the node's own
        // sign-in. The answer stays the same 202, and a link mailed before still works.
        if (!counted && !takeSignInLinkMail(to).ok) return UNCHANGED;
        counted = true;
        const seed = cur.link?.seed && ends > now ? cur.link.seed : randomBytes(16).toString('base64url');
        purpose = cur.status === 'pending' ? 'verify' : 'signin';
        token = linkToken(key, cur.uid, seed);
        return { ...cur, link: { hash: sha(token), purpose, seed, expiresAt: new Date(now + LINK_TTL_MS).toISOString() } };
    });
    if (!stored || !token) return false;
    // The app's primary own address when it has one (services/app-domains/): the link opens where the
    // person met the app, and the sign-in it carries is kept in that origin's storage.
    const primary = primaryDomainOf(ref.owner, ref.filename);
    const appUrl = (primary ? `https://${primary}/` : undefined)
        ?? Object.values(await resolveAppUrls(deps.config, deps.storage, [{ owner: ref.owner, filename: ref.filename }]))[0]
        ?? `${deps.config.baseUrl.replace(/\/+$/, '')}/v1/apps/${encodeURIComponent(ref.owner)}/${encodeURIComponent(ref.filename)}`;
    const url = `${appUrl}${appUrl.includes('?') ? '&' : '?'}aimeat_party_link=${encodeURIComponent(token)}`;
    const m = linkMail(lang, appDisplayName(ref.filename), url, purpose === 'signin');
    try {
        return await sendMail(mail, { kind: 'sign-in', to, why: 'The app party\'s own sign-up or sign-in link, to the address the party gave; one mail a minute per party, and the node\'s hourly count per address.' },
            { form: 'html', subject: m.subject, html: m.html, text: m.text }) === 'sent';
    }
    catch (err) {
        logger.warn('app-parties: the sign-in link mail was not sent', { app: appId, error: String(err) });
        return false;
    }
}

const SENT = (purpose: 'signup' | 'signin'): AppPartyAnswer<Record<string, unknown>> => ({
    ok: true, status: 202,
    data: { sent: true, note: purpose === 'signup'
        ? 'If the address can register, a link is on its way to it. Open it within 30 minutes to finish.'
        : 'If the address is registered, a sign-in link is on its way to it. Open it within 30 minutes.' },
});

/**
 * What runs the mailing of a link. The route passes one that runs it after the answer went out
 * (routes/app-parties.ts): a registered address waited for the mail and an unknown one did not, so the
 * time told which addresses are registered. Without one the caller waits for the mail.
 */
export type RunLinkMail = (mail: () => Promise<unknown>) => void;
const mailLink = async (run: RunLinkMail | undefined, mail: () => Promise<unknown>): Promise<void> => {
    if (run) run(mail); else await mail();
};

/** Sign up to an app with an e-mail address (see the file header). */
export async function signUp(deps: Deps, ref: AppRef, body: Record<string, unknown>, later?: RunLinkMail): Promise<AppPartyAnswer<Record<string, unknown>>> {
    const app = await appOf(deps, ref);
    if (!app.ok) return app;
    const { ownerGhii, appId } = app;
    // The account that has the app: the row holds a person's address, and nobody else may get it.
    const accounts = await accountsNow(deps.storage, ownerGhii);
    const waits = await ownerWaits(deps, ownerGhii, 'the app does not take new registrations now.');
    if (waits) return waits;
    const record = await readAppParties(deps.storage, ownerGhii, appId);
    if (registrationMode(deps.config) === 'off') return refuse(403, 'PARTY_REGISTRATION_OFF', 'This server does not let people register to its apps without an account.');
    if (!signupOpen(deps.config, record.registration)) return refuse(403, 'PARTY_REGISTRATION_CLOSED', 'This app does not take new registrations now.');
    const email = typeof body.email === 'string' ? body.email.trim() : '';
    if (!isValidEmail(email)) return refuse(400, 'INVALID_INPUT', 'Give the e-mail address the sign-in link goes to.');
    if (!nodeContext().email?.enabled) return refuse(503, 'MAIL_NOT_CONFIGURED', 'This server sends no mail, so the sign-in link cannot reach you. Ask the app\'s owner.');
    const lang = typeof body.lang === 'string' ? body.lang.slice(0, 2) : 'en';
    const hash = emailHashOf(email);
    // Asked before the address is looked up: a full app answers the same for a registered address and
    // for a new one, so it does not say which addresses are registered.
    const cap = appPartyMaxOf(deps.config);
    const full = (): Refusal => refuse(429, 'TOO_MANY_PARTIES', `This app holds as many registered people as this server lets one app hold (${cap}). If you have registered to it before, sign in instead. Otherwise ask its owner.`);
    if ((await partyLimit(deps.storage, deps.config, appId)).left === 0) return full();
    let party = await findParty(deps.storage, appId, { emailHash: hash });
    if (!party) {
        // A signup nobody confirmed holds its place for consent.app_party_pending_hours after its last
        // link; past that it no longer counts toward the app's cap, and this insert drops it in the same
        // transaction that counts the places, so two signups cannot both take the last one.
        const at = new Date().toISOString();
        const displayName = typeof body.display_name === 'string' && body.display_name.trim() ? body.display_name.trim().slice(0, 120) : email.slice(0, email.indexOf('@')).slice(0, 120);
        const made: AppPartyRecord = {
            uid: newPartyUid(), name: `${APP_PARTY_PREFIX}${randomBytes(6).toString('hex')}`, displayName, kind: 'person', contact: email,
            status: 'pending', createdAt: at, createdBy: `app:${appId}`, keys: [], failedAttempts: 0, lastSeenAt: null,
            app: appId, emailHash: hash, verifiedAt: null, link: null, epoch: 0,
        };
        const out = await accounts.write(() => deps.storage.insertAppPartyCapped(toPartyRow(made, ownerGhii), cap, liveRuleOf(deps.config.appPartyPendingHours ?? 24, Date.now())));
        if (out.outcome === 'full') return full();
        if (out.outcome === 'created') emitChange('app-parties', ownerGhii);
        // A dropped signup never signed in; a roster row the owner gave it names a party that is gone.
        for (const d of out.dropped) await removeMember(deps.storage, appId, partyRefOf(ref.owner, d.name, deps.config.nodeId));
        party = await findParty(deps.storage, appId, { emailHash: hash });
    }
    if (party && party.status !== 'stopped') {
        const to = party;
        await mailLink(later, () => sendLink(deps, ref, ownerGhii, appId, to, email, lang));
    }
    return SENT('signup');
}

/** Ask for a sign-in link. The same answer whether or not the address is registered. */
export async function signIn(deps: Deps, ref: AppRef, body: Record<string, unknown>, later?: RunLinkMail): Promise<AppPartyAnswer<Record<string, unknown>>> {
    const app = await appOf(deps, ref);
    if (!app.ok) return app;
    const waits = await ownerWaits(deps, app.ownerGhii, NO_SIGN_INS);
    if (waits) return waits;
    if (registrationMode(deps.config) === 'off') return refuse(403, 'PARTY_REGISTRATION_OFF', 'This server does not let people sign in to its apps without an account.');
    const email = typeof body.email === 'string' ? body.email.trim() : '';
    if (!isValidEmail(email)) return refuse(400, 'INVALID_INPUT', 'Give the e-mail address you registered with.');
    if (!nodeContext().email?.enabled) return refuse(503, 'MAIL_NOT_CONFIGURED', 'This server sends no mail, so the sign-in link cannot reach you. Ask the app\'s owner.');
    const party = await findParty(deps.storage, app.appId, { emailHash: emailHashOf(email) });
    if (party && party.status !== 'stopped') {
        await mailLink(later, () => sendLink(deps, ref, app.ownerGhii, app.appId, party, email, typeof body.lang === 'string' ? body.lang.slice(0, 2) : 'en'));
    }
    return SENT('signin');
}

/**
 * EXTENSION POINT for a later sign-in method (a passkey): a verified party answered with a session.
 * The link is the only method today; a passkey ceremony would find the party and call this.
 */
export async function signInWith(deps: Deps, ref: AppRef, ownerGhii: string, party: AppPartyRecord): Promise<Record<string, unknown>> {
    const appId = appIdOf(ref.owner, ref.filename);
    const token = await mintPartyToken({ owner: ref.owner, uid: party.uid, kid: 'app', app: appId, ep: party.epoch }, APP_PARTY_SESSION_SECONDS);
    const membership = await getMember(deps.storage, appId, partyRefOf(ref.owner, party.name, deps.config.nodeId));
    return {
        token, token_type: 'Bearer', expires_in: APP_PARTY_SESSION_SECONDS,
        party: appPartyView(party, partyRefOf(ref.owner, party.name, deps.config.nodeId)),
        role: membership?.role ?? null,
    };
}

/** The app and the party a mailed link's token names, or the refusal. What the link still opens is the caller's to check. */
async function linkHolder(deps: Deps, ref: AppRef, body: Record<string, unknown>): Promise<{ ok: true; ownerGhii: string; appId: string; hash: string; holder: AppPartyRecord | undefined } | Refusal> {
    const app = await appOf(deps, ref);
    if (!app.ok) return app;
    const waits = await ownerWaits(deps, app.ownerGhii, NO_SIGN_INS);
    if (waits) return waits;
    if (registrationMode(deps.config) === 'off') return refuse(403, 'PARTY_REGISTRATION_OFF', 'This server does not let people sign in to its apps without an account.');
    const token = typeof body.token === 'string' ? body.token.trim() : '';
    if (!token || token.length > 200) return refuse(400, 'INVALID_INPUT', 'token is the value of aimeat_party_link in the link you opened.');
    const hash = sha(token);
    // The row is found by its link hash's index.
    return { ...app, hash, holder: await findParty(deps.storage, app.appId, { linkHash: hash }) ?? undefined };
}
/** Whether this party's link is the one with `hash`, still open, and the party may sign in. */
const linkOpens = (p: AppPartyRecord, hash: string, now: number): boolean =>
    !!p.link && same(p.link.hash, hash) && Date.parse(p.link.expiresAt) > now && p.status !== 'stopped';
const LINK_INVALID = (): Refusal => refuse(401, 'LINK_INVALID', 'This link has been used, has expired, or is not one this app sent. Ask for a new one.');

/** `b***@example.com`: enough for the person to know their own address, and no more for whoever holds the link. */
const maskedAddress = (email: string): string => maskEmailSigner(emailIdentity(email)).slice('email:'.length);

/** Whose link it is, with nothing spent and nothing written (see the file header). */
export async function previewLink(deps: Deps, ref: AppRef, body: Record<string, unknown>): Promise<AppPartyAnswer<Record<string, unknown>>> {
    const found = await linkHolder(deps, ref, body);
    if (!found.ok) return found;
    const p = found.holder;
    if (!p?.link || !linkOpens(p, found.hash, Date.now())) return LINK_INVALID();
    return { ok: true, data: {
        app: appDisplayName(ref.filename),
        party: { uid: p.uid, email: p.contact ? maskedAddress(p.contact) : null },
        first_sign_in: p.status === 'pending' && !p.verifiedAt,
        expires_at: p.link.expiresAt,
        asked: typeof body.asked === 'string' && same(body.asked, p.emailHash),
    } };
}

/** Open a mailed link: activate a pending party, put it on the roster, answer the session. */
export async function verifyLink(deps: Deps, ref: AppRef, body: Record<string, unknown>): Promise<AppPartyAnswer<Record<string, unknown>>> {
    const app = await linkHolder(deps, ref, body);
    if (!app.ok) return app;
    const { hash, holder } = app;
    const now = Date.now();
    let opened: AppPartyRecord | undefined;
    // The first opening of a pending party's link: the one time the roster row is made for it.
    let firstVerification = false as boolean;
    // The hash is compared again on the version written, so a link used twice at once opens once: the
    // second writer re-reads a row whose link is gone.
    if (holder) {
        await changeAppParty(deps.storage, app.ownerGhii, app.appId, holder.uid, p => {
            opened = undefined;
            if (!linkOpens(p, hash, now)) return UNCHANGED;
            firstVerification = p.status === 'pending' && !p.verifiedAt;
            const at = new Date(now).toISOString();
            opened = { ...p, link: null, status: 'active', verifiedAt: p.verifiedAt ?? at, lastSeenAt: at };
            return opened;
        });
    }
    if (!opened) return LINK_INVALID();
    const record = await readAppParties(deps.storage, app.ownerGhii, app.appId);
    const memberRef = partyRefOf(ref.owner, opened.name, deps.config.nodeId);
    // Only the first verification puts the party on the roster. A later sign-in leaves the roster as
    // the owner or a manager left it: a row they removed, or one whose term lapsed, stays gone until
    // one of them adds the party again (owner.ts setPartyMember).
    if (firstVerification && !(await getMember(deps.storage, app.appId, memberRef))) {
        await putMember(deps.storage, { appId: app.appId, account: memberRef, role: record.registration.role || 'member', approvedBy: `app:${app.appId}`, offerings: [], note: 'Registered to the app.' });
    }
    return { ok: true, data: await signInWith(deps, ref, app.ownerGhii, opened) };
}

/**
 * The app party a request names with its token, or the refusal. Re-reads the party on every request
 * (invariant 19): the token's app, the party's status and epoch, the node's setting and the origin.
 */
export async function appPartyFromRequest(
    deps: Deps, ref: AppRef, req: { headers: Record<string, string | string[] | undefined> },
): Promise<{ ok: true; ctx: AppPartyCtx } | Refusal> {
    const raw = req.headers.authorization;
    const header = Array.isArray(raw) ? raw[0] : raw;
    if (typeof header !== 'string' || !header.startsWith(`Bearer ${PARTY_TOKEN_PREFIX}`)) return refuse(401, 'AUTH_REQUIRED', 'Sign in to this app first.');
    const claims = await verifyPartyToken(header.slice('Bearer '.length).trim());
    const appId = appIdOf(ref.owner, ref.filename);
    if (!claims?.app || claims.app !== appId || claims.owner !== ref.owner) return refuse(401, 'INVALID_PARTY_CREDENTIAL', 'This sign-in is not for this app. Sign in to it again.');
    if (registrationMode(deps.config) === 'off') return refuse(403, 'PARTY_REGISTRATION_OFF', 'This server does not let people sign in to its apps without an account.');
    const app = await appOf(deps, ref);
    if (!app.ok) return app;
    const party = typeof claims.uid === 'string' ? await readParty(deps.storage, appId, claims.uid) : null;
    if (!party || party.epoch !== claims.ep) return refuse(401, 'INVALID_PARTY_CREDENTIAL', 'This sign-in has ended. Sign in again.');
    if (party.status !== 'active') return refuse(403, 'PARTY_STOPPED', 'Your registration to this app is stopped. Ask the app\'s owner.');
    // The app's owner is deactivated: the sign-in waits, and works again on reactivation (nothing is deleted).
    const waits = await ownerWaits(deps, app.ownerGhii, NO_SIGN_INS);
    if (waits) return waits;
    const originRaw = req.headers.origin;
    const origin = Array.isArray(originRaw) ? originRaw[0] : originRaw;
    if (origin) {
        const urls = Object.values(await resolveAppUrls(deps.config, deps.storage, [{ owner: ref.owner, filename: ref.filename }]));
        // The app's own addresses (services/app-domains/) are the app too.
        const own = servedDomainsOf(ref.owner, ref.filename).map(d => `https://${d.domain}/`);
        const allowed = new Set([...urls, ...own, deps.config.baseUrl].filter(u => u && URL.canParse(u)).map(u => new URL(u).origin));
        if (!allowed.has(origin)) return refuse(403, 'ORIGIN_MISMATCH', 'This sign-in works only in the app it was made for.');
    }
    return { ok: true, ctx: { owner: ref.owner, ownerGhii: app.ownerGhii, appId, filename: ref.filename, party, partyRef: partyRefOf(ref.owner, party.name, deps.config.nodeId) } };
}

/** The party's own standing in the app: who it is and its role. */
export async function partyMe(deps: Deps, ctx: AppPartyCtx): Promise<AppPartyAnswer<Record<string, unknown>>> {
    const member = await getMember(deps.storage, ctx.appId, ctx.partyRef);
    return { ok: true, data: { party: appPartyView(ctx.party, ctx.partyRef), role: member?.role ?? null, app: ctx.appId } };
}

/** Sign out: the epoch moves, so this token and every other one of the party ends. */
export async function signOut(deps: Deps, ctx: AppPartyCtx): Promise<AppPartyAnswer<Record<string, unknown>>> {
    await changeAppParty(deps.storage, ctx.ownerGhii, ctx.appId, ctx.party.uid, p => ({ ...p, epoch: (p.epoch ?? 0) + 1 }));
    return { ok: true, data: { signed_out: true } };
}
