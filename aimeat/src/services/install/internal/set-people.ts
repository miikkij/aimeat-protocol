/**
 * @file src/services/install/internal/set-people.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The people an install set names: the owner user, whose account is created when it
 *   does not exist, and the other users, who join the organisms and workspaces the install created.
 *
 *   TWO WAYS IN, AND EVERY USER HAS AN EMAIL (Jouni, 2026-09-28, decision 13). `account` creates the
 *   account now, with the email verified and the login link on: the person signs in by the login
 *   link, or by Google or Entra, which find the account by that verified email
 *   (external-login.ts mapExternalIdentity). The membership is active at once. `invite` sends the
 *   email invitation the organism page sends (invitations.ts createEmailInvitation), carrying the
 *   organism role and the workspace grants; the person joins by opening it. An email that already
 *   has an account on this node joins at once, whichever way the set asks, because there is nobody
 *   left to invite.
 *
 *   The accounts are created as `provisioning`, the administrator's act SCIM uses: refused only when
 *   registration is closed, and never made the node's operator.
 *
 *   A CREATED ACCOUNT IS TOLD (2026-09-29). Once the apply has finished, welcomeCreated() mails every
 *   account it created a sign-in link that works for seven days and names the account. Until then
 *   nobody told the person the account existed; the aimeat-apps end-to-end run found it. An owner
 *   the shop created before the set (ownerToWelcome()) is welcomed too, when its verified address is
 *   the set's; the record's welcomed list keeps it to one mail per set.
 * @structure checkOwner() · ensureOwner() · joinMember() · ownerToWelcome() · welcomeCreated() · MemberOutcome · CreatedOrganisms
 * @version-history
 *   2026-12-26 — A new account's name is asked of services/account-name/account-name.ts (registration.protect_names).
 *   2026-12-22 — A set's own people do not count toward the invitation limit of the account that applies
 *     it: the operator approved the whole list as one act (security review portion 37, F-cd8bb6df68).
 *   2026-12-15 — createEmailInvitation is imported from invitation/email.ts, where it moved.
 *   v1.4.0 — 2026-10-04 — welcomeCreated() takes where each person's link opens; the owner's opens the
 *     set's landing app (install-set-grants.ts landingPath).
 *   v1.3.0 — 2026-09-29 — ownerToWelcome() no longer asks whether anyone has signed in to the owner
 *     account: the shop's crew image signs in with the owner's password when the node boots, to get
 *     its agent token, so the condition refused the welcome on exactly the nodes the shop sells
 *     (wish-crew-image-kirjautuu-omistajana-sis-n-bootstrapissa-ja-vie-h). The verified-address
 *     condition stays, and the set's welcomed list sends the mail once. Jouni approved.
 *   v1.2.0 — 2026-09-29 — ownerToWelcome(): an existing owner account that has never been signed in
 *     to and whose verified address is the set's gets the welcome too.
 *   v1.1.0 — 2026-09-29 — welcomeCreated(): the welcome sign-in link for accounts the install created.
 *   v1.0.0 — 2026-09-28 — Initial (install packages, phase 4).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage, OrganismRecord, GHIIRecord } from '../../../storage/interface.js';
import { accountNameRefusal, accountNameTaken } from '../../account-name/account-name.js';
import { provisionOwner, emailHashOf, registrationRefusal, ProvisionEmailTakenError, RegistrationClosedError } from '../../owner/provisioning.js';
import { deriveUniqueUsername } from '../../sso/external-login.js';
import { addOrganismMember, InvitationError } from '../../invitations.js';
import { createEmailInvitation } from '../../invitation/email.js';
import { sendWelcomeLink } from '../../sign-in-mail/login-link.js';
import type { InstallSet, InstallSetUser, WorkspaceRole, OrganismRole } from '../../install-set/set-spec.js';

export type Refusal = { ok: false; status: number; code: string; message: string };

async function accountOfEmail(storage: Storage, email: string): Promise<GHIIRecord | null> {
    return storage.getGHIIByEmailHash(emailHashOf(email));
}

/**
 * Whether the owner can be had: an account of that name, or a name free to create with an email no
 * other account holds. Writes nothing; ensureOwner() asks it again before it writes.
 */
