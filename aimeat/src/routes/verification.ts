/**
 * @file verification.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Routes for identity verification (EUDIW, FTN), W3C VC issuance,
 *   MyData consent receipts, and trusted issuer management.
 * @version-history
 *   2026-12-28 — GET /v1/ghii/:ghii/credential answers 404 for an account hidden from the caller
 *     (visibility.hide_accounts_from_strangers; security review portion 87).
 *   2026-12-26 — GET /v1/consent/:id/receipt answers 404 for a consent the caller has no relation to
 *     (services/consent/known-to.ts).
 *   2026-12-26 — A check whose account is erased while it is saved answers 410 ACCOUNT_GONE and stores
 *     nothing (security review portion 66, F-b4a1c094fe).
 *   2026-12-24 — A bank that states no level of assurance has the operator's setting for that provider
 *     (eudiw.ftn_provider_levels), and a level of its test service is refused with 400 IDENTITY_TEST_SERVICE
 *     unless the operator allows it (eudiw.ftn_test_provider; Jouni, 2026-12-24).
 *   2026-12-23 — Security review portion 44: a bank round writes at the callback only in the browser that
 *     opened it; every other finish, and every wallet callback, waits for POST /v1/ghii/verify/finish from
 *     the account that opened the round. The bank's stated level is read, a weak one and an answer that
 *     names nobody are refused, and the identity code's hash is keyed (services/account/identity-proof.ts).
 *     The body of the finish is read through a schema.
 *   2026-12-23 — A wallet credential raises the account to level 3 only when it holds both names and is
 *     of a type listed for its issuer, when a list is there (400 EUDIW_NAME_MISSING,
 *     EUDIW_CREDENTIAL_TYPE); POST /v1/trusted-issuers takes credentialTypes (security review portion
 *     51, F-64acf4a30d).
 *   2026-12-03 — GET /v1/ghii/:ghii/credential?format=jwt answers credential_pq beside credential: the
 *     ML-DSA-65 JWS over the same payload (wish-docsign-statements-and-issued-credentials-signed-hybrid-ed25).
 *   2026-11-19 — GET /v1/ghii/verify/ftn/authorize takes return_to: after the bank the person comes back to
 *     the customer due diligence identify link they started from (that exact path shape only).
 *   2026-11-19 — Each FTN and EU wallet verification is also kept as an entry of the person's verification
 *     history (services/account/verification-history.ts), which customer due diligence reads.
 *   2026-11-19 — EUDIW: POST /v1/ghii/verify/eudiw requires `state`; both presentation handlers spend the
 *     round by the atomic delete (EUDIW_REPLAY when another request took it) and pass the round's nonce
 *     and config.eudiwClientId to verifyPresentation, which checks holder binding, nonce, aud and spends
 *     the nonce; its refusals answer 400 with EUDIW_HOLDER_BINDING, EUDIW_NONCE_MISMATCH,
 *     EUDIW_AUDIENCE_MISMATCH or EUDIW_REPLAY before the GHII is written. GET .../eudiw/request answers
 *     503 EUDIW_NO_TRUSTED_ISSUER when no trusted eudiw issuer exists.
 *   2026-10-25 -- A verification keeps the given and family name it proved (services/account-facts/verified-name.ts), which a wallet signature's seal compares with instead of the display name (secaudit2026oct22, lead 3924).
 *   2026-10-18 — An EUDI wallet or a bank identification that shows 18 or older records the account
 *     holder as a verified adult (services/account-facts/adult-assurance.ts); the birth date is not kept (Comicland v3 A-3).
 *   2026-10-15 — GET /v1/consent/:id/receipt gives the receipt the consenting person's language
 *     (feature-list audit #161).
 *   v2.6.0 — 2026-10-15 — POST /v1/ghii/verify/ftn writes nothing: it answers 400 FTN_USE_AUTHORIZE and
 *     names the checked authorize/callback flow. It stamped level 3 from any string (feature-list
 *     audit 25).
 *   v2.5.0 — 2026-10-09 — The EUDIW and FTN doors that consume a state take only a round of their
 *     own flow (type 'eudiw' or 'ftn'); another flow's round is refused as an unknown state and left
 *     in place for its own callback (secrets audit 2026-10-09, chapter 2).
 *   v2.4.0 — 2026-10-05 — Operator checks ask isOperatorCaller/operatorOverride: the operator's agent holding operator:admin passes as on MCP, and a pass in another person's account writes the operator trail. The operator routes ask requireOperator (askOperator with operator:admin) (secaudit 2026-10, C2).
 *   v2.3.0 — 2026-09-04 — The two doors that OPEN a verification join the two that close it. Each
 *     mints a nonce stamped with `req.auth!.owner` and hands back a state; the callback that
 *     consumes that state cannot be authenticated (it is a wallet or bank-ID redirect) and writes
 *     verificationLevel 3 plus the presented attributes onto the GHII the NONCE names. Fencing only
 *     the POSTs left each flow half fenced: any principal in the person's name could open the rail,
 *     and whoever walked through it had their own given name, family name, birthdate and national
 *     identifier hash stamped on somebody else's account as proved. GET /v1/trusted-issuers is
 *     gated on catalogue:read in the same pass — a default scope for agents, anonymous sessions and
 *     federation alike, so it bites an app grant approved for one unrelated word and nothing else.
 *   v1.0.0 — 2026-03-01 — Initial scaffold
 *   v2.0.0 — 2026-05-02 — Nonce validation, FTN OIDC authorize/callback, VC JWT format
 *   v2.2.0 — 2026-09-04 — The VC issuance read joins them. v2.1.0 closed the two doors that stamp an
 *     identity INTO the record and left the one that hands a signed identity OUT: any principal
 *     carrying the account name could have the node mint and sign a verifiable credential asserting
 *     who this person is. Same invariant, same file, opposite direction — which is why a gate that
 *     reads every such comparison found it and two audits by hand did not.
 *   v2.1.0 — 2026-08-11 — Security audit H-1/H-7: the two routes that raise the human's
 *     verification level to 3 are behind requireOwnerPrincipal(). Both keyed off req.auth.owner,
 *     which is the human's account name on an agent, ecosystem or app-grant token, so a machine
 *     principal could stamp a state identity onto a person's record. The two callback routes are
 *     unauthenticated by design and bind to the owner recorded on the nonce instead.
 */

