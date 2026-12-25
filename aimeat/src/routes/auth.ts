/**
 * @file auth.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Authentication routes for challenge signing, JWT issuance,
 *   refresh and revocation.
 * @structure
 *   - authRouter() -- Express router for authentication endpoints
 *   - Challenge/session stores for interactive auth flows
 * @usage
 *   app.use(authRouter(config, storage));
 * @version-history
 *   2026-12-25 — POST /v1/auth/revoke takes `for_app` from the sign-out bridge: an app ends the browser's
 *     session only when the same person is signed in to it, else the answer is `revoked: false` with
 *     `reason: app_not_signed_in` (services/app/sign-out-proof.ts; security review portion 55).
 *   2026-12-25 — POST /v1/auth/token refuses an agent whose ML-DSA-65 key is pinned (401
 *     PQ_SIGNATURE_REQUIRED), and asks that and the move through agentKeySignIn
 *     (services/agent/key-sign-in.ts), the rule all three agent key sign-ins share (security review portion 53, F-b486fc7b04).
 *   2026-12-24 — A sign-out ends the browser's push device: POST /v1/auth/revoke takes `push_endpoint` and
 *     answers `push_device_ended`, and the session routes end the devices of the sign-ins they end
 *     (services/notifications/sign-out-devices.ts; security review, item 32.1; Jouni, 2026-12-24).
 *   2026-12-23 — DELETE /v1/auth/sessions also ends every computer approved to back up the account.
 *   2026-12-15 — DELETE /v1/auth/sessions and /others end the person's sessions through endPersonSessions
 *     (services/owner/session.ts) instead of their own copies, and the owner key sign-in asks twoStepArmed
 *     (services/passkeys.ts); a move with no change in what they do (coherence R15, R13).
 *   2026-12-14 — POST /v1/auth/revoke ends the cookie session only when this origin made the request
 *     (middleware/own-origin-request.ts): an app page's credentialed POST no longer signs the visitor
 *     out of the node. The bearer on the request is revoked as before, and the answer is the same.
 *   2026-12-14 — POST /v1/auth/token refuses an agent that moved with its person to another home with 403
 *     AGENT_MOVED, naming its new identifier (services/identity/move-store.ts movedAgent; federation phase 4).
 *   2026-11-26 — DELETE /v1/auth/sessions/:id refuses the session of a required operator service's agent
 *     with 403 OPERATOR_SERVICE_REQUIRED (services/operator-services/required.ts).
 *   2026-11-05 — An agent's token and refresh copy its record and add nothing: a store place's default is given at
 *     approval and when the plan is set (codebase analysis 2026-11-03, decision 8b of 2026-11-05).
 *   2026-11-04 — The challenge Map and its sweep timer are removed: GET /v1/auth/challenge wrote to it and no code read it, so its answer is unchanged. The signatures POST /v1/auth/token spends are kept in the node's storage (auth/signed-request.ts; codebase analysis 2026-11-03, HA stage 2).
 *   2026-11-02 — An agent's token and refresh on a store place carry the place's default words (services/place-agent-scopes.ts).
 *   2026-10-27 — DELETE /v1/auth/sessions tells the person which of their Full and operator access tokens still act as them (services/owner-tokens-kept-notice.ts; secaudit2026oct26).
 *   2026-10-25 — The refresh, revoke and session routes read the refresh cookie by the node's config, so an
 *     https node reads `__Host-aimeat_rt` and the old name only inside its window (secaudit2026oct22,
 *     refresh-cookie-unprefixed-first-match).
 *   2026-10-25 — The JWT minted from a PAT-backed refresh cookie carries the `pat` claim, so revoking the
 *     PAT ends it at the next request (secaudit2026oct22, exchanged-pat-jwt-outlives-revoke).
 *   2026-10-21 — The bearer refresh asks isAnonymousPrincipal: the minted anonymous token carries no
 *     anonymous claim and was renewed as an agent session (secaudit 2026-10, anonymous-claim-not-signed).
 *   2026-10-16 — POST /v1/auth/refresh answers 403 OWNER_REFRESH_USES_COOKIE to an owner bearer (an
 *     owner JWT or an owner-level access token) without the refresh cookie. It minted a new one-hour
 *     token from the owner record's roles, so an owner-level token of an operator's account came back
 *     with 'operator', and an owner access token renewed itself with no end (QA audit S1-01).
 *   2026-10-16 — The Bearer branch of POST /v1/auth/refresh never widens roles (it mints the roles both the presented token and the account hold) and refuses a credential made from a personal access token, which is renewed through the exchange or the PAT cookie branch, both of which re-check the PAT (QA audit P3-03).
 *   2026-10-15 — The challenge answer says what POST /v1/auth/token signs: the GAII and a timestamp, not the challenge (feature-list audit 33).
 *   v1.14.0 -- 2026-10-14 -- The connectivity-key mint (routes/auth-otk.ts) is removed with the
 *     unauthenticated POST /v1/agents/connect it fed (Jouni, feature-list audit row 202).
 *   v1.13.0 -- 2026-10-12 -- The owner-key branch of POST /v1/auth/token is a version gate: from
 *     OWNER_KEY_LOGIN_REMOVED_IN (4.0.0) it answers 410 OWNER_KEY_LOGIN_OFF whatever
 *     AIMEAT_OWNER_KEY_LOGIN says; before it, every answer carries the Deprecation headers and each
 *     use is counted (deprecated_use: owner_key_login). The branch spends its signature on first use
 *     as the agent branch does (Core 2026-11 AUTH-05, AUTH-11, HTTP-07, HTTP-08).
 *   v1.12.0 -- 2026-10-12 -- POST /v1/auth/token spends an agent's signature on first use
 *     (spendSignature), so a replay inside the five-minute window answers 401 (Core 2026-11 AUTH-11).
 *   v1.11.0 -- 2026-10-09 -- POST /v1/auth/refresh renews an ecosystem app only with a fresh signature
 *     by the key pinned at hello ({ timestamp, signature } over `<geai><timestamp>`), and only within a
 *     year of the owner's approval (`auth_time`, carried across refreshes); the renewed token keeps
 *     `eco_app`, never outlives the approval, and the answer says `reapprove_by` (secrets audit
 *     2026-10-09, S-2).
 *   v1.10.0 -- 2026-10-09 -- The owner-key sign-in on POST /v1/auth/token refuses an account with
 *     two-step sign-in armed (SECOND_FACTOR_REQUIRED), answers 410 OWNER_KEY_LOGIN_OFF when the node
 *     set AIMEAT_OWNER_KEY_LOGIN=false (deprecated, removed in 4.0.0), and counts each use in
 *     auth_owner_key_login_total (secrets audit 2026-10-09, S2).
 *   v1.9.0 -- 2026-09-29 -- The JWT minted from a PAT-backed refresh cookie carries the `via: 'pat'`
 *     claim, and the Bearer refresh keeps it on a session that had it, so classification reads such a
 *     session as an AI (TARGET-082 V4). Roles and scopes are unchanged.
 *   v1.8.2 -- 2026-09-26 -- The agent token's owner comes from localAccountName, the one cut of an
 *     identity to an account name (secaudit 2026-09, F-1). The name it gives is the one it gave.
 *   v1.8.1 -- 2026-09-24 -- The federated test is isForeignPrincipal(), the one question (secaudit 2026-09, F-1).
 *   v1.8.0 -- 2026-09-05 -- DELETE /v1/auth/sessions/others: end every other device's session and
 *     keep this one, the Access page's "sign out everywhere else". The device list no longer shows
 *     rows past their expiry: on aimeat.io it listed 3 290 sessions of which 2 848 were dead.
 *   v1.7.0 -- 2026-09-04 -- The three session doors are behind requireOwnerPrincipal(). All three
 *     read `req.auth!.owner` and act on the HUMAN's device sessions, so any principal carrying the
 *     account name could list where the person signs in and sign them out of every device they own,
 *     their current one included. This is invariant 11 in the form check:owner-principal cannot see:
 *     the doors do not REFUSE on the name, they SCOPE a query by it, so nothing on them reads as a
 *     comparison. requireScope('account:security') would have been the wrong instrument — the word is
 *     in neither list in scope-vocabulary-migration.ts and no wildcard carries it, so it would have
 *     refused every agent rather than the unapproved ones.
 *   v1.6.0 -- 2026-08-23 -- Both /v1/auth/token branches answer 403 ACCOUNT_DISABLED for a
 *     deactivated owner (BR-04), after the signature check and before any row is written.
 *   v1.5.0 -- 2026-08-15 -- The Tier 0.5 OTK write path stops being a fourth implementation and a
 *     way around the reserved-key rule. GET /v1/otk/:key executes UNAUTHENTICATED by design, so
 *     every question about who may do this belongs at the mint — and the mint carried requireAuth()
 *     alone, so an app grant holding only memory:read minted a write of `openrouter.settings` and
 *     executed it with no credential, reopening C-2. The mint now needs memory:write and applies
 *     appMayWriteKey() to the parameters; the execution goes through writeMemoryRecord() like every
 *     other door, so schema locks, quota, provenance and the SSE change domain apply to it too.
 *     E2E test-quality audit finding A8. Tier 0.5 is deprecated in RFC v4.0 and three of its write
 *     paths were deleted in 9723f018; removing this one is a separate decision.
 *   v1.4.0 -- 2026-08-15 -- POST /v1/auth/refresh branches on the PRINCIPAL CLASS, not on "is this
 *     an agent". The guard that keeps an agent at ['agent'] across a refresh was written for agents
 *     and the `else` handed the OWNER's roles to everything else — so an ecosystem app or an
 *     app-grant token made one call with its own bearer and got back a token for the same sub
 *     carrying ['owner'] (plus 'operator' where the human is one) and no scopes, clearing
 *     requireScope, requireRole and requireOwnerPrincipal alike. Ecosystem apps now refresh as
 *     ['ecosystem'] with their stored scopes; an app grant is sent to its own exchange. E2E
 *     test-quality audit finding A20.
 *   v1.3.0 -- 2026-08-13 -- Session revocation started being ENFORCED (auth/middleware.ts), so the
 *     two session surfaces here were scoped to the human's own sign-ins: the device list hides agent
 *     rows, and "sign out everywhere" no longer disconnects the owner's fleet.
 *   v1.0.0 -- 2026-02-25 -- Initial authentication routes
 *   v1.2.0 -- 2026-07-16 -- Add GET /v1/security/overview composite (GHII + per-agent CORS + sessions)
 *     folding the Security tab's CORS-per-agent fan-out (SecurityTabService).
 *   v1.1.0 -- 2026-05-28 -- Preserve agent identity and scopes during JWT refresh
 *   v1.1.1 -- 2026-06-29 -- SECURITY: legacy Bearer refresh no longer merges the
 *     owner's owner/operator roles onto an agent session (intra-owner scope collapse /
 *     privilege escalation); agent sessions stay ['agent'] across refresh
 *   v1.3.0 -- 2026-08-11 -- SECURITY (August 2026 audit H-2): POST /v1/auth/token stops doing on the
 *     MINT what v1.1.1 stopped doing on the REFRESH. The agent branch no longer copies the owner's
 *     owner/operator roles onto the agent's JWT (token laundering: the mirrored token bought an
 *     unscoped operator PAT in two calls), and the operator self-heal that wrote to the owner record
 *     from a token mint is gone, because routes/ghii/register-login.ts already does it on the
 *     owner's own doors.
 */