export async function checkOwner(storage: Storage, config: AimeatConfig, owner: InstallSet['owner']): Promise<Refusal | { ok: true; exists: boolean }> {
    const existing = await storage.getOwner(owner.name);
    const byEmail = await accountOfEmail(storage, owner.email);
    if (existing) {
        if (byEmail && byEmail.username !== owner.name) {
            return { ok: false, status: 409, code: 'EMAIL_TAKEN', message: `${owner.email} belongs to the account "${byEmail.username}", not to "${owner.name}".` };
        }
        return { ok: true, exists: true };
    }
    const nameError = accountNameRefusal(config, owner.name)
        ?? (await accountNameTaken(storage, config, owner.name) ? `The account name "${owner.name}" is taken.` : null);
    if (nameError) return { ok: false, status: 400, code: 'INVALID_INPUT', message: `owner.name: ${nameError}` };
    if (byEmail) {
        return { ok: false, status: 409, code: 'EMAIL_TAKEN', message: `${owner.email} belongs to the account "${byEmail.username}". Name that account as the owner, or give another email.` };
    }
    const closed = registrationRefusal(config, 'provisioning');
    if (closed) return { ok: false, status: 403, code: 'REGISTRATION_CLOSED', message: closed };
    return { ok: true, exists: false };
}

/** The owner account, created with a verified email and the login link on when it does not exist. */
export async function ensureOwner(storage: Storage, config: AimeatConfig, owner: InstallSet['owner']): Promise<Refusal | { ok: true; created: boolean }> {
    const check = await checkOwner(storage, config, owner);
    if (!check.ok) return check;
    if (check.exists) return { ok: true, created: false };
    try {
        await provisionOwner(storage, config, {
            via: 'provisioning', username: owner.name, displayName: owner.displayName ?? owner.name,
            verifiedEmail: owner.email, enableMagicLink: true,
        });
    } catch (err) {
        if (err instanceof ProvisionEmailTakenError) return { ok: false, status: 409, code: 'EMAIL_TAKEN', message: err.message };
        if (err instanceof RegistrationClosedError) return { ok: false, status: 403, code: err.code, message: err.message };
        throw err;
    }
    return { ok: true, created: true };
}

/** What happened to one user, per organism key. */
export interface MemberOutcome {
    email: string;
    account: string | null;
    created: boolean;
    joined: string[];
    invited: string[];
    already: string[];
    errors: string[];
}

export interface CreatedOrganisms { [key: string]: { id: string; workspaces: Record<string, string> } }

/**
 * One user into the organisms the set names for them. Repeating it changes nothing: a membership
 * that exists and an invitation already pending are reported as `already`.
 */
