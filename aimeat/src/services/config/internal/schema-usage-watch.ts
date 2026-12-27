/**
 * @file src/services/config/internal/schema-usage-watch.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The config rows of the usage watch (config/usage-watch.ts, services/usage-watch/) and of
 *   the address precision every log on the node uses. Its own file because schema.ts is near the line
 *   ceiling; spread into the schema beside the door defences.
 *
 *   Every row is mutable and read on every act, so the operator turns the watch on, narrows it, tunes
 *   a rule or changes the precision without a restart (A1, A3). A rule setting or an operator's rule
 *   that cannot be used is refused here, with the reason, before it is stored.
 * @structure USAGE_WATCH_CONFIG_FIELDS
 * @usage import { USAGE_WATCH_CONFIG_FIELDS } from './schema-usage-watch.js';
 * @version-history
 *   v1.2.1 — 2026-12-24 — usage_watch.known_sources says that a finding of an attack keeps its severity
 *     (security review, item 49.2), and usage_watch.step_policy what the mail acts cover (item 49.4).
 *   v1.2.0 — 2026-12-17 — usage_watch.model_assist (a model's second view, slice 6).
 *   v1.1.0 — 2026-12-17 — usage_watch.auto_steps and usage_watch.step_policy (the steps, slice 5).
 *   v1.0.0 — 2026-12-17 — Initial (wish-k-yt-n-valvonta-demonodella-hy-kk-v-n-ja-haitallisen-k-yt-n-).
 */
import type { UsageWatchConfig } from '../../../config/usage-watch.js';
import { USAGE_WATCH_PARTS } from '../../../config/usage-watch.js';
import { BUILTIN_IDS, validateRule, validateRuleSetting } from '../../usage-watch/rules-engine.js';
import { validateAutoSteps, validateStepPolicy } from '../../usage-watch/steps-policy.js';
import type { ConfigFieldShape } from '../field-def.js';
import { oneOf } from '../schema-validators.js';

const whole = (min: number, max: number) => (v: unknown) => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;
const isParts = (v: unknown) => typeof v === 'string' && v.split(',').map(s => s.trim()).filter(Boolean)
  .every(s => (USAGE_WATCH_PARTS as readonly string[]).includes(s));
const isSourceList = (v: unknown) => Array.isArray(v) && v.length <= 500
  && v.every(s => typeof s === 'string' && s.trim().length >= 2 && s.length <= 120 && !s.includes(','));

const settingsProblem = (v: unknown): string | null => {
  if (!Array.isArray(v)) return 'a JSON list of rule settings';
  if (v.length > 200) return 'at most 200 rule settings';
  for (const s of v) { const p = validateRuleSetting(s, BUILTIN_IDS); if (p) return p; }
  return null;
};
const rulesProblem = (v: unknown): string | null => {
  if (!Array.isArray(v)) return 'a JSON list of rules';
  if (v.length > 200) return 'at most 200 rules';
  const ids = new Set<string>();
  for (const r of v) {
    const p = validateRule(r);
    if (p) return p;
    const id = (r as { id: string }).id;
    if (BUILTIN_IDS.has(id)) return `${id}: a built-in rule has this id; change it with usage_watch.rule_settings`;
    if (ids.has(id)) return `${id}: two rules have this id`;
    ids.add(id);
  }
  return null;
};

