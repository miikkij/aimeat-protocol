/**
 * @file src/routes/invite-accept.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The PUBLIC invitation token flow: GET /v1/invitations/:token (what this link is)
 *   and POST /v1/invitations/:token/accept (redeem it — sign in or create the account).
 *
 *   This is the ONE place where "click an emailed link, pick a username, get an account" happens,
 *   and it serves BOTH invitation variants:
 *     - an ORGANISM invitation (organismId set) also joins the organism and applies the workspace
 *       grants the inviter chose;
 *     - a NODE invitation (organismId null — the agent door, 12-ai-rekisteroi.md) stops at the
 *       account and sends the person to their home;
 *     - an APP invitation (type 'app', services/app/invite-link.ts) makes the person a member of
 *       the app in the invited role and sends them back to the app. It answers only while the app
 *       invitation it was sent for is open, checked before any account is made.
 *
 *   Everything up to the account is identical between them: the token, the expiry, the single-use
 *   check, the recipient binding, and provisionOwner with the invited address kept unproven until the
 *   code mailed to it comes back (APP-2: the inviter can be handed the link, so the link proves
 *   nothing about who opened it).
 *
 *   It lives here rather than under routes/organisms/ because it stopped being organism-only the
 *   day the node-level variant joined it, and because that file passed its size cap.
 * @structure inviteAcceptRouter(config, storage, deps): the two public routes
 * @usage app.use(inviteAcceptRouter(config, storage, { findWsEntry }));
 * @version-history
 *   2026-12-17 — The outsider's days mark only an account made for this invitation (created after it was sent) or one
 *     that is an outsider already, whose days a later invitation lengthens: an account that already existed here, a
 *     colleague's, joins as before and is never closed by the round (change-prover run).
 *   2026-12-17 — A Google invitation on a node that no longer offers Google sign-in asks no way: the page shows the
 *     ordinary ways and the accept takes them, the email binding and its code still holding (inviteWay).
 *   2026-12-16 — An invitation's sign-in way is asked on accept (home, google, password; SIGN_IN_MISMATCH), a home invitation is bound to the person's home address, and the outsider's days mark the account (federation phase D.1).
 *   2026-12-14 — Joining the organism adds the accepter's name to its member list as the list is now
 *     (storage addOrganismMemberName), so a member change made at the same moment is not lost.
 *   2026-12-10 — The rate limit reads its setting (rate_limits.invite_accept; config/usage-limits.ts), so the operator can change it; the default is unchanged.
 *   2026-12-02 — The accept takes `request_code: true`, which mails a code to the invited address and makes
 *     nothing, and then `code` in place of a password: the account is made with the address verified and
 *     no password (services/invitation/code.ts; decision-an-emailed-invitation-is-accepted-with-a-code-to-the-invited).
 *     A wrong code, a taken name or an address another account holds refuse before anything is made.
 *     The invitation's checks are liveInvitation().
 *   2026-11-15 — The inviter's notice opens the shared place the invitation was for (wish-ilmoitus-vie-jonnekin-ja-sen-tekstin-voi-kopioida).
 *   2026-11-14 — notify() passes i18n so the notification is written in its recipient's language
 *     (notiftext.organism_invitation_accepted).
 *   2026-11-14 — An accepted invitation that was sent to make a team lead makes the accepter an owner
 *     of the team (services/team/leads.ts promotePendingLead).
 *   2026-11-12 — An account made here gets `email_verification` { verification_id, sent } in the answer:
 *     the address code it was mailed, which the accept page now asks for before it leaves. The page
 *     never asked, so the invited address stayed unproven and a forgotten password locked the person
 *     out (reported from an organisation node on 4.3.0; the reset side is ghii/recovery.ts).
 *   2026-11-04 — createEmailService gets storage, so the code mail's retries go through the stored outbox (codebase analysis 2026-11-03, HA 1.5).
 *   2026-11-02 — Accepting with a new account and a password answers 403 PASSWORD_SIGN_IN_OFF when the
 *     password sign-in policy refuses a new password (services/sign-in-policy.ts; IT review); the
 *     invitation stays unspent.
 *   2026-10-31 — Both routes take the invitation's id as well as its token (invitationFor): the
 *     in-app notice links by id, and an id opens the invitation only for the invited person signed
 *     in in person, never for a signed-out accept (secaudit2026oct31w2 round 10, R-f-2026sec-07-d7).
 *   2026-10-27 — An account made here reads fromNodeMachine(req) for the setup code (secaudit2026oct26).
 *   2026-10-27 — fromLoopback is read through requestFromThisMachine (no forwarding header, a loopback Host) (secaudit2026oct26).
 *   2026-10-23 — An account made here passes whether the request came in on a loopback socket
 *     (fromLoopback), for the setup code of a node without an operator (secaudit2026oct22).
 *   2026-10-22 — A signed-in accept joins and mints no session: only an account made here gets a token
 *     and a refresh cookie. The signed-in branch admits an owner-level PAT and an agent holding
 *     account:security, and it answered them with a fresh owner session carrying the account
 *     record's roles (operator included), wider than the credential that asked (secaudit2026oct22,
 *     invite-accept/signed-in-branch-mints-owner-session-with-record-roles). The SPA accept page
 *     already holds its session and follows only `redirect`.
 *   2026-10-21 — The viewer verdict and the accepting account ask isAnonymousPrincipal, so the minted
 *     anonymous token never accepts as the anonymous account (secaudit 2026-10, anonymous-claim-not-signed).
 *   2026-10-15 — A refusal from an extension bound to pre_owner_registration answers 403 and leaves the invitation
 *     usable (feature-list audit 89).
 *   v1.4.0 — 2026-10-05 — An account made from an invitation link starts with its email unverified,
 *     and the address gets the usual verification code. Opening the link had marked the address
 *     verified, and the inviter is handed the link when the mail does not go out, so the inviter
 *     could claim somebody else's address (secaudit 2026-10, APP-2). A new account takes the app
 *     invitation its link carries, and the address's other invitations wait for the verification.
 *   v1.3.0 — 2026-10-01 — The APP invitation joins the shared flow: GET answers kind 'app' with the
 *     app and the role, POST makes the member (or says no place is free and keeps the link usable)
 *     and returns the person to the app.
 *   v1.2.0 — 2026-09-04 — The SIGNED-IN branch is the person's own, asked through isOwnerPrincipal()
 *     rather than through a middleware, because the anonymous branch must stay open. `req.auth.owner`
 *     is the account name, so an agent, an ecosystem token or an app grant approved for one unrelated
 *     word could accept as the human and take the inviter's org role and workspace grants with it.
 *     The recipient binding already bounded the damage to invitations genuinely addressed to that
 *     human; this makes joining a shared space the person's own decision. The invite is not consumed
 *     by the refusal, so the right party can still use it.
 *   v1.1.0 — 2026-08-18 — Registration-mode gate (open|invite|closed): redeeming an invitation stays open in 'invite' mode and answers 403 only on a fully closed node; the invite is never consumed by the refusal.
 *   v1.0.0 — 2026-08-07 — Extracted from routes/organisms/workspace-access.ts when the node-level
 *     registration invite (remake 4b) made the flow shared. No behaviour change for organism
 *     invitations; the node variant is the added branch.
 */
