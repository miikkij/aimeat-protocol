/**
 * @file test/unit/rate-limit-address.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The rate limiter counts each signed-in caller on its own and also counts every
 *   signed-in request of one address against a shared limit ten times one caller's limit
 *   (src/middleware/rate-limit.ts). Before, each identity had its own count only, so one address that
 *   made many accounts multiplied its limit by their number (security review 2026-12, the open item on
 *   rate-limit.ts). The usage half: one caller inside its own limit, a second address, and callers
 *   without a credential are counted as before.
 * @usage pnpm exec vitest run test/unit/rate-limit-address.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-15 — Initial: the address count beside the per-caller count.
 */
import { describe, it, expect } from 'vitest';
import type { Request, Response } from 'express';
import { rateLimit } from '../../src/middleware/rate-limit.js';
import type { VerifiedToken } from '../../src/auth/jwt.js';

/** An agent of its own account: each one has a count of its own. */
function agent(n: number): VerifiedToken {
  return {
    sub: `helper#owner${n}@test-node`, owner: `owner${n}`, node: '', roles: ['agent'],
    exp: Math.floor(Date.now() / 1000) + 3600, scopes: ['memory:read'],
  };
}
const ANON: VerifiedToken = {
  sub: 'shared#anonymous@test-node', owner: 'anonymous', node: '', roles: ['agent'],
  exp: Math.floor(Date.now() / 1000) + 3600, scopes: ['memory:read'], anonymous: true,
};

interface Answer { status: number; limit: number; retryAfter: number | null; code: string | null }

/** One request through a limiter: the status it set (200 when it called next), its headers and its error code. */
function hit(limiter: ReturnType<typeof rateLimit>, ip: string, auth?: VerifiedToken): Answer {
  const out: Answer = { status: 200, limit: 0, retryAfter: null, code: null };
  const res = {
    setHeader: (k: string, v: number) => {
      if (k === 'X-RateLimit-Limit') out.limit = v;
      if (k === 'Retry-After') out.retryAfter = v;
    },
    status: (s: number) => { out.status = s; return res; },
    json: (body: { error?: { code?: string } }) => { out.code = body?.error?.code ?? null; return res; },
  } as unknown as Response;
  limiter({ ip, socket: {}, path: '/x', auth } as unknown as Request, res, () => undefined);
  return out;
}

describe('rateLimit counts the address of signed-in callers too', () => {
  it('eleven signed-in identities from one address are refused past ten times one caller\'s limit', () => {
    const limiter = rateLimit({ windowMs: 60_000, max: 2 });
    const answers: Answer[] = [];
    for (let n = 1; n <= 11; n++) {
      answers.push(hit(limiter, '198.51.100.20', agent(n)));
      answers.push(hit(limiter, '198.51.100.20', agent(n)));
    }
    // Each identity stayed inside its own limit of 2; together they sent 22, over the address's 20.
    expect(answers.slice(0, 20).every(a => a.status === 200)).toBe(true);
    const refused = answers.slice(20);
    expect(refused.map(a => a.status)).toEqual([429, 429]);
    // The same envelope and Retry-After as the per-caller 429.
    expect(refused[0].code).toBe('RATE_LIMITED');
    expect(refused[0].retryAfter).toBeGreaterThan(0);
  });

  it('keys an IPv6 address by its /64, as the per-address count of visitors does', () => {
    const limiter = rateLimit({ windowMs: 60_000, max: 1 });
    for (let n = 1; n <= 10; n++) expect(hit(limiter, `2001:db8:1:2::${n}`, agent(n)).status).toBe(200);
    expect(hit(limiter, '2001:db8:1:2::ff', agent(11)).status).toBe(429);
  });
});

describe('the uses that are counted as before', () => {
  it('one caller inside its own limit is never refused, and its headers name its own limit', () => {
    const limiter = rateLimit({ windowMs: 60_000, max: 3 });
    for (let i = 0; i < 3; i++) expect(hit(limiter, '198.51.100.30', agent(1))).toMatchObject({ status: 200, limit: 3 });
    expect(hit(limiter, '198.51.100.30', agent(1)).status).toBe(429);
  });

  it('two addresses are counted apart', () => {
    const limiter = rateLimit({ windowMs: 60_000, max: 1 });
    for (let n = 1; n <= 10; n++) expect(hit(limiter, '198.51.100.40', agent(n)).status).toBe(200);
    expect(hit(limiter, '198.51.100.40', agent(11)).status).toBe(429);
    expect(hit(limiter, '198.51.100.41', agent(12)).status).toBe(200);
  });

  it('callers without a credential and the shared anonymous identity are counted by address, as before', () => {
    const limiter = rateLimit({ windowMs: 60_000, max: 2 });
    // The signed-in callers of this address use up the address count.
    for (let n = 1; n <= 10; n++) { hit(limiter, '198.51.100.50', agent(n)); hit(limiter, '198.51.100.50', agent(n)); }
    expect(hit(limiter, '198.51.100.50', agent(11)).status).toBe(429);
    // A visitor of the same address still has its own count of 2.
    expect(hit(limiter, '198.51.100.50', ANON).status).toBe(200);
    expect(hit(limiter, '198.51.100.50').status).toBe(200);
    expect(hit(limiter, '198.51.100.50', ANON).status).toBe(429);
  });

  it('a limiter keyed by address only counts as before', () => {
    const limiter = rateLimit({ windowMs: 60_000, max: 2, keyBy: 'ip' });
    expect(hit(limiter, '198.51.100.60', agent(1)).status).toBe(200);
    expect(hit(limiter, '198.51.100.60', agent(2)).status).toBe(200);
    expect(hit(limiter, '198.51.100.60', agent(3)).status).toBe(429);
  });
});
