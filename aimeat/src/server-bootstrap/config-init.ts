/**
 * @file src/server-bootstrap/config-init.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Server bootstrap step that initializes storage, builds the config-provenance registry,
 *   layers in Consul and DB-persisted config overrides, and wires storage into the auth subsystems.
 *
 * @structure
 *   - ConfigInitResult: returned { storage, provenance, consulService }
 *   - initializeConfig(config, configSources?): creates storage, records provenance sources,
 *     applies Consul + DB overrides, loads and settles the hook bindings (and moves the ones that
 *     name an account by its bare name), and initializes revocation/session auth storage
 *
 * @version-history
 *   2026-12-30 — The limit of active spaces in a workspace is bound to the config (bindSpaceRoom).
 *   2026-12-26 — A value the node's mode gave is marked as such in the settings' provenance (consumer accounts phase 4).
 *   2026-12-26 — Security review portion 77: a hook binding that cannot be read makes a blocking hook
 *     refuse, and the bindings come from the one read of the rows (F-fb53750a7a); the process lease is
 *     written before the first once-only step (F-5b6f8e418d); the storage line prints the database
 *     address through maskDbUrl (F-71bbe41e9b).
 *   2026-12-24 — A team made earlier gets the record fields the team kit has got since (services/team/kit-fields.ts).
 *   2026-12-23 — A config file the start could not read is an entry on the Security page (services/config/file-incidents.ts; security review portion 50, F-a16d8ed388).
 *   2026-12-23 — The Consul watch brings the agents in line with the "Allow always" settings (services/ai-standing/node-switch.ts).
 *   2026-12-23 — The Consul watch leaves a setting saved on this node alone and starts from the values
 *     applied at start (services/config/consul-watch.ts); a Consul value the start does not take is
 *     named in the log (security review portion 45, F-eb7cb6faf8).
 *   2026-12-22 — After the node listens, EXCHANGE listings and contracts that name another account's
 *     product become one incident (services/exchange/offering-source-check.ts; security review portion
 *     36, F-7e38adabc2).
 *   2026-12-19 — Balance events are installed on the storage at boot (services/wallet/balance-events.ts).
 *   2026-11-26 — The Consul watch runs the operator-services sweep after a change (services/operator-services/sweep.ts).
 *   2026-11-19 — A stored `hooks.<name>.when_missing` row loads into the running config (services/hooks/when-missing.ts).
 *   2026-11-05 — A purchase plan the Consul watch applies gives the store place's default to the agents that have
 *     not had it (codebase analysis 2026-11-03, decision 8b of 2026-11-05).
 *   2026-11-04 — installRequestMemo prepares the storage for the request memo (services/request-memo.ts),
 *     after the file stores and before the perf-trace Proxy (codebase analysis 2026-11-03, item C2).
 *   2026-11-04 — The PostgreSQL pool reads storage.request_statement_ms from the config for a statement
 *     made while a request is answered (codebase analysis 2026-11-03, item C8). *   v1.12.0 — 2026-10-29 — installFileStores wraps the storage before the perf-trace Proxy: stored files
 *     keep their bytes in an S3 or Azure Blob store when one is set (services/file-store/).
 *   v1.11.1 — 2026-10-25 — The refresh cookie's migration window (auth.refresh_cookie_legacy_until) is
 *     set once at start when no source gave it (secaudit2026oct22, refresh-cookie-unprefixed-first-match).
 *   v1.11.0 — 2026-10-25 — The provenance registry is bound to the config (bindConfigProvenance), so
 *     the MCP admin config tools read and mark the same sources the admin Config API does. The Consul
 *     watch leaves a row that applies at the next start out of the running config and marks it waiting.
 *   v1.10.0 — 2026-10-18 — The default audience caps are settled once per node at start: a new node
 *     takes them, a node that ran before gets them offered on the Security page
 *     (services/classification/default-caps.ts, plan doc-mvdipuyqraas, L5.1).
 *   v1.9.0 — 2026-10-16 — The settings loadConfig() set aside become Security page incidents, and the
 *     incident of a setting accepted now closes (services/config-setting-incidents.ts; Jouni, decision
 *     2026-10-16).
 *   v1.8.1 — 2026-10-01 — The app audit log is bound to the config (bindAppAuditConfig), so it reads
 *     the operator's default limit.
 *   v1.8.0 — 2026-10-01 — Workspace spaces closed by the old filled schema are re-locked open at start
 *     (services/workspace-schema-relock.ts); an ambiguous one becomes a Security-page incident.
 *   v1.7.0 — 2026-09-26 — The app grants, personal access tokens and session rows of deleted accounts
 *     are settled once per node after the installs, under their own record
 *     (services/account-name/held-account-names.ts settleCredentialsAtStart), and join the same incident.
 *   v1.6.0 — 2026-09-26 — The revocation storage is filed under this node's id, as the session auth
 *     storage is, so a process that serves more than one node reads each node's own revoked tokens.
 *   v1.5.0 — 2026-09-26 — The cortexes and ecosystem apps of deleted accounts are settled once per node
 *     after the move (services/account-name/held-account-names.ts settleInstallsAtStart), and what they leave joins
 *     the same incident.
 *   v1.4.0 — 2026-09-26 — What the move to the full identity left for the operator becomes one
 *     incident on the Security page (services/account-name/held-account-names.ts openHeldNamesIncident).
 *   v1.3.0 — 2026-09-26 — After the settle, a binding stored as `id#<account name>` follows its
 *     action to the person's GHII (services/hooks/hooks-overview.ts moveAccountNameHookBindings), once per
 *     node (secaudit 2026-09: R3 row 5).
 *   v1.2.1 — 2026-09-26 — The comment at the settle says it runs once per node (security audit A8-3).
 *   v1.2.0 — 2026-09-26 — The stored hook bindings are settled once they are loaded
 *     (services/hooks/hooks-overview.ts settleStoredHookBindings): every reference names the one
 *     published action it was bound to, as a new binding does (security audit A8-3).
 *   v1.1.0 — 2026-08-18 — Report the DB rows the seal refused, by name. A sealed path that a
 *     previous operator had already written sits in the database forever, inert; without this line
 *     the only evidence of it is a value that quietly does not match the row.
 *     https://aimeat-pages.apps.aimeat.io/#org=fbb51de5-56d5-4143-9871-b998a1187655&ws=ws-mq664uyfz21&doc=doc-mv44mc35csxm
 *   v1.0.0 — 2026-07-13 — Header added; file pre-dates header standard
 */
