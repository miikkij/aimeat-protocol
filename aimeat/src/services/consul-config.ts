/**
 * @file src/services/consul-config.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Consul KV config service — loads, watches, and writes runtime config from HashiCorp
 *   Consul. Values are dot-path keyed under a prefix; only mutable fields are applied (immutable and
 *   host-sealed paths ignored).
 *
 * @structure
 *   - ConsulConfigService interface: loadAll / startWatching / stopWatching / set / health
 *   - createConsulConfigService(config): returns an instance, or null when Consul is disabled
 *   - consulValuesForCaller(caller, config, values): the values the import route applies, and the held-back ones
 *   - polling watcher compares each read with the last one applied to detect and dispatch config changes
 *
 * @version-history
 *   2026-12-23 — The watch starts from the values applied at start and keeps its last state when a read
 *     fails, so a start or an outage is no change; on a running node a value is taken by the Config
 *     page's rule, and applyConsulValues returns what changed (security review portion 45, F-eb7cb6faf8, C4).
 *   2026-11-08 — consulValuesForCaller: the import route holds back, for an AI credential, a Consul
 *     value that would make a tighten-only setting looser, and names it (secaudit2026nov08 round 14,
 *     admin-config/consul-import-skips-tighten-only-rule-for-ai-caller).
 *   2026-10-25 — A log level Consul changed reaches the running logger (setLogLevel). On a running
 *     node (the watch, the import) a row that applies at the next start is returned in `atRestart`
 *     instead of being written to the running config.
 *   v1.2.0 — 2026-08-31 — Talks to Consul's HTTP API directly instead of through the `consul`
 *     package, which npm marks "no longer supported" and for which upstream names no successor.
 *     Three calls were all it was used for. NOT safeFetch, and that is the reason this could not
 *     just be moved: safeFetch refuses private and loopback addresses unless
 *     AIMEAT_ALLOW_PRIVATE_EGRESS is set, and a Consul agent is on one in every real deployment.
 *     The URL here is the operator's own AIMEAT_CONSUL_URL, not anything a request can influence,
 *     which is the carve-out security/outbound-fetch-exemptions.json exists for.
 *   (2026-08-28) Applies a value through writeConfigField, so a site-link row (siteLinks.<name>)
 *     lands one level down like every other row.
 *   v1.1.0 — 2026-08-18 — applyConsulValues skips a path the node's host sealed. One edit covers
 *     three callers, and the third is the one nobody had listed: the boot-time load, the import
 *     route, and the LIVE WATCH LOOP, which re-applies whatever the KV store says on every change
 *     without anybody asking. https://aimeat-pages.apps.aimeat.io/#org=fbb51de5-56d5-4143-9871-b998a1187655&ws=ws-mq664uyfz21&doc=doc-mv44mc35csxm
 *   v1.0.0 — 2026-07-13 — Header added; file pre-dates header standard
 */

import type { AimeatConfig } from '../config.js';
import { isImmutable, MUTABLE_CONFIG_MAP, parseConfigValue, writeConfigField, readConfigField } from './config/schema.js';
import { acceptsWrite } from './config/schema-validators.js';
import { settingChange, type ConfigApplyResult } from './config/apply.js';
import { syncRateLimitTiers } from './config/rate-limit-sync.js';
import { isSealed } from './config/sealing.js';
import { looseningRefusal, tightenOnlyOf } from './config/strictness.js';
import type { ReaderCredential } from './classification/reader-kind.js';
import { logger, setLogLevel } from '../utils/logger.js';

export interface ConsulConfigService {
  /** Load all config values from Consul KV (mutable only, raw strings) */
  loadAll(): Promise<Record<string, string>>;
  /**
   * Read every `consulWatchIntervalSeconds` and hand every value to `onUpdate` when one of them changed.
   * `initial` is the set applied at start: with it the first read is no change unless Consul moved.
   */
  startWatching(onUpdate: (changes: Record<string, string>) => void | Promise<void>, initial?: Record<string, string>): void;
  /** Stop watching */
  stopWatching(): void;
  /** Write a config value to Consul */
  set(key: string, value: string): Promise<void>;
  /** Check connectivity */
  health(): Promise<boolean>;
}