import { Router } from 'express';
import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { identityProofRefusal, type EudiwService } from '../services/credentials/eudiw.js';
import { identityCheckOf, type VcIssuerService } from '../services/credentials/vc-issuer.js';
import { receiptLanguageFor, type MyDataReceiptService } from '../services/consent-audit/mydata-receipt.js';
import type { OidcClient } from '../services/sign-in/oidc-client.js';
import { requireAuth, requireOwnerPrincipal, requireOperator, requireScope } from '../auth/middleware.js';
import { success, error } from '../middleware/envelope.js';
import { emitChange } from '../services/event-bus.js';
import { isAdultByClaims } from '../services/account-facts/adult-assurance.js';
import { verifiedNameOfClaims } from '../services/account-facts/verified-name.js';
import {
  assuranceOfBank, finishPendingProof, identityHash, isTestAcr, keepPendingProof, levelOfProof, openedByThisAccount, writeIdentityProof,
  type IdentityProof,
} from '../services/account/identity-proof.js';
import { AccountGoneError } from '../services/account/late-write.js';
import { roundBindingHeld, type RoundBindCookie } from '../services/oauth/round-secrets.js';
import { browserCanBind, browserRoundBinding, endRoundBinding, roundCookiesOf } from '../middleware/oauth-round-cookie.js';
import { validateBody } from '../models/schemas.js';
import { INPUT_LIMITS } from '../models/input-limits.js';
import { callerOf } from '../middleware/caller.js';
import { operatorOverride } from '../services/operator/override.js';
import { knowsConsent } from '../services/consent/known-to.js';
import { accountHiddenFrom } from '../services/known/account.js';
import { agentAskerOf } from '../services/known/agent.js';

/** The one place the bank sign-in may send a person back to: an identify link (services/kyc/identify.ts). */
const FTN_RETURN = /^\/v1\/profile\?tab=identify&token=[A-Za-z0-9_-]{20,64}$/;
const FTN_CALLBACK = '/v1/ghii/verify/ftn/callback';
/** What a bank round keeps: the hash of the opening browser's cookie, absent when none was bound. */
interface FtnRound { binding?: string; cookie?: RoundBindCookie }
const FinishProofSchema = z.object({ code: z.string().max(INPUT_LIMITS.id).regex(/^[A-Za-z0-9_-]{20,64}$/, 'Send the code of the finished identity check: { "code": "..." }.') });
/** The page that saves a finished check, on the identify link it started from when there is one. */
const finishPage = (back: string, code: string): string => `${back || '/v1/profile?tab=identify'}&finish=${code}`;

/** The credential types of one trusted issuer that prove who a person is (services/credentials/eudiw.ts). */
const CredentialTypes = z.array(z.string().trim().min(1).max(300)).min(1).max(20).optional();