import { Router } from 'express';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { verify } from '../auth/keypair.js';
import { signatureTimestampFresh, spendSignature } from '../auth/signed-request.js';
import { OWNER_KEY_LOGIN_REMOVED_IN, ownerKeyLoginAllowed } from '../config/security.js';
import { noteDeprecatedUse, removedFrom } from '../services/deprecation.js';
import { ANONYMOUS_SCOPES } from '../auth/anonymous-scopes.js';
import { issueJWT, revokeToken, generateSessionId, verifyJWT } from '../auth/jwt.js';
import { requireAuth, requireRole, requireOwnerPrincipal, optionalAuth, isAnonymousMode, getAnonymousCredentials } from '../auth/middleware.js';
import { success, error } from '../middleware/envelope.js';
import { isAnonymousPrincipal } from '../auth/anonymous-principal.js';
import { loginTarpit } from '../middleware/login-tarpit.js';
import { readRefreshCookie, refreshOwnerSession, hashToken, clearRefreshCookie, endPersonSessions } from '../services/owner/session.js';
import { twoStepArmed } from '../services/passkeys.js';
import { tellOwnerTokensKept } from '../services/owner/tokens-kept-notice.js';
import { forgetAllComputers } from '../services/backup-computers/ops.js';
import { resolvePat, PAT_PREFIX } from '../services/access-token.js';
import { parseGAII, isExternalPrincipal, isForeignPrincipal, localAccountName } from '../utils/gaii.js';
import { createSecurityTabService } from '../services/db/security-tab-db-service.js';
import { ecosystemRefreshDecision, ECO_REAPPROVAL_SECONDS } from '../services/ecosystem/refresh.js';
import { randomBytes } from 'node:crypto';
import { AuthTokenRequestSchema, validateBody } from '../models/schemas.js';
import { getStats } from '../services/stats.js';
import { requiredAgentRefusal } from '../services/operator-services/required.js';
import { agentKeySignIn } from '../services/agent/key-sign-in.js';
import { requestMadeByThisOrigin } from '../middleware/own-origin-request.js';
import { signOutProofOwner } from '../services/app/sign-out-proof.js';
import { endDevicesAtSignOut, endDevicesOfSessions, signedOutBearer } from '../services/notifications/sign-out-devices.js';
import { logger } from '../utils/logger.js';

