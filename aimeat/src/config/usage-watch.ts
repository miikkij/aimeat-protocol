/**
 * @file src/config/usage-watch.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The usage watch settings (services/usage-watch/): whether the node watches what its
 *   callers do and judges it as attacking or harmful use, which parts run, how long what it found is
 *   kept, which callers are known harmless automation, the operator's own rules and their changes to
 *   the built-in ones, and how precisely a client address is kept anywhere on the node.
 *
 *   OFF BY DEFAULT. A node watches nothing until its operator turns the watch on (decision
 *   decision-k-yt-n-valvonta-on-muilla-nodeilla-oletuksena-pois-p-lt): every operator first records
 *   why, on what legal basis and with which balancing test, and only then may the node collect. Off
 *   means off: no event is read, no window is kept and nothing is written (brief doc-mxrekv1s9tr8, I4).
 *
 *   EVERY NUMBER IS A SETTING. Thresholds, windows and severities of the built-in rules are changed
 *   through `usage_watch.rule_settings`, never in code (A3). A new kind of use is a rule in
 *   `usage_watch.custom_rules`, which takes no new release (B7).
 *
 *   The address precision belongs to every place that keeps an address (the refusal log, the SIEM
 *   export and the watch), so it is a security setting of its own and not part of the watch: the
 *   defaults keep the whole address, as every node did before, and the demo profile cuts it to /24
 *   and /48 (decision-valvonnan-ip-osoite-katkaistaan-msc-linjan-mukaan-my-s-lokis).
 * @structure UsageWatchMode · UsageWatchConfig · DEFAULT_KNOWN_SOURCES · usageWatchDefaults()
 * @usage interface AimeatConfig extends UsageWatchConfig { … }; return { ...usageWatchDefaults(), … };
 * @version-history
 *   2026-12-23 — A list setting is read by textList: comma-separated, or a JSON array (security review
 *     portion 50, C1).
 *   v1.2.0 — 2026-12-17 — usageWatchModelAssist (a model's second view, slice 6).
 *   v1.1.0 — 2026-12-17 — usageWatchAutoSteps and usageWatchStepPolicy (the steps, slice 5).
 *   v1.0.0 — 2026-12-17 — Initial (wish-k-yt-n-valvonta-demonodella-hy-kk-v-n-ja-haitallisen-k-yt-n-).
 */

import { logger } from '../utils/logger.js';
import { textList } from './list-text.js';

/** off: nothing runs. shadow: findings are recorded and no action is taken. live: actions follow. */
export type UsageWatchMode = 'off' | 'shadow' | 'live';

/** The parts the operator switches one by one (A2): watching, judging, acting, sending out. */
export const USAGE_WATCH_PARTS = ['track', 'assess', 'act', 'export'] as const;
export type UsageWatchPart = (typeof USAGE_WATCH_PARTS)[number];

export interface UsageWatchConfig {
  /** usage_watch.mode, AIMEAT_USAGE_WATCH: off (default), shadow or live. */
  usageWatchMode: UsageWatchMode;
  /** usage_watch.parts: the parts that run, comma-separated; empty runs all four. */
  usageWatchParts: string;
  /** usage_watch.retention_days: how long a finding is kept, unless an open incident holds it. */
  usageWatchRetentionDays: number;
  /** usage_watch.known_sources: user-agent words and address prefixes of known harmless automation. */
  usageWatchKnownSources: string[];
  /** usage_watch.rule_settings: changes to built-in rules, a JSON list of { rule, ... }. */
  usageWatchRuleSettings: unknown[];
  /** usage_watch.custom_rules: the operator's own rules, a JSON list in the built-in rules' shape. */
  usageWatchCustomRules: unknown[];
  /** usage_watch.auto_steps: the steps the watch takes by itself in live mode, comma-separated; empty: none. */
  usageWatchAutoSteps: string;
  /** usage_watch.step_policy: which finding gets which step, a JSON list; empty: the built-in rows. */
  usageWatchStepPolicy: unknown[];
  /** usage_watch.model_assist: a model's second view beside each finding of medium or more; off by default. */
  usageWatchModelAssist: boolean;
  /** security.ip_precision_v4: leading bits of an IPv4 address kept anywhere (32 keeps it whole). */
  ipPrecisionV4: number;
  /** security.ip_precision_v6: leading bits of an IPv6 address kept anywhere (128 keeps it whole). */
  ipPrecisionV6: number;
}

