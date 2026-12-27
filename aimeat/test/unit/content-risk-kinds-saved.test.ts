/**
 * @file test/unit/content-risk-kinds-saved.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The operator's saved `content_risk.kinds` (the Config tab), from the save to what the
 *   marks look for: an emptied field means every kind, as the setting says, and never turns the marks
 *   off; a chosen shorter list stays that list; the value in the environment reads the same
 *   (security review portion 41).
 * @usage cd aimeat && pnpm exec vitest run test/unit/content-risk-kinds-saved.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 41).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AimeatConfig } from '../../src/config-types.js';
import { contentClassDefaults } from '../../src/config/content-class.js';
import type { Storage } from '../../src/storage/interface.js';
import { applyConfigChanges } from '../../src/services/config/apply.js';
import { resolveRisk } from '../../src/services/content/internal/risk-settings.js';
import { RISK_KINDS } from '../../src/services/content-risk/risk-types.js';

const PATH = 'content_risk.kinds';

/** The kinds in force after the operator saved `value`, and what was stored. */
async function savedKinds(value: string) {
  const stored: Record<string, string> = {};
  const config = { nodeId: 'test', sealedConfigKeys: [], rateLimits: {}, ...contentClassDefaults() } as unknown as AimeatConfig;
  const storage = { setConfigValue: async (p: string, v: string) => { stored[p] = v; } } as unknown as Storage;
  const saved = await applyConfigChanges({ config, storage }, [{ path: PATH, value }]);
  return { errors: saved.errors.map((e) => e.path), stored: stored[PATH], kinds: resolveRisk(config, [], { homeOwner: 'alice@test' }).kinds };
}

afterEach(() => { vi.unstubAllEnvs(); });

describe('the saved kinds of risk', () => {
  it.each([['an emptied field', ''], ['spaces only', '  '], ['commas only', ' , ,']])('%s: every kind is looked for', async (_name, value) => {
    const got = await savedKinds(value);
    expect(got.errors).toEqual([]);
    expect(got.stored).toBe(value);
    expect(got.kinds).toEqual([...RISK_KINDS]);
  });

  it('use kept: a chosen shorter list stays that list', async () => {
    expect((await savedKinds('secret')).kinds).toEqual(['secret']);
    expect((await savedKinds('ai-instruction, hidden-text')).kinds).toEqual(['ai-instruction', 'hidden-text']);
  });

  it('a name that is no kind is refused, and the kinds in force stay', async () => {
    const got = await savedKinds('ai-instruction,rumour');
    expect(got.errors).toEqual([PATH]);
    expect(got.stored).toBeUndefined();
    expect(got.kinds).toEqual([...RISK_KINDS]);
  });

  it('the environment reads the same: empty is every kind, a list is that list', () => {
    const kindsWith = (value: string) => {
      vi.stubEnv('AIMEAT_CONTENT_RISK_KINDS', value);
      return resolveRisk({ ...contentClassDefaults() } as unknown as AimeatConfig, [], { homeOwner: 'alice@test' }).kinds;
    };
    expect(kindsWith('')).toEqual([...RISK_KINDS]);
    expect(kindsWith(' ,')).toEqual([...RISK_KINDS]);
    expect(kindsWith('false-role')).toEqual(['false-role']);
  });
});
