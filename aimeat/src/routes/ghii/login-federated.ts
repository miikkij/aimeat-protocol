/**
 * @file src/routes/ghii/login-federated.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The visited node's half of a federated sign-in in which the password stays with the
 *   person's home node (services/federation/home-attestation.ts, decision 2026-12-13, P5).
 *
 *   GET /v1/ghii/login/federated/start?home=<node id>&back=<path> sends the browser to the home
 *   node's front page with `?auth_step=federated_start`, where the person signs in there and confirms;
 *   the home node then sends the browser back here with the attestation in the address fragment, and
 *   the sign-in dialog posts it to the route below. A refusal comes back as `?auth_error=<CODE>`, as
 *   a provider sign-in's does (routes/oauth-login.ts).
 *
 *   POST /v1/ghii/login/federated { attestation, signature } declares the credential kind
 *   'home-attestation' (auth/credential-strategies-node.ts), which checks the attestation, and
 *   answers with the same visitor session the password relay answered with. An API client that
 *   signed in on its home node posts here directly with what POST /v1/federation/auth/attest gave it.
 *   A browser's POST also says that this browser started the sign-in (`state`) or that the person
 *   pressed to go on (`confirmed`); without either it is refused 409 SIGN_IN_NOT_CONFIRMED
 *   (middleware/federated-sign-in-state.ts).
 * @structure registerFederatedLoginRoutes(router, config, storage, peers)
 * @usage registerFederatedLoginRoutes(router, config, storage, peers) from routes/ghii.ts
 * @version-history
 *   v1.4.0 — 2026-12-25 — A browser's sign-in needs this browser's own start or the person's press; the
 *     return path is checked with the one shared rule, and a refusal's code is written before the
 *     path's fragment (security review portion 55).
 *   2026-12-16 — A person of a node whose role names its calls gets their member account but no session here, CALLS_ONLY (federation phase D.2).
 *   v1.3.0 — 2026-12-14 — The attestation's persistent identifier is checked against the person's log
 *     (sent as `person_log` or asked from the home) before the member account is found by it (federation
 *     phase 4, 4.1).
 *   v1.2.0 — 2026-12-13 — A sign-in to a member account sends the person's home node the account's
 *     organisms here, for the membership map (federation phase 3).
 *   v1.1.1 — 2026-12-13 — The attestation's `ghii_created_at` goes to the member account, so a new
 *     person under a freed home name gets an account of their own (FED-35).
 *   v1.1.0 — 2026-12-13 — With member accounts on (federation.member_accounts) and a home peer at member
 *     tier, the sign-in is an owner session of the person's member account here, found by their home
 *     GHII (services/federation/member-account/account.ts); otherwise the visitor session, as before.
 *   v1.0.0 — 2026-12-13 — Initial (decision 2026-12-13, P5).
 */
import type { Router } from 'express';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { PeerInfo } from '../../services/federation.js';
import { success, error } from '../../middleware/envelope.js';
import { rateLimit } from '../../middleware/rate-limit.js';
import { loginTarpit } from '../../middleware/login-tarpit.js';
import { coerceTier, tierCeiling } from '../../services/federation/tiers.js';
import { ensureMemberAccount, memberAccountsAllowed } from '../../services/federation/member-account/account.js';
import { vouchedPerson } from '../../services/identity/person-vouch.js';
import { completeOwnerLogin } from './owner-session.js';
import { noticeDepsOf, sendMembershipNotice } from '../../services/federation/member-act/memberships.js';
import { visitorSession } from '../../services/federation/home-attestation.js';
import { passwordRelayAllowed } from '../../config/federation.js';
import { acceptCredential, credentialOf } from '../../auth/credential-strategies.js';
import { validateBody } from '../../models/schemas.js';
import { signInStartedHere, withSignInState } from '../../middleware/federated-sign-in-state.js';
import { logger } from '../../utils/logger.js';
import { safeRedirectPath, withQueryParam } from '../../utils/same-origin-path.js';
import { z } from 'zod';
import { roleCallsFor } from '../../services/federation/network/role-calls.js';

/** The attestation as the home node gave it, and its signature. Bounded: an attestation is a few hundred bytes. */
const FederatedLoginBody = z.object({
  attestation: z.string().min(1).max(8192),
  signature: z.string().min(1).max(512),
  /** The person's log (services/identity/person-log.ts), when the client has it; else this node asks the home. */
  person_log: z.object({ id: z.string().max(64), entries: z.array(z.object({
    text: z.string().max(16384), signature: z.string().max(512), signer: z.enum(['home', 'move']), possession: z.string().max(512).optional(),
  }).strict()).min(1).max(64) }).strict().optional(),
  /** The one-time state the start route put on the return path, posted by the page that reads it there. */
  state: z.string().max(64).optional(),
  /** The person pressed to go on, on a page that named the account and the home node. */
  confirmed: z.boolean().optional(),
}).strict();

/** A path on this node to return to, or '/'. Never an address: a full URL would send the person away. */
function safeBack(value: unknown): string {
  return typeof value === 'string' && value.length <= 512 ? safeRedirectPath(value) : '/';
}