export const USAGE_WATCH_CONFIG_FIELDS: ConfigFieldShape<keyof UsageWatchConfig>[] = [
  { key: 'usageWatchMode', dotPath: 'usage_watch.mode', envVar: 'AIMEAT_USAGE_WATCH', type: 'string', ...oneOf('off', 'shadow', 'live'), immutable: false, description: 'The usage watch: off (default; nothing is read or kept), shadow (the node judges what its callers do and records what looks like attacking or harmful use, and takes no action) or live (the same, and the actions you allow follow). Before you switch it on, record why the node watches, on what legal basis and with which balancing test, and tell your users: the privacy page and the sign-up say so once it is on' },
  { key: 'usageWatchParts', dotPath: 'usage_watch.parts', envVar: 'AIMEAT_USAGE_WATCH_PARTS', type: 'string', validate: isParts, immutable: false, description: 'The parts of the usage watch that run, comma-separated: track (read the acts), assess (judge them and record findings), act (take the actions allowed), export (send findings to the security export). Empty: all four' },
  { key: 'usageWatchRetentionDays', dotPath: 'usage_watch.retention_days', envVar: 'AIMEAT_USAGE_WATCH_RETENTION_DAYS', type: 'number', validate: whole(1, 365), immutable: false, range: '1-365', description: 'Days a finding of the usage watch is kept; then it goes by itself. A finding you confirmed as an incident stays with the incident until you delete it. Default 14' },
  { key: 'usageWatchKnownSources', dotPath: 'usage_watch.known_sources', envVar: 'AIMEAT_USAGE_WATCH_KNOWN_SOURCES', type: 'object', list: true, validate: isSourceList, immutable: false, description: 'Known harmless automation, one per line: a word of its user agent (fixtermonitoring, glama, googlebot) or an address or network (198.51.100.0/24). A finding about volume or unusual use from one is never more than low severity; a finding of an attack or of harmful use keeps its severity, because a user agent is a text the caller chooses. The finding says which entry matched' },
  { key: 'usageWatchRuleSettings', dotPath: 'usage_watch.rule_settings', envVar: 'AIMEAT_USAGE_WATCH_RULE_SETTINGS', type: 'object', jsonList: true, validate: v => settingsProblem(v) === null, refusalFor: settingsProblem, immutable: false, description: 'Changes to the built-in rules of the usage watch: a JSON list of {rule, enabled, mode, gte, timespan, severity, class}. rule is a built-in rule id (aimeat_admin_usage_watch lists them); gte is how many acts make a finding, timespan the window in seconds; mode shadow records without acting. Empty: every rule as it ships' },
  { key: 'usageWatchCustomRules', dotPath: 'usage_watch.custom_rules', envVar: 'AIMEAT_USAGE_WATCH_CUSTOM_RULES', type: 'object', jsonList: true, validate: v => rulesProblem(v) === null, refusalFor: rulesProblem, immutable: false, description: 'Your own rules for the usage watch, in the shape of the built-in ones (a subset of a Sigma rule with its correlation): a JSON list of {id, title, kind, class, severity, reason, tags, detection: {selection, filter}, correlation: {type, group_by, timespan, gte, field}, mode}. A new kind of use needs no new release' },
  { key: 'usageWatchAutoSteps', dotPath: 'usage_watch.auto_steps', envVar: 'AIMEAT_USAGE_WATCH_AUTO_STEPS', type: 'string', validate: v => validateAutoSteps(v) === null, refusalFor: validateAutoSteps, immutable: false, description: 'The steps the usage watch takes by itself in live mode, comma-separated: mark, slow, block_action, block_source, stop_agent. Every other step the step policy names is proposed to you to approve; suspend is always a person\'s decision. Empty (default): the watch takes no step by itself' },
  { key: 'usageWatchStepPolicy', dotPath: 'usage_watch.step_policy', envVar: 'AIMEAT_USAGE_WATCH_STEP_POLICY', type: 'object', jsonList: true, validate: v => validateStepPolicy(v) === null, refusalFor: validateStepPolicy, immutable: false, description: 'Which finding gets which step: a JSON list of {step, when: {rule, class, severity_gte, no_account, agent}, hours, delay_ms, act}. step is mark, slow, block_action, block_source, stop_agent or suspend; hours how long it holds (0: until lifted); act, for block_action, the refused acts (an MCP tool name or METHOD /path-prefix; aimeat_mail_send or POST /v1/outbound/send covers every way the account sends mail out). Empty: the built-in rows, which aimeat_admin_usage_watch lists' },
  { key: 'usageWatchModelAssist', dotPath: 'usage_watch.model_assist', envVar: 'AIMEAT_USAGE_WATCH_MODEL_ASSIST', type: 'boolean', validate: v => typeof v === 'boolean', immutable: false, description: 'A model\'s second view beside each finding of medium severity or more: the class it would give, how sure it is and why. It never changes a finding or a step. The model reads the rule, the reason and the acts\' names and codes, never an address or an account, through the node\'s own AI on the first operator\'s allowance. Off (default); the demo profile keeps it off' },
  { key: 'ipPrecisionV4', dotPath: 'security.ip_precision_v4', envVar: 'AIMEAT_IP_PRECISION_V4', type: 'number', validate: whole(8, 32), immutable: false, range: '8-32', description: 'How many leading bits of an IPv4 address the node keeps anywhere it writes one: the refusal log, the security export and the usage watch. 32 keeps the whole address (default); 24 keeps the network and drops the last part' },
  { key: 'ipPrecisionV6', dotPath: 'security.ip_precision_v6', envVar: 'AIMEAT_IP_PRECISION_V6', type: 'number', validate: whole(16, 128), immutable: false, range: '16-128', description: 'How many leading bits of an IPv6 address the node keeps anywhere it writes one. 128 keeps the whole address (default); 48 keeps the site network' },
];