import { Router, type Request } from 'express';
import { v4 as uuidv4 } from 'uuid';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { success, error } from '../middleware/envelope.js';
import { isAnonymousPrincipal } from '../auth/anonymous-principal.js';
import { fromNodeMachine } from '../auth/loopback-pass.js';
import { optionalAuth, isOwnerPrincipal } from '../auth/middleware.js';
import { rateLimit } from '../middleware/rate-limit.js';
import { usageLimitOptions } from '../config/usage-limits.js';
import { validateOwnerName } from '../utils/gaii.js';
import { emitChange } from '../services/event-bus.js';
import { notify } from '../services/notify.js';
import { organismLink } from '../services/notifications/links.js';
import { hashPassword } from '../services/password.js';
import { validatePasswordStrength } from '../utils/password-validation.js';
import { provisionOwner, ProvisionEmailTakenError, RegistrationClosedError, registrationRefusal, createdAccountIsOperator } from '../services/owner/provisioning.js';
import { newPasswordRefusal } from '../services/sign-in-policy.js';
import { establishOwnerSession } from '../services/owner/session.js';
import { hashInviteToken, applyInvitationWorkspaceGrants, resolveInvitationReturnTarget } from '../services/invitations.js';
import { appInviteMeta, type AppInviteMeta } from '../services/app/invite-link.js';
import { findInvite, applyAppInvitesForVerifiedEmail } from '../services/app/member-invites.js';
import { startRegistrationEmailVerification } from '../services/email/verification-start.js';
import { createEmailService } from '../services/email.js';
import type { InvitationRecord } from '../storage/repositories/invitation.repository.js';
import { logger } from '../utils/logger.js';
import { promotePendingLead } from '../services/team/leads.js';
import { sendInvitationCode, checkInvitationCode } from '../services/invitation/code.js';
import { homeOfMemberAccount } from '../services/federation/member-account/lookup.js';
import { markExternal, isExternalAccount } from '../services/account/external.js';
import { googleSignInOffered } from '../services/oidc-providers.js';

/**
 * The sign-in way an invitation asks, as this node can keep it: a Google invitation on a node that no longer
 * offers Google sign-in asks none, so its person accepts the ordinary way (the email binding still holds).
 */