export function registerFederatedLoginRoutes(
  router: Router, config: AimeatConfig, storage: Storage, peers: Map<string, PeerInfo> | undefined,
): void {
  const base = config.baseUrl.replace(/\/+$/, '');

  router.get('/v1/ghii/login/federated/start', (req, res) => {
    const home = typeof req.query.home === 'string' ? req.query.home : '';
    const back = safeBack(req.query.back);
    const refuse = (code: string) => res.redirect(`${base}${withQueryParam(back, 'auth_error', code)}`);
    if (config.federationAuthPolicy === 'disabled') { refuse('FEDERATION_AUTH_DISABLED'); return; }
    const peer = peers?.get(home);
    if (!peer || peer.status !== 'active') { refuse('FEDERATION_UNREACHABLE'); return; }
    if ((config.federationAuthPolicy === 'specific_peers' && !peer.allowFederatedAuth)
        || !tierCeiling(coerceTier(peer.tier)).allowFederatedAuth) {
      refuse('FEDERATION_AUTH_NOT_ALLOWED');
      return;
    }
    // A home node on an older release has no sign-in step for this; inside the window its people
    // still type their home password in this node's dialog (config/federation.ts passwordRelayAllowed).
    const relay = passwordRelayAllowed(peer.softwareVersion);
    if (relay.allowed && relay.reason !== 'peer-unknown') { refuse('HOME_SIGN_IN_UNAVAILABLE'); return; }
    const target = new URL('/', peer.url.replace(/\/+$/, '') + '/');
    target.searchParams.set('auth_step', 'federated_start');
    target.searchParams.set('audience', config.nodeId);
    // This browser's one-time state rides on the return path (middleware/federated-sign-in-state.ts).
    const returnTo = withSignInState(req, res, back);
    if (returnTo !== '/') target.searchParams.set('back', returnTo);
    res.set('Cache-Control', 'no-store');
    res.redirect(target.toString());
  });

  router.post('/v1/ghii/login/federated',
    loginTarpit(config),
    rateLimit(() => ({ max: config.loginRateLimitMax, windowMs: config.loginRateLimitWindowMs })),
    validateBody(FederatedLoginBody, config.nodeId),
    // Before the attestation is read, so a refusal here leaves it unused for the person's press.
    signInStartedHere(config),
    // The attestation is the credential: verified, for this node, unexpired and taken once, before
    // anything is minted (services/federation/home-attestation.ts homeAttestationRefusal).
    acceptCredential('home-attestation', { config, peers }),
    async (req, res) => {
      const { peer, attestation: a } = credentialOf(req, 'home-attestation');
      // A node whose role in a network names its calls reaches this node only through those calls: a
      // session of its own would reach everything (federation phase D.2, network/role-calls.ts). The
      // member account is still made, because a forwarded call runs as it; only the session is refused.
      const callsOnly = !!(await roleCallsFor(storage, config.nodeId, peer.nodeId));
      const refuseCallsOnly = () => res.status(403).json(error(config.nodeId, 'CALLS_ONLY', `Use your own node: the people of ${peer.nodeId} reach this node only through the calls its role in the network names.`));
      // A member account when this node's operator allows them for that peer (federation phase 2):
      // the person's own account here, found by their home GHII, with an ordinary owner session.
      if (memberAccountsAllowed(config, peer)) {
        // The persistent identifier the home signed is taken only when the person's log says this home
        // is their home now (federation phase 4, services/identity/person-vouch.ts).
        let personId: string | undefined;
        if (a.person_id) {
          const vouched = await vouchedPerson({ storage, config }, { peer, personId: a.person_id, ghii: a.ghii, log: (req.body as { person_log?: unknown }).person_log });
          if (!vouched.ok) { res.status(vouched.status).json(error(config.nodeId, vouched.code, vouched.message)); return; }
          personId = vouched.state.id;
        }
        const account = await ensureMemberAccount(storage, config, peer, { ghii: a.ghii, display_name: a.display_name, since: a.ghii_created_at, personId });
        logger.info(`Federated sign-in to a member account: ${a.ghii} as ${account.owner.name}, vouched for by ${peer.nodeId}`);
        // The home node learns that the person has a member account here and which organisms it is in,
        // so their AI at home can reach them (federation phase 3, membership map). Not awaited.
        const noticeDeps = noticeDepsOf(storage);
        if (noticeDeps) void sendMembershipNotice(noticeDeps, account.ghii.ghii);
        if (callsOnly) { refuseCallsOnly(); return; }
        await completeOwnerLogin(config, storage, req, res, {
          ghiiRecord: account.ghii, loginName: account.owner.name, wantsOwnerKey: false,
          extra: { member_account: true, home_ghii: a.ghii, home_node: peer.nodeId, home_url: a.home_url, account_created: account.created },
        });
        return;
      }
      if (callsOnly) { refuseCallsOnly(); return; }
      const session = await visitorSession(config, peer, {
        owner: a.owner, ghii: a.ghii, display_name: a.display_name, home_url: a.home_url,
      });
      logger.info(`Federated sign-in: ${a.ghii} vouched for by ${peer.nodeId}`);
      res.set('Cache-Control', 'no-store');
      res.set('Pragma', 'no-cache');
      res.json(success(config.nodeId, session));
    },
  );
}
