/**
 * @file oauth-login.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Social login (sign-in) via external OIDC providers — Google, Casdoor, and Microsoft
 *   Entra ID. A single generic, config-gated sign-in path for HUMAN owners that reuses the shared
 *   OIDC relying-party client (src/services/sign-in/oidc-client.ts) via the provider registry
 *   (src/services/sign-in/oidc-providers.ts). For every configured provider the SAME three routes are
 *   registered — authorize → callback → finalize — differing only by the provider's URL segment,
 *   nonce type, claim mapping, and optional tenant gate. The ACCOUNT-MAPPING TREE (returning user →
 *   verified-email link → one-time username choice via the pending cookie) lives in
 *   src/services/sso/external-login.ts, shared with the SAML organisation sign-in (BR-04).
 * @structure oauthLoginRouter(config, storage, providers[]) registers, per provider `<id>`:
 *   GET /v1/ghii/login/<id> (authorize) + GET /v1/ghii/login/<id>/callback (exchange → map via
 *   mapExternalIdentity OR stash pending + redirect) + POST /v1/ghii/login/<id>/finalize
 *   (finalizeExternalSignup); plus shared-once: GET /v1/ghii/login/pending, GET
 *   /v1/ghii/username-available, GET /v1/auth/providers (OIDC providers + listed SSO connections).
 * @usage const providers = buildOidcProviders(config); app.use(oauthLoginRouter(config, storage, providers));
 * @version-history
 *   2026-12-26 — username-available asks services/account-name/account-name.ts, and answers 403 on a node where only an
 *     administrator's system makes accounts: there it could only tell a stranger which accounts exist.
 *   2026-12-15 — The callback hands the mapped sign-in to the link-domain fence, so an Entra guest
 *     account of the tenant is not linked by address under the empty setting (F-8112d3c165).
 *   2026-12-15 — The callback and finalize answer SIGN_IN_AT_HOME for an account whose home is another
 *     node, as the password sign-in does, and refuse a deactivated account before any write
 *     (services/owner/session.ts refuseSignIn; coherence C1, C2).
 *   2026-11-10 — The username-choice marker goes before the return address's fragment
 *     (withQueryParam): appended after `#/`, the page never saw it and the first sign-in looped.
 *   2026-11-08 — A code key's first sign-in by a provider goes to the sign-in details screen first
 *     (secaudit2026nov08 round 14).
 *   2026-10-27 — GET /v1/ghii/login/pending reads the pending sign-up through readPendingSignup (the
 *     `__Host-` cookie over https; secaudit2026oct26).
 *   2026-10-25 — The callback applies the provider's link-domain fence (OidcProvider.emailLinkFence)
 *     before the mapping tree: a Casdoor or Entra address outside the provider's link domains counts
 *     as unverified (secaudit2026oct22, oidc-email-verified-without-idp-proof).
 *   2026-10-25 — A round finishes only in the browser that started it: authorize sets the round's
 *     cookie and stores its hash, and the callback answers ?auth_error=<ID>_OTHER_BROWSER to a request
 *     without it, before the code is exchanged (middleware/login-round-binding.ts; secaudit2026oct22,
 *     oidc-saml-login-round-not-browser-bound). A node on plain http binds nothing.
 *   2026-10-24 — The callback sends a first sign-in that matches an account with two-step sign-in by
 *     address to the code step (startLinkSecondFactor); it had linked and opened the session on the
 *     address alone (secaudit2026oct22, external-login-skips-second-factor).
 *   v3.1.0 — 2026-09-24 — safeRedirectPath comes from utils/same-origin-path.ts, its one home, where
 *     it also refuses a backslash and a control character in the post-login address.
 *   v3.0.0 — 2026-08-23 — Pure extraction (BR-04): the mapping tree, pending-cookie machinery and
 *     finalize body moved to services/sso/external-login.ts, shared with SAML. Behaviour-preserving
 *     for every OIDC provider. GET /v1/auth/providers additionally lists the LISTED SAML
 *     connections when SSO is enabled, and both callback and finalize answer ACCOUNT_DISABLED for
 *     a deactivated account.
 *   v2.1.0 — 2026-07-10 — link_existing pending mode: when the IdP email matches an account whose
 *     email was never locally verified, the callback no longer dead-ends the user in the generic
 *     signup modal — the pending carries mode+masked hint so the SPA explains the
 *     password-sign-in-once path; finalize refuses it (409 EMAIL_IN_USE).
 *   v2.0.0 — 2026-07-01 — Generalised to a multi-provider registry (Google + Casdoor + Entra ID).
 *   v1.1.0 — 2026-06-25 — Brand-new users choose their username once (pending-signup cookie).
 *   v1.0.0 — 2026-06-20 — Initial implementation: Google sign-in.
 */