export function verificationRouter(
  config: AimeatConfig,
  storage: Storage,
  eudiwService: EudiwService,
  vcIssuerService: VcIssuerService,
  mydataReceiptService: MyDataReceiptService,
  oidcClient: OidcClient | null,
): Router {
  const router = Router();

  /** What a wallet's presentation proved. The credential itself is not kept. */
  const walletProof = async (vpToken: string, result: { issuer?: string; attributes?: Record<string, unknown> }): Promise<IdentityProof> => ({
    method: 'eudiw', issuer: result.issuer ?? '', attributes: Object.keys(result.attributes ?? {}),
    credentialHash: await identityHash(storage, config, vpToken),
    name: verifiedNameOfClaims(result.attributes), adult: isAdultByClaims(result.attributes),
  });
  const verifiedAnswer = (ghii: string, proof: IdentityProof) => ({
    ghii, verificationLevel: 3, verificationMethod: proof.method, ...(proof.method === 'ftn' ? { ftnVerified: true } : {}),
    verifiedAttributes: proof.attributes, issuer: proof.issuer, assurance: levelOfProof(proof), verifiedAt: new Date().toISOString(),
  });
  const pendingAnswer = (method: IdentityProof['method'], code: string) => ({
    status: 'pending' as const, verificationMethod: method, code,
    text: 'Nothing is saved yet. Send this code signed in to the account that started the check, within 15 minutes.',
  });
  const finishAction = [{ description: 'Save the finished identity check', method: 'POST', url: '/v1/ghii/verify/finish' }];

  // GET /v1/ghii/verify/eudiw/request — Generate OpenID4VP Authorization Request
  //
  // requireOwnerPrincipal, not requireAuth, since 2026-09-04, for the reason the POST below carries
  // and this door had been missing: the nonce written here is stamped with `req.auth!.owner`, the
  // ACCOUNT NAME, which every principal acting in the person's name carries — an agent JWT, an
  // ecosystem token, an app grant, a PAT. The callback that consumes the state cannot be
  // authenticated (it is a wallet redirect, like every OIDC callback on this node), so it writes
  // verificationLevel 3 and the presented attributes onto the GHII the NONCE names. Fencing only the
  // POST left the flow half fenced: any principal could open a verification bound to the human, and
  // whoever completed it against that state had their own identity written onto the human's record.
  // The fence has to be here, where the state is minted, because there is nowhere later to put it.
  router.get('/v1/ghii/verify/eudiw/request', requireAuth(), requireOwnerPrincipal(), async (req, res) => {
    try {
      if (!config.eudiwEnabled) {
        res.status(503).json(error(config.nodeId, 'FEATURE_DISABLED', 'EUDIW verification not available'));
        return;
      }
      // A round that no trusted issuer can complete is not opened: every presentation would be
      // refused as untrusted after the person had already gone through their wallet.
      const issuers = await storage.listTrustedIssuers({ type: 'eudiw' });
      if (!issuers.some((i) => i.trusted)) {
        res.status(503).json(error(config.nodeId, 'EUDIW_NO_TRUSTED_ISSUER', 'Ask the operator to add a trusted EU wallet issuer first: this server has none yet.'));
        return;
      }
      const state = randomUUID();
      const authRequest = eudiwService.generateAuthorizationRequest(state);

      const nonceTtl = config.nonceTtlSeconds * 1000;
      await storage.createVerificationNonce({
        id: randomUUID(),
        owner: req.auth!.owner,
        type: 'eudiw',
        state,
        nonce: authRequest.nonce as string,
        redirectUri: '',
        createdAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + nonceTtl).toISOString(),
      });

      res.json(success(config.nodeId, { authorizationRequest: authRequest, state }));
    } catch (err) {
      res.status(500).json(error(config.nodeId, 'INTERNAL_ERROR', String(err)));
    }
  });

  // POST /v1/ghii/verify/eudiw — Verify VP Token (same-device flow, account holder only)
  // This writes verificationLevel 3 and the issuer's attributes onto the person's record. Who the
  // person is, proved by a wallet the person holds, is not something a connected machine says.
  router.post('/v1/ghii/verify/eudiw', requireAuth(), requireOwnerPrincipal(), async (req, res) => {
    try {
      if (!config.eudiwEnabled) {
        res.status(503).json(error(config.nodeId, 'FEATURE_DISABLED', 'EUDIW verification not available'));
        return;
      }
      const { vp_token, presentation_submission, state } = req.body;
      if (!vp_token) {
        res.status(400).json(error(config.nodeId, 'VALIDATION_ERROR', 'Missing vp_token'));
        return;
      }

      // The state is required: its round holds the nonce the Key Binding JWT must answer, so a
      // presentation without one cannot be bound to a request of this node. Only a round of THIS
      // flow: a state another flow minted (a connection's, a sign-in's) is not one, and is left
      // untouched for its own callback.
      if (!state || typeof state !== 'string') {
        res.status(400).json(error(config.nodeId, 'VALIDATION_ERROR', 'Missing state parameter'));
        return;
      }
      const nonceRecord = await storage.getVerificationNonce(state);
      if (!nonceRecord || nonceRecord.type !== 'eudiw') {
        res.status(400).json(error(config.nodeId, 'INVALID_STATE', 'This verification link has expired. Start the check again and you will get a fresh one.'));
        return;
      }
      if (nonceRecord.owner !== req.auth!.owner) {
        res.status(403).json(error(config.nodeId, 'STATE_MISMATCH', 'State does not belong to this user'));
        return;
      }
      if (new Date(nonceRecord.expiresAt) < new Date()) {
        await storage.deleteVerificationNonce(state);
        res.status(400).json(error(config.nodeId, 'STATE_EXPIRED', 'Verification request expired'));
        return;
      }
      // The delete is the spend of the round: of concurrent requests carrying this state exactly
      // one removes the row, and the others are refused as a replay before anything is verified.
      if (!(await storage.deleteVerificationNonce(state))) {
        res.status(400).json(error(config.nodeId, 'EUDIW_REPLAY', 'This verification round has already been used'));
        return;
      }

      const result = await eudiwService.verifyPresentation(vp_token, presentation_submission ?? {}, {
        nonce: nonceRecord.nonce, clientId: config.eudiwClientId,
      });
      if (!result.valid) {
        if (result.code) {
          res.status(400).json(error(config.nodeId, result.code, result.error ?? 'Verification failed'));
          return;
        }
        const statusCode = result.error === 'Credential expired' ? 401 : result.error === 'Untrusted issuer' ? 403 : 400;
        res.status(statusCode).json(error(config.nodeId, 'VERIFICATION_FAILED', result.error ?? 'Verification failed'));
        return;
      }

      const ghii = await storage.getGHIIByOwner(req.auth!.owner);
      if (!ghii || !openedByThisAccount(ghii, nonceRecord.createdAt)) {
        res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'GHII profile not found'));
        return;
      }
      const unproven = await identityProofRefusal(storage, result);
      if (unproven) {
        res.status(400).json(error(config.nodeId, unproven.code, unproven.message));
        return;
      }

      // The caller is signed in to the account that opened the round, so it is written here.
      const proof = await walletProof(vp_token, result);
      await writeIdentityProof(storage, ghii, proof);
      res.json(success(config.nodeId, verifiedAnswer(ghii.ghii, proof)));
      emitChange('verification');
    } catch (err) {
      if (err instanceof AccountGoneError) throw err;   // 410 ACCOUNT_GONE, by the global error handler.
      res.status(500).json(error(config.nodeId, 'INTERNAL_ERROR', String(err)));
    }
  });

  // POST /v1/ghii/verify/eudiw/callback — OpenID4VP Wallet Callback (cross-device, unauthenticated)
  router.post('/v1/ghii/verify/eudiw/callback', async (req, res) => {
    try {
      if (!config.eudiwEnabled) {
        res.status(503).json(error(config.nodeId, 'FEATURE_DISABLED', 'EUDIW verification not available'));
        return;
      }

      const { vp_token, state } = req.body;
      let { presentation_submission } = req.body;

      if (!vp_token) {
        res.status(400).json(error(config.nodeId, 'VALIDATION_ERROR', 'Missing vp_token'));
        return;
      }
      if (!state) {
        res.status(400).json(error(config.nodeId, 'VALIDATION_ERROR', 'Missing state parameter'));
        return;
      }

      // An EUDIW round only. Until 2026-10-09 any flow's state was taken and consumed here, so a
      // connection's or a sign-in's round could be spent by this unauthenticated callback.
      const nonceRecord = await storage.getVerificationNonce(state);
      if (!nonceRecord || nonceRecord.type !== 'eudiw') {
        res.status(400).json(error(config.nodeId, 'INVALID_STATE', 'This verification link has expired. Start the check again and you will get a fresh one.'));
        return;
      }
      if (new Date(nonceRecord.expiresAt) < new Date()) {
        await storage.deleteVerificationNonce(state);
        res.status(400).json(error(config.nodeId, 'STATE_EXPIRED', 'Verification request expired'));
        return;
      }
      // The delete is the spend of the round: of concurrent callbacks carrying this state exactly
      // one removes the row, and the others are refused as a replay before anything is verified.
      if (!(await storage.deleteVerificationNonce(state))) {
        res.status(400).json(error(config.nodeId, 'EUDIW_REPLAY', 'This verification round has already been used'));
        return;
      }

      if (typeof presentation_submission === 'string') {
        try {
          presentation_submission = JSON.parse(presentation_submission);
        } catch {
          res.status(400).json(error(config.nodeId, 'VALIDATION_ERROR', 'Invalid presentation_submission JSON'));
          return;
        }
      }

      const result = await eudiwService.verifyPresentation(vp_token, presentation_submission ?? {}, {
        nonce: nonceRecord.nonce, clientId: config.eudiwClientId,
      });
      if (!result.valid) {
        if (result.code) {
          res.status(400).json(error(config.nodeId, result.code, result.error ?? 'Verification failed'));
          return;
        }
        const statusCode = result.error === 'Credential expired' ? 401 : result.error === 'Untrusted issuer' ? 403 : 400;
        res.status(statusCode).json(error(config.nodeId, 'VERIFICATION_FAILED', result.error ?? 'Verification failed'));
        return;
      }

      const ghii = await storage.getGHIIByOwner(nonceRecord.owner);
      if (!ghii || !openedByThisAccount(ghii, nonceRecord.createdAt)) {
        res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'GHII profile not found'));
        return;
      }
      const unproven = await identityProofRefusal(storage, result);
      if (unproven) {
        res.status(400).json(error(config.nodeId, unproven.code, unproven.message));
        return;
      }

      // The wallet carries no session of this node, so nothing here says that its holder is the account
      // holder. The proof waits, and the wallet opens the page that saves it (OpenID4VP `redirect_uri`).
      const code = await keepPendingProof(storage, nonceRecord, await walletProof(vp_token, result));
      res.json({
        ...success(config.nodeId, pendingAnswer('eudiw', code), finishAction),
        redirect_uri: `${config.baseUrl}${finishPage('', code)}`,
      });
    } catch (err) {
      res.status(500).json(error(config.nodeId, 'INTERNAL_ERROR', String(err)));
    }
  });

  // GET /v1/ghii/verify/ftn/authorize — Initiate FTN OIDC flow
  // requireOwnerPrincipal, not requireAuth, since 2026-09-04 — same split as the EUDIW request door
  // above, and this is the sharper half of it. The bank-ID rail ends at GET /v1/ghii/verify/ftn/
  // callback, which is unauthenticated by necessity and writes verificationLevel 3, ftnVerified and
  // the eIDAS attributes onto the GHII named by the nonce this door mints. So the person who
  // FINISHES the login need not be the person the record is written to: any principal in the human's
  // name could open the rail, and whoever walked through it would have their own given name, family
  // name, birthdate and national identifier hash stamped on somebody else's account as proved.
  router.get('/v1/ghii/verify/ftn/authorize', requireAuth(), requireOwnerPrincipal(), async (req, res) => {
    try {
      if (!config.ftnEnabled || !oidcClient?.initialized) {
        res.status(503).json(error(config.nodeId, 'FEATURE_DISABLED', 'FTN verification not available'));
        return;
      }

      const authRequest = oidcClient.createAuthRequest();
      const nonceTtl = config.nonceTtlSeconds * 1000;
      // Where the person goes after the bank: only a customer due diligence identify link of this node,
      // matched whole, so the parameter cannot send anyone to another address.
      const returnTo = typeof req.query.return_to === 'string' && FTN_RETURN.test(req.query.return_to) ? req.query.return_to : '';
      // The account holder on a page of this node gets the round's cookie, and the callback writes only in
      // that browser. Any other start (an agent, a command line) is finished with a code instead.
      const caller = callerOf(req, config.nodeId, storage);
      const bind = browserCanBind(req, caller.inPerson) ? browserRoundBinding(req, res, FTN_CALLBACK) : null;
      const payload: FtnRound = bind
        ? { binding: bind.bindBrowser(authRequest.state, nonceTtl), cookie: bind.bindCookie } : {};
      await storage.createVerificationNonce({
        id: randomUUID(),
        owner: req.auth!.owner,
        type: 'ftn',
        state: authRequest.state,
        nonce: authRequest.nonce,
        redirectUri: returnTo,
        payload: JSON.stringify(payload),
        createdAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + nonceTtl).toISOString(),
      });

      res.json(success(config.nodeId, {
        authorizationUrl: authRequest.authorizationUrl,
        state: authRequest.state,
      }));
    } catch (err) {
      res.status(500).json(error(config.nodeId, 'INTERNAL_ERROR', String(err)));
    }
  });

  // GET /v1/ghii/verify/ftn/callback — FTN OIDC redirect callback
  router.get('/v1/ghii/verify/ftn/callback', async (req, res) => {
    try {
      if (!config.ftnEnabled || !oidcClient?.initialized) {
        res.status(503).json(error(config.nodeId, 'FEATURE_DISABLED', 'FTN verification not available'));
        return;
      }

      const code = req.query.code as string | undefined;
      const state = req.query.state as string | undefined;
      if (!code || !state) {
        res.status(400).json(error(config.nodeId, 'VALIDATION_ERROR', 'Missing code or state'));
        return;
      }

      // An FTN round only: another flow's state is not this callback's to spend (2026-10-09).
      const nonceRecord = await storage.getVerificationNonce(state);
      if (!nonceRecord || nonceRecord.type !== 'ftn') {
        res.status(400).json(error(config.nodeId, 'INVALID_STATE', 'Invalid or expired state'));
        return;
      }
      if (new Date(nonceRecord.expiresAt) < new Date()) {
        await storage.deleteVerificationNonce(state);
        res.status(400).json(error(config.nodeId, 'STATE_EXPIRED', 'Verification request expired'));
        return;
      }

      // The delete is the spend of the round: of concurrent callbacks with this state one goes on.
      if (!(await storage.deleteVerificationNonce(state))) {
        res.status(400).json(error(config.nodeId, 'INVALID_STATE', 'Invalid or expired state'));
        return;
      }
      const round = JSON.parse(nonceRecord.payload || '{}') as FtnRound;
      const sameBrowser = roundBindingHeld(roundCookiesOf(req, state), round.binding, round.cookie);
      endRoundBinding(req, res, state, FTN_CALLBACK);
      const tokenResult = await oidcClient.exchangeCode(code, state, nonceRecord.nonce);

      if (!tokenResult.valid || !tokenResult.claims) {
        res.status(400).json(error(config.nodeId, 'VERIFICATION_FAILED', tokenResult.error ?? 'FTN verification failed'));
        return;
      }

      const ghii = await storage.getGHIIByOwner(nonceRecord.owner);
      if (!ghii || !openedByThisAccount(ghii, nonceRecord.createdAt)) {
        res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'GHII profile not found'));
        return;
      }

      // The level is what the bank said (services/account/identity-proof.ts): a low one identifies nobody
      // strongly, and an answer that names nobody proves nothing.
      const claims = tokenResult.claims;
      const pidClaim = config.nationalEidPidClaim;
      const pid = typeof claims[pidClaim] === 'string' ? (claims[pidClaim] as string).trim() : '';
      const name = verifiedNameOfClaims(claims);
      if (!config.ftnTestProvider && isTestAcr(claims.acr)) {
        res.status(400).json(error(config.nodeId, 'IDENTITY_TEST_SERVICE',
          'The test service of a bank does not prove who you are, so nothing was saved. Start again with your own bank. If you did that, tell the operator.'));
        return;
      }
      const level = assuranceOfBank(config, claims.acr);
      if (level.assurance === 'low') {
        res.status(400).json(error(config.nodeId, 'IDENTITY_LEVEL_TOO_LOW', level.assuranceFrom === 'setting'
          ? 'The operator of this server does not accept this identification service as strong enough, so nothing was saved. Ask the operator for another way to identify yourself.'
          : 'The bank answered with a weak sign-in, which does not identify you strongly enough. Start again and sign in with your full bank credentials.'));
        return;
      }
      if (!pid && !name) {
        res.status(400).json(error(config.nodeId, 'IDENTITY_NOT_STATED', 'The bank did not say who you are, so nothing was saved. Start again, and tell the operator of this server if it happens every time.'));
        return;
      }
      const proof: IdentityProof = {
        method: 'ftn', issuer: config.ftnProviderUrl, name,
        attributes: ['given_name', 'family_name', 'birthdate', pidClaim].filter(k => claims[k] !== undefined),
        // Adult or not, from the bank's birth date or the identity code it carries; neither is kept.
        adult: isAdultByClaims({ ...claims, pid: pid || undefined }),
        ...(pid ? { credentialHash: await identityHash(storage, config, pid) } : {}),
        ...level,
        ...(typeof claims.acr === 'string' ? { acr: claims.acr.slice(0, 200) } : {}),
      };
      const back = FTN_RETURN.test(nonceRecord.redirectUri ?? '') ? nonceRecord.redirectUri : '';

      if (!sameBrowser) {
        // Another browser than the one that opened the round: the holder of the bank identity may be
        // another person than the account holder. Nothing is written until the account sends the code.
        const pending = await keepPendingProof(storage, nonceRecord, proof, back);
        if (req.accepts('html')) res.redirect(`${config.baseUrl}${finishPage(back, pending)}`);
        else res.json(success(config.nodeId, pendingAnswer('ftn', pending), finishAction));
        return;
      }

      await writeIdentityProof(storage, ghii, proof);
      if (req.accepts('html')) res.redirect(`${config.baseUrl}${back || '/v1/profile'}`);
      else res.json(success(config.nodeId, verifiedAnswer(ghii.ghii, proof)));
      emitChange('verification');
    } catch (err) {
      if (err instanceof AccountGoneError) throw err;   // 410 ACCOUNT_GONE, by the global error handler.
      res.status(500).json(error(config.nodeId, 'INTERNAL_ERROR', String(err)));
    }
  });

  // POST /v1/ghii/verify/finish — save a check that was finished in a wallet or in another browser. The
  // code went to whoever finished it, and only the account that opened the round can save it, so a person
  // who was sent somebody else's address sees that instead of giving their identity away.
  router.post('/v1/ghii/verify/finish', requireAuth(), requireOwnerPrincipal(), validateBody(FinishProofSchema, config.nodeId), async (req, res) => {
    const { code } = req.body as z.infer<typeof FinishProofSchema>;
    const out = await finishPendingProof(storage, req.auth!.owner, code);
    if (!out.ok) {
      res.status(out.status).json(error(config.nodeId, out.code, out.message));
      return;
    }
    res.json(success(config.nodeId, { ...verifiedAnswer(out.ghii, out.proof), name: out.proof.name, returnTo: out.back || null }));
    emitChange('verification');
  });

  // POST /v1/ghii/verify/ftn — Finnish Trust Network verification (manual/API path, account
  // holder only). Same reason as the EUDIW route above: it stamps verification level 3.
  router.post('/v1/ghii/verify/ftn', requireAuth(), requireOwnerPrincipal(), async (req, res) => {
    try {
      if (!config.ftnEnabled) {
        res.status(503).json(error(config.nodeId, 'FEATURE_DISABLED', 'FTN verification not available'));
        return;
      }
      const { callback_token } = req.body;
      if (!callback_token) {
        res.status(400).json(error(config.nodeId, 'VALIDATION_ERROR', 'Missing callback_token'));
        return;
      }
      // This route cannot check a token: it marked the account verified at level 3, the highest the
      // node has, from any string it was handed, with or without a provider set up (feature-list
      // audit 25). The checked exchange is the OIDC pair, which validates the bank's answer against
      // the nonce it minted, so this route sends the caller there and writes nothing.
      res.status(400).json(error(config.nodeId, 'FTN_USE_AUTHORIZE',
        'Your bank identity is checked through the sign-in of your own bank, not from a code sent here. Start the bank sign-in from your profile.',
        400, { start: 'GET /v1/ghii/verify/ftn/authorize', then: 'open the authorizationUrl it returns' },
        [{ description: 'Start the bank sign-in', method: 'GET', url: '/v1/ghii/verify/ftn/authorize' }]));
    } catch (err) {
      res.status(500).json(error(config.nodeId, 'INTERNAL_ERROR', String(err)));
    }
  });

  /**
   * GET /v1/ghii/:ghii/credential — issue a W3C Verifiable Credential for this person.
   *
   * requireOwnerPrincipal, not requireAuth, since 2026-09-04. This door has the node SIGN a
   * statement about who a human is, and the only check under it was `ownerName !== req.auth.owner` —
   * a comparison that every principal carrying the account name passes: an agent JWT, an ecosystem
   * app's token, an app grant, a personal access token. Each of those could have a signed identity
   * assertion minted for the person and walk away with it, which is invariant 11 at its most
   * expensive: not data read sideways, but the node vouching for someone on a machine's say-so.
   *
   * An agent can still do it, on purpose rather than by accident: requireOwnerPrincipal admits the
   * exact `account:security` permission, which the owner grants per agent. Found by
   * check:owner-principal on the day it was written; the refusals are in
   * test/e2e-account-security-gate.ts beside the other doors of this kind.
   */
  router.get('/v1/ghii/:ghii/credential', requireAuth(), requireOwnerPrincipal(), async (req, res) => {
    try {
      const ghiiId = req.params.ghii as string;
      const ghiiRecord = await storage.getGHII(ghiiId);
      // An account hidden from this caller is not told apart from a name nobody has (services/known/account.ts).
      if (!ghiiRecord || await accountHiddenFrom(storage, config, ghiiRecord.ghii, agentAskerOf(req.auth, config.nodeId))) {
        res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'GHII profile not found'));
        return;
      }

      if (ghiiRecord.ownerName !== req.auth!.owner) {
        res.status(403).json(error(config.nodeId, 'ACCESS_DENIED', 'Can only request own credential'));
        return;
      }

      const check = await identityCheckOf(storage, ghiiRecord.ghii);
      const format = (req.query.format as string) ?? 'json';
      if (format === 'jwt') {
        // Hybrid since 2026-12-03: `credential` is the EdDSA JWT as before, and `credential_pq` the
        // ML-DSA-65 JWS over the same payload (services/credentials/vc-issuer.ts issueHybridCredential).
        const { credential, credentialPq } = await vcIssuerService.issueHybridCredential(ghiiRecord, check);
        res.json(success(config.nodeId, { credential, credential_pq: credentialPq, format: 'vc+ld+jwt' }));
        return;
      }

      const credential = vcIssuerService.issueIdentityCredential(ghiiRecord, check);
      res.json(success(config.nodeId, { credential }));
    } catch (err) {
      res.status(500).json(error(config.nodeId, 'INTERNAL_ERROR', String(err)));
    }
  });

  // GET /v1/consent/:id/receipt — MyData Consent Receipt
  router.get('/v1/consent/:id/receipt', requireAuth(), requireScope('consent:manage'), async (req, res) => {
    try {
      const consentId = req.params.id as string;
      const consent = await storage.getConsent(consentId);
      if (!consent) {
        res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Consent not found'));
        return;
      }

      const ownerName = req.auth!.owner;
      const ghii = await storage.getGHIIByOwner(ownerName);
      const agentGaiis = (await storage.getAgentsByOwner(ownerName)).map(a => a.gaii);
      const isOwner = consent.ownerGaii === ghii?.ghii || agentGaiis.includes(consent.ownerGaii);
      if (!isOwner && !(await operatorOverride(storage, config, req.auth, {
        ownerOf: consent.ownerGaii, area: 'consent', action: 'receipt', subject: consentId,
      }))) {
        if (!(await knowsConsent(storage, consent, callerOf(req, config.nodeId, storage).principal, req.auth))) {
          res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Consent not found'));
          return;
        }
        res.status(403).json(error(config.nodeId, 'ACCESS_DENIED', 'Can only request own consent receipts'));
        return;
      }

      // The language of the person whose consent it is, not a fixed one (feature-list audit #161).
      const receipt = mydataReceiptService.generateReceipt(consent, { language: await receiptLanguageFor(storage, consent) });
      res.json(success(config.nodeId, { receipt }));
    } catch (err) {
      res.status(500).json(error(config.nodeId, 'INTERNAL_ERROR', String(err)));
    }
  });

  // POST /v1/trusted-issuers — Add trusted issuer (operator only)
  router.post('/v1/trusted-issuers', requireAuth(), requireOperator(storage), async (req, res) => {
    try {
      const { name, url, publicKey, type } = req.body;
      if (!name || !url || !publicKey || !type) {
        res.status(400).json(error(config.nodeId, 'VALIDATION_ERROR', 'Missing required fields: name, url, publicKey, type'));
        return;
      }
      const validTypes = ['eudiw', 'ftn', 'w3c_vc', 'custom'];
      if (!validTypes.includes(type)) {
        res.status(400).json(error(config.nodeId, 'VALIDATION_ERROR', `type must be one of: ${validTypes.join(', ')}`));
        return;
      }
      // Which of the issuer's credentials prove who a person is; left out, all of them.
      const kinds = CredentialTypes.safeParse(req.body.credentialTypes);
      if (!kinds.success) {
        res.status(400).json(error(config.nodeId, 'VALIDATION_ERROR', 'credentialTypes is a list of 1 to 20 credential types, each a text of at most 300 characters, such as "urn:eudi:pid:1".'));
        return;
      }
      const record = await storage.createTrustedIssuer({
        id: randomUUID(),
        name,
        url,
        publicKey,
        type,
        trusted: true,
        addedBy: req.auth!.owner,
        createdAt: new Date().toISOString(),
        ...(kinds.data ? { credentialTypes: kinds.data } : {}),
      });
      res.status(201).json(success(config.nodeId, { issuer: record }));
      emitChange('verification');
    } catch (err) {
      res.status(500).json(error(config.nodeId, 'INTERNAL_ERROR', String(err)));
    }
  });

  // GET /v1/trusted-issuers — List trusted issuers
  router.get('/v1/trusted-issuers', requireAuth(), requireScope('catalogue:read'), async (req, res) => {
    try {
      const type = req.query.type as string | undefined;
      const issuers = await storage.listTrustedIssuers(type ? { type } : undefined);
      res.json(success(config.nodeId, { issuers, total: issuers.length }));
    } catch (err) {
      res.status(500).json(error(config.nodeId, 'INTERNAL_ERROR', String(err)));
    }
  });

  return router;
}