import type { AimeatConfig, HookName } from '../config.js';
import { applyConfigOverrides } from '../config.js';
import { nodeModeVariables } from '../config/node-mode.js';
import { createStorage } from '../storage/storage-factory.js';
import { instrumentStorage } from '../services/telemetry/perf-trace.js';
import { installBalanceEvents } from '../services/wallet/balance-events.js';
import { installRequestMemo } from '../services/request/memo.js';
import { ConfigProvenance, bindConfigProvenance } from '../services/config/provenance.js';
import { ALL_CONFIG_MAP, ENV_TO_DOT_PATH } from '../services/config/schema.js';
import { createConsulConfigService, applyConsulValues } from '../services/config/consul-config.js';
import type { ConsulConfigService } from '../services/config/consul-config.js';
import { applyWatchedConsulValues } from '../services/config/consul-watch.js';
import { initRevocationStorage } from '../auth/jwt.js';
import { initSessionAuth } from '../auth/middleware.js';
import { settleStoredHookBindings, moveAccountNameHookBindings } from '../services/hooks/hooks-overview.js';
import { applyStoredWhenMissing } from '../services/hooks/when-missing.js';
import { loadStoredBinding } from '../services/config/unreadable-binding.js';
import { seenRows } from '../services/config/stored-rows.js';
import { startProcessLease } from '../services/process-lease.js';
import { maskDbUrl } from '../utils/db-url-mask.js';
import { openHeldNamesIncident, settleInstallsAtStart, settleCredentialsAtStart } from '../services/account-name/held-account-names.js';
import { settleWorkspaceSchemasAtStart } from '../services/workspace/operations/schema-relock.js';
import { addTeamKitFieldsAtStart } from '../services/team/kit-fields.js';
import { settleRefreshCookieWindowAtStart } from '../services/owner/session.js';
import { settleSettingIncidentsAtStart } from '../services/config/setting-incidents.js';
import { settleFileIncidentsAtStart } from '../services/config/file-incidents.js';
import { settleDefaultCapsAtStart } from '../services/classification/default-caps.js';
import { reportForgedOfferingsAtStart } from '../services/exchange/offering-source-check.js';
import { bindAppAuditConfig } from '../services/app-audit/audit-archive.js';
import { bindSpaceRoom } from '../services/place/space-room.js';
import { queueAfterListen } from './after-listen.js';
import type { Storage } from '../storage/interface.js';
import { installFileStores } from '../services/file-store/file-store-resolver.js';
import { logger } from '../utils/logger.js';
import { placeDefaultAfterSettings } from '../services/agent/place-agent-scopes.js';
import { operatorServicesAfterSettings } from '../services/operator-services/sweep.js';
import { standingAfterSettings } from '../services/ai-standing/node-switch.js';
import type { ConfigSources } from '../server.js';