function inviteWay(way: string | undefined, config: AimeatConfig): string | undefined {
  return way === 'google' && !googleSignInOffered(config) ? undefined : way;
}

/** The one organism helper this flow needs: resolve a workspace's registry entry for display. */
export interface InviteAcceptDeps {
  findWsEntry(orgId: string, ws: string): Promise<{ id: string; name?: string; createdBy?: string; ownerGaii: string } | null>;
}

/** The invitation types a token redeems. A 'code' invite provisions its account at mint and is never one. */
const TOKEN_TYPES = new Set<InvitationRecord['type']>(['link', 'registration', 'app']);

/** An invitation id (a UUID), which the in-app notice of an invitation links to. */
const INVITATION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function inviteAcceptRouter(config: AimeatConfig, storage: Storage, deps: InviteAcceptDeps): Router {
  const router = Router();
  const { findWsEntry } = deps;

  /**
   * The app invitation an 'app' link was sent for, while it is open; null otherwise, and then the
   * link is cancelled, because the invitation behind it was cancelled, used or has lapsed.
   */
  async function openAppInvitation(inv: InvitationRecord): Promise<{ meta: AppInviteMeta; role: string } | null> {
    const meta = appInviteMeta(inv);
    const live = meta ? await findInvite(storage, meta.appId, meta.appInviteId) : null;
    if (meta && live && live.emailHash === inv.emailHash && Date.parse(live.expiresAt) > Date.now()) {
      return { meta, role: live.role };
    }
    if (inv.status === 'pending') await storage.updateInvitation(inv.id, { status: 'cancelled' });
    return null;
  }

  /**
   * The invitation `token` names: the raw token of an emailed link, or the invitation's id, which
   * the in-app notice links to. An id opens an organism link invitation only for the invited person
   * signed in in person, whose verified address is the invited one; for anyone else, signed out
   * included, it is no invitation, so an id never makes an account. The notice is readable by every
   * principal of the account holding memory:read (secaudit2026oct31w2, R-f-2026sec-07-d7).
   */
  async function invitationFor(token: string, req: Request): Promise<InvitationRecord | null> {
    const byToken = await storage.getInvitationByHash(hashInviteToken(token));
    if (byToken) return byToken;
    if (!INVITATION_ID.test(token) || !req.auth || isAnonymousPrincipal(req.auth) || !isOwnerPrincipal(req.auth)) return null;
    const inv = await storage.getInvitation(token);
    if (!inv || inv.type !== 'link' || !inv.organismId) return null;
    const me = await storage.getGHII(`${req.auth.owner as string}@${config.nodeId}`);
    return me?.emailVerifiedAt && me.emailHash === inv.emailHash ? inv : null;
  }

  /* GET /v1/invitations/:token — PUBLIC: invite details for the accept page (token carried in the URL).
   * optionalAuth so a signed-in visitor gets a `viewer` verdict (does MY verified email match the
   * invited address?) and the accept page can warn BEFORE the button instead of after a 403. */
  router.get('/v1/invitations/:token', optionalAuth(), rateLimit(usageLimitOptions(config, 'inviteAccept', { factor: 3, windowMs: 60_000 })), async (req, res) => {
    const token = req.params.token as string;
    const inv = await invitationFor(token, req);
    if (!inv || inv.status === 'cancelled' || !TOKEN_TYPES.has(inv.type)) { res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Invitation not found')); return; }
    if (inv.status === 'accepted') { res.status(410).json(error(config.nodeId, 'INVITE_USED', 'This invitation has already been accepted')); return; }
    if (inv.status === 'expired' || new Date(inv.expiresAt) <= new Date()) {
      if (inv.status === 'pending') await storage.updateInvitation(inv.id, { status: 'expired' });
      res.status(410).json(error(config.nodeId, 'INVITE_EXPIRED', 'This invitation has expired'));
      return;
    }
    // An APP invitation's link answers only while the app invitation it was sent for is open.
    const appInvite = inv.type === 'app' ? await openAppInvitation(inv) : null;
    if (inv.type === 'app' && !appInvite) { res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Invitation not found')); return; }
    // A NODE-level invitation (the agent door) has no organism and no workspaces. Everything else
    // on this page — the address it was sent to, whether that address already has an account, the
    // expiry — is identical, which is why the two share this endpoint instead of forking it.
    const organism = inv.organismId ? await storage.getOrganism(inv.organismId) : null;
    if (inv.organismId && !organism) { res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Organism not found')); return; }
    const registered = !!(await storage.getGHIIByEmailHash(inv.emailHash));
    const wsDisplay: Array<{ ws: string; name: string; role: string }> = [];
    if (inv.organismId) {
      for (const g of inv.workspaces) {
        const entry = await findWsEntry(inv.organismId, g.ws);
        wsDisplay.push({ ws: g.ws, name: entry?.name || g.ws, role: g.role });
      }
    }
    // Signed-in visitor: report whether accepting as THIS account is allowed (verified email matches),
    // so the page shows the mismatch warning up front. Never leak the account's email — only a verdict.
    let viewer: { owner: string; email_matches: boolean; has_verified_email: boolean } | undefined;
    if (req.auth && !isAnonymousPrincipal(req.auth)) {
      const owner = req.auth.owner as string;
      const g = await storage.getGHII(`${owner}@${config.nodeId}`);
      const hash = g?.emailVerifiedAt ? g.emailHash : undefined;
      viewer = { owner, has_verified_email: !!hash, email_matches: !!hash && hash === inv.emailHash };
    }
    res.json(success(config.nodeId, {
      invitation: {
        kind: appInvite ? 'app' : inv.organismId ? 'organism' : 'node',
        // An app invitation: which app, as what. The page names it and returns the person there.
        app: appInvite ? { id: appInvite.meta.appId, name: appInvite.meta.app, role: appInvite.role } : null,
        email: inv.email,
        org_role: inv.orgRole,
        workspaces: wsDisplay,
        message: inv.message,
        invited_by: inv.invitedBy,
        expires_at: inv.expiresAt,
        registered,
        organism: organism
          ? { id: organism.id, name: organism.name, description: organism.description, type: organism.type, visibility: organism.visibility }
          : null,
        // What caused this email, for a NODE invitation: what the AI said about itself, and what
        // the server saw. Shown to the recipient so an unrequested email is judgeable rather than
        // mysterious. Never used to decide anything.
        requested_by: inv.organismId || appInvite ? null : (inv.meta ?? null),
        // How the person signs in to accept, when the inviter named one, and the days they stay as an
        // outsider (federation phase D.1): the page offers only that way.
        sign_in: inv.organismId ? (inviteWay((inv.meta as { sign_in?: string } | null)?.sign_in, config) ?? null) : null,
        home: inv.organismId ? ((inv.meta as { home_ghii?: string } | null)?.home_ghii ?? null) : null,
        external_days: inv.organismId ? ((inv.meta as { external_days?: number } | null)?.external_days ?? null) : null,
      },
      viewer,
    }));
  });

  /**
   * The invitation `token` names when it can still be accepted, with its app invitation for an app
   * link; otherwise the refusal to answer. Shared by the accept and the code route, so a code is never
   * mailed for an invitation the accept would refuse.
   */
  async function liveInvitation(token: string, req: Request): Promise<
    | { ok: true; inv: InvitationRecord; appInvite: { meta: AppInviteMeta; role: string } | null }
    | { ok: false; status: number; code: string; message: string }
  > {
    const inv = await invitationFor(token, req);
    if (!inv || inv.status === 'cancelled') return { ok: false, status: 404, code: 'NOT_FOUND', message: 'Invitation not found' };
    // Only magic-link invites are redeemable via a token. A 'code' invite provisions its account at
    // mint time and its uuid tokenHash is never surfaced anywhere — defence in depth: refuse to run the
    // grant-applying accept path against a code invite even if its token were somehow presented.
    if (!TOKEN_TYPES.has(inv.type)) return { ok: false, status: 404, code: 'NOT_FOUND', message: 'Invitation not found' };
    if (inv.status === 'accepted') return { ok: false, status: 410, code: 'INVITE_USED', message: 'This invitation has already been accepted' };
    if (inv.status === 'expired' || new Date(inv.expiresAt) <= new Date()) {
      if (inv.status === 'pending') await storage.updateInvitation(inv.id, { status: 'expired' });
      return { ok: false, status: 410, code: 'INVITE_EXPIRED', message: 'This invitation has expired' };
    }
    // REFUSE BEFORE ANY ACCOUNT IS MADE: an app invitation that was cancelled, used up or expired
    // must not leave a fresh account behind.
    const appInvite = inv.type === 'app' ? await openAppInvitation(inv) : null;
    if (inv.type === 'app' && !appInvite) return { ok: false, status: 404, code: 'NOT_FOUND', message: 'Invitation not found' };
    return { ok: true, inv, appInvite };
  }

  /* POST /v1/invitations/:token/accept — PUBLIC: register (or use current session) + join org + workspaces */
  router.post('/v1/invitations/:token/accept', optionalAuth(), rateLimit(usageLimitOptions(config, 'inviteAccept')), async (req, res) => {
    const token = req.params.token as string;
    const live = await liveInvitation(token, req);
    if (!live.ok) { res.status(live.status).json(error(config.nodeId, live.code, live.message)); return; }
    const { inv, appInvite } = live;
    // A NODE-level invitation (the agent door) has no organism. Everything up to here — the token,
    // the expiry, the single-use check, the recipient binding and the account creation below — is
    // shared verbatim; only the joining is skipped. That sharing is the point: there is ONE place
    // where "click a link, pick a username, get an account" happens.
    const organismId = inv.organismId;
    const organism = organismId ? await storage.getOrganism(organismId) : null;
    if (organismId && !organism) { res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Organism not found')); return; }

    // What the inviter decided about the person (federation phase D.1, services/invitation/email.ts):
    // how they sign in to accept, their home address, and their days as an outsider.
    const stored = (inv.meta ?? {}) as { sign_in?: string; home_ghii?: string; external_days?: number };
    const outsider = { ...stored, sign_in: inviteWay(stored.sign_in, config) };
    const signInRefusal = (way: string) => error(config.nodeId, 'SIGN_IN_MISMATCH', way === 'home'
      ? `This invitation is accepted by signing in here with your own AIMEAT account (${outsider.home_ghii ?? 'your home address'}), through your home server.`
      : way === 'google' ? 'This invitation is accepted by signing in with Google.' : 'This invitation is accepted with a password: register with one, or sign in with your password.');

    // Who is accepting: a real (non-anonymous) session, else create a fresh account from the register form.
    const authed = req.auth && !isAnonymousPrincipal(req.auth) ? (req.auth.owner as string) : null;
    let ownerName: string;
    let createdAccount = false;
    // The address code mailed to a new account, named in the answer so the page asks for it at once
    // (views/invite-accept.js). Without that step most people never typed it, and their address
    // stayed unproven until a forgotten password showed it.
    let emailVerification: { verification_id: string; sent: boolean } | undefined;
    if (authed) {
      ownerName = authed;
      // THE PERSON, NOT THEIR MACHINES. Accepting joins this account to an organism and takes the
      // inviter's chosen role and workspace grants with it, which is a decision about who the person
      // belongs to rather than a use of their data — and `req.auth.owner` above is the ACCOUNT NAME,
      // carried alike by an agent JWT, an ecosystem token, an app grant and a PAT. The recipient
      // binding below bounds it (the invitation must be addressed to this human's own verified
      // email), so what was left was narrow: an app approved for memory:read could still walk its
      // owner into an organism the owner had merely been invited to. Asked here rather than as
      // requireOwnerPrincipal() on the route because the OTHER branch must stay open — registering
      // from an emailed link is how most people arrive, and there is no session to be a principal of.
      // An owner-level PAT passes, as it does at every other door of this kind.
      if (!isOwnerPrincipal(req.auth)) {
        res.status(403).json(error(config.nodeId, 'ACCESS_DENIED',
          'Joining an account to a shared space is the account holder\'s own decision, so it is not something an assistant or an app can do on your behalf. Open the invitation link while signed in as yourself.'));
        return; // do NOT consume the invite
      }
      // RECIPIENT BINDING (invite-hijack guard): an invitation is a rights-bearing capability minted
      // for one specific email (inv.emailHash). A signed-in session may absorb it ONLY when its OWN
      // verified email matches that address — otherwise any logged-in visitor who opens the link would
      // inherit the operator-curated org role + workspace grants. No match (or no verified email at
      // all) → 403 and the invite is NOT consumed, so the right party can still use it. The legit
      // "put this on my other account" case is served by the operator's direct-add / name-invite.
      const acceptor = await storage.getGHII(`${ownerName}@${config.nodeId}`);
      // An invitation for a person's home account is bound to that home address, not to an email: the
      // member account here is found by it (federation phase D.1). The other ways keep the email binding
      // and ask the account's own way of signing in.
      if (outsider.sign_in === 'home') {
        const home = await homeOfMemberAccount(storage, `${ownerName}@${config.nodeId}`);
        if (!home || home !== outsider.home_ghii) { res.status(403).json(signInRefusal('home')); return; }
      } else if (outsider.sign_in === 'google' && !acceptor?.externalIdentities?.google) {
        res.status(403).json(signInRefusal('google')); return;
      } else if (outsider.sign_in === 'password' && !acceptor?.passwordHash) {
        res.status(403).json(signInRefusal('password')); return;
      }
      const acceptorHash = acceptor?.emailVerifiedAt ? acceptor.emailHash : undefined;
      if (outsider.sign_in !== 'home' && (!acceptorHash || acceptorHash !== inv.emailHash)) {
        res.status(403).json(error(config.nodeId, 'EMAIL_MISMATCH',
          'This invitation was sent to a different email address. Sign out and open the invitation link again, or ask the inviter to add your account directly.'));
        return; // do NOT consume the invite
      }
    } else {
      // A new account from the form is the password way (or the emailed code): an invitation that names
      // another way is accepted by signing in with it first (federation phase D.1).
      if (outsider.sign_in && outsider.sign_in !== 'password') { res.status(403).json(signInRefusal(outsider.sign_in)); return; }
      // Registration mode: redeeming a member-minted invitation is the 'invitation' road — it
      // stays open in 'invite' mode and closes only when the node is fully closed. A signed-in
      // acceptance above creates no account and is never gated.
      const modeRefusal = registrationRefusal(config, 'invitation');
      if (modeRefusal) {
        res.status(403).json(error(config.nodeId, 'REGISTRATION_CLOSED', modeRefusal));
        return; // the invite is NOT consumed — it works again if the node reopens
      }
      // THE CODE, ASKED FIRST. `request_code: true` mails the six digits that accept this invitation
      // with a new account to the invited address, and makes nothing (services/invitation/code.ts). It
      // is asked on this route because the invitation token is its credential too, so the node gains no
      // second door open to every host. `sent: false` when the node sends no mail.
      if (req.body?.request_code === true) {
        const { sent } = await sendInvitationCode({ storage, config }, inv, typeof req.body?.locale === 'string' ? req.body.locale : undefined);
        res.set('Cache-Control', 'no-store');
        res.json(success(config.nodeId, { status: 'code_sent', sent }));
        return;
      }
      let { username } = req.body ?? {};
      const { password, display_name, locale, code } = req.body ?? {};
      if (!username || typeof username !== 'string') { res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'username is required')); return; }
      username = username.trim().toLowerCase();
      if (username.includes('@')) username = username.split('@')[0];
      const nameErr = validateOwnerName(username);
      if (nameErr) { res.status(400).json(error(config.nodeId, 'INVALID_INPUT', nameErr)); return; }
      // TWO WAYS IN. With `code` (the six digits `request_code` mailed to the invited address) the account
      // gets no password: the code proves the address, so it is made verified and signs in by email
      // link later (decision-an-emailed-invitation-is-accepted-with-a-code-to-the-invited, 2026-12-02).
      // Without one, the password way as before, with the address unproven until its code comes back.
      const byCode = code !== undefined && code !== null && code !== '';
      if (!byCode && (!password || typeof password !== 'string')) { res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'code or password is required')); return; }
      if (!byCode) {
        // The password sign-in policy (services/sign-in-policy.ts): with it off, or for operators only,
        // the account this form makes gets no password. The invite is NOT consumed.
        if (config.passwordSignIn !== 'on') {
          const noPassword = newPasswordRefusal(config, await createdAccountIsOperator(storage));
          if (noPassword) { res.status(noPassword.status).json(error(config.nodeId, noPassword.code, noPassword.message)); return; }
        }
        const pwErr = validatePasswordStrength(password);
        if (pwErr) { res.status(400).json(error(config.nodeId, 'WEAK_PASSWORD', pwErr)); return; }
      }
      if (await storage.getOwner(username)) { res.status(409).json(error(config.nodeId, 'NAME_TAKEN', `Username "${username}" is already registered`)); return; }
      if (byCode) {
        // Every refusal that does not need the code comes first, so a right code is spent only on an
        // account that will be made: an address another account holds is answered before it.
        if (await storage.getGHIIByEmailHash(inv.emailHash)) {
          res.status(409).json(error(config.nodeId, 'EMAIL_TAKEN', 'An account already exists for this email. Sign in with it, then open the invitation link again.'));
          return;
        }
        const check = await checkInvitationCode(storage, inv, code);
        if (!check.ok) { res.status(check.status).json(error(config.nodeId, check.code, check.code === 'TOO_MANY_ATTEMPTS' ? 'Too many wrong codes. Ask for a new code.' : 'The code is not right or has expired. Ask for a new code.')); return; }
      }
      const passwordHash = byCode ? undefined : await hashPassword(password);
      let owner;
      try {
        ({ owner } = await provisionOwner(storage, config, {
          via: 'invitation',
          fromLoopback: fromNodeMachine(req),
          username,
          displayName: (typeof display_name === 'string' && display_name.trim()) ? display_name.trim() : username,
          passwordHash,
          locale: typeof locale === 'string' ? locale : undefined,
          // The address is NOT verified by opening the link. The link can reach someone other than
          // the address: when the mail does not go out, the inviter is handed it, and redeeming it
          // here marked the address theirs (secaudit 2026-10, APP-2; Jouni: an account made from an
          // invitation link starts with its email unverified). The address gets the usual code
          // below, and what needs a verified address (other invitations to it, the sign-in link,
          // being found by it) waits for that. With the code it is verified: the code went only to it.
          ...(byCode ? { verifiedEmail: inv.email, enableMagicLink: true } : {}),
        }));
      } catch (e) {
        // An extension bound to pre_owner_registration refused the account (feature-list audit 89).
        if (e instanceof RegistrationClosedError) {
          res.status(403).json(error(config.nodeId, e.code, e.message));
          return; // do NOT consume the invite
        }
        // The invited email already backs an account — accept from THAT account, don't fork it.
        if (!(e instanceof ProvisionEmailTakenError)) throw e;
        res.status(409).json(error(config.nodeId, 'EMAIL_TAKEN',
          'An account already exists for this email. Sign in with it, then open the invitation link again.'));
        return; // do NOT consume the invite
      }
      ownerName = owner.name;
      createdAccount = true;
      emitChange('ghii');
      await storage.updateGHII(`${ownerName}@${config.nodeId}`, { notificationEmail: inv.email.toLowerCase().trim() });
      // The invited address, unverified until its code comes back (POST /v1/ghii/email/verify). An
      // account made with the code has it verified already, and is sent no second code.
      if (!byCode) {
        await startRegistrationEmailVerification(storage, createEmailService(config, storage), ownerName, inv.email,
          typeof locale === 'string' ? locale : undefined)
          .then(({ verificationId, emailSent }) => { emailVerification = { verification_id: verificationId, sent: emailSent }; })
          .catch(err => logger.warn('invite accept: the verification code could not be sent', { error: String(err) }));
      }
    }

    const nowIso = new Date().toISOString();

    // A SESSION ONLY FOR AN ACCOUNT MADE HERE. The signed-in branch already holds a credential, and
    // isOwnerPrincipal admits an owner-level PAT and an agent holding account:security, so minting
    // here would hand them an owner session with the account record's roles: wider than what asked,
    // operator included on an operator's account, and outliving the PAT or the agent. The SPA accept
    // page keeps its own session and follows `redirect` (secaudit2026oct22).
    // The answer for an account made here also names the address code it was mailed
    // (email_verification), which the new session confirms at POST /v1/ghii/email/confirm.
    async function newAccountSession(owner: string): Promise<{ token?: string; expires_in?: number; email_verification?: { verification_id: string; sent: boolean } }> {
      if (!createdAccount) return {};
      const record = await storage.getOwner(owner);
      const s = await establishOwnerSession(storage, config, req, res, { owner, roles: record?.roles ?? ['owner'] });
      return { token: s.token, expires_in: s.expiresIn, ...(emailVerification ? { email_verification: emailVerification } : {}) };
    }

    // ── APP invitation: the membership comes from the app invitation itself. When the approval
    //    could not run (every seat taken), the link stays usable and the person is told. ──
    if (appInvite) {
      const ghii = `${ownerName}@${config.nodeId}`;
      // A signed-in account whose verified address matched takes every app invitation to it. A new
      // account takes this one app's invitation, the one its link carries; the others wait for the
      // address to be verified.
      await applyAppInvitesForVerifiedEmail(storage, config.nodeId, inv.emailHash, ghii,
        createdAccount ? { appId: appInvite.meta.appId } : undefined);
      const still = await openAppInvitation(inv);
      const joined = !still;
      if (joined) await storage.updateInvitation(inv.id, { status: 'accepted', acceptedAt: nowIso, acceptedBy: ownerName });
      const appSession = await newAccountSession(ownerName);
      const back = inv.returnUrl ? resolveInvitationReturnTarget(inv.returnUrl, config) : null;
      res.set('Cache-Control', 'no-store');
      res.json(success(config.nodeId, {
        status: joined ? 'joined_app' : 'app_waiting',
        organism_id: null,
        app_id: appInvite.meta.appId,
        created_account: createdAccount,
        workspaces: [],
        ...appSession,
        ...(joined ? {} : { reason: 'The app has no free place for a member right now. The invitation stays open; open the link again later.' }),
        redirect: back ?? '/v1/home',
      }));
      return;
    }

    // ── NODE-level invitation: the account IS the whole outcome. ──
    if (!organismId || !organism) {
      await storage.updateInvitation(inv.id, { status: 'accepted', acceptedAt: nowIso, acceptedBy: ownerName });
      // A durable mark on the account: an agent started this, and with which model (12-ai-rekisteroi.md).
      // Part of the account's history, not only a statistic — the home greets a person whose AI has
      // already been here differently.
      void import('../services/onboarding/funnel.js').then(async (m) => {
        const agent = (inv.meta as { agent?: Record<string, unknown> } | null)?.agent ?? {};
        const K = m.ONBOARDING_KEYS;
        // The durable mark on the account, and the two halves of the door's own funnel: when the
        // AI asked, and how long the person took to finish. They land on the account rather than
        // on the invitation because until now there was no account to attach them to.
        await m.recordOnboardingEvent(storage, config, ownerName, K.startedByAgent, { ...agent });
        await m.recordOnboardingEvent(storage, config, ownerName, K.agentDoorStarted, { at: inv.createdAt });
        await m.recordOnboardingEvent(storage, config, ownerName, K.inviteSentByAgent, { ...agent, at: inv.createdAt });
        await m.recordOnboardingEvent(storage, config, ownerName, K.inviteCompleted, {
          minutesToComplete: Math.max(0, Math.round((Date.parse(nowIso) - Date.parse(inv.createdAt)) / 60000)),
        });
        // The agent door is its own branch value, so these never blur into branch A's numbers.
        await m.recordOnboardingEvent(storage, config, ownerName, K.branchTaken, { branch: 'agent' });
      }).catch(err => logger.warn('registration invite: funnel markers failed', { error: String(err) }));
      emitChange('ghii');

      const nodeSession = await newAccountSession(ownerName);
      res.set('Cache-Control', 'no-store');
      res.json(success(config.nodeId, {
        status: 'registered',
        organism_id: null,
        created_account: createdAccount,
        workspaces: [],
        ...nodeSession,
        // Straight to the home's first step. The chain does not end at the account: the welcome mat
        // and the first agent still come, exactly as they do for anyone who registered themselves.
        redirect: '/v1/home',
      }));
      return;
    }

    // Join the organism: membership row + roster arrays kept in sync (mirrors the accept handler above).
    const existingMembership = await storage.getMembership(organismId, ownerName);
    if (existingMembership) {
      if (existingMembership.status !== 'active') {
        await storage.updateMembership(existingMembership.id, { status: 'active', role: inv.orgRole, joinedAt: nowIso });
      }
    } else {
      await storage.createMembership({
        id: uuidv4(), organismId, ghii: ownerName,
        role: inv.orgRole, status: 'active', invitedBy: inv.invitedBy, joinedAt: nowIso,
      });
    }
    // One name onto the lists as they are now, never the lists read before (organism.repository.ts).
    await storage.addOrganismMemberName(organismId, ownerName, { admin: inv.orgRole === 'admin' });

    // Apply the workspace grants (resolve each workspace's creator = the consent owner — shared core).
    const grantedWs = await applyInvitationWorkspaceGrants(storage, config, { orgId: organismId, grants: inv.workspaces, grantee: ownerName, invitedBy: inv.invitedBy });
    // A team lead's invitation makes its accepter an owner of the team (services/team/leads.ts).
    await promotePendingLead(storage, config, organismId, ownerName, `email:${inv.id}`);

    // An outsider for some days (federation phase D.1): sees only the organisms they are in, and their
    // account closes after the last day (services/account/external.ts). Only an account made for this
    // invitation becomes one: an account that was here before it was sent (a colleague's) joins as before,
    // and the hourly round never closes it.
    if (typeof outsider.external_days === 'number') {
      const account = createdAccount ? null : await storage.getGHII(`${ownerName}@${config.nodeId}`);
      const madeForThis = createdAccount || (!!account?.createdAt && account.createdAt >= inv.createdAt);
      // An outsider already: a later invitation lengthens the days and adds its organism (account/external.ts).
      if (madeForThis || await isExternalAccount(storage, ownerName)) await markExternal(storage, ownerName, { days: outsider.external_days, organismId });
    }

    // Consume the invite (single-use) + tell the inviter.
    await storage.updateInvitation(inv.id, { status: 'accepted', acceptedAt: nowIso, acceptedBy: ownerName });
    await notify(storage, `${inv.invitedBy}@${config.nodeId}`, {
      type: 'organism_invitation_accepted',
      title: `${ownerName} accepted your invitation to "${organism.name}"`,
      link: organismLink(organismId),
      i18n: { key: 'organism_invitation_accepted', vars: { who: ownerName }, orgVars: { org: organism.id } },
    });
    emitChange('notifications');
    emitChange('organisms');

    // An account made here is signed straight in, so the SPA lands authenticated.
    const session = await newAccountSession(ownerName);

    // Land the accepter on the inviter's chosen return target (e.g. back in the Experience Center
    // app, already signed in), else inside the invited-to organism. Re-validate the stored value
    // against the allowlist at redirect time — the security-critical open-redirect check.
    const returnTarget = inv.returnUrl ? resolveInvitationReturnTarget(inv.returnUrl, config) : null;
    res.set('Cache-Control', 'no-store');
    res.json(success(config.nodeId, {
      status: 'joined',
      organism_id: organismId,
      created_account: createdAccount,
      workspaces: grantedWs,
      ...session,
      // ?joined=1 = fresh join; the generic profile is what an invited member measurably bounced off (UX-remake v3, P8).
      redirect: returnTarget ?? `/v1/profile?tab=organisms&org=${encodeURIComponent(organismId)}&joined=1`,
    }));
  });

  return router;
}