/**
 * Harmless automation seen at a public node's MCP endpoint and pages: uptime monitors, MCP directory
 * crawlers and search engines. A match never hides a finding: it caps its severity at low, because a
 * user agent is a string the caller chooses (services/usage-watch/rules-engine.ts).
 */
export const DEFAULT_KNOWN_SOURCES: readonly string[] = [
  'uptimerobot', 'pingdom', 'statuscake', 'site24x7', 'betteruptime', 'fixtermonitoring', 'mcpbeat',
  'hostedmcpbot', 'glama', 'alalanet-prober', 'contextdogbot', 'rokmcp-collector', 'mcpcensusbot',
  'agentrecord', 'botpolisdirectorycheck', 'aive-mcp-discover', 'sentineloracle', 'mcp-index',
  'googlebot', 'bingbot', 'duckduckbot', 'applebot', 'yandexbot',
];

function whole(raw: string | undefined, fallback: number, min: number, max: number): number {
  const n = raw === undefined || raw.trim() === '' ? NaN : Number(raw);
  return Number.isInteger(n) && n >= min && n <= max ? n : fallback;
}

function jsonListFrom(raw: string | undefined, name: string): unknown[] {
  if (!raw || !raw.trim()) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    logger.warn(`${name} is not valid JSON; the usage watch starts without it`, { error: String(err) });
    return [];
  }
  if (Array.isArray(parsed)) return parsed;
  logger.warn(`${name} is not a JSON list; the usage watch starts without it`);
  return [];
}

/** The settings from the environment. */
export function usageWatchDefaults(): UsageWatchConfig {
  const mode = process.env.AIMEAT_USAGE_WATCH;
  const sources = process.env.AIMEAT_USAGE_WATCH_KNOWN_SOURCES;
  return {
    usageWatchMode: mode === 'shadow' || mode === 'live' ? mode : 'off',
    usageWatchParts: (process.env.AIMEAT_USAGE_WATCH_PARTS ?? '').trim(),
    usageWatchRetentionDays: whole(process.env.AIMEAT_USAGE_WATCH_RETENTION_DAYS, 14, 1, 365),
    usageWatchKnownSources: sources ? textList(sources) : [...DEFAULT_KNOWN_SOURCES],
    usageWatchRuleSettings: jsonListFrom(process.env.AIMEAT_USAGE_WATCH_RULE_SETTINGS, 'AIMEAT_USAGE_WATCH_RULE_SETTINGS'),
    usageWatchCustomRules: jsonListFrom(process.env.AIMEAT_USAGE_WATCH_CUSTOM_RULES, 'AIMEAT_USAGE_WATCH_CUSTOM_RULES'),
    usageWatchAutoSteps: (process.env.AIMEAT_USAGE_WATCH_AUTO_STEPS ?? '').trim(),
    usageWatchStepPolicy: jsonListFrom(process.env.AIMEAT_USAGE_WATCH_STEP_POLICY, 'AIMEAT_USAGE_WATCH_STEP_POLICY'),
    usageWatchModelAssist: process.env.AIMEAT_USAGE_WATCH_MODEL_ASSIST === 'true',
    ipPrecisionV4: whole(process.env.AIMEAT_IP_PRECISION_V4, 32, 8, 32),
    ipPrecisionV6: whole(process.env.AIMEAT_IP_PRECISION_V6, 128, 16, 128),
  };
}

/** The parts that run now: none when the mode is off, all four when the list is empty. */
export function usageWatchPartsOn(config: Pick<UsageWatchConfig, 'usageWatchMode' | 'usageWatchParts'>): Set<UsageWatchPart> {
  if (config.usageWatchMode === 'off') return new Set();
  const words = config.usageWatchParts.split(',').map(w => w.trim().toLowerCase()).filter(Boolean);
  return new Set(words.length ? USAGE_WATCH_PARTS.filter(p => words.includes(p)) : USAGE_WATCH_PARTS);
}
