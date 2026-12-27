/**
 * @file security-overview.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The operator's Security page in one read: what is happening at the door right now,
 *   who was turned away and with what, what was refused and kept, who holds the keys, and what the
 *   doors are set to. One implementation behind GET /v1/admin/security/overview and the
 *   aimeat_admin_security_overview tool, so both surfaces say the same thing.
 *
 *   THE NUMBERS EXPLAIN THEMSELVES OR THEY ARE NOT SHOWN. Every count carries a zone (healthy,
 *   watch, critical) decided HERE, from this instance's own readable history rather than from a
 *   constant somebody guessed for another node: refusals in the window are compared with the mean
 *   per day over the lines the log still holds. A window that is busier than twice its own mean is
 *   worth a look; a walled address or an open incident is the one thing that needs a person.
 *
 *   THE WINDOW IS THE LAST 24 HOURS, NOT "TODAY". Midnight is a timezone, and the operator, the
 *   server and the attacker rarely share one. A rolling day has one meaning everywhere.
 *
 *   HONEST ABOUT WHAT IT CANNOT SEE. The refusal log rotates at a byte ceiling and the reader takes
 *   at most one megabyte per generation, so the "mean per day" is over what is readable and says
 *   how many hours that covers; when the readable span is under a day, there is no mean and the
 *   row says so instead of inventing one.
 * @structure
 *   - summariseRefusals(lines, now)   -- pure: window counts, groupings, readable span, mean
 *   - zones(...)                       -- pure: the zone of each headline number
 *   - buildSecurityOverview(config, storage) -- the composed read the route and the tool serve
 * @usage
 *   const overview = await buildSecurityOverview(config, storage);
 * @version-history
 *   2026-12-24 -- `now.custody_account`: the account apps.custody_account names cannot hold the apps left to
 *     the operator, and the account that does, zone watch (security review, item 45.2).
 *   2026-12-24 -- `now.settings_out_of_range`: the settings running on a Consul or stored value outside
 *     their range, zone watch when one breaks a limit (security review, item 45.3; Jouni, 2026-12-24).
 *   2026-12-23 -- `now.tool_permissions`: a public node whose agents' tool permissions are not enforced,
 *     zone watch (security review portion 50, F-68dce62546).
 *   2026-12-23 -- `now.log.not_written`: why no refusal is written although the log is on; zone watch
 *     (security review portion 50, F-9ba4f4fe37).
 *   2026-12-23 -- `now.x402_test_network`: x402 payments on a test network of a public node, zone watch
 *     (security review portion 49, F-fec50be677).
 *   2026-12-21 -- The rate-limit and scope counts cover the last seven UTC days of the daily history
 *     (counterWindow), with today's count and the mean of the days before; the zone compares today
 *     with that mean. They were the lifetime counters, kept across restarts, and the page called
 *     them "since restart" and turned amber for good once a lifetime passed 100.
 *   2026-12-03 -- `post_quantum` (services/security/internal/crypto-posture.ts): the node's keys, its own tokens' algorithm,
 *     its TLS edge's hybrid key exchange and the pinned peers; its zone counts toward `now.status`.
 *   2026-11-09 -- cors_wildcard: whether the default list holds *, so the page stops saying other
 *     origins are refused when every origin is answered (guidance audit 2026-11-09).
 *   2026-11-02 -- password_lockout.enabled: the lockout is off unless auth.sign_in_lockout turns it on.
 *   2026-11-01 -- `parties`: the outside parties, the stopped ones, the wrong keys and the reads of the
 *     last seven days, for the Security page (services/party-service/admin.ts; plan doc-mvwxcas3dom3, D2.9).
 *   2026-10-16 -- `now.test_switches`: the other test-only settings in force on a non-loopback node,
 *     critical with one sentence each (utils/test-switches.ts; QA audit D8-01).
 *   v1.3.0 -- 2026-10-13 -- `now.test_money_handler` follows the ruling
 *     decision-testiraha-toimii-julkisella-nodella-kun-operaattori-kytkee-s: the flag is in force on any
 *     node; critical, with the sentence that any buyer can complete a money checkout without paying,
 *     on a node whose base URL is not loopback; healthy with no message on a loopback test node.
 *   v1.2.0 -- 2026-10-11 -- `now.test_money_handler`: AIMEAT_TEST_MONEY_HANDLER is a critical finding
 *     whenever it is set, with whether it is in force (loopback test node) or refused
 *     (utils/test-money-guard.ts). aimeat.io had run with it on.
 *   v1.1.1 -- 2026-10-05 -- The operator accounts are found with isOperatorAccount (secaudit 2026-10, C2).
 *   v1.1.0 -- 2026-09-25 -- The apps line (services/app-isolation-status.ts, audit A7-1): how this node
 *     keeps an app away from the sign-in of the person who opens it, and on a node several people
 *     share with no app addresses, a warning in words with the two settings that give every app one.
 *  - 2026-09-08: implement the A1-A6 audit reliability and sampling corrections.
 *   v1.0.0 -- 2026-09-05 -- Initial: the Security page in the poster face (wish
 *     wish-admin-security-view-direction-a, design canvas "AIMEAT Admin Security").
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { readRecentAuthFailures, authLogStatus, type AuthFailureLine, type RefusalLogFault } from './auth-audit.js';
import { isOperatorAccount } from '../../utils/operator-account.js';
import { chooseCustodyAccount, type CustodyChoice } from '../operators.js';
import { listSecurityIncidents, type SecurityIncidentValue } from '../security-incident.js';
import { getStats } from '../stats.js';
import { appIsolationStatus, type AppIsolationStatus } from '../app/isolation-status.js';
import { testMoneyHandlerActive, testMoneyHandlerOnPublicNode } from '../../utils/test-money-guard.js';
import { testSwitchesOnPublicNode, x402TestNetworkOnPublicNode } from '../../utils/test-switches.js';
import { toolPermissionsNotEnforced } from '../../config/posture.js';
import { settingsOutOfRange, type SettingOutOfRange } from '../config/out-of-range.js';
import { partySecurityCounts } from '../party-service/admin.js';
import { buildPostQuantumPosture, type PostQuantumPosture } from './internal/crypto-posture.js';

/** The rolling window the headline counts cover. */
export const REFUSAL_WINDOW_HOURS = 24;
/** How many of the newest lines the page shows at once; the door reads up to READ_LINES. */
export const TAIL_LINES = 200;
export const READ_LINES = 1000;
/** How many entries each grouping keeps: enough to see a pattern, few enough to read. */
const TOP_N = 8;
/** Below this many refusals in the window nothing is a surge, whatever the mean says. */
const SURGE_FLOOR = 20;
/** Below this many in a day a counter is ordinary on a node with agents, whatever its mean says. */
const COUNTER_WATCH_AT = 100;
/** The days the rate-limit and scope counters cover, today (UTC) included. */
export const COUNTER_WINDOW_DAYS = 7;