export async function joinMember(
    storage: Storage, config: AimeatConfig, ownerName: string, user: InstallSetUser, organisms: CreatedOrganisms,
): Promise<MemberOutcome> {
    const out: MemberOutcome = { email: user.email, account: null, created: false, joined: [], invited: [], already: [], errors: [] };
    let account = await accountOfEmail(storage, user.email);
    if (!account && user.join === 'account') {
        const username = user.name ?? await deriveUniqueUsername(storage, config, user.email, 'user');
        if (user.name) {
            const nameError = accountNameRefusal(config, user.name);
            if (nameError || await accountNameTaken(storage, config, user.name)) {
                out.errors.push(nameError ?? `The account name "${user.name}" is taken.`);
                return out;
            }
        }
        try {
            const made = await provisionOwner(storage, config, {
                via: 'provisioning', username, displayName: user.displayName ?? username,
                verifiedEmail: user.email, enableMagicLink: true,
            });
            account = made.ghii;
            out.created = true;
        } catch (err) {
            if (err instanceof ProvisionEmailTakenError || err instanceof RegistrationClosedError) {
                out.errors.push(err.message);
                return out;
            }
            throw err;
        }
    }
    out.account = account?.username ?? null;
    for (const m of user.memberships) {
        const org = organisms[m.organism];
        const record: OrganismRecord | null = org ? await storage.getOrganism(org.id) : null;
        if (!org || !record) { out.errors.push(`Organism "${m.organism}" was not created.`); continue; }
        const grants = m.workspaces
            .map(w => ({ ws: org.workspaces[w.key], role: w.role as WorkspaceRole }))
            .filter((g): g is { ws: string; role: WorkspaceRole } => typeof g.ws === 'string');
        try {
            if (account) {
                await addOrganismMember(storage, config, {
                    organism: record, inviterGhii: ownerName, inviteeRaw: account.username, role: m.role as OrganismRole, workspaces: grants,
                    sendLimit: 'exempt', // the install set's own people, as the invitations below
                });
                out.joined.push(m.organism);
            } else {
                // The node sends these for the install set: not the owner's own sending (C5).
                await createEmailInvitation(storage, config, {
                    organism: record, inviterGhii: ownerName, email: user.email, orgRole: m.role, workspaces: grants,
                    sendLimit: 'exempt',
                });
                out.invited.push(m.organism);
            }
        } catch (err) {
            if (err instanceof InvitationError && (err.code === 'ALREADY_MEMBER' || err.code === 'ALREADY_INVITED')) {
                out.already.push(m.organism);
                continue;
            }
            if (err instanceof InvitationError) { out.errors.push(`${m.organism}: ${err.code}: ${err.message}`); continue; }
            throw err;
        }
    }
    return out;
}

/**
 * Whether an owner account the set did NOT create is still welcomed, and if so, turns its sign-in
 * link on. The shop creates the owner before the node applies the set (aimeat-commercial's AFCS),
 * so the owner was the one person on a sold node who got no welcome mail (wish of 2026-09-29).
 *
 * Only when the account's VERIFIED address is the one the set names. The mail goes to an address
 * the account already proved, so it gives nobody more than asking for a sign-in link at that address
 * does. Whether someone has signed in is NOT asked: the shop's crew image signs in with the owner's
 * password when the node boots, so that condition turned the welcome off on every node the shop
 * sells. The set's welcomed list (install-set-apply.ts) sends it once. Every condition is read
 * before the one write.
 */
export async function ownerToWelcome(storage: Storage, config: AimeatConfig, owner: InstallSet['owner']): Promise<boolean> {
    const ghii = await storage.getGHII(`${owner.name}@${config.nodeId}`);
    if (!ghii) return false;
    if (!ghii.emailVerifiedAt || ghii.emailHash !== emailHashOf(owner.email)) return false;
    const account = await storage.getOwner(owner.name);
    if (!account || account.disabledAt) return false;
    if (!ghii.magicLinkEnabled) await storage.updateGHII(ghii.ghii, { magicLinkEnabled: true });
    return true;
}

/**
 * Mail each account this install created the welcome sign-in link (sign-in-mail/login-link.ts), once. `created`
 * and `welcomed` are the record's lists of emails; the ones mailed now are returned. An email that
 * could not be sent (this node sends no mail yet) stays unwelcomed, so applying the set again tries it.
 * `landing` is where one person's link opens, by email: the owner's goes to the set's landing app.
 */
export async function welcomeCreated(
    storage: Storage, config: AimeatConfig, created: string[], welcomed: string[], landing: Record<string, string> = {},
): Promise<string[]> {
    const sent: string[] = [];
    for (const email of created) {
        if (welcomed.includes(email)) continue;
        const account = await accountOfEmail(storage, email);
        if (account && await sendWelcomeLink(storage, config, account, email, undefined, landing[email])) sent.push(email);
    }
    return sent;
}