export function authRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();

  /** The refresh answer for a session made from a personal access token: renew it at the exchange. */
  const denyPatRenewal = (res: import('express').Response): void => {
    res.status(403).json(error(config.nodeId, 'FORBIDDEN',
      'This session was made from an access token. Exchange the access token again to get a new session.',
      undefined, { renew_at: '/v1/auth/token/exchange' }));
  };

  /** True when the Bearer is a JWT this node signed from a personal access token, live or not. */
  const presentsPatJwt = async (authorization: string | undefined): Promise<boolean> => {
    const bearer = authorization?.startsWith('Bearer ') ? authorization.slice(7) : '';
    if (!bearer || bearer.startsWith(PAT_PREFIX)) return false;
    return (await verifyJWT(bearer))?.via === 'pat';
  };

  // GET /v1/security/overview — the Security tab mount in ONE call: GHII CORS + per-agent CORS (resolved
  // from the agent records + one shared GHII read + node default, replacing the GET /agents/:name/cors
  // fan-out) + active sessions. Owner view.
  const securityTabDb = createSecurityTabService(storage, config);
  router.get('/v1/security/overview', requireAuth(), requireRole('owner'), async (req, res) => {
    const data = await securityTabDb.overview(req.auth!.owner as string, req.auth!.sessionId);
    res.json(success(config.nodeId, data));
  });

  // POST /v1/auth/anonymous — get a JWT for anonymous access (when anonymous mode is enabled)
  router.post('/v1/auth/anonymous', async (req, res) => {
    if (!isAnonymousMode()) {
      res.status(403).json(error(config.nodeId, 'FORBIDDEN', 'Anonymous mode is not enabled on this node'));
      return;
    }

    const { gaii, owner } = getAnonymousCredentials();
    const token = await issueJWT({
      sub: gaii,
      owner,
      node: config.nodeId,
      roles: ['agent'],
      scopes: [...ANONYMOUS_SCOPES],
      // IT SAYS WHAT IT IS. This token was minted with no `anonymous` claim, so every guard that
      // reads `req.auth.anonymous` -- the board roster, the agent card, the app legal pages, the
      // device-auth viewer -- treated the shared anonymous principal as an ordinary agent and told
      // it things it should not be told. The middleware's INJECTED identity has carried the flag
      // throughout; the minted twin did not. Review item 2.9, which this session first read as
      // harmless on the ground that no anonymous JWT existed. One does: this is it.
      anonymous: true,
    }, 86400); // 24 hours

    res.json(success(config.nodeId, {
      token,
      gaii,
      expires_in: 86400,
    }, [
      { description: 'Store data', method: 'POST', url: '/v1/memory' },
      { description: 'Create realtime room', method: 'POST', url: '/v1/realtime/rooms' },
    ]));
  });

  // GET /v1/auth/challenge — get a nonce to sign
  router.get('/v1/auth/challenge', (req, res) => {
    const owner = req.query.owner as string | undefined;
    if (!owner) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'Query parameter "owner" is required'));
      return;
    }

    const challenge = `ch-${randomBytes(16).toString('hex')}`;
    // Nothing reads the challenge back: POST /v1/auth/token signs the GAII and a timestamp, and the
    // signature is spent there (auth/signed-request.ts). It was written to a Map no code read until
    // 2026-11-04; the answer is unchanged.
    const expiresAt = Date.now() + 60_000; // 60 seconds

    res.json(success(config.nodeId, {
      challenge,
      expires_at: new Date(expiresAt).toISOString(),
    }, [
      {
        description: 'Get a JWT: sign your GAII followed by an ISO timestamp with your private key. POST /v1/auth/token does not read this challenge value.',
        method: 'POST',
        url: '/v1/auth/token',
        example_body: {
          gaii: `your-agent#${owner}@${config.nodeId}`,
          timestamp: new Date().toISOString(),
          signature: 'base64(Ed25519_sign(private_key, gaii + timestamp))',
        },
      },
    ]));
  });

  // POST /v1/auth/token — exchange signature for JWT
  // The agent and owner credential door. It verifies an Ed25519 signature, which is cheap to
  // attempt and expensive in aggregate, and it stood behind nothing.
  //
  // The TARPIT and not the login rate limit. This door is not a password prompt: a fleet mints
  // tokens here all day, legitimately and in bursts, and a whole office or a whole fleet sits
  // behind one address. A fifteen-a-minute ceiling refuses the honest traffic and barely
  // inconveniences a signature guesser, who cannot get anywhere against Ed25519 anyway. The tarpit
  // costs nothing when the signature is right and grows only for whoever keeps getting it wrong,
  // which is the shape this door actually needs.
  router.post('/v1/auth/token', loginTarpit(config), validateBody(AuthTokenRequestSchema, config.nodeId), async (req, res) => {
    const { gaii, owner: ownerName, timestamp, signature } = req.body ?? {};

    // Agent auth (gaii provided)
    if (gaii) {
      const parsed = parseGAII(gaii);
      if (!parsed) {
        res.status(400).json(error(config.nodeId, 'INVALID_GAII', `Invalid GAII format: ${gaii}`));
        return;
      }

      const agent = await storage.getAgent(gaii);
      if (!agent) {
        res.status(404).json(error(config.nodeId, 'AGENT_NOT_FOUND', `Agent not found: ${gaii}`));
        return;
      }

      // Verify signature: sign(private_key, gaii + timestamp)
      const message = gaii + timestamp;
      const valid = await verify(agent.publicKey, message, signature);
      if (!valid) {
        res.status(401).json(error(config.nodeId, 'AUTH_REQUIRED', 'Invalid signature'));
        return;
      }

      // Freshness, from auth/signed-request.ts, which is where the window's one number lives.
      if (!signatureTimestampFresh(timestamp)) {
        res.status(401).json(error(config.nodeId, 'AUTH_REQUIRED', 'Timestamp too old or too far in the future'));
        return;
      }
      // The account this agent acts for. The agent record exists here, so its GAII is one of this
      // node's, and localAccountName names its owner as the parse did.
      const agentOwner = localAccountName(gaii);
      const agentOwnerRecord = await storage.getOwner(agentOwner);
      // A pinned post-quantum key, and an agent that moved with its person: the rules every route
      // where an agent signs in with its key asks (services/agent/key-sign-in.ts).
      const keyed = await agentKeySignIn(storage, config.nodeId, agent, agentOwnerRecord, 'ed25519-only');
      if (!keyed.ok) {
        res.status(keyed.status).json(error(config.nodeId, keyed.code, keyed.message));
        return;
      }
      // Spent on first use, as on the MCP OAuth signature path and the ecosystem refresh: within the
      // window above, a captured request body minted a fresh token every time it was sent again
      // (Core 2026-11 AUTH-11). After the freshness check, so a stale signature is not remembered.
      if (!await spendSignature(signature)) {
        res.status(401).json(error(config.nodeId, 'AUTH_REQUIRED', 'That signature has already been used. Sign a new timestamp.'));
        return;
      }

      // SECURITY (audit H-2): an agent session is exactly ['agent'], the same role set the other
      // three mints already issue (agents/device-auth.ts, mcp/oauth.ts, and the refresh branch
      // below). This handler used to read the OWNER record and copy the owner's 'owner' and
      // 'operator' roles onto the agent's token, and that is the last step of the paved
      // device-authorization path, so scope-limited agents held it in production.
      //
      // What the copy bought an agent, in two calls: the mirrored token cleared
      // requireRole('owner') on POST /v1/access/tokens, `isOperator` was true there so
      // `grant_operator` was accepted, and services/access-token.ts resolves that PAT to
      // ['owner','operator'] with no scopes and NO agent role, at which point requireScope stops
      // applying at all, because its owner branch only steps aside for an agent or ecosystem role.
      // An agent granted memory:read could mint itself an unscoped operator credential.
      //
      // The operator self-heal that sat here went with it. Minting an agent token is the one path
      // that has no business WRITING to the owner record, and the promotion it duplicated already
      // runs where it belongs: on the owner's own doors in routes/ghii/register-login.ts, at
      // registration and again at password login.
      const roles = ['agent'];

      // Deactivated owner (BR-04): the agent acts in a person's name, and that person is gone from
      // this node's point of view. After the signature check (no state disclosure to strangers),
      // before any row is written.
      if (agentOwnerRecord?.disabledAt) {
        res.status(403).json(error(config.nodeId, 'ACCOUNT_DISABLED', 'The account this agent acts for has been deactivated'));
        return;
      }

      // P3-7: Create session record for JWT tracking
      const sessionId = generateSessionId();
      const now = new Date();
      const expiresAt = new Date(now.getTime() + config.jwtTtlSeconds * 1000);

      const token = await issueJWT({
        sub: gaii,
        owner: agentOwner,
        node: config.nodeId,
        roles,
        // The agent's record as it is. On a store place the place's default is on the record already,
        // given at approval or by the step when the plan was set; a mint adds nothing
        // (services/place-agent-scopes.ts; decision 8b of 2026-11-05).
        scopes: agent.defaultScopes ?? [],
      }, config.jwtTtlSeconds, sessionId);

      await storage.createSession({
        sessionId,
        gaii,
        owner: agentOwner,
        issuedAt: now.toISOString(),
        expiresAt: expiresAt.toISOString(),
      });

      // Update last seen
      await storage.updateAgent(gaii, { lastSeen: new Date().toISOString() });

      res.json(success(config.nodeId, {
        token,
        expires_at: new Date(Date.now() + config.jwtTtlSeconds * 1000).toISOString(),
        ttl_seconds: config.jwtTtlSeconds,
        identity: {
          gaii,
          owner: agentOwner,
          node: config.nodeId,
        },
        roles,
      }, [
        {
          description: 'Use this token in the Authorization header for all requests',
          note: `Authorization: Bearer ${token.slice(0, 20)}...`,
          method: 'GET',
          url: '/v1/memory',
        },
        { description: 'Refresh before expiry', method: 'POST', url: '/v1/auth/refresh' },
      ]));
      return;
    }

    // Owner auth (owner name provided instead of gaii). DEPRECATED (RFC v4.0), removed in
    // OWNER_KEY_LOGIN_REMOVED_IN whatever the setting says, and off before that on a node that set
    // AIMEAT_OWNER_KEY_LOGIN=false (Core 2026-11 AUTH-05, HTTP-08).
    if (ownerName) {
      if (!ownerKeyLoginAllowed(config)) {
        const removed = removedFrom(OWNER_KEY_LOGIN_REMOVED_IN);
        res.status(410).json(error(config.nodeId, 'OWNER_KEY_LOGIN_OFF',
          removed
            ? `Signing in with your account key was removed in ${OWNER_KEY_LOGIN_REMOVED_IN}. Sign in with your password instead.`
            : 'This service no longer signs you in with your account key. Sign in with your password instead.',
          undefined, { sign_in: 'POST /v1/ghii/login', successor: '/v1/ghii/login', ...(removed ? { removed_in: OWNER_KEY_LOGIN_REMOVED_IN } : {}) }));
        return;
      }
      // Still on: every answer of this branch names the removal (Core 2026-11 HTTP-07).
      noteDeprecatedUse({
        kind: 'owner_key_login', removedIn: OWNER_KEY_LOGIN_REMOVED_IN, successor: '/v1/ghii/login',
        notice: 'POST /v1/auth/token was called with an owner name and an account-key signature (the owner-key sign-in).',
      });
      const ownerRecord = await storage.getOwner(ownerName);
      if (!ownerRecord) {
        res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Owner not found: ${ownerName}`));
        return;
      }

      const message = ownerName + config.nodeId + timestamp;
      const valid = await verify(ownerRecord.publicKey, message, signature);
      if (!valid) {
        res.status(401).json(error(config.nodeId, 'AUTH_REQUIRED', 'Invalid signature'));
        return;
      }

      if (!signatureTimestampFresh(timestamp)) {
        res.status(401).json(error(config.nodeId, 'AUTH_REQUIRED', 'Timestamp too old or too far in the future'));
        return;
      }
      // Spent on first use, as the agent branch above does (AUTH-11): within the window, a captured
      // owner request body otherwise minted an owner session every time it was sent again.
      if (!await spendSignature(signature)) {
        res.status(401).json(error(config.nodeId, 'AUTH_REQUIRED', 'That signature has already been used. Sign a new timestamp.'));
        return;
      }

      // Deactivated account (BR-04): refused after the signature proves the caller holds the key,
      // before the session row and the mint.
      if (ownerRecord.disabledAt) {
        res.status(403).json(error(config.nodeId, 'ACCOUNT_DISABLED', 'This account has been deactivated'));
        return;
      }

      // TWO FACTORS WHERE THE OWNER ASKED FOR TWO. The key is one factor and this route has no code
      // step, so an account with two-step sign-in armed does not sign in here at all: before
      // 2026-10-09 the key opened an owner and operator session past the account's own second
      // factor (secrets audit 2026-10-09, S2). Asked after the signature, as the deactivated refusal
      // above is, so the answer says nothing about an account to someone without its key.
      const ownerGhiiRecord = await storage.getGHII(`${ownerName}@${config.nodeId}`);
      if (twoStepArmed(ownerGhiiRecord)) {
        res.status(401).json(error(config.nodeId, 'SECOND_FACTOR_REQUIRED',
          'This account uses two-step sign-in, so the account key alone does not sign you in. Sign in with your password and the code from your app.',
          undefined, { sign_in: 'POST /v1/ghii/login' }));
        return;
      }
      // How many sign-ins still use the deprecated key: the number that says when it can go.
      getStats()?.increment('auth_owner_key_login_total');

      const roles = [...ownerRecord.roles];

      // P3-7: Create session record for JWT tracking
      const ownerSessionId = generateSessionId();
      const ownerNow = new Date();
      const ownerExpiresAt = new Date(ownerNow.getTime() + config.jwtTtlSeconds * 1000);

      const token = await issueJWT({
        sub: ownerName,
        owner: ownerName,
        node: config.nodeId,
        roles,
      }, config.jwtTtlSeconds, ownerSessionId);

      await storage.createSession({
        sessionId: ownerSessionId,
        gaii: ownerName,
        owner: ownerName,
        issuedAt: ownerNow.toISOString(),
        expiresAt: ownerExpiresAt.toISOString(),
      });

      res.json(success(config.nodeId, {
        token,
        expires_at: ownerExpiresAt.toISOString(),
        ttl_seconds: config.jwtTtlSeconds,
        identity: {
          owner: ownerName,
          node: config.nodeId,
        },
        roles,
      }, [
        { description: 'Register a new agent', method: 'POST', url: '/v1/agents' },
        { description: 'List your agents', method: 'GET', url: '/v1/agents' },
      ]));
      return;
    }

    res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'Either "gaii" or "owner" is required'));
  });

  // POST /v1/auth/refresh
  // Two modes: (1) owner session refresh via the httpOnly refresh cookie (__Host-aimeat_rt on
  // https, aimeat_rt on http) with token rotation + reuse detection; (2) Bearer-based refresh for
  // agents and ecosystem apps only (an owner bearer is refused, QA audit S1-01). optionalAuth()
  // resolves a Bearer if present without rejecting cookie clients.
  router.post('/v1/auth/refresh', optionalAuth(), async (req, res) => {
    // (1) Cookie-based owner session refresh (rotation + reuse detection).
    const cookieVal = readRefreshCookie(req, config);
    if (cookieVal) {
      // PAT-backed browser session: the cookie value IS the access token (set by a browser
      // PAT request) — validate it per refresh so revocation takes effect immediately.
      if (cookieVal.startsWith(PAT_PREFIX)) {
        if (req.headers['x-aimeat-refresh'] !== '1') {
          res.status(400).json(error(config.nodeId, 'CSRF_REQUIRED', 'Missing X-AIMEAT-Refresh header'));
          return;
        }
        const r = await resolvePat(storage, cookieVal);
        if (!r) {
          clearRefreshCookie(req, res);
          res.status(401).json(error(config.nodeId, 'INVALID_TOKEN', 'Access token is invalid, revoked, or expired'));
          return;
        }
        await storage.touchPat(r.patId, new Date().toISOString());
        const includeScopes = r.roles.includes('agent');
        const patToken = await issueJWT({
          sub: r.sub, owner: r.owner, node: config.nodeId, roles: r.roles,
          ...(includeScopes ? { scopes: r.scopes } : {}),
          // Made from a PAT: the mark auth/middleware.ts sets on a raw PAT. Grants nothing.
          via: 'pat',
          // The PAT row it stands on, checked on every request (auth/credential-revoked.ts).
          pat: r.patId,
        }, config.accessTtlSeconds);
        res.json(success(config.nodeId, {
          token: patToken,
          expires_in: config.accessTtlSeconds,
          expires_at: new Date(Date.now() + config.accessTtlSeconds * 1000).toISOString(),
          ttl_seconds: config.accessTtlSeconds,
        }));
        return;
      }
      const result = await refreshOwnerSession(storage, config, req, res);
      if (!result.ok) {
        res.status(result.status).json(error(config.nodeId, result.code, result.message));
        return;
      }
      res.json(success(config.nodeId, {
        token: result.token,
        expires_in: result.expiresIn,
        expires_at: new Date(Date.now() + result.expiresIn * 1000).toISOString(),
        ttl_seconds: result.expiresIn,
        display_name: result.displayName,
      }));
      return;
    }

    // (2) Bearer-based refresh (agents and ecosystem apps; an owner bearer is refused below).
    // A JWT made from a PAT is sent to the exchange whether or not it still counts: one whose PAT was
    // revoked is dead (credentialRevoked asks the PAT row), and its answer stays the one below.
    if ((!req.auth || isAnonymousPrincipal(req.auth)) && await presentsPatJwt(req.headers.authorization)) {
      denyPatRenewal(res);
      return;
    }
    if (!req.auth || isAnonymousPrincipal(req.auth)) {
      res.status(401).json(error(config.nodeId, 'AUTH_REQUIRED', 'Authentication required'));
      return;
    }
    // A SESSION FROM ANOTHER NODE IS NOT THE LOCAL ACCOUNT OF THE SAME NAME, and this door is where
    // that mattered most. A federated login mints `owner` as the local part of the visitor's HOME
    // name (routes/ghii/register-login.ts), so the read below finds the LOCAL account called that,
    // and the final `else` handed the visitor its roles — operator included where the local
    // namesake is one — on a token minted with no `federated` marker and none of the receiving
    // node's federation scopes. One refresh turned a visitor into the full owner of somebody else's
    // account. The federated token is short-lived on purpose (an hour at most) and is renewed by
    // signing in again, which re-checks the home node's attestation; renewing it here would be
    // minting a local credential on a remote node's say-so, from a check nobody re-ran.
    // Found by the AI triage of 2026-09-13.
    if (isForeignPrincipal(req.auth)) {
      res.status(403).json(error(config.nodeId, 'FORBIDDEN',
        'A session from your home node is renewed by signing in again, not here.'));
      return;
    }

    // A CREDENTIAL MADE FROM A PERSONAL ACCESS TOKEN IS RENEWED FROM THE TOKEN, NOT HERE. A raw PAT
    // and a JWT minted from one carry `via: 'pat'` and no link back to the PAT row, so this branch
    // cannot ask whether the PAT is still live. Renewing such a session here minted a JWT that
    // outlived a revoke of the PAT, and every later refresh renewed it again. The exchange
    // (POST /v1/auth/token/exchange) and the PAT-backed cookie branch above both call resolvePat,
    // which refuses a revoked, expired or orphaned PAT.
    if (req.auth.via === 'pat') {
      denyPatRenewal(res);
      return;
    }

    // Re-read roles from storage to prevent stale privilege persistence
    const ownerRecord = await storage.getOwner(req.auth!.owner);
    if (!ownerRecord) {
      res.status(401).json(error(config.nodeId, 'UNAUTHORIZED', 'Owner not found'));
      return;
    }

    let freshRoles: string[];
    let freshScopes: string[] | undefined;
    // Set for an ecosystem app: when its owner approved it, when that approval stops renewing it, and
    // the lifetime of the token minted now, which never outlives the approval.
    let ecoChain: { authTime: number; chainEndsAt: number; ttlSeconds: number } | null = null;
    const isAgentSession = req.auth!.roles.includes('agent') && parseGAII(req.auth!.sub) !== null;

    if (isAgentSession) {
      const agent = await storage.getAgent(req.auth!.sub);
      if (!agent) {
        res.status(401).json(error(config.nodeId, 'UNAUTHORIZED', 'Agent no longer active'));
        return;
      }
      // SECURITY: an agent session stays exactly ['agent'] across refresh — the
      // same role set it was minted with at device-auth (agents.ts). Merging the
      // owner's owner/operator roles here would let a scoped agent clear
      // requireRole('owner'/'operator') after one refresh (those gates check role,
      // not scope) — an intra-owner privilege escalation / scope collapse.
      freshRoles = ['agent'];
      // The record as it is, as at the token above: a mint adds nothing (services/place-agent-scopes.ts).
      freshScopes = agent.defaultScopes ?? [];
    } else if (req.auth!.roles.includes('ecosystem')) {
      // The same rule as the agent branch, for the principal class it forgot. `else` handed the
      // OWNER's roles to anything that was not an agent, and an ecosystem app is not an agent: one
      // POST /v1/auth/refresh with its own bearer returned a token for the same sub carrying
      // ['owner'] (plus 'operator' where the human is one) and NO scopes — after which it passed
      // requireScope, requireRole('owner'), requireRole('operator') and requireOwnerPrincipal. A
      // memory:read ecosystem app could change the account's password.
      const ecoApp = await storage.getEcosystemApp(req.auth!.sub);
      if (!ecoApp || ecoApp.status === 'revoked') {
        res.status(401).json(error(config.nodeId, 'UNAUTHORIZED', 'Ecosystem app no longer active'));
        return;
      }
      // The bearer alone does not renew an ecosystem app: it proves it holds the key pinned at hello,
      // and the chain ends a year after the owner's approval (services/ecosystem/refresh.ts; secrets
      // audit 2026-10-09, S-2).
      const decision = await ecosystemRefreshDecision({
        geai: req.auth!.sub, publicKey: ecoApp.publicKey, authTime: req.auth!.authTime, iat: req.auth!.iat,
        timestamp: req.body?.timestamp, signature: req.body?.signature, now: new Date(),
        maxChainSeconds: ECO_REAPPROVAL_SECONDS, ttlSeconds: config.jwtTtlSeconds,
      });
      if (!decision.ok) {
        res.status(decision.status).json(error(config.nodeId, decision.code, decision.message));
        return;
      }
      ecoChain = decision;
      freshRoles = ['ecosystem'];
      freshScopes = ecoApp.scopes;
    } else if (req.auth!.app_grant) {
      // An app grant has its own exchange (POST /v1/app-grants/token, refresh_token grant) which
      // re-reads the grant and its approved scopes. Coming through THIS door was the escalation in
      // its purest form: a token minted from a consent screen the owner ticked, handed back with the
      // human's roles and no scopes at all.
      res.status(403).json(error(config.nodeId, 'FORBIDDEN',
        "This kind of access is renewed somewhere else. Use the app's own renewal address instead."));
      return;
    } else {
      // An owner session is renewed with its refresh cookie, which is rotated on every use and ends
      // the whole session when an old one comes back (services/owner/session.ts; Core 2026-11
      // AUTH-04). This branch minted from the OWNER RECORD's roles for whatever bearer reached it,
      // so an owner-level access token of an operator's account came back carrying 'operator', and
      // any owner access token renewed itself for ever with a fresh session row, outliving the
      // sign-out and the access token it came from. An owner credential has nothing to renew here:
      // a browser uses the cookie, a program holds an access token (POST /v1/access/tokens) or signs
      // in again (QA audit S1-01).
      res.status(403).json(error(config.nodeId, 'OWNER_REFRESH_USES_COOKIE',
        'An owner session is renewed with its sign-in cookie, not with the access token. Sign in again, or use an access token made on the Access page for a program.',
        403, { principal: req.auth!.sub }));
      return;
    }

    // P3-7: Create new session record for refreshed token
    const refreshSessionId = generateSessionId();
    const refreshNow = new Date();
    const refreshTtl = ecoChain ? ecoChain.ttlSeconds : config.jwtTtlSeconds;
    const refreshExpiresAt = new Date(refreshNow.getTime() + refreshTtl * 1000);

    const token = await issueJWT({
      sub: req.auth!.sub,
      owner: req.auth!.owner,
      node: config.nodeId,
      roles: freshRoles,
      ...(freshScopes !== undefined ? { scopes: freshScopes } : {}),
      // A session made from a PAT stays marked across a refresh, or one refresh would turn a
      // program's session into a person's for classification (reader-kind.ts).
      ...(req.auth!.via === 'pat' ? { via: 'pat' as const } : {}),
      // An ecosystem app keeps its name claim and the moment its owner approved it.
      ...(ecoChain ? { auth_time: ecoChain.authTime, ...(req.auth!.eco_app ? { eco_app: req.auth!.eco_app } : {}) } : {}),
    }, refreshTtl, refreshSessionId);

    await storage.createSession({
      sessionId: refreshSessionId,
      gaii: req.auth!.sub,
      owner: req.auth!.owner,
      issuedAt: refreshNow.toISOString(),
      expiresAt: refreshExpiresAt.toISOString(),
    });

    res.json(success(config.nodeId, {
      token,
      expires_at: refreshExpiresAt.toISOString(),
      ttl_seconds: refreshTtl,
      // When the owner's approval stops renewing this app; after it, hello again.
      ...(ecoChain ? { reapprove_by: new Date(ecoChain.chainEndsAt * 1000).toISOString() } : {}),
    }));
  });

  // POST /v1/auth/revoke
  // Logout: revoke the owner refresh session (identified by the cookie) and/or the
  // bearer token, then clear the refresh cookie. optionalAuth so it still works when
  // the short-lived access token has already expired.
  router.post('/v1/auth/revoke', optionalAuth(), async (req, res) => {
    // The cookie session ends only for a request this node's own page, a navigation or a client that
    // is not a browser made. An app page is same-site with the apex, so its simple credentialed POST
    // carried the SameSite=Strict cookie and signed the visitor out (lead routes/auth.ts:674). The SPA,
    // the app-origin logout bridge (/app-silent.html?mode=logout) and the isolated frame's host page
    // are this origin; a bearer sent with the request is still revoked below, from any origin.
    const cookie = requestMadeByThisOrigin(req, config.baseUrl) ? readRefreshCookie(req, config) : null;
    const open = cookie ? await storage.getSessionByRefreshHash(hashToken(cookie)) : null;
    // The bridge acts for the app that frames it (`for_app`), and any page of the app address families
    // may frame it. The cookie session ends only for an app this same person is signed in to, shown by
    // the app's own token; the bridge then offers the person a page of the node to confirm on. A
    // sent `for_app` that proves nothing refuses, whatever its shape (F-04c681c119).
    const forApp = (req.body as { for_app?: unknown } | undefined)?.for_app;
    const notTheirs = !!open && forApp !== undefined && await signOutProofOwner(config, storage, forApp) !== open.owner;
    const rt = notTheirs ? null : cookie;
    const session = notTheirs ? null : open;
    const authHeader = req.headers.authorization;
    const bearer = authHeader?.startsWith('Bearer ') && req.auth && !req.auth.anonymous ? req.auth : null;

    // The browser stops being a push device of the account, before its sign-in ends. A page names its own
    // push address (`push_endpoint`); without one, the devices this sign-in registered end.
    const signedOut = [
      ...(session && !isExternalPrincipal(session.gaii) ? [{ ownerName: session.owner, sessionId: session.sessionId, app: null }] : []),
      ...[bearer && signedOutBearer(bearer)].filter(who => !!who),
    ];
    const pushEndpoint = (req.body as { push_endpoint?: unknown } | undefined)?.push_endpoint;
    let deviceEnded: boolean | null = null;
    try {
      deviceEnded = (await endDevicesAtSignOut(storage, signedOut, pushEndpoint)).namedEnded;
    } catch (err) {
      // The sign-out itself comes first: a device that could not be removed never keeps a session open.
      logger.warn('Push devices were not ended with the sign-out', { error: String(err) });
    }

    if (rt) {
      if (session) await storage.revokeSession(session.sessionId);
      clearRefreshCookie(req, res);
    }
    if (authHeader && bearer) {
      await revokeToken(authHeader.slice(7), bearer.exp);
      if (bearer.sessionId) await storage.revokeSession(bearer.sessionId);
    }

    res.json(success(config.nodeId, {
      revoked: !notTheirs,
      ...(notTheirs ? { reason: 'app_not_signed_in' } : {}),
      ...(pushEndpoint === undefined ? {} : { push_device_ended: deviceEnded }),
    }, [
      { description: 'Get a new token', method: 'POST', url: '/v1/auth/token' },
    ]));
  });

  // GET /v1/auth/sessions — list active sessions for the authenticated owner.
  // The human's own sign-ins only. An agent's session row carries the same `owner` but its `gaii` is
  // a GAII, and this list is a device list: it shows a label, a user agent and a Sign out button.
  // The owner's agents have their own surface, with far more to say about each one.
  //
  // requireOwnerPrincipal, not requireAuth, since 2026-09-04. All three session doors here read
  // `req.auth!.owner` and act on the HUMAN's device sessions — a name every principal in the
  // person's name carries, which is invariant 11 in the form the owner-principal scanner cannot see:
  // these doors do not REFUSE on the name, they SCOPE a query by it, so nothing on them looks like a
  // comparison. What this list hands out is where and when the person signs in, and the session_id
  // values in it are exactly the ids the DELETE below accepts.
  router.get('/v1/auth/sessions', requireAuth(), requireOwnerPrincipal(), async (req, res) => {
    const owner = req.auth!.owner;
    // "Active" in the store means not revoked; a row past its expiry opens nothing and is only
    // waiting for the sweep. Listing it told the person they were signed in on devices they were not.
    const now = Date.now();
    const sessions = (await storage.listActiveSessions(owner))
      .filter(s => !isExternalPrincipal(s.gaii) && new Date(s.expiresAt).getTime() > now);
    const currentSessionId = req.auth!.sessionId;

    res.json(success(config.nodeId, {
      sessions: sessions.map(s => ({
        session_id: s.sessionId,
        gaii: s.gaii,
        issued_at: s.issuedAt,
        expires_at: s.expiresAt,
        last_used_at: s.lastUsedAt ?? null,
        device_label: s.deviceLabel ?? null,
        current: s.sessionId === currentSessionId,
      })),
      total: sessions.length,
    }));
  });

  // DELETE /v1/auth/sessions/others — sign the person out of every device except this one.
  //
  // The question the Access page asks is "is anyone else signed in as me", and the answer it needs
  // is a door that ends every other session and leaves the one the person is pressing it from. The
  // all-devices door below ends the caller's own session too, which sends them to the sign-in screen
  // to prove they are still themselves; that is the right shape for "I think my password is out"
  // and the wrong one for "close the laptop I left at the office". Declared before the /:id door so
  // the word "others" is never read as a session id. The person's OWN sign-ins only, like the other
  // three: an agent is ended from the Agents surface, deliberately, one at a time.
  router.delete('/v1/auth/sessions/others', requireAuth(), requireOwnerPrincipal(), async (req, res) => {
    const owner = req.auth!.owner;
    const currentSessionId = req.auth!.sessionId;
    if (!currentSessionId) {
      res.status(400).json(error(config.nodeId, 'NO_SESSION', 'This key has no sign-in of its own to keep, so there is nothing to keep open. Sign out everywhere instead, which ends every session.', 400, { sign_out_everywhere: 'DELETE /v1/auth/sessions' }));
      return;
    }
    const count = await endPersonSessions(storage, owner, { keep: currentSessionId, liveOnly: true });
    res.json(success(config.nodeId, { revoked_sessions: count, kept_session_id: currentSessionId, owner }));
  });

  // DELETE /v1/auth/sessions/:id — revoke a specific session
  // requireOwnerPrincipal since 2026-09-04 — see the list door above. This one signs the person out
  // of one of their own devices.
  router.delete('/v1/auth/sessions/:id', requireAuth(), requireOwnerPrincipal(), async (req, res) => {
    const sessionId = req.params.id as string;
    // Verify the session belongs to this owner by checking active sessions
    const sessions = await storage.listActiveSessions(req.auth!.owner);
    const target = sessions.find(s => s.sessionId === sessionId);
    if (!target) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Session not found or already revoked'));
      return;
    }
    // The list above shows only the person's own sign-ins, but an agent's session id reaches this route
    // too: a required operator service's agent keeps its sign-in (services/operator-services/required.ts).
    const required = await requiredAgentRefusal(storage, config, target.gaii, 'signing it out');
    if (required) {
      res.status(403).json(error(config.nodeId, required.code, required.message));
      return;
    }
    // The push devices that sign-in registered end with it; one that could not be removed never keeps it open.
    try {
      await endDevicesOfSessions(storage, req.auth!.owner, [sessionId]);
    } catch (err) {
      logger.warn('Push devices were not ended with the sign-in', { error: String(err) });
    }
    await storage.revokeSession(sessionId);
    // If the caller revoked the device they're currently on, clear its cookie too.
    const rt = readRefreshCookie(req, config);
    if (rt && (hashToken(rt) === target.refreshTokenHash || hashToken(rt) === target.prevTokenHash)) {
      clearRefreshCookie(req, res);
    }
    res.json(success(config.nodeId, { revoked: true, session_id: sessionId }));
  });

  // DELETE /v1/auth/sessions — sign the owner out everywhere (P3-7).
  //
  // "Everywhere" means the person's own devices, not their fleet. Session revocation only started
  // being enforced on 2026-08-13 (it was checked in a branch that the global optionalAuth made
  // unreachable), so this call used to be inert for agents; enforcing it without scoping it would
  // turn "sign out of my other browser" into disconnecting every agent, each of which then needs the
  // owner to approve device authorization again. An agent is ended from the Agents surface, one at a
  // time, deliberately. Erasing the account still takes everything (services/owner/erasure.ts).
  // requireOwnerPrincipal since 2026-09-04 — the sharpest of the three: it signs the person out of
  // EVERY device they own, their current one included, and it did so for any principal carrying
  // their account name.
  router.delete('/v1/auth/sessions', requireAuth(), requireOwnerPrincipal(), async (req, res) => {
    const owner = req.auth!.owner;
    const count = await endPersonSessions(storage, owner);
    // A computer approved to back up the account is one of the person's own devices too.
    await forgetAllComputers({ storage, config }, `${owner}@${config.nodeId}`);
    clearRefreshCookie(req, res); // the caller's own device is included in "all"
    // The person's own Full and operator access tokens keep working (programs run on them); the
    // person is told which ones still act as them (secaudit2026oct26).
    void tellOwnerTokensKept(storage, config, owner);

    res.json(success(config.nodeId, {
      revoked_sessions: count,
      owner,
    }, [
      { description: 'Get a new token', method: 'POST', url: '/v1/auth/token' },
    ]));
  });
  // The OTK routes are gone: the Tier 0.5 pair on 2026-08-23 (RFC v4.0) and the connectivity-key
  // mint on 2026-10-14 (feature-list audit row 202). Device authorization connects an agent.


  return router;
}