export type Zone = 'healthy' | 'watch' | 'critical' | 'unknown';
export type SecurityStatus = 'quiet' | 'watch' | 'open' | 'unknown';

export interface CountRow { key: string; count: number }
/** One credential fingerprint: how often, what kind, and whether it was turned away for being
 *  unusable (401, a dead token being retried) or for lacking authority (403, a real credential at
 *  doors it may not open). The two are different stories and the page tells them apart. */
export interface DigestRow extends CountRow { kind: string; refused_401: number; refused_403: number }

export interface RefusalSummary {
  /** Counts describe the bounded log sample; the full rolling-day total is unavailable. */
  count_kind: 'sample';
  sample_limit: number;
  window_total: null;
  window_hours: number;
  in_window: number;
  sources_in_window: number;
  /** Lines the tarpit wrote when it answered 429 without trying: a campaign that hit the wall. */
  walled_in_window: number;
  walled_sources: string[];
  by_door: CountRow[];
  by_source: CountRow[];
  by_credential: CountRow[];
  by_digest: DigestRow[];
  readable_lines: number;
  readable_from: string | null;
  readable_hours: number | null;
  /** Mean refusals per day over the readable span; null while that span is under a day. */
  mean_per_day: number | null;
  tail: AuthFailureLine[];
}