export interface ConfigInitResult {
  storage: Storage;
  provenance: ConfigProvenance;
  consulService: ConsulConfigService | null;
}

/**
 * Initialize storage, build config provenance, apply Consul and DB overrides,
 * and wire storage into auth subsystems.
 */
export async function initializeConfig(
  config: AimeatConfig,
  configSources?: ConfigSources,
): Promise<ConfigInitResult> {
  // Storage — select based on config. Wrap in the perf-trace Proxy only when config.perfTrace is on
  // (env AIMEAT_PERF_TRACE=true, read via loadConfig like every other flag); a no-op otherwise.
  const database = await createStorage({
    provider: config.storageProvider,
    sqlitePath: config.sqlitePath,
    dbUrl: config.dbUrl ?? undefined,
  });
  // Stored files keep their bytes in an S3 or Azure Blob store when the operator or the file's owner
  // set one (services/file-store/). The wrapper reads the config on every file, so the overrides
  // applied below and later changes on the Config tab take effect without a restart.
  installFileStores(database, config);
  // The request memo (services/request/memo.ts): every write through this storage drops what the
  // request memoised, so only a storage prepared here is memoised at all.
  installRequestMemo(database);
  // Every write that moves a morsel balance fires the wallet domain for its account
  // (services/wallet/balance-events.ts), so an open balance follows a spend without asking again.
  installBalanceEvents(database);
  // PostgreSQL only: a statement made while a request is answered takes storage.request_statement_ms,
  // read on every connection it takes, so a change on the Config tab applies without a restart.
  const statementLimit = (database as { requestStatementLimit?: { ms: () => number } }).requestStatementLimit;
  if (statementLimit) statementLimit.ms = () => config.dbRequestStatementMs;
  const storage = instrumentStorage(database, config.perfTrace);
  const storageLabels: Record<string, string> = {
    memory: 'in-memory (data will not persist across restarts)',
    sqlite: `SQLite (${config.sqlitePath})`,
    'postgres-kysely': `PostgreSQL (${config.dbUrl ? maskDbUrl(config.dbUrl) : 'no URL'})`,
  };
  logger.info(`Using ${storageLabels[config.storageProvider] ?? config.storageProvider} storage`);

  // ── Config Provenance & DB Overrides ──
  // Build provenance registry tracking where each config value originated.
  // Then apply any DB-persisted overrides (skipped for in-memory storage).
  const provenance = new ConfigProvenance();
  provenance.initDefaults(Object.keys(ALL_CONFIG_MAP));
  // The MCP admin config tools hold the config and not this registry; they find it through the config.
  bindConfigProvenance(config, provenance);

  if (configSources) {
    // Accurate provenance from loadConfig() — distinguishes env/file/cli
    if (configSources.fileKeys.length > 0) provenance.markFile(configSources.fileKeys);
    if (configSources.envKeys.length > 0) provenance.markEnv(configSources.envKeys);
    if (configSources.cliKeys.length > 0) provenance.markEnv(configSources.cliKeys);
    if (configSources.fileName) {
      logger.info(`Config file: ${configSources.fileName}`);
    }
  } else {
    // Fallback: check process.env directly (backward compat for tests)
    const envOverrides: string[] = [];
    for (const [envVar, dotPath] of Object.entries(ENV_TO_DOT_PATH)) {
      if (process.env[envVar] !== undefined) envOverrides.push(dotPath);
    }
    if (envOverrides.length > 0) provenance.markEnv(envOverrides);
  }
  provenance.markMode(nodeModeVariables().map(v => ENV_TO_DOT_PATH[v]));

  // ── Consul KV Config ──
  // Load Consul values (priority: above file/env, below DB)
  const consulService = createConsulConfigService(config);
  if (consulService) {
    try {
      const consulValues = await consulService.loadAll();
      if (Object.keys(consulValues).length > 0) {
        const { applied, skipped } = applyConsulValues(config, consulValues);
        provenance.markConsul(applied);
        logger.info(`Applied ${applied.length} config value(s) from Consul KV`);
        if (skipped.length > 0) {
          logger.warn(`Skipped ${skipped.length} Consul value(s) this node does not take: ${skipped.join(', ')}`);
        }
      }

      // Start watching for live changes (Consul priority: below DB, above file): a setting saved on this
      // node keeps its value, every other one follows Consul (services/config/consul-watch.ts). The
      // values just applied are where the watch starts from.
      consulService.startWatching(async (changes) => {
        const applied = await applyWatchedConsulValues({ config, storage, provenance }, changes);
        // A purchase plan that arrived now gives the store place's default to the agents that have not
        // had it (services/agent/place-agent-scopes.ts; decision 8b of 2026-11-05). It logs its own failure.
        void placeDefaultAfterSettings(storage, config, applied);
        // An operator service Consul switched off or narrowed takes its agents with it; it logs its own failure.
        void operatorServicesAfterSettings({ storage, config }, applied);
        // A permission Consul stopped letting owners give to every AI leaves those agents; it logs its own failure.
        void standingAfterSettings({ storage, config }, applied);
      }, consulValues);
    } catch (err) {
      logger.warn(`Consul config load failed: ${(err as Error).message}`);
    }
  }

  // Apply DB overrides (highest precedence — applied after env/file/consul, and NOT above the
  // paths this node's host sealed: services/config/sealing.ts).
  const { applied: dbApplied, skipped: dbSkipped, sealed: dbSealed } = await applyConfigOverrides(config, storage, provenance);
  if (config.sealedConfigKeys.length > 0) {
    logger.info(`${config.sealedConfigKeys.length} setting(s) sealed by this node's host: ${config.sealedConfigKeys.join(', ')}`);
  }
  if (dbApplied.length > 0) {
    logger.info(`Applied ${dbApplied.length} config override(s) from database: ${dbApplied.join(', ')}`);
  }
  if (dbSealed.length > 0) {
    logger.warn(`Ignored ${dbSealed.length} database config value(s) on sealed path(s): ${dbSealed.join(', ')}`);
  }
  if (dbSkipped.length > 0) {
    logger.warn(`Skipped ${dbSkipped.length} invalid DB config value(s): ${dbSkipped.join(', ')}`);
  }

  // This process writes its lease before the first once-only step, so a step's claim names it and the
  // next start sees when it ended (services/once-only-step.ts). After the overrides: node.processes is
  // one of them. background-jobs.ts asks again and gets the same lease. A failed write is logged there.
  await startProcessLease(storage, config);

  // ── Load persisted extension hooks from DB ──
  // From the rows applyConfigOverrides read above, never a read of its own: a second read that failed
  // would start the node without its blocking hooks.
  let hooksLoaded = 0;
  for (const [key, value] of seenRows(config)) {
    if (!key.startsWith('hooks.')) continue;
    // A blocking hook's choice for a missing action sits beside its binding (services/hooks/when-missing.ts).
    if (applyStoredWhenMissing(config, key, value)) continue;
    const hookName = key.slice(6) as HookName;
    // A binding that cannot be read makes a blocking hook refuse (services/config/unreadable-binding.ts).
    if (Object.hasOwn(config.extensionHooks, hookName) && loadStoredBinding(config, hookName, value)) hooksLoaded++;
  }
  if (hooksLoaded > 0) logger.info(`Loaded ${hooksLoaded} persisted extension hook(s) from database`);

  // A hook binds only an action that is already published, stored as its id#provider. A stored
  // bare id is brought to that form here, once per node, before anything can call a hook: pinned when
  // one provider publishes it, taken off its moment when nobody does. Reads nothing when there is
  // nothing to settle.
  await settleStoredHookBindings(config, storage);
  // A binding that names an action by the bare account name of the person who published it
  // (`id#name`) follows the action to the person's GHII, where the deploy migration moved it when
  // the store opened above. Once per node; reads nothing when no binding has that form.
  await moveAccountNameHookBindings(config, storage);
  // The cortexes and ecosystem apps of deleted accounts, once per node, after the move: what no account
  // holds goes as an account deletion takes it, and every token of such an app stops with its record;
  // what is older than the account holding its name now is recorded for the operator.
  await settleInstallsAtStart(config, storage);
  // Their app grants, personal access tokens and session rows, once per node under a record of its
  // own: what no account holds goes as an account deletion takes it; a grant or token older than the
  // account holding its name now is recorded for the operator, and its tokens stay refused.
  await settleCredentialsAtStart(storage);
  // What the move to the full identity and the steps above could not place on positive evidence
  // becomes one incident on the operator's Security page, with every binding it leaves naming nothing.
  // Once per record; the node starts whatever the store answers.
  await openHeldNamesIncident(config, storage);
  // Workspace spaces locked with the schema createWorkspace filled before aimeat-organism 1.4.1 admit
  // no field under the strict lock: that exact schema is re-locked open, anything else that says
  // open and admits nothing goes to the Security page. Every start; a re-locked space is not seen again.
  await settleWorkspaceSchemasAtStart(config, storage);
  // A team made earlier gets the record fields the team kit has got since (services/team/kit-fields.ts).
  await addTeamKitFieldsAtStart(storage);
  // A setting whose value loadConfig() did not accept runs its default and gets one incident on the
  // Security page; the incident of a setting accepted now closes. Every start; never stops it.
  if (configSources?.settingFallbacks) await settleSettingIncidentsAtStart(storage, config, configSources.settingFallbacks);
  // The same for a config file that could not be read, named with --config or found in the working folder.
  if (configSources?.unreadFiles) await settleFileIncidentsAtStart(storage, config, configSources.unreadFiles);
  // The default audience caps of the classifications (plan doc-mvdipuyqraas, L5.1), once per node and
  // before any request: a node with no stored policy and no account is new and takes them; a node that
  // ran before keeps what it has, and each cap waits for the operator on the Security page. Before the
  // anonymous identity is made (service-init.ts), so that account is not taken as evidence. Never throws.
  await settleDefaultCapsAtStart(config, storage);
  // EXCHANGE listings and contracts that name another account's product become one incident on the
  // Security page. It reads every listing and contract, so it runs once the node listens. Every start.
  queueAfterListen('forged offerings', () => reportForgedOfferingsAtStart(storage, config));
  // The app audit log reads the operator's default limit from this config object, live.
  bindAppAuditConfig(config);
  // The write guard of a workspace's manifest reads the limit of active spaces from it, live.
  bindSpaceRoom(config);
  // The last day an https node reads the old refresh cookie name, set once when no source gave it,
  // so a restart does not move it (services/owner/session.ts). Never throws.
  await settleRefreshCookieWindowAtStart(config, storage);

  // Wire storage into token revocation system for persistent revocation, and into the session-aware
  // auth middleware (+ config for PAT browser cookies). Both are filed under this node's id and read
  // for the node the code runs as (auth/node-auth.ts); a production process serves one node.
  initRevocationStorage(storage, config.nodeId);
  initSessionAuth(storage, config);

  return { storage, provenance, consulService };
}
