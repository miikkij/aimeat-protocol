/**
 * @file test/unit/app-origin-sign-in-link-second-factor.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The second-factor step of a sign-in link (POST /v1/ghii/magic-link/second-factor,
 *   routes/ghii/login-link-second-factor.ts) opens an owner session: it sets aimeat_rt and the
 *   session hint. The app-origin sign-in refusal (src/middleware/app-origin-sign-in.ts) refuses the
 *   routes that start an owner session when the request comes from an app; this route is one of them.
 * @usage cd aimeat && pnpm exec vitest run test/unit/app-origin-sign-in-link-second-factor.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-21 — Initial (change-prover run on 0d58c7cae7).
 */
import { describe, it, expect } from 'vitest';
import type { Request, Response } from 'express';
import type { AimeatConfig } from '../../src/config.js';
import { appOriginSignIn, isSignInRoute } from '../../src/middleware/app-origin-sign-in.js';

const config = {
  nodeId: 'test-node', baseUrl: 'https://aimeat.test', appHost: 'apps.aimeat.test',
  portfolioHost: 'portfolio.aimeat.test', coHost: 'co.aimeat.test', appOriginSignInRefuse: true,
} as unknown as AimeatConfig;

function run(path: string, origin: string): number | 'next' {
  const r = { method: 'POST', path, headers: { origin }, appOrigin: false, portfolioOrigin: false, coOrigin: false } as unknown as Request;
  let status: number | 'next' = 'next';
  const res = { status: (s: number) => { status = s; return { json: () => undefined }; } } as unknown as Response;
  let passed = false;
  appOriginSignIn(config)(r, res, () => { passed = true; });
  return passed ? 'next' : status;
}

describe('the sign-in link second factor is a sign-in route', () => {
  it('POST /v1/ghii/magic-link/second-factor from an app origin is refused like the link open route', () => {
    expect(run('/v1/ghii/magic-link/open', 'https://x.apps.aimeat.test')).toBe(403);
    expect(isSignInRoute('POST', '/v1/ghii/magic-link/second-factor')).toBe(true);
    expect(run('/v1/ghii/magic-link/second-factor', 'https://x.apps.aimeat.test')).toBe(403);
  });
});