export interface HeadlineNumber { value: number; zone: Zone }

export interface SecurityOverview {
  generated_at: string;
  now: {
    status: SecurityStatus;
    refusals: HeadlineNumber & { count_kind: 'sample'; sample_limit: number; window_total: null; window_hours: number; mean_per_day: number | null; readable_hours: number | null };
    sources: HeadlineNumber & { top_source: string | null; top_share: number | null };
    /** The last COUNTER_WINDOW_DAYS days (counterWindow): value is their total. */
    rate_limit_hits: HeadlineNumber & { today: number; mean_per_day: number };
    scope_denials: HeadlineNumber & { today: number; mean_per_day: number };
    /** Every refused sign-in since the node first stored its counters, which may be long before this start. */
    auth_failures_total: number;
    open_incidents: HeadlineNumber;
    /** The first UTC day (YYYY-MM-DD) the rate-limit and scope counts cover. */
    counters_since: string | null;
    counters_window_days: number;
    uptime_seconds: number | null;
    /** `not_written`: why no refusal is written although the log is on (the path names another file); null while it is written. */
    log: { enabled: boolean; path: string; bytes: number; max_bytes: number; rotated_bytes: number; not_written: RefusalLogFault | null };
    /** AIMEAT_TEST_MONEY_HANDLER: in force whenever it is set; critical on a node whose base URL is not loopback. */
    test_money_handler: { requested: boolean; active: boolean; zone: Zone; message: string | null };
    /** The other test-only settings in force on a node whose base URL is not loopback: their names, critical, one sentence each. */
    test_switches: { active: string[]; zone: Zone; messages: string[] };
    /** x402 payments on a test network of a public node (utils/test-switches.ts): a warning, `watch`. */
    x402_test_network: { active: boolean; network: string | null; zone: Zone; message: string | null };
    /** Agents' tool permissions on a public node: `enforced` false is a warning, `watch` (config/posture.ts). */
    tool_permissions: { enforced: boolean; zone: Zone; message: string | null };
    /** Settings running on a value outside their range (services/config/out-of-range.ts); `watch` when one breaks a limit. */
    settings_out_of_range: { zone: Zone; items: SettingOutOfRange[] };
    /**
     * `apps.custody_account` (services/operators.ts chooseCustodyAccount): `named` is the setting, `in_use` the
     * account that holds the apps left to the operator, `reason` why the named one does not; `watch` then.
     */
    custody_account: { named: string | null; in_use: string | null; reason: 'deactivated' | 'not_operator' | 'no_account' | null; zone: Zone; message: string | null };
  };
  refusals: RefusalSummary;
  incidents: { items: SecurityIncidentValue[]; open: number; total: number };
  accounts: {
    owners_total: number;
    operators: string[];
    deactivated: Array<{ name: string; since: string | null; by: string | null }>;
    managed_by_directory: number;
    two_step_on: number;
    registration_mode: AimeatConfig['registrationMode'];
    sso_enabled: boolean;
  };
  /** How apps are kept apart from the sign-in of whoever opens them, and what to set when it can be better. */
  apps: AppIsolationStatus;
  /**
   * Outside parties (services/party-service/admin.ts, plan doc-mvwxcas3dom3 D2.9): how many, how many are
   * stopped and by the operator, the wrong keys presented, and the reads of the last seven days.
   * The operator stops one with POST /v1/admin/parties/{owner}/{name}/stop.
   */
  parties: Record<string, number>;
  /**
   * Where the node stands on post-quantum cryptography (services/security/internal/crypto-posture.ts): its keys, its
   * own tokens' algorithm, whether its TLS edge accepts the hybrid key exchange, and how many peers
   * are pinned to an ML-DSA-65 key. Its zone counts toward `now.status`.
   */
  post_quantum: PostQuantumPosture;
  settings: {
    login_rate_limit: { max: number; window_ms: number };
    /** Agent credentials minted per minute per IP (POST /v1/agents/v2/token). */
    agent_token_rate_limit: { max: number; window_ms: number };
    registration_rate_limit: { max: number; window_ms: number };
    admin_auth_rate_limit: { max: number; window_ms: number };
    password_lockout: { enabled: boolean; attempts: number; minutes: number };
    tarpit: { enabled: boolean; free_failures: number; step_ms: number; max_delay_ms: number; block_after: number; window_ms: number; max_concurrent: number };
    totp: { enabled: boolean; issuer: string; backup_codes: number; max_failed: number; lockout_seconds: number };
    passkeys_enabled: boolean;
    cors_origins: number;
    /** True when the default list holds `*`: every origin is answered, so the count says nothing about refusals. */
    cors_wildcard: boolean;
    federation_auth_policy: AimeatConfig['federationAuthPolicy'];
    body_limit_mb: number;
    body_limit_large_mb: number;
    auth_log: { path: string; max_bytes: number };
  };
}

