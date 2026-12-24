/**
 * @file src/services/config/rate-limit-sync.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The rate-limit settings (`rate_limits.*`, config keys rlGlobal … rlAuthChallenge) are
 *   numbers on the config, and the request limiters read the tiers of `config.rateLimits`. This
 *   copies each number into its tier's `max`. It ran only at boot (config/overrides.ts), so a rate
 *   limit saved on the Config endpoint, or changed by the Consul watch, was stored and reported as
 *   applied while every limiter kept its old number until a restart (measured 2026-10-11: the boards
 *   limit saved as 1 per second, twelve requests at once all answered 200). Every writer of a
 *   setting calls it now, and middleware/rate-limit.ts reads the tier on each request.
 *
 *   The config is read by its shape, because config.ts reaches config-schema.ts and importing the
 *   config type here would close an import cycle (config-schema-morsels.ts says the same). The two
 *   imports, config/usage-limits.ts and provenance.ts, import nothing.
 * @structure RATE_LIMIT_KEYS · FOLLOWS_GLOBAL · syncRateLimitTiers(config)
 * @usage syncRateLimitTiers(config);   // after any write of a config field, its source marked first
 * @version-history
 *   v1.3.0 — 2026-12-24 — The eight limits that default to the global one follow it while the node runs,
 *     unless somebody set them (security review, item 50.2; Jouni, 2026-12-24).
 *   v1.2.0 — 2026-12-10 — The thirteen usage limit settings (config/usage-limits.ts USAGE_LIMIT_SETTINGS).
 *   v1.1.0 — 2026-10-25 — rlRegistrationInvites and rlOpenrouter, which got Config-tab rows.
 *   v1.0.0 — 2026-10-11 — Moved from config-overrides.ts (the list and the loop) so the live write
 *     paths can call it.
 */
import { USAGE_LIMIT_SETTINGS } from '../../config/usage-limits.js';
import { provenanceOf } from './provenance.js';

/** Each rate-limit setting (its config key) and the limiter tier of `config.rateLimits` it sets. */
export const RATE_LIMIT_KEYS: ReadonlyArray<{ key: string; tier: string }> = [
  { key: 'rlGlobal', tier: 'global' },
  { key: 'rlAuth', tier: 'auth' },
  { key: 'rlWork', tier: 'work' },
  { key: 'rlMemory', tier: 'memory' },
  { key: 'rlBoards', tier: 'boards' },
  { key: 'rlOwners', tier: 'owners' },
  { key: 'rlGhii', tier: 'ghii' },
  { key: 'rlFlags', tier: 'flags' },
  { key: 'rlAppeals', tier: 'appeals' },
  { key: 'rlAdminSetup', tier: 'adminSetup' },
  { key: 'rlFederation', tier: 'federation' },
  { key: 'rlCatalogue', tier: 'catalogue' },
  { key: 'rlAuthChallenge', tier: 'authChallenge' },
  { key: 'rlRegistrationInvites', tier: 'registrationInvites' },
  { key: 'rlOpenrouter', tier: 'openrouter' },
  // The usage limits that were numbers in code until 2026-12-10 (config/usage-limits.ts).
  ...USAGE_LIMIT_SETTINGS.map(({ key, tier }) => ({ key, tier })),
];

/**
 * The limits whose default is the global one (their rows in schema-rate-limits.ts say so). config.ts
 * gives them the global number at start; while the node runs, followGlobal keeps them on it.
 */
export const FOLLOWS_GLOBAL: ReadonlyArray<{ key: string; dotPath: string }> = [
  { key: 'rlOwners', dotPath: 'rate_limits.owners' },
  { key: 'rlGhii', dotPath: 'rate_limits.ghii' },
  { key: 'rlFlags', dotPath: 'rate_limits.flags' },
  { key: 'rlAppeals', dotPath: 'rate_limits.appeals' },
  { key: 'rlAdminSetup', dotPath: 'rate_limits.admin_setup' },
  { key: 'rlFederation', dotPath: 'rate_limits.federation' },
  { key: 'rlCatalogue', dotPath: 'rate_limits.catalogue' },
  { key: 'rlAuthChallenge', dotPath: 'rate_limits.auth_challenge' },
];

/**
 * Give each of those limits the global number while nobody set it: its source is the default, not the
 * environment, a file, Consul or a stored value. One the node's host sealed holds what the start
 * decided, so a change of the global limit does not move it. Without the registry of sources (a test
 * fixture) nothing says that a limit is unset, and it keeps its number.
 */
function followGlobal(config: object, fields: Record<string, unknown>): void {
  const provenance = provenanceOf(config);
  if (!provenance || typeof fields.rlGlobal !== 'number') return;
  const sealed = Array.isArray(fields.sealedConfigKeys) ? fields.sealedConfigKeys as unknown[] : [];
  for (const { key, dotPath } of FOLLOWS_GLOBAL) {
    if (provenance.getSource(dotPath) !== 'default' || sealed.includes(dotPath)) continue;
    fields[key] = fields.rlGlobal;
    provenance.markInUse(dotPath);
  }
}

/**
 * Copy every rate-limit setting into its tier, after the limits nobody set took the global number. A
 * writer marks the source of what it wrote before it calls this. The tier objects stay the same, so a
 * limiter built from one sees the new number. A config with no tiers (a test fixture) has nothing to
 * copy into.
 */
export function syncRateLimitTiers(config: object): void {
  const fields = config as Record<string, unknown>;
  followGlobal(config, fields);
  const tiers = fields.rateLimits as Record<string, { max?: number } | undefined> | undefined;
  if (!tiers) return;
  for (const { key, tier } of RATE_LIMIT_KEYS) {
    const val = fields[key];
    const target = tiers[tier];
    if (target && typeof val === 'number' && val >= 1) target.max = val;
  }
}
