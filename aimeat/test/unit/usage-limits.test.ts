/**
 * @file test/unit/usage-limits.test.ts
 * @description The usage limits that were numbers in code until 2026-12-10 are settings: the
 *   environment sets them, every one has a Config-tab row, and a value saved while the node runs
 *   reaches both kinds of limiter on the next call: a route limiter (sign-in, per network address) and
 *   a per-account limiter in a service (email lookups, emailed invitations, messages). Found on an
 *   organisation node, where an admin inviting colleagues was refused after 20 invitations and 20
 *   lookups in ten minutes and no setting could raise either number.
 * @usage pnpm exec vitest run test/unit/usage-limits.test.ts
 * @version-history
 *   2027-01-02 — The invitation limit is asked of takeInviteEmailOnNode, the function the services call.
 *   v1.0.0 — 2026-12-10 — Initial.
 */
import { describe, it, expect, afterEach } from 'vitest';
import type { Request, Response } from 'express';
import {
  USAGE_LIMIT_DEFAULTS, USAGE_LIMIT_SETTINGS, usageLimitSettingsFromEnv, usageLimitTiersFrom, useUsageLimits,
  usageLimitOptions,
} from '../../src/config/usage-limits.js';
import { syncRateLimitTiers } from '../../src/services/config/rate-limit-sync.js';
import { CONFIG_FIELDS } from '../../src/services/config/schema.js';
import { rateLimit } from '../../src/middleware/rate-limit.js';
import { takeEmailLookup } from '../../src/services/email/lookup-limit.js';
import { takeInviteEmailOnNode } from '../../src/services/account/limits.js';
import { takeSendTurn } from '../../src/services/message-record/send-limit.js';

const NODE = 'usage-limits-test';

/** A config shaped as config.ts builds it: the settings and their tiers. */
function configFrom(env: NodeJS.ProcessEnv): Record<string, unknown> & { rateLimits: Record<string, unknown> } {
  const settings = usageLimitSettingsFromEnv(env);
  return { ...settings, rateLimits: { ...usageLimitTiersFrom(settings) } };
}

/** Send one request from `ip` through a limiter; answers the status it set, or 200 when it called next. */
function hit(limiter: ReturnType<typeof rateLimit>, ip: string): number {
  let status = 200;
  const res = {
    setHeader: () => undefined,
    status: (s: number) => { status = s; return res; },
    json: () => res,
  } as unknown as Response;
  limiter({ ip, socket: {}, path: '/x' } as unknown as Request, res, () => undefined);
  return status;
}

/** A fresh account, so a count left by another test does not leak in. */
const account = (): string => `u${Math.random().toString(36).slice(2, 10)}@${NODE}`;

afterEach(() => useUsageLimits(null));

describe('the usage limits are settings', () => {
  it('each one has a Config-tab row with its environment variable, and the defaults are the old numbers', () => {
    for (const s of USAGE_LIMIT_SETTINGS) {
      const row = CONFIG_FIELDS.find(f => f.key === s.key);
      expect(row, s.key).toBeDefined();
      expect(row!.envVar).toBe(s.envVar);
      expect(row!.dotPath).toBe(s.dotPath);
      expect(row!.immutable).toBe(false);
    }
    expect(USAGE_LIMIT_DEFAULTS.inviteEmail).toEqual({ windowMs: 600_000, max: 20 });
    expect(USAGE_LIMIT_DEFAULTS.emailLookup).toEqual({ windowMs: 600_000, max: 20 });
    expect(USAGE_LIMIT_DEFAULTS.signInLink).toEqual({ windowMs: 600_000, max: 5 });
  });

  it('reads a number from the environment and keeps the default for an empty or wrong one', () => {
    const s = usageLimitSettingsFromEnv({ AIMEAT_RL_INVITE_EMAIL: '200', AIMEAT_RL_EMAIL_LOOKUP: 'lots', AIMEAT_RL_SIGN_IN: '0' });
    expect(s.rlInviteEmail).toBe(200);
    expect(s.rlEmailLookup).toBe(20);
    expect(s.rlSignIn).toBe(20);
    expect(usageLimitTiersFrom(s).inviteEmail).toEqual({ windowMs: 600_000, max: 200 });
  });
});

describe('a saved usage limit reaches the limiter on the next call', () => {
  it('a route limiter per network address follows rate_limits.sign_in', () => {
    const config = configFrom({ AIMEAT_RL_SIGN_IN: '2' });
    const limiter = rateLimit(usageLimitOptions(config, 'signIn', { keyBy: 'ip' }));
    const ip = '198.51.100.20';
    expect(hit(limiter, ip)).toBe(200);
    expect(hit(limiter, ip)).toBe(200);
    expect(hit(limiter, ip)).toBe(429);
    config.rlSignIn = 5;
    syncRateLimitTiers(config);
    expect(hit(limiter, ip)).toBe(200);
  });

  it('a route with a multiple of the tier keeps its multiple', () => {
    const config = configFrom({ AIMEAT_RL_WORKSPACE_WRITES: '2' });
    const read = usageLimitOptions(config, 'workspaceWrites', { factor: 2 });
    expect(read().max).toBe(4);
    config.rlWorkspaceWrites = 10;
    syncRateLimitTiers(config);
    expect(read().max).toBe(20);
    expect(usageLimitOptions(config, 'workspaceWrites', { factor: 0.5 })().max).toBe(5);
  });

  it('the email lookup limit per account follows the registered setting', () => {
    const config = configFrom({ AIMEAT_RL_EMAIL_LOOKUP: '2' });
    useUsageLimits(config.rateLimits);
    const who = account();
    expect(takeEmailLookup(who).ok).toBe(true);
    expect(takeEmailLookup(`claude#${who}`).ok).toBe(true);   // the agent draws on the person's count
    const refused = takeEmailLookup(who);
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.message).toContain('rate_limits.email_lookup');
    config.rlEmailLookup = 4;
    syncRateLimitTiers(config);
    expect(takeEmailLookup(who).ok).toBe(true);
  });

  it('the emailed-invitation limit per account follows the registered setting', async () => {
    const config = configFrom({ AIMEAT_RL_INVITE_EMAIL: '1' });
    useUsageLimits(config.rateLimits);
    const who = account();
    expect((await takeInviteEmailOnNode(who)).ok).toBe(true);
    const refused = await takeInviteEmailOnNode(who);
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.message).toContain('1 email invitations');
    config.rlInviteEmail = 50;
    syncRateLimitTiers(config);
    for (let i = 0; i < 40; i++) expect((await takeInviteEmailOnNode(who)).ok).toBe(true);
  });

  it('the message send limit per account follows the registered setting', () => {
    const config = configFrom({ AIMEAT_RL_MESSAGE_SEND: '1' });
    useUsageLimits(config.rateLimits);
    const who = account();
    expect(takeSendTurn(who).ok).toBe(true);
    expect(takeSendTurn(who).ok).toBe(false);
  });

  it('without a registered node the defaults hold', () => {
    const who = account();
    for (let i = 0; i < USAGE_LIMIT_DEFAULTS.emailLookup.max; i++) expect(takeEmailLookup(who).ok).toBe(true);
    expect(takeEmailLookup(who).ok).toBe(false);
  });
});