function topOf(lines: AuthFailureLine[], pick: (l: AuthFailureLine) => string | undefined, n = TOP_N): CountRow[] {
  const counts = new Map<string, number>();
  for (const l of lines) {
    const key = pick(l);
    if (!key) continue;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, n)
    .map(([key, count]) => ({ key, count }));
}

/**
 * The refusal log read as a story: the window's counts and groupings, and how much history the
 * log can still vouch for. Pure, so the thresholds are testable without a file.
 */
export function summariseRefusals(lines: AuthFailureLine[], now: Date = new Date()): RefusalSummary {
  const newestFirst = lines.filter(l => Number.isFinite(Date.parse(l.ts)) && Date.parse(l.ts) <= now.getTime() + 60_000)
    .sort((a, b) => b.ts.localeCompare(a.ts));
  const since = now.getTime() - REFUSAL_WINDOW_HOURS * 3_600_000;
  const inWindow = newestFirst.filter(l => {
    const t = Date.parse(l.ts);
    return Number.isFinite(t) && t >= since && t <= now.getTime() + 60_000;
  });
  const walled = inWindow.filter(l => l.code === 'ATTEMPTS_REFUSED');

  const oldest = newestFirst.length ? newestFirst[newestFirst.length - 1].ts : null;
  const newest = newestFirst.length ? newestFirst[0].ts : null;
  let readableHours: number | null = null;
  if (oldest && newest) {
    const span = Date.parse(newest) - Date.parse(oldest);
    readableHours = Number.isFinite(span) ? Math.round((span / 3_600_000) * 10) / 10 : null;
  }
  const meanPerDay = readableHours != null && readableHours >= 24
    ? Math.round((newestFirst.length / (readableHours / 24)) * 10) / 10
    : null;

  const digests = new Map<string, { count: number; kind: string; refused_401: number; refused_403: number }>();
  for (const l of inWindow) {
    if (!l.credential_digest) continue;
    const cur = digests.get(l.credential_digest) ?? { count: 0, kind: l.credential, refused_401: 0, refused_403: 0 };
    cur.count++;
    if (l.status === 403) cur.refused_403++; else cur.refused_401++;
    digests.set(l.credential_digest, cur);
  }

  return {
    count_kind: 'sample',
    sample_limit: READ_LINES,
    window_total: null,
    window_hours: REFUSAL_WINDOW_HOURS,
    in_window: inWindow.length,
    sources_in_window: new Set(inWindow.map(l => l.ip || '?')).size,
    walled_in_window: walled.length,
    walled_sources: [...new Set(walled.map(l => l.ip || '?'))],
    by_door: topOf(inWindow, l => `${l.method} ${l.path}`),
    by_source: topOf(inWindow, l => l.ip || '?'),
    by_credential: topOf(inWindow, l => l.credential || 'none'),
    by_digest: [...digests.entries()]
      .sort((a, b) => b[1].count - a[1].count)
      .slice(0, TOP_N)
      .map(([key, v]) => ({ key, count: v.count, kind: v.kind, refused_401: v.refused_401, refused_403: v.refused_403 })),
    readable_lines: newestFirst.length,
    readable_from: oldest,
    readable_hours: readableHours,
    mean_per_day: meanPerDay,
    tail: newestFirst.slice(0, TAIL_LINES),
  };
}