import { Router } from 'express';
import { randomUUID } from 'node:crypto';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import type { OidcProvider } from '../services/sign-in/oidc-providers.js';
import { success, error } from '../middleware/envelope.js';
import { signInRefusalOf } from '../services/owner/session.js';
import {
  mapExternalIdentity, finalizeExternalSignup, establishForGhii,
  signPendingToken, readPendingSignup, setPendingCookie,
  normalizeUsername,
} from '../services/sso/external-login.js';
import { startLinkSecondFactor } from './ghii/login-link-second-factor.js';
import { bindLoginRound, endLoginRound, loginRoundHeldBy } from '../middleware/login-round-binding.js';
import { rateLimit } from '../middleware/rate-limit.js';
import { accountNameRefusal, accountNameTaken } from '../services/account-name/account-name.js';
import { safeRedirectPath, withQueryParam } from '../utils/same-origin-path.js';
import { logger } from '../utils/logger.js';

export function oauthLoginRouter(
  config: AimeatConfig,
  storage: Storage,
  providers: OidcProvider[],
): Router {
  const router = Router();

  const providerAvailable = (p: OidcProvider) => p.enabled && !!p.client?.initialized;

  // Register the authorize/callback/finalize trio for one provider.
  function registerProvider(p: OidcProvider): void {
    const PREFIX = p.id.toUpperCase();
    const callbackPath = `/v1/ghii/login/${p.id}/callback`;

    // GET /v1/ghii/login/<id> — Begin sign-in (redirect to the IdP's consent screen)
    router.get(`/v1/ghii/login/${p.id}`, async (req, res) => {
      try {
        if (!providerAvailable(p)) {
          res.status(503).json(error(config.nodeId, 'FEATURE_DISABLED', `${p.label} is not available on this node`));
          return;
        }

        const authRequest = p.client!.createAuthRequest();
        const nonceTtl = config.nonceTtlSeconds * 1000;
        // The round finishes only in this browser (middleware/login-round-binding.ts; secaudit2026oct22,
        // oidc-saml-login-round-not-browser-bound): its cookie is set here, its hash goes in the row.
        const binding = bindLoginRound(req, res, config, authRequest.state, callbackPath, nonceTtl, 'lax');
        await storage.createVerificationNonce({
          id: randomUUID(),
          owner: '',                       // login flow — no authenticated owner yet
          type: p.nonceType as 'google_login' | 'casdoor_login' | 'entra_login',
          state: authRequest.state,
          nonce: authRequest.nonce,
          redirectUri: safeRedirectPath(req.query.redirect),  // where to send the user after login
          payload: binding,
          createdAt: new Date().toISOString(),
          expiresAt: new Date(Date.now() + nonceTtl).toISOString(),
        });

        res.redirect(authRequest.authorizationUrl);
      } catch (err) {
        logger.error(`${p.id} sign-in authorize failed`, { error: String(err) });
        res.redirect(`${config.baseUrl}/?auth_error=${PREFIX}_START_FAILED`);
      }
    });

    // GET /v1/ghii/login/<id>/callback — IdP redirects back here with code + state
    router.get(`/v1/ghii/login/${p.id}/callback`, async (req, res) => {
      const fail = (code: string) => res.redirect(`${config.baseUrl}/?auth_error=${encodeURIComponent(code)}`);
      try {
        if (!providerAvailable(p)) {
          res.status(503).json(error(config.nodeId, 'FEATURE_DISABLED', `${p.label} is not available on this node`));
          return;
        }

        const code = req.query.code as string | undefined;
        const state = req.query.state as string | undefined;
        if (!code || !state) { fail(`${PREFIX}_MISSING_CODE`); return; }

        const nonceRecord = await storage.getVerificationNonce(state);
        if (!nonceRecord || nonceRecord.type !== p.nonceType) { fail(`${PREFIX}_INVALID_STATE`); return; }
        if (new Date(nonceRecord.expiresAt) < new Date()) {
          await storage.deleteVerificationNonce(state);
          fail(`${PREFIX}_STATE_EXPIRED`);
          return;
        }
        // Started in another browser: refused before the code is exchanged, and the round stays for
        // the browser that holds it (middleware/login-round-binding.ts).
        if (!loginRoundHeldBy(req, state, nonceRecord.payload)) {
          logger.warn(`${p.id} sign-in callback refused: the round was started in another browser`);
          fail(`${PREFIX}_OTHER_BROWSER`);
          return;
        }
        endLoginRound(req, res, config, state, callbackPath, 'lax');

        const tokenResult = await p.client!.exchangeCode(code, state, nonceRecord.nonce);
        const postLoginPath = safeRedirectPath(nonceRecord.redirectUri);
        await storage.deleteVerificationNonce(state);

        if (!tokenResult.valid || !tokenResult.claims) { fail(`${PREFIX}_EXCHANGE_FAILED`); return; }

        // Optional pre-mapping gate (e.g. Entra single-tenant enforcement via the `tid` claim).
        if (p.validateClaims) {
          const verr = p.validateClaims(tokenResult.claims);
          if (verr) { fail(verr); return; }
        }

        const mapped = p.mapClaims(tokenResult.claims);
        if (!mapped) { fail(`${PREFIX}_NO_SUBJECT`); return; }

        // The provider's link domains: outside them the address is treated as unverified, so it
        // neither links to an existing account nor becomes a new account's verified address. The
        // fence also reads the mapped sign-in: an Entra guest is not vouched for by the empty setting.
        const emailVerified = mapped.emailVerified && !!mapped.email
          && (!p.emailLinkFence || p.emailLinkFence(mapped.email, mapped));

        // The shared account-mapping tree (services/sso/external-login.ts).
        const result = await mapExternalIdentity(storage, config, {
          providerId: p.id,
          sub: mapped.sub,
          email: mapped.email,
          emailVerified,
          displayName: mapped.displayName,
          redirect: postLoginPath,
        });

        if (result.outcome === 'pending') {
          setPendingCookie(req, res, await signPendingToken(result.pending));
          res.redirect(`${config.baseUrl}${withQueryParam(postLoginPath, 'aimeat_signup', '1')}`);
          return;
        }

        // A first sign-in matched an account with two-step sign-in by its address: the code step
        // (routes/ghii/login-link-second-factor.ts) saves the link and opens the session after a
        // correct code (secaudit2026oct22, external-login-skips-second-factor).
        if (result.outcome === 'second_factor') {
          await startLinkSecondFactor(storage, config, req, res, result.ghii, `${config.baseUrl}${postLoginPath}`, result.link);
          return;
        }

        // A code key's first sign-in shows its new sign-in details first (secaudit2026nov08 round 14).
        const screen = await establishForGhii(storage, config, req, res, result.ghii, postLoginPath);
        // Redirect back to the SPA — it boots logged-in from the refresh cookie.
        res.redirect(screen ?? `${config.baseUrl}${postLoginPath}`);
      } catch (err) {
        // Deactivated account (BR-04): the IdP authenticated the person, but this node's answer is
        // no — establishOwnerSession refused before writing anything. A named error, not a generic
        // failure, so the SPA can say what actually happened.
        const refused = signInRefusalOf(err);
        if (refused) { fail(refused.code); return; }
        logger.error(`${p.id} sign-in callback failed`, { error: String(err) });
        fail(`${PREFIX}_CALLBACK_FAILED`);
      }
    });

    // POST /v1/ghii/login/<id>/finalize — Complete a brand-new signup with the chosen username.
    router.post(`/v1/ghii/login/${p.id}/finalize`,
      // By IP only, like POST /v1/ghii: this is a sign-up door and takes no credential (2026-09-09).
      rateLimit(() => ({ max: config.registrationRateLimitMax, windowMs: config.registrationRateLimitWindowMs, keyBy: 'ip' })),
      async (req, res) => {
        try {
          const result = await finalizeExternalSignup(storage, config, req, res, { providerId: p.id, via: 'oauth' });
          if (!result.ok) {
            res.status(result.status).json(error(config.nodeId, result.code, result.message));
            return;
          }
          res.json(success(config.nodeId, {
            ghii: result.ghii.ghii,
            owner: result.ghii.ownerName,
            displayName: result.ghii.displayName,
            redirect: result.redirect,
          }));
        } catch (err) {
          const refused = signInRefusalOf(err);
          if (refused) {
            res.status(403).json(error(config.nodeId, refused.code, refused.message, 403, refused.home ? { home_node: refused.home } : undefined));
            return;
          }
          logger.error(`${p.id} sign-in finalize failed`, { error: String(err) });
          res.status(500).json(error(config.nodeId, 'FINALIZE_FAILED', 'Could not complete sign-up'));
        }
      });
  }

  for (const p of providers) registerProvider(p);

  // GET /v1/auth/providers — Discovery: which sign-in providers this node offers. OIDC providers
  // from config, plus the LISTED SSO connections (BR-04 R12) when the SSO doors are on — hidden
  // connections share a direct login link instead, so a shared node never publishes its customer
  // list through its sign-in modal.
  router.get('/v1/auth/providers', async (_req, res) => {
    const enabled: Array<{ id: string; label: string; loginUrl: string }> = providers
      .filter(p => p.enabled)
      .map(p => ({ id: p.id, label: p.label, loginUrl: `/v1/ghii/login/${p.id}` }));
    if (config.ssoEnabled) {
      try {
        for (const c of await storage.listSsoConnections()) {
          if (c.loginVisibility !== 'listed' || !c.saml) continue;
          enabled.push({ id: `saml:${c.id}`, label: c.name, loginUrl: `/v1/ghii/login/saml/${c.id}` });
        }
      } catch (err) {
        logger.warn('listing SSO connections for /v1/auth/providers failed', { error: String(err) });
      }
    }
    res.json(success(config.nodeId, { providers: enabled }));
  });

  // GET /v1/ghii/login/pending — Read the pending signup (suggested username, which email, and which
  // provider) so the SPA can render the one-time username-choice step + finalize to the right route.
  // Reads the signed httpOnly cookie set by the callback; 404s when absent/expired.
  router.get('/v1/ghii/login/pending', async (req, res) => {
    const pending = await readPendingSignup(req);
    if (!pending) {
      res.status(404).json(error(config.nodeId, 'NO_PENDING_SIGNUP', 'No pending sign-up'));
      return;
    }
    // The provider subject stays server-side; the client only needs what it must show + the redirect.
    res.json(success(config.nodeId, {
      provider: pending.provider,
      suggested: pending.suggested,
      email: pending.email,
      displayName: pending.displayName,
      redirect: pending.redirect,
      mode: pending.mode,
      existing_hint: pending.existingHint,
    }));
  });

  // GET /v1/ghii/username-available?name=foo — Live validation for the username-choice step.
  // Generic + unauthenticated (registration already exposes name-taken via 409), rate-limited.
  router.get('/v1/ghii/username-available',
    rateLimit({ max: 60, windowMs: 60 * 1000 }),
    async (req, res) => {
      // Nobody chooses a name of their own here, so the answer would only tell which accounts exist.
      if (config.registrationMode === 'provisioned') {
        res.status(403).json(error(config.nodeId, 'REGISTRATION_CLOSED', 'Nobody registers an account here: this server\'s administration makes the accounts.'));
        return;
      }
      const { username, remoteNode } = normalizeUsername(req.query.name, config.nodeId);
      if (remoteNode) {
        res.json(success(config.nodeId, { name: username, valid: false, available: false, reason: 'Remote node identity cannot be registered here' }));
        return;
      }
      const reason = accountNameRefusal(config, username);
      if (reason) {
        res.json(success(config.nodeId, { name: username, valid: false, available: false, reason }));
        return;
      }
      const taken = await accountNameTaken(storage, config, username);
      res.json(success(config.nodeId, { name: username, valid: true, available: !taken, reason: taken ? 'Username is already taken' : null }));
    });

  return router;
}