/** One KV entry as Consul's HTTP API returns it: the value is base64. */
interface ConsulKvEntry { Key: string; Value: string | null }

export function createConsulConfigService(config: AimeatConfig): ConsulConfigService | null {
  if (!config.consulEnabled) return null;

  // Trailing slash removed once, so every call below can write `${base}/v1/...` without thinking.
  const base = config.consulUrl.replace(/\/+$/, '');

  /**
   * One call to the Consul agent. The token goes in a header and the datacenter in the query, which
   * is what the agent expects; a 404 is a real answer from a KV read (no keys under the prefix) and
   * is handed back as null rather than thrown.
   */
  async function consulFetch(
    path: string,
    init: RequestInit = {},
    query: Record<string, string> = {},
  ): Promise<Response> {
    const url = new URL(`${base}${path}`);
    for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
    if (config.consulDatacenter) url.searchParams.set('dc', config.consulDatacenter);
    const headers = new Headers(init.headers);
    if (config.consulToken) headers.set('X-Consul-Token', config.consulToken);
    return await fetch(url.toString(), { ...init, headers });
  }

  const prefix = config.consulPrefix.endsWith('/')
    ? config.consulPrefix
    : config.consulPrefix + '/';

  let watchTimer: ReturnType<typeof setInterval> | null = null;
  let lastHash = '';

  /** Every value under the prefix. A failed read throws; loadAll() answers an empty set for it. */
  async function readAll(): Promise<Record<string, string>> {
    const res = await consulFetch(`/v1/kv/${prefix}`, {}, { recurse: 'true' });
    // 404 is how the KV store says "nothing under this prefix", not a failure.
    if (res.status === 404) return {};
    if (!res.ok) throw new Error(`Consul KV read → HTTP ${res.status}`);
    const keys = await res.json() as ConsulKvEntry[] | null;
    if (!keys) return {};
    const result: Record<string, string> = {};
    for (const entry of keys) {
      const dotPath = entry.Key.replace(prefix, '').replace(/\//g, '.');
      // A key with no value comes back as Value: null. Reading it as an empty string would
      // apply an empty setting; skipping it leaves the running value alone, which is what an
      // operator who created a key without a value meant.
      if (dotPath && entry.Value !== null && !isImmutable(dotPath)) {
        result[dotPath] = Buffer.from(entry.Value, 'base64').toString('utf8');
      }
    }
    return result;
  }

  return {
    async loadAll(): Promise<Record<string, string>> {
      try {
        return await readAll();
      } catch (err) {
        console.warn('[consul] Failed to load config:', (err as Error).message);
        return {};
      }
    },

    startWatching(onUpdate, initial) {
      if (initial) lastHash = JSON.stringify(initial);
      let busy = false;
      watchTimer = setInterval(async () => {
        // A slow read or a slow update holds the next one back, so two never run at once.
        if (busy) return;
        busy = true;
        try {
          const values = await readAll();
          const hash = JSON.stringify(values);
          if (hash !== lastHash) {
            await onUpdate(values);
            // After the update, so one that failed is tried again at the next read.
            lastHash = hash;
          }
        } catch (err) {
          // The settings stay as they are, and so does the hash: an answer after an outage that brings
          // the same values is no change.
          logger.warn('consul: the configuration could not be read or applied; the running settings stay', { error: String(err) });
        } finally { busy = false; }
      }, config.consulWatchIntervalSeconds * 1000);
    },

    stopWatching() {
      if (watchTimer) { clearInterval(watchTimer); watchTimer = null; }
    },

    async set(key: string, value: string): Promise<void> {
      const consulKey = prefix + key.replace(/\./g, '/');
      const res = await consulFetch(`/v1/kv/${consulKey}`, { method: 'PUT', body: value });
      // Consul answers a KV write with the literal body `true` or `false`; a 200 carrying `false`
      // means the write was refused (a failed check-and-set, or an ACL that may read but not write)
      // and reporting that as success would lose the operator's edit in silence.
      if (!res.ok) throw new Error(`Consul KV write → HTTP ${res.status}`);
      if ((await res.text()).trim() !== 'true') {
        throw new Error(`Consul refused the write to ${consulKey}`);
      }
    },

    async health(): Promise<boolean> {
      try {
        const res = await consulFetch('/v1/agent/self');
        return res.ok;
      } catch (err) {
        logger.warn('health: continuing after a suppressed failure', { error: String(err) });
        return false;
      }
    },
  };
}

/**
 * Apply Consul values to runtime config.
 *
 * Used at startup, by the watch (services/config/consul-watch.ts) and by POST /v1/admin/consul/import on
 * a node that stores no settings (services/config/consul-import.ts), which is why the sealed check
 * belongs here: the watch runs on its own, so a rule enforced in the import only would not hold for it.
 *
 * `running: true` (the watch and the import, on a node that is already up): a value is taken by the
 * rule the Config page writes by (acceptsWrite), stated limits included; a refused value leaves the
 * running one as it is. A row the code reads once at start (`applies: 'restart'`) is not written to the running config, because the code that
 * uses it would not see it and the Config tab would show a value the node does not run with. It is
 * returned in `atRestart` for the caller to store and mark as waiting for the restart. At startup
 * nothing has read the settings yet, so every row is written, a stated limit not asked, as with a value
 * the environment gives.
 *
 * `changes` holds the applied rows with the value before and after (a secret as whether it is
 * configured) and the rows that wait for the restart, for the caller's trail or log line.
 */
export function applyConsulValues(
  config: AimeatConfig,
  values: Record<string, string>,
  opts: { running?: boolean } = {},
): { applied: string[]; skipped: string[]; sealed: string[]; atRestart: string[]; changes: ConfigApplyResult['applied'] } {
  const changes: ConfigApplyResult['applied'] = [];
  const applied: string[] = [];
  const skipped: string[] = [];
  const sealed: string[] = [];
  const atRestart: string[] = [];
  for (const [dotPath, rawValue] of Object.entries(values)) {
    if (isSealed(config, dotPath)) { sealed.push(dotPath); continue; }
    const field = MUTABLE_CONFIG_MAP[dotPath];
    if (!field) { skipped.push(dotPath); continue; }
    try {
      const value = parseConfigValue(field, rawValue);
      const taken = opts.running ? acceptsWrite(field, value) : field.validate(value);
      if (!taken) { skipped.push(dotPath); continue; }
      const change = settingChange(field, readConfigField(config, field), value);
      if (opts.running && field.applies === 'restart') { atRestart.push(dotPath); changes.push(change); continue; }
      writeConfigField(config, field, value);
      applied.push(dotPath);
      changes.push(change);
      // eslint-disable-next-line aimeat/no-silent-catch -- not silent: the key is reported to the caller in the returned `skipped` list
    } catch { skipped.push(dotPath); }
  }
  // A rate limit that Consul changed reaches the running limiters (config-rate-limit-sync.ts), and a
  // log level the running logger.
  if (applied.length > 0) { syncRateLimitTiers(config); setLogLevel(config.logLevel); }
  return { applied, skipped, sealed, atRestart, changes };
}

/**
 * The Consul values a caller may import (POST /v1/admin/consul/import), and the ones held back: a
 * value that would make a tighten-only setting (`aiMayOnlyTighten`, config-strictness.ts) looser than
 * the node runs is held back for an AI credential, with the reason the Config page gives. The operator
 * in person is held back nothing. The boot load and the watch take no caller and do not ask this.
 */
export function consulValuesForCaller(
  caller: ReaderCredential | null | undefined, config: AimeatConfig, values: Record<string, string>,
): { values: Record<string, string>; heldBack: { path: string; reason: string }[] } {
  const kept: Record<string, string> = {};
  const heldBack: { path: string; reason: string }[] = [];
  for (const [dotPath, raw] of Object.entries(values)) {
    const field = MUTABLE_CONFIG_MAP[dotPath];
    if (field && tightenOnlyOf(dotPath)) {
      let next: unknown;
      // A value the setting does not read is left to applyConsulValues, which skips it.
      try { next = parseConfigValue(field, raw); } catch (err) { logger.debug('consul import: a value the setting does not read', { dotPath, error: String(err) }); next = undefined; }
      const refusal = next === undefined ? null : looseningRefusal(caller, dotPath, readConfigField(config, field), next);
      if (refusal) { heldBack.push({ path: dotPath, reason: refusal.message }); continue; }
    }
    kept[dotPath] = raw;
  }
  return { values: kept, heldBack };
}
