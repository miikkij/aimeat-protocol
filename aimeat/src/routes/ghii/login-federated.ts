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
 *   POST /v1/ghii/login/federated { attestation, signature } takes the attestation, checks it, and
 *   answers with the same visitor session the password relay answered with. An API client that
 *   signed in on its home node posts here directly with what POST /v1/federation/auth/attest gave it.
 * @structure registerFederatedLoginRoutes(router, config, storage, peers)
 * @usage registerFederatedLoginRoutes(router, config, storage, peers) from routes/ghii.ts
 * @version-history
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
import { homeAttestationRefusal, visitorSession } from '../../services/federation/home-attestation.js';
import { passwordRelayAllowed } from '../../config/federation.js';
import { logger } from '../../utils/logger.js';

/** A path on this node to return to, or '/'. Never an address: a full URL would send the person away. */
function safeBack(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 512) return '/';
  if (!value.startsWith('/') || value.startsWith('//') || value.includes('\\')) return '/';
  return value;
}

export function registerFederatedLoginRoutes(
  router: Router, config: AimeatConfig, _storage: Storage, peers: Map<string, PeerInfo> | undefined,
): void {
  const base = config.baseUrl.replace(/\/+$/, '');

  router.get('/v1/ghii/login/federated/start', (req, res) => {
    const home = typeof req.query.home === 'string' ? req.query.home : '';
    const back = safeBack(req.query.back);
    const refuse = (code: string) => res.redirect(`${base}${back}${back.includes('?') ? '&' : '?'}auth_error=${code}`);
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
    if (back !== '/') target.searchParams.set('back', back);
    res.redirect(target.toString());
  });

  router.post('/v1/ghii/login/federated',
    loginTarpit(config),
    rateLimit(() => ({ max: config.loginRateLimitMax, windowMs: config.loginRateLimitWindowMs })),
    async (req, res) => {
      const checked = await homeAttestationRefusal(config, peers, req.body?.attestation, req.body?.signature);
      if (!checked.ok) {
        res.status(checked.status).json(error(config.nodeId, checked.code, checked.message));
        return;
      }
      const a = checked.attestation;
      const session = await visitorSession(config, checked.peer, {
        owner: a.owner, ghii: a.ghii, display_name: a.display_name, home_url: a.home_url,
      });
      logger.info(`Federated sign-in: ${a.ghii} vouched for by ${checked.peer.nodeId}`);
      res.set('Cache-Control', 'no-store');
      res.set('Pragma', 'no-cache');
      res.json(success(config.nodeId, session));
    },
  );
}
