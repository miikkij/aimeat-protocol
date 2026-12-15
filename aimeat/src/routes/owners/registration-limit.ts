/**
 * @file src/routes/owners/registration-limit.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The one registration limiter of a node: the account-creating routes anyone may call
 *   without a session (POST /v1/ghii, POST /v1/ghii/register-web, POST /v1/owners) count against one
 *   counter per network address, config.registrationRateLimitMax in config.registrationRateLimitWindowMs.
 *   Keyed by address only: registration takes no credential, and a bearer token must not buy its own
 *   bucket (2026-09-09, e2e-account-doors).
 *
 *   POST /v1/owners had no limiter of its own, so one client could create accounts as fast as the
 *   node-wide limiter allowed while its two siblings allowed five a minute (F-1996b0b73e). The limiter
 *   is made once per node config, so the three routes, mounted by two routers, share it.
 * @structure registrationLimit(config)
 * @usage const limit = registrationLimit(config);  // the first handler of each registration route
 * @version-history
 *   2026-12-15 — The usage line names no route mount: check:route-scopes read it as a second POST /v1/owners.
 *   2026-12-15 — Initial: the limiter routes/ghii.ts built for its two routes, shared with POST /v1/owners (F-1996b0b73e).
 */
import type { RequestHandler } from 'express';
import type { AimeatConfig } from '../../config.js';
import { rateLimit } from '../../middleware/rate-limit.js';

// process-local: a second process has its own counts, as every request limiter on this node does.
const byConfig = new WeakMap<AimeatConfig, RequestHandler>();

/** The node's registration limiter: one instance per config, so every route that takes it shares the count. */
export function registrationLimit(config: AimeatConfig): RequestHandler {
  let limit = byConfig.get(config);
  if (!limit) {
    limit = rateLimit(() => ({ max: config.registrationRateLimitMax, windowMs: config.registrationRateLimitWindowMs, keyBy: 'ip' }));
    byConfig.set(config, limit);
  }
  return limit;
}