/** A window busier than twice its own mean earns a look; under the floor nothing does. */
export function refusalZone(inWindow: number, meanPerDay: number | null): Zone {
  if (meanPerDay == null) return 'unknown';
  if (inWindow < SURGE_FLOOR) return 'healthy';
  return inWindow > 2 * meanPerDay ? 'watch' : 'healthy';
}

/** One address behind more than half of a busy window is a script or a person, not weather. */
export function sourcesZone(inWindow: number, topShare: number | null): Zone {
  if (inWindow < SURGE_FLOOR || topShare == null) return 'healthy';
  return topShare > 0.5 ? 'watch' : 'healthy';
}

/** A counter's day busier than twice the mean of the days before it earns a look; under the floor nothing does. */
export function counterZone(today: number, priorMeanPerDay: number): Zone {
  if (today <= COUNTER_WATCH_AT) return 'healthy';
  return today > 2 * priorMeanPerDay ? 'watch' : 'healthy';
}

/** One counter over the last COUNTER_WINDOW_DAYS days of the daily history. */
export interface CounterWindow { total: number; today: number; mean_per_day: number; from: string }

/**
 * A counter read from the daily history (stats.ts keeps 90 days of per-day increments): the total of
 * the last COUNTER_WINDOW_DAYS UTC days with today, today's count, and the mean of the
 * COUNTER_WINDOW_DAYS whole days before today. The lifetime counters cannot serve here: they are
 * kept across restarts from whenever the node first stored them, so no start date belongs to them.
 * A day missing from the history counted nothing.
 */
export function counterWindow(daily: Record<string, Record<string, number>>, key: string, now: Date): CounterWindow {
  const dayOf = (back: number): string => new Date(now.getTime() - back * 86_400_000).toISOString().slice(0, 10);
  const on = (back: number): number => Number(daily[dayOf(back)]?.[key] ?? 0);
  let total = 0;
  for (let back = 0; back < COUNTER_WINDOW_DAYS; back++) total += on(back);
  let prior = 0;
  for (let back = 1; back <= COUNTER_WINDOW_DAYS; back++) prior += on(back);
  return { total, today: on(0), mean_per_day: Math.round(prior / COUNTER_WINDOW_DAYS), from: dayOf(COUNTER_WINDOW_DAYS - 1) };
}

export function statusOf(input: { open_incidents: number; walled: number; zones: Zone[] }): SecurityStatus {
  if (input.open_incidents > 0 || input.walled > 0) return 'open';
  if (input.zones.includes('watch') || input.zones.includes('critical')) return 'watch';
  return input.zones.includes('unknown') ? 'unknown' : 'quiet';
}

/** Why the account the setting names does not hold the apps left to the operator, for an AI to read. */
function custodyMessage(c: CustodyChoice<{ name: string }>): string | null {
  if (!c.reason) return null;
  const why = { deactivated: 'is deactivated', not_operator: 'is not an operator account', no_account: 'does not exist' }[c.reason];
  return `apps.custody_account names the account ${c.named}, which ${why}, so it does not hold the apps left to the operator. `
    + (c.holder ? `The oldest active operator account, ${c.holder.name}, holds them. ` : 'No operator account is active, so none holds them. ')
    + 'To change this, name an active operator account in the setting, or leave it empty.';
}

