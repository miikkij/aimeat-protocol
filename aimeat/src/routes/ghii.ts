/**
 * @file src/routes/ghii.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description GHII (Global Human Intelligence Identifier) routes — the human identity layer on top
 *   of AIMEAT's owner system (GHII format username@nodeId): registration, password/federated/social
 *   login, email verification, magic link, password reset, account recovery, and legacy-account
 *   email completion during sign-in. Operators are owners with role ['owner','operator']; GHII users
 *   are owners with role ['owner'] plus a GHII profile.
 *
 * @structure
 *   - ghiiRouter(config, storage, emailService, onDirectoryChange, peers): registers all /v1/ghii/* routes
 *   - Route handlers live in sibling modules under ./ghii/ (registered in original order):
 *     - ghii/register-login.ts — POST /v1/ghii, /v1/ghii/login, /v1/ghii/login/attach-email
 *     - ghii/login-federated.ts — GET /v1/ghii/login/federated/start, POST /v1/ghii/login/federated
 *     - ghii/web-verify.ts — /v1/ghii/register-web, /verify-email, /magic-link, /magic-link/verify
 *     - ghii/recovery.ts — /v1/ghii/email/*, /password/*, /account/recover
 *     - ghii/profile.ts — /v1/ghii/list, /directory, /cors, /me, /:ghii, PUT, DELETE
 *
 * @usage app.use(ghiiRouter(config, storage, emailService)) from server.ts
 *
 * @version-history
 *   2026-12-13 — GET /v1/ghii/login/federated/start and POST /v1/ghii/login/federated
 *     (ghii/login-federated.ts): a federated sign-in in which the password stays with the home node
 *     (decision 2026-12-13, P5).
 *   2026-11-08 — POST /v1/ghii/key-credentials (ghii/key-credentials-screen.ts): a code key's first
 *     sign-in by a link or a provider shows its new sign-in details (secaudit2026nov08 round 14).
 *   2026-11-02 — POST /v1/ghii/login/two-step/start and /finish (ghii/login-two-step.ts): the enrolment of
 *     a required two-step sign-in (services/sign-in-policy.ts).
 *   2026-10-25 — GET and PUT /v1/ghii/me/secret-host-ask (ghii/secret-host-ask.ts; secaudit2026oct22).
 *   v1.3.0 — 2026-09-09 — The registration limiter keys by IP only; a bearer token no longer buys
 *     its own bucket on the public sign-up door.
 *   v1.2.0 — 2026-07-13 — Split route handlers into sibling modules under ./ghii/ (max-file-lines);
 *     pure extraction, registration order + behavior preserved.
 *   v1.1.0 — 2026-07-08 — Added POST /v1/ghii/login/attach-email — legacy/unverified accounts (correct
 *     password but verificationLevel < 1) can attach + verify an email during sign-in; the login gate
 *     returns { email_required, has_email } so the client can drive the completion flow.
 *   v1.0.0 — 2026-07-13 — Header standardized to @file/@description format
 */
import { Router } from 'express';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import type { EmailService } from '../services/email.js';
import { rateLimit } from '../middleware/rate-limit.js';
import type { PeerInfo } from '../services/federation.js';
import { registerRegisterLoginRoutes } from './ghii/register-login.js';
import { registerFederatedLoginRoutes } from './ghii/login-federated.js';
import { registerAttachEmailRoute } from './ghii/attach-email.js';
import { registerLoginTwoStepRoutes } from './ghii/login-two-step.js';
import { registerWebVerifyRoutes } from './ghii/web-verify.js';
import { registerRecoveryRoutes } from './ghii/recovery.js';
import { registerProfileRoutes } from './ghii/profile.js';
import { registerSecretHostAskRoutes } from './ghii/secret-host-ask.js';
import { registerKeyCredentialsScreenRoute } from './ghii/key-credentials-screen.js';

export function ghiiRouter(config: AimeatConfig, storage: Storage, emailService?: EmailService, onDirectoryChange?: () => void, peers?: Map<string, PeerInfo>): Router {
    const router = Router();

    // Shared registration rate limiter — one instance across POST /v1/ghii and
    // POST /v1/ghii/register-web so both paths share the same counter. Keyed by IP only:
    // registration takes no credential, and the default key (the bearer's sub when one is
    // present) handed any token holder a private bucket on the public sign-up door until
    // 2026-09-09 (e2e-account-doors).
    const registrationLimit = rateLimit(() => ({ max: config.registrationRateLimitMax, windowMs: config.registrationRateLimitWindowMs, keyBy: 'ip' }));

    registerRegisterLoginRoutes(router, config, storage, emailService, peers, registrationLimit);
    registerFederatedLoginRoutes(router, config, storage, peers);
    registerAttachEmailRoute(router, config, storage, emailService);
    registerLoginTwoStepRoutes(router, config, storage);
    registerWebVerifyRoutes(router, config, storage, emailService, onDirectoryChange, registrationLimit);
    registerRecoveryRoutes(router, config, storage, emailService);
    registerKeyCredentialsScreenRoute(router, config, storage);
    registerSecretHostAskRoutes(router, config, storage);
    registerProfileRoutes(router, config, storage, onDirectoryChange);

    return router;
}
