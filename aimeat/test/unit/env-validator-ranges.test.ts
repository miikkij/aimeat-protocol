/**
 * @file test/unit/env-validator-ranges.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description `aimeat validate` and the start give one answer about a number setting: the check of the
 *   setting's own row in services/config/schema.ts. Validate kept a list of limits of its own, which
 *   reported values the node runs on. The base address is judged as the start judges it as well.
 * @usage cd aimeat && pnpm exec vitest run test/unit/env-validator-ranges.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (coherence review of portion 77, C11).
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { validateEnv } from '../../src/utils/env-validator.js';
import { startSettingProblems } from '../../src/config/start-check.js';

const NUMBERS = [
  'AIMEAT_JWT_TTL', 'AIMEAT_ACCESS_TTL', 'AIMEAT_REFRESH_IDLE_DAYS', 'AIMEAT_REFRESH_ABSOLUTE_DAYS', 'AIMEAT_REFRESH_GRACE_MS',
  'AIMEAT_WELCOME_BONUS', 'AIMEAT_DAILY_ALLOWANCE', 'AIMEAT_DAILY_ALLOWANCE_CAP', 'AIMEAT_MAX_RELAY_HOPS', 'AIMEAT_MEMORY_QUOTA_MB',
  'AIMEAT_STORAGE_QUOTA_MB', 'AIMEAT_SITE_MAX_TEMPLATE_SIZE_KB', 'AIMEAT_SITE_CACHE_TTL_SECONDS', 'AIMEAT_PUSH_COOLDOWN_MIN',
  'AIMEAT_PUSH_MAX_SUBSCRIPTIONS_PER_NODE', 'AIMEAT_PUSH_MAX_FAILURES', 'AIMEAT_EMAIL_RATE_LIMIT_MIN', 'AIMEAT_MAX_EXTENSIONS_PER_OWNER',
  'AIMEAT_BURN_RATE', 'AIMEAT_COMMERCE_FEE_PERCENT', 'AIMEAT_COMMERCE_SESSION_TTL_MINUTES',
];
const errorsFor = (variable: string, value: string) => {
  vi.stubEnv(variable, value);
  return validateEnv().filter(r => r.variable === variable && r.level === 'error');
};

afterEach(() => { vi.unstubAllEnvs(); });

describe('aimeat validate and the start agree on a number setting', () => {
  it.each([['AIMEAT_MAX_EXTENSIONS_PER_OWNER', '500'], ['AIMEAT_ACCESS_TTL', '30'], ['AIMEAT_PUSH_MAX_SUBSCRIPTIONS_PER_NODE', '500']])(
    'the node runs on %s=%s, and validate reports no error', (variable, value) => {
      expect(startSettingProblems({ [variable]: value })).toEqual([]);
      expect(errorsFor(variable, value)).toEqual([]);
    });

  it.each(NUMBERS)('%s: the same answer for every value, and one error for a refused one', (variable) => {
    for (const value of ['-1', '0', '0.5', '1', '4', '5', '30', '59', '60', '99', '100', '101', '500', '1000', '1001', '1441', '10081', '1000000', 'many', '12abc']) {
      const refused = startSettingProblems({ [variable]: value }).length;
      expect(errorsFor(variable, value).length, `${variable}=${value}`).toBe(refused);
    }
  });

  it('says the default of a number that is not set', () => {
    vi.stubEnv('AIMEAT_PUSH_MAX_FAILURES', undefined as unknown as string);
    expect(validateEnv().find(r => r.variable === 'AIMEAT_PUSH_MAX_FAILURES')).toMatchObject({ level: 'info', message: 'Not set. Default: 3' });
  });
});

describe('the base address over http', () => {
  it.each(['http://localhost:40050', 'http://127.0.0.1:40050', 'http://[::1]:40050', 'http://192.168.1.20:40050', 'http://10.0.0.4', 'http://[fd00::4]'])(
    '%s is no public address', (url) => {
      vi.stubEnv('AIMEAT_BASE_URL', url);
      expect(validateEnv().filter(r => r.variable === 'AIMEAT_BASE_URL')).toEqual([]);
    });
  it('a public one is warned about', () => {
    vi.stubEnv('AIMEAT_BASE_URL', 'http://node.example.com');
    expect(validateEnv().find(r => r.variable === 'AIMEAT_BASE_URL')?.level).toBe('warning');
  });
});