export async function buildSecurityOverview(config: AimeatConfig, storage: Storage): Promise<SecurityOverview> {
  const now = new Date();
  const log = authLogStatus();
  const refusals = summariseRefusals(log.enabled ? readRecentAuthFailures(READ_LINES).items : [], now);
  const incidents = await listSecurityIncidents(storage, config);

  const stats = getStats();
  const snap = stats ? stats.snapshot() : null;
  const daily = snap?.daily_history ?? {};
  const rateLimit = counterWindow(daily, 'rate_limit_hits_total', now);
  const scope = counterWindow(daily, 'scope_denials_total', now);

  const owners = await storage.listOwners();
  const ghiis = await storage.listGHIIs();

  // The other test-only settings in force on a node others reach (utils/test-switches.ts; QA audit D8-01).
  const testSwitches = testSwitchesOnPublicNode(config);
  const testNetwork = x402TestNetworkOnPublicNode(config);
  const toolPermissions = toolPermissionsNotEnforced(config);
  const outOfRange = settingsOutOfRange(config);
  const custody = chooseCustodyAccount(owners, config.appCustodyAccount ?? '');
  const topSource = refusals.by_source[0] ?? null;
  const topShare = topSource && refusals.in_window > 0 ? topSource.count / refusals.in_window : null;
  const postQuantum = await buildPostQuantumPosture(config, storage);
  const zones = {
    postQuantum: postQuantum.zone as Zone,
    refusals: refusalZone(refusals.in_window, refusals.mean_per_day),
    sources: sourcesZone(refusals.in_window, topShare),
    rateLimit: counterZone(rateLimit.today, rateLimit.mean_per_day),
    scope: counterZone(scope.today, scope.mean_per_day),
    open: (incidents.open > 0 ? 'critical' : 'healthy') as Zone,
    testMoney: (testMoneyHandlerOnPublicNode(config) ? 'critical' : 'healthy') as Zone,
    testSwitches: (testSwitches.length > 0 ? 'critical' : 'healthy') as Zone,
    testNetwork: (testNetwork ? 'watch' : 'healthy') as Zone,
    toolPermissions: (toolPermissions ? 'watch' : 'healthy') as Zone,
    log: (log.not_written ? 'watch' : 'healthy') as Zone,
    outOfRange: (outOfRange.some(s => s.range_kind === 'limit') ? 'watch' : 'healthy') as Zone,
    custody: (custody.reason ? 'watch' : 'healthy') as Zone,
  };
  const testMoneyActive = testMoneyHandlerActive(config);
  // A loopback test node (the E2E runner, `pnpm sandbox`) runs with the flag as a matter of course: no warning there.
  const testMoneyMessage = !testMoneyHandlerOnPublicNode(config) ? null
    : `AIMEAT_TEST_MONEY_HANDLER=true is active on a public node (${config.baseUrl}): while it is on, any buyer can complete a EUR or USD checkout without paying, through the test-only money handler test.money. To turn it off, remove the variable from this node's environment and restart the node.`;

  return {
    generated_at: now.toISOString(),
    now: {
      status: statusOf({ open_incidents: incidents.open, walled: refusals.walled_in_window, zones: Object.values(zones) }),
      refusals: { value: refusals.in_window, zone: zones.refusals, count_kind: 'sample', sample_limit: READ_LINES, window_total: null, window_hours: refusals.window_hours, mean_per_day: refusals.mean_per_day, readable_hours: refusals.readable_hours },
      sources: { value: refusals.sources_in_window, zone: zones.sources, top_source: topSource?.key ?? null, top_share: topShare },
      rate_limit_hits: { value: rateLimit.total, zone: zones.rateLimit, today: rateLimit.today, mean_per_day: rateLimit.mean_per_day },
      scope_denials: { value: scope.total, zone: zones.scope, today: scope.today, mean_per_day: scope.mean_per_day },
      auth_failures_total: Number(snap?.auth_failures_total ?? 0),
      open_incidents: { value: incidents.open, zone: zones.open },
      counters_since: snap ? rateLimit.from : null,
      counters_window_days: COUNTER_WINDOW_DAYS,
      uptime_seconds: snap?.uptime_seconds ?? null,
      log,
      test_money_handler: { requested: config.testMoneyHandler, active: testMoneyActive, zone: zones.testMoney, message: testMoneyMessage },
      test_switches: { active: testSwitches.map(s => s.env), zone: zones.testSwitches, messages: testSwitches.map(s => s.message) },
      x402_test_network: { active: testNetwork !== null, network: testNetwork ? config.x402Network : null, zone: zones.testNetwork, message: testNetwork },
      tool_permissions: { enforced: config.mcpEnforceScopes, zone: zones.toolPermissions, message: toolPermissions },
      settings_out_of_range: { zone: zones.outOfRange, items: outOfRange },
      custody_account: { named: custody.named, in_use: custody.holder?.name ?? null, reason: custody.reason, zone: zones.custody, message: custodyMessage(custody) },
    },
    refusals,
    incidents,
    accounts: {
      owners_total: owners.length,
      operators: owners.filter(isOperatorAccount).map(o => o.name).sort(),
      deactivated: owners.filter(o => o.disabledAt).map(o => ({ name: o.name, since: o.disabledAt ?? null, by: o.disabledBy ?? null })),
      managed_by_directory: owners.filter(o => o.managedBy).length,
      two_step_on: ghiis.filter(g => g.totpEnabled === true).length,
      registration_mode: config.registrationMode,
      sso_enabled: config.ssoEnabled,
    },
    apps: await appIsolationStatus(config, storage),
    parties: await partySecurityCounts(storage),
    post_quantum: postQuantum,
    settings: {
      login_rate_limit: { max: config.loginRateLimitMax, window_ms: config.loginRateLimitWindowMs },
      agent_token_rate_limit: { max: config.agentTokenRateLimitMax, window_ms: 60_000 },
      registration_rate_limit: { max: config.registrationRateLimitMax, window_ms: config.registrationRateLimitWindowMs },
      admin_auth_rate_limit: { max: config.adminAuthRateLimitMax, window_ms: config.adminAuthRateLimitWindowMs },
      password_lockout: { enabled: config.signInLockout === 'on', attempts: config.passwordLockoutAttempts, minutes: config.passwordLockoutMinutes },
      tarpit: {
        enabled: config.loginTarpitEnabled, free_failures: config.loginTarpitFreeFailures, step_ms: config.loginTarpitStepMs,
        max_delay_ms: config.loginTarpitMaxDelayMs, block_after: config.loginTarpitBlockAfter,
        window_ms: config.loginTarpitWindowMs, max_concurrent: config.loginTarpitMaxConcurrent,
      },
      totp: { enabled: config.totpEnabled, issuer: config.totpIssuer, backup_codes: config.totpBackupCodeCount, max_failed: config.totpMaxFailedAttempts, lockout_seconds: config.totpLockoutSeconds },
      passkeys_enabled: config.passkeyEnabled,
      cors_origins: (config.corsAllowedOrigins ?? []).length,
      // An origin list, not a scope: `*` here is the CORS default "every origin" (middleware/cors.ts).
      cors_wildcard: (config.corsAllowedOrigins ?? []).some(origin => origin === '*'),
      federation_auth_policy: config.federationAuthPolicy,
      body_limit_mb: config.jsonBodyLimitMb,
      body_limit_large_mb: config.jsonBodyLimitLargeMb,
      auth_log: { path: config.authLogPath, max_bytes: config.authLogMaxBytes },
    },
  };
}
