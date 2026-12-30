/**
 * @file config.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Central AimeatConfig type and loadConfig() entry point. Reads
 *   env vars + optional file source + CLI overrides into a single config
 *   object consumed by every module. Also defines OperatorConfig (privacy
 *   policy fields rendered into /v1/privacy) and helpers missingOperatorConfig
 *   / operatorTypeLabel used by the portal router to fail loud when the
 *   operator has not identified themselves.
 * @structure
 *   - AimeatConfig (interface)
 *   - OperatorConfig (interface) + OperatorType (union)
 *   - LoadConfigOptions / LoadConfigResult
 *   - loadConfig() (function)
 *   - missingOperatorConfig() / operatorTypeLabel() (helpers)
 * @version-history
 *   2026-12-30 — updateCheckDefaults() gets the settings the start set aside (security review portion 97).
 *   2026-12-30 — workspaceActiveSpacesMax (AIMEAT_WORKSPACE_ACTIVE_SPACES_MAX, default 500; Jouni, 2026-12-30).
 *   2026-12-26 — homeViewDefaults(): the view new accounts start with (config/home-view.ts; Jouni, 2026-12-26).
 *   2026-12-27 — accountLimitDefaults(): the message limits and the shared quota of one account (config/account-limits.ts; consumer accounts phase 5).
 *   2026-12-26 — structureLockDefaults(): AIMEAT_STRUCTURE_LOCK_MAX_KB, _LOCKS_MAX_PER_ORGANISM and _LOCKS_QUOTA_MB (config/structure-locks.ts).
 *   2026-12-26 — nodeMode (AIMEAT_NODE_MODE), whose defaults are applied after the start check; protectAccountNames (consumer accounts phase 4).
 *   2026-12-26 — memoryArchivedQuotaMb (AIMEAT_MEMORY_ARCHIVED_QUOTA_MB, default 0: no limit; Jouni, 2026-12-26).
 *   2026-12-25 — extensionMaxPayMorsels is gone: a manifest's payMorsels above 0 is refused, so nothing read it.
 *   2026-12-25 — cortexMaxInstalled and extensionMaxInstalled default to -1: the node-wide limits grow with the accounts; 0 still refuses every new install (Jouni, 2026-12-25).
 *   2026-12-24 — An empty variable that the start drops no longer counts as set, so a limit it names follows
 *     rate_limits.global (security review, item 50.2; Jouni, 2026-12-24).
 *   2026-12-24 — homeComputersFolders (AIMEAT_HOME_COMPUTERS_FOLDERS, default on), homeComputersTransferDailyMb (AIMEAT_HOME_COMPUTERS_TRANSFER_DAILY_MB, default 2048) and sharedFoldersDir (AIMEAT_SHARED_FOLDERS_DIR, set by the Desktop app).
 *   2026-12-24 — homeComputersAccountAccess (AIMEAT_HOME_COMPUTERS_ACCOUNT_ACCESS, default on).
 *   2026-12-26 — homeComputersMaxPerAccount defaults to 50 (Jouni, 2026-12-26); 0 is still no limit.
 *   2026-12-24 — homeComputersEnabled (AIMEAT_HOME_COMPUTERS_ENABLED, default on) and homeComputersMaxPerAccount (AIMEAT_HOME_COMPUTERS_MAX_PER_ACCOUNT, default 0, no limit).
 *   2026-12-24 — ftnProviderLevels (AIMEAT_FTN_PROVIDER_LEVELS, empty) and ftnTestProvider (AIMEAT_FTN_TEST_PROVIDER, off).
 *   2026-12-24 — disputeOpenDays (AIMEAT_DISPUTE_OPEN_DAYS, default 30).
 *   2026-12-24 — finvoiceSharedAccountConfirmedOnly (AIMEAT_FINVOICE_SHARED_ACCOUNT_CONFIRMED_ONLY, off).
 *   2026-12-23 — Every list setting is read by textList (config/list-text.ts): comma-separated, or the JSON
 *     array an earlier export wrote. AIMEAT_FEDERATION_DEFAULT_SCOPES trims its words, and
 *     AIMEAT_AGENT_SYSTEM_PRINCIPLES that is no JSON no longer stops the start (security review portion 50, C1, C6).
 *   2026-12-23 — chatMaxMessageKb (AIMEAT_CHAT_MAX_MESSAGE_KB, 512, 0 = no limit).
 *   2026-12-22 — capabilityLogRetentionDays (AIMEAT_CAPABILITY_LOG_RETENTION_DAYS, 365) with the nightly job that acts on it.
 *   2026-12-22 — The two storage overage prices in morsels are removed (services/quota/quota.ts; Jouni, 2026-12-22).
 *   2026-12-21 — extensionMaxInstalled defaults to 500 and maxExtensionsPerOwner to 100: package installs count against them now.
 *   2026-12-21 — appOriginSignInRefuse is on unless AIMEAT_APP_ORIGIN_SIGN_IN_REFUSE is 'false'.
 *   2026-12-17 — usageWatchDefaults(): the usage watch and the address precision (config/usage-watch.ts).
 *   2026-12-23 — federationPartnerTagNetworks from AIMEAT_FEDERATION_PARTNER_TAG_NETWORKS (security review portion 47).
 *   2026-12-15 — federationUnvouchedNetworkTier from AIMEAT_FEDERATION_UNVOUCHED_NETWORK_TIER (federation phase 5.5).
 *   2026-12-10 — Thirteen AIMEAT_RL_* usage limits (config/usage-limits.ts): emailed invitations, email
 *     lookups, mail and message sends, invitation codes, contact handles, company routes, invitation
 *     acceptance, sign-in, sign-in links, account recovery and workspace writes. Defaults unchanged.
 *   2026-12-08 — AIMEAT_APP_SPACE_ORGANISM_QUOTA_MB (10 240): what an organism's apps hold together.
 *   2026-12-08 — AIMEAT_APP_CUSTODY_ACCOUNT (empty), AIMEAT_APP_TRANSFER_OFFER_DAYS (14), AIMEAT_APP_LEGAL_RECORDS (keep): moving an app.
 *   2026-12-11 — supportUpstreamDefaults(): AIMEAT_SUPPORT_UPSTREAM_URL, _NODE_ID, _PUBLIC_KEY and _INVITE (default none).
 *   2026-12-08 — AIMEAT_APP_SPACE_MAX_ROWS (100 000), AIMEAT_APP_SPACE_ROWS_PER_MINUTE (30): the rows of an app space.
 *   2026-12-08 — AIMEAT_APP_SPACE_QUOTA_MB (2048), AIMEAT_APP_SPACE_MAX_KEYS (10 000), AIMEAT_APP_SPACE_OWNER_QUOTA_MB (10 240): an app's own space.
 *   2026-12-05 — loadCompanyPublicConfig(): AIMEAT_COMPANY_PUBLIC, _BOOKING, _BOOKING_HOLD_MINUTES, _BOOKING_CONTACT_DAYS (both switches off by default).
 *   2026-12-05 — mcpEnterpriseManagedAuth (AIMEAT_MCP_ENTERPRISE_MANAGED_AUTH; default false).
 *   2026-12-05 — approvedClients, approvedClientList (AIMEAT_AGENT_APPROVED_CLIENTS, default false; AIMEAT_AGENT_APPROVED_CLIENT_LIST, default empty).
 *   2026-12-04 — seedExamplePackages (AIMEAT_SEED_EXAMPLE_PACKAGES; default true).
 *   2026-12-03 — packageRepositoryUrl, packageRepositoryNodeId and packageRepositoryPublicKey (AIMEAT_PACKAGE_REPOSITORY_URL, _NODE_ID, _PUBLIC_KEY; default AIMEAT's repository).
 *   2026-11-26 — operatorServices (AIMEAT_OPERATOR_SERVICES, default none; config/operator-services.ts).
 *   2026-12-03 — agentPolicyLevel, agentPolicyAlwaysAsk (AIMEAT_AGENT_POLICY_LEVEL, AIMEAT_AGENT_POLICY_ALWAYS_ASK):
 *     the node's floor for every organism's and workspace's agent policy.
 *   2026-11-20 — standingEnabled, standingMoney, standingDelete: what an owner may give every AI at once.
 *   2026-11-19 —The EUDIW boot refusal (assertEudiwNotHalfBuilt) is no longer called: holder binding, nonce and audience checks exist (config/eudiw-guard.ts).
 *   2026-11-14 — helpDefaults(): the settings of Ask someone who knows (config/help.ts, AIMEAT_HELP_*).
 *   2026-11-08 — memoryMaxArchivedKeysPerAgent (AIMEAT_MEMORY_MAX_ARCHIVED_KEYS, default 10000): archived memory keys get a ceiling of their own (secaudit2026nov08b round 15b).
 *   v1.40.0 — 2026-11-07 — microservicesCentralUrl (AIMEAT_MSC_CENTRAL_URL, default none): a Microservices Central the app-building guidance names (services/appdev/internal/microservices.ts).
 *   v1.39.0 — 2026-11-06 — extensionZipMaxFiles (AIMEAT_EXT_ZIP_MAX_FILES, default 1000): files one extension or cortex ZIP may hold (was a fixed 50 in upload-zip.ts).
 *   v1.38.0 — 2026-11-03 — mcpCapabilityUseApproval (AIMEAT_MCP_CAPABILITY_USE_APPROVAL, default operators; secaudit2026nov02d round 13b).
 *   v1.37.0 — 2026-11-01 — buildCode (AIMEAT_SITE_BUILD_CODE, config-site-contacts.ts): the store's build code for a place.
 *   v1.36.0 — 2026-10-29 — fileStoreDefaults() (config-file-store.ts): where stored files keep their bytes; the x402 lines move to config-x402.ts unchanged (max-file-lines).
 *   v1.35.0 -- 2026-10-27 -- The default profile comes from defaultSecurityProfile (config-private-host.ts): never local when AIMEAT_BIND_HOST is beyond this computer (secaudit2026oct26).
 *   v1.34.0 — 2026-10-25 — AIMEAT_PERSONAL_NODE_MAX_PER_OWNER, default 3, and nodeLimitsDefaults() (config-node-limits.ts) (secaudit2026oct22).
 *   v1.33.1 — 2026-10-25 — casdoorLinkDomains, entraLinkDomains and refreshCookieLegacyUntil read from the environment (secaudit2026oct22).
 *   v1.33.0 — 2026-10-25 — extensionLoadDefaults() (config-extension-load.ts): the operator's limits on extension load (secaudit2026oct22).
 *   v1.32.0 — 2026-10-25 — runtimeConfigFromEnv() and siteKvFromEnv() (config-runtime.ts): the usage meter, write tally, log level, proxy trust and key settings code read from process.env, and the site key-value pairs, which also take AIMEAT_SITE_KV as one JSON object.
 *   v1.31.0 — 2026-10-24 — The operator block is read by operatorFromEnv() (config-operator.ts, moved unchanged), with
 *     three settings for data processing agreements: AIMEAT_OPERATOR_DPO_CONTACT, _SIGNER_NAME, _SIGNER_ROLE.
 *   v1.30.0 — 2026-10-16 — A setting the node does not accept no longer refuses the start (except the few in REFUSE_ON_INVALID): loadConfig() sets it aside, builds the config on its default, logs one line per setting, drops it from the env/file/cli provenance and returns it as `settingFallbacks`, which the server records on the Security page (Jouni, decision 2026-10-16).
 *   v1.30.0 — 2026-10-16 — pagesDefaults(): pageHost (AIMEAT_PAGE_HOST), the host the HTML pages of workspaces are served from (config-pages.ts).
 *   v1.29.0 — 2026-10-16 — loadConfig() refuses to start on a setting the node does not accept and treats an empty number or fixed-set setting as unset (config-start-check.ts; QA audit D8-02, P6-03, D6-02); `checkSettings: false` for validate, init and config. The five settings no code read are removed: AIMEAT_CAPABILITY_PUBLISHERS, _MIN_PUBLISHER_TRUST, _PUBLISHER_ALLOWLIST, _LOG_RETENTION_DAYS and AIMEAT_PACKAGE_FEDERATION_AUTO_ACCEPT (QA audit D8-05). A config file may name a setting with no schema row by its variable name, and the load line counts what was applied and names what was skipped (QA audit D8-03). The Consul block moved to config-consul.ts (pure extraction).
 *   v1.28.1 — 2026-10-14 — otkGraceMs (AIMEAT_OTK_GRACE_MS) removed: the connectivity-key routes it timed are gone (feature-list audit row 202).
 *   v1.28.0 — 2026-10-12 — SHIPPED_DEFAULT_AGENT_SCOPES carries agent:read, the word of the owner's agent list.
 *   v1.27.0 — 2026-10-12 — aiProvenance comes from aiProvenanceFromEnv (config-ai-label.ts): from 4.0.0 a public node records provenance whatever AIMEAT_AI_PROVENANCE says (Core 2026-11 PROV-07).
 *   v1.26.0 — 2026-10-11 — The pacing pack (AIMEAT_PACING_PACK_MORSELS, _PRICE, _CURRENCY): pacing capacity the operator sells for money. The extensionMaxPayMorsels comment says the field it bounds is pacing now.
 *   v1.25.1 — 2026-10-10 —federationAudienceRequired comes from federationDefaults(), its default following the version (secaudit 2026-10-10 I22).
 *   v1.25.0 — 2026-10-09 — docsignDefaults() (config-docsign.ts); the AI-label posture moved to config-ai-label.ts unchanged.
 *   v1.24.0 — 2026-10-09 — turnDefaults(): the TURN settings, with turnSecret and turnTtlSeconds (config-turn.ts).
 *   v1.23.0 — 2026-10-08 — visibilityDefaults(): one switch per visibility layer (config-visibility.ts).
 *   v1.22.0 — 2026-10-06 — SHIPPED_DEFAULT_AGENT_SCOPES carries organism:read (secaudit 2026-10 last
 *     items, D4).
 *   v1.22.0 — 2026-10-20 — contentClassDefaults(): the content class switch and the ffprobe and
 *     ffmpeg paths (config-content-class.ts). The SMTP settings move to config-smtp.ts
 *     smtpDefaults(), unchanged (max-file-lines).
 *   v1.21.1 — 2026-10-06 — isPrivateHost moved to config-private-host.ts (max-file-lines), unchanged.
 *   v1.21.0 — 2026-10-02 — packagePeerCap (AIMEAT_PACKAGE_PEER_CAP, default 500).
 *   v1.20.0 — 2026-10-01 — appAuditKeepDefault (AIMEAT_APP_AUDIT_KEEP, default 0 = keep all).
 *   v1.19.0 — 2026-09-30 — updateCheckDefaults(): the npm version check (config-update-check.ts).
 *   2026-09-29 — siteLinks moves to siteLinksFromEnv() (config-site-contacts.ts) by pure extraction
 *     to stay under 800 lines; appBadge (AIMEAT_APP_BADGE) and the signageEnabled getter join.
 *   v1.18.0 — 2026-09-29 — dataAccessDefaults(): consent settings (a pure move) and classificationMode.
 *   v1.17.0 — 2026-09-29 — federationDefaults(): the four federation settings, config-federation.ts.
 *     The relay-claim default is `required` from 3.20.0; an explicit `optional` is still taken.
 *   v1.16.2 — 2026-09-28 — installSetPath and installSetSecretsPath from AIMEAT_INSTALL_SET and
 *     AIMEAT_INSTALL_SET_SECRETS (default none).
 *   v1.16.1 — 2026-09-28 — packageRepository from AIMEAT_PACKAGE_REPOSITORY (default off).
 *   v1.16.0 — 2026-09-28 — aiModelDefaults(): the node's AI key and model defaults, config-ai-models.ts. A pure move.
 *   v1.15.0 — 2026-09-24 — themesDefaults(): the operator's theme choices (Themes & Styles), config-themes.ts.
 *   v1.14.0 — 2026-09-19 — decideDefaults(): the decision provider (TARGET-080), config-decide.ts.
 *   v1.13.0 — 2026-09-18 — geoHeaders (AIMEAT_GEO_HEADERS): the reverse proxy tells this node where
 *     a request came from. Off by default, the same on every node: without such a proxy the headers
 *     would be the visitor's own. docs/visitor-geography.md
 *   v1.12.0 — 2026-09-05 — The six AI job settings (feat/ai-jobs, 2026-08-31) arrive with the merge
 *     and move straight out to config-ai-jobs.ts, spread in as aiJobDefaults(): the file was at 801
 *     lines with them inline. A pure move.
 *   v1.11.0 — 2026-09-05 — mcpSessionSweepMs (AIMEAT_MCP_SESSION_SWEEP_MS): how often the MCP idle
 *     sweep looks, 10 s shipped, pinned to 1 s by the E2E runner so the expiry proof waits 8 s not 18.
 *   v1.10.0 — 2026-08-28 — AIMEAT_SITE_STORE_URL and AIMEAT_SITE_INCUBATOR_URL join the site links;
 *     storeEnabled is derived from the first, so the front page's store block can gate on it.
 *   v1.9.0 — 2026-08-22 — AIMEAT_PROACTIVE_GUIDANCE, defaulting on: an operator opts out rather
 *     than in, because a node that never offers anything is the state this feature exists to end.
 *   v1.8.0 — 2026-08-18 — sealedConfigKeys: the settings whoever STARTED this node nominated as
 *     read-only, for a node one party runs on behalf of another. Empty on a self-hosted node and
 *     behaviour there is unchanged. Pure extraction of applyConfigOverrides to config-overrides.ts
 *     at the same time (max-file-lines), re-exported from here so no importer changes.
 *     https://aimeat-pages.apps.aimeat.io/#org=fbb51de5-56d5-4143-9871-b998a1187655&ws=ws-mq664uyfz21&doc=doc-mv44mc35csxm
 *   v1.0.0 -- pre-2026-05 -- Initial central config module
 *   v1.1.0 -- 2026-05-29 -- Add OperatorConfig section + helpers. Required for
 *     privacy policy template substitution per CLAUDE.md self-host architecture.
 *   v1.1.1 -- 2026-06-02 -- Raise default taskStallThresholdMinutes 30 -> 120 so
 *     long-running orchestrated tasks aren't falsely marked stalled.
 *   v1.2.0 -- 2026-07-10 -- Security posture: resolve securityProfile (local|public) + the
 *     allowPrivateEgress / aiProviderAllowlist knobs from env, normalise AIMEAT_ALLOW_PRIVATE_EGRESS
 *     for url-validator, add securityPostureWarnings() startup self-check. See security-development-dna.md.
 *   v1.5.1 -- 2026-08-01 -- Pure extraction: missingOperatorConfig / operatorTypeLabel moved to
 *     config-operator.ts (max-file-lines) and are re-exported here, so no importer changes.
 *   v1.7.0 -- 2026-08-11 -- appOriginEnabled follows the security profile when
 *     AIMEAT_APP_ORIGIN_ENABLED is unset (public node on, local node off). Audit H-24: an opt-in
 *     default meant a node that never met the flag served every app on its own session origin.
 *     parseSiteContacts moved to config-site-contacts.ts by pure extraction to stay under the
 *     800-line limit; it is called from the same place and behaves identically.
 *   v1.6.0 -- 2026-08-10 -- extensionMaxPayMorsels: a ceiling on the price an action may put on
 *     itself in its manifest. securityPostureWarnings moved to config-posture.ts by pure
 *     extraction when this file reached the 800-line limit; it is re-exported from here.
 *   v1.5.0 -- 2026-08-01 -- TARGET-058 Phase 3: AIMEAT_AI_LABEL_PUBLIC (strict|light|off, `off`
 *     refused + coerced to `strict` on a public node, reported by securityPostureWarnings) and
 *     AIMEAT_AI_SUPERVISORY_NAME/_URL (the AI market-surveillance authority, distinct from the
 *     operator block's data-protection authority).
 *   v1.4.0 -- 2026-08-01 -- AI provenance (TARGET-058): AIMEAT_AI_PROVENANCE + _DETAIL.
 *   v1.3.0 -- 2026-07-14 -- mcpCardCommerceTools: AIMEAT_MCP_CARD_COMMERCE_TOOLS inline|pointer
 *     for the MCP Server Card commerce_tools block (TARGET-034 phase D).
 */
import { deriveAppHost, derivePortfolioHost, deriveCoHost } from './config/hosts.js';
import { siteLinksFromEnv, buildCodeFromEnv } from './config/site-contacts.js';
import { parseOperatorServicesEnv } from './config/operator-services.js';
import { loadConnectionsConfig } from './config/load-connections.js';
import { loadCompanyPublicConfig } from './config/types-company-public.js';
import { securityDoorDefaults } from './config/security.js';
import { usageWatchDefaults } from './config/usage-watch.js';
import { moderationDefaults } from './config/moderation.js';
import { monitoringDefaults } from './config/monitoring.js';
import { accountLimitDefaults } from './config/account-limits.js';
import { aiJobDefaults } from './config/ai-jobs.js';
import { aiModelDefaults } from './config-ai-models.js';
import { decideDefaults } from './config/decide.js';
import { visibilityDefaults } from './config/visibility.js';
import { turnDefaults } from './config/turn.js';
import { pagesDefaults } from './config/pages.js';
import { helpDefaults } from './config/help.js';
import { nodeLimitsDefaults } from './config/node-limits.js';
import { fileStoreDefaults } from './config/file-store.js';
import { x402Defaults } from './config/x402.js';
import { aiLabelPublicFromEnv, aiProvenanceFromEnv } from './config/ai-label.js';
import { docsignDefaults } from './config/docsign.js';
import { appDomainsDefaults } from './config/app-domains.js';
import { dataAccessDefaults } from './config/data-access.js';
import { contentClassDefaults } from './config/content-class.js';
import { followMailServer, smtpDefaults } from './config/smtp.js';
import { updateCheckDefaults } from './config/update-check.js';
import { themesDefaults } from './config/themes.js';
import { homeViewDefaults } from './config/home-view.js';
import { federationDefaults } from './config/federation.js';
import { supportUpstreamDefaults } from './config/support-upstream.js';
import { structureLockDefaults } from './config/structure-locks.js';
import { accountSecurityDefaults } from './config/types-account-security.js';
import { mcpCapabilityUseApprovalFrom } from './config/types-agent-access.js';
import { seoDefaults } from './config/site-presence.js';
import { runtimeConfigFromEnv, siteKvFromEnv } from './config/runtime.js';
import { usageLimitSettingsFromEnv, usageLimitTiersFrom } from './config/usage-limits.js';
import { extensionLoadDefaults } from './config/extension-load.js';
import { loadFileSource, unreadConfigFiles } from './services/config/loader.js';
import { logger } from './utils/logger.js';
import { scopeCeiling, textList } from './config/list-text.js';
import { DEFAULT_PACKAGE_REPOSITORY } from './config/types-packages.js';
import { CONFIG_FIELDS, DOT_PATH_TO_ENV } from './services/config/schema.js';
import { sealedKeysFromEnv } from './services/config/sealing.js';

export type {
  ExtensionHooks,
  HookName,
  RateLimitTier,
  RoleMultipliers,
  RateLimitsConfig,
  NodeType,
  FederationRole,
  OperatorType,
  OperatorConfig,
  AimeatConfig,
} from './config-types.js';
export type { LoadConfigOptions, LoadConfigResult } from './config/load-types.js';
import type {
  AimeatConfig,
  NodeType,
  FederationRole,
} from './config-types.js';
import type { LoadConfigOptions, LoadConfigResult } from './config/load-types.js';

// isPrivateHost moved to config/private-host.ts when this file reached the line limit (2026-10-06).
import { defaultSecurityProfile } from './config/private-host.js';

// Moved to config/posture.ts when this file hit the line limit. Re-exported so the dozen
// modules that import it from here keep working; the move was not meant to be visible.
export { securityPostureWarnings } from './config/posture.js';
import { applyStartSettings, startSettingFallbacks, type StartSettingProblem } from './config/start-check.js';
import { consulDefaults } from './config/consul.js';
import { applyNodeMode, clearNodeMode, nodeModeOf } from './config/node-mode.js';

/**
 * The scopes an agent is approved with when nobody names any (AIMEAT_DEFAULT_AGENT_SCOPES unset).
 * organism:read is in it because the workspace read tools ask it since 2026-10-06; organism:write is
 * not, and comes with the "standard" consent preset the owner sees (Jouni 2026-10-06, D4).
 * agent:read is in it because the owner's agent list (GET /v1/agents, aimeat_agents_list) asks it from
 * 4.0.0 (ruling decision-4-0-0-siivouksen-23-avointa-p-t-st-suositusten-mukaan, item 11).
 * messages:send, storage:write: a person's own AI sends and attaches for them (Jouni 2026-10-17).
 */
export const SHIPPED_DEFAULT_AGENT_SCOPES = 'memory:read,memory:write,memory:delete,catalogue:read,organism:read,agent:read,messages:send,storage:write';

export function loadConfig(options?: LoadConfigOptions): LoadConfigResult {
  const { configPath, cliOverrides, checkSettings = true } = options ?? {};

  // What an earlier load in this process wrote for the node's mode is no setting of the operator's.
  clearNodeMode(process.env);

  // ── Source tracking for provenance ──
  const cliKeys: string[] = [];
  const envKeys: string[] = [];
  const fileKeys: string[] = [];

  // 1. Apply CLI overrides to process.env (highest non-DB priority)
  if (cliOverrides) {
    for (const [dotPath, value] of Object.entries(cliOverrides)) {
      const envVar = DOT_PATH_TO_ENV[dotPath];
      if (envVar) {
        process.env[envVar] = value;
        cliKeys.push(dotPath);
      }
    }
  }

  // 2. Track which env vars are already set (before file population)
  for (const field of CONFIG_FIELDS) {
    if (process.env[field.envVar] !== undefined && !cliKeys.includes(field.dotPath)) {
      envKeys.push(field.dotPath);
    }
  }

  // 3. Load file config and populate process.env for unset values
  const fileSource = loadFileSource(configPath);
  const unreadFiles = unreadConfigFiles(configPath, fileSource?.name ?? null);
  for (const f of unreadFiles) {
    logger.error(`[config] The config file ${f.path} is not used: ${f.problem}. The settings in it are not in force: the node uses the environment and its defaults instead`);
  }
  if (fileSource) {
    const unknown: string[] = [];
    for (const [dotPath, value] of Object.entries(fileSource.values)) {
      // A setting with no schema row is written under its variable name (aimeat init does that).
      const envVar = DOT_PATH_TO_ENV[dotPath] ?? (/^AIMEAT_[A-Z0-9_]+$/.test(dotPath) ? dotPath : undefined);
      if (!envVar) unknown.push(dotPath);
      else if (process.env[envVar] === undefined) { process.env[envVar] = value; fileKeys.push(dotPath); }
    }
    console.log(`[config] Loaded ${fileKeys.length} values from ${fileSource.name}${unknown.length ? `; skipped ${unknown.length} keys this node does not know: ${unknown.join(', ')}` : ''}`);
  }

  // ── Build config from process.env (now includes CLI + env + file layers) ──
  // A value the Config tab would refuse is set aside and the default runs (config/start-check.ts);
  // only the settings in REFUSE_ON_INVALID refuse the start.
  const setAside: StartSettingProblem[] = checkSettings ? applyStartSettings(process.env) : [];
  // The node's mode gives the settings nobody set, or whose value was set aside, another default.
  applyNodeMode(process.env);
  const nodeType = (process.env.AIMEAT_NODE_TYPE ?? 'full') as NodeType;
  if (!['full', 'relay', 'mirror', 'personal'].includes(nodeType)) {
    throw new Error(`Invalid AIMEAT_NODE_TYPE: ${nodeType}. Must be 'full', 'relay', 'mirror', or 'personal'.`);
  }
  const port = parseInt(process.env.AIMEAT_PORT ?? '40050', 10);

  // Rate limits — parse individual values, per-endpoint falls back to global
  const rlGlobal = Math.max(1, parseInt(process.env.AIMEAT_RL_GLOBAL ?? '300', 10));
  const rlAuth = Math.max(1, parseInt(process.env.AIMEAT_RL_AUTH ?? '20', 10));
  const rlWork = Math.max(1, parseInt(process.env.AIMEAT_RL_WORK ?? '60', 10));
  const rlMemory = Math.max(1, parseInt(process.env.AIMEAT_RL_MEMORY ?? '120', 10));
  const rlBoards = Math.max(1, parseInt(process.env.AIMEAT_RL_BOARDS ?? '60', 10));
  const rlOwners = Math.max(1, parseInt(process.env.AIMEAT_RL_OWNERS ?? String(rlGlobal), 10));
  const rlGhii = Math.max(1, parseInt(process.env.AIMEAT_RL_GHII ?? String(rlGlobal), 10));
  const rlFlags = Math.max(1, parseInt(process.env.AIMEAT_RL_FLAGS ?? String(rlGlobal), 10));
  const rlAppeals = Math.max(1, parseInt(process.env.AIMEAT_RL_APPEALS ?? String(rlGlobal), 10));
  const rlAdminSetup = Math.max(1, parseInt(process.env.AIMEAT_RL_ADMIN_SETUP ?? String(rlGlobal), 10));
  const rlFederation = Math.max(1, parseInt(process.env.AIMEAT_RL_FEDERATION ?? String(rlGlobal), 10));
  const rlCatalogue = Math.max(1, parseInt(process.env.AIMEAT_RL_CATALOGUE ?? String(rlGlobal), 10));
  const rlAuthChallenge = Math.max(1, parseInt(process.env.AIMEAT_RL_AUTH_CHALLENGE ?? String(rlGlobal), 10));
  // The agent door: an OPEN endpoint that sends email to a stranger's address. Its window is an
  // HOUR, not a second, and its default is deliberately small — a person's inbox is the thing
  // being protected. Raised only where a test needs to make more calls than a human ever would.
  const rlRegistrationInvites = Math.max(1, parseInt(process.env.AIMEAT_RL_REGISTRATION_INVITES ?? '5', 10));
  // The usage limits that were numbers in code until 2026-12-10 (config/usage-limits.ts): the settings
  // go on the config, and their tiers into rateLimits below.
  const usageLimitSettings = usageLimitSettingsFromEnv(process.env);
  // The home's monetising room. OFF unless an operator has checked that walking in lands somewhere.
  const homeRoomMonetise = process.env.AIMEAT_HOME_ROOM_MONETISE === 'true';
  const inactivityNudge = process.env.AIMEAT_INACTIVITY_NUDGE === 'true';

  // ── Security posture (localhost-flexible → public-strict) ──
  // The profile sets safe DEFAULTS; any explicit AIMEAT_* var overrides it. Full rationale + the
  // ten security invariants: docs/coding-guidelines/security-development-dna.md
  const resolvedBaseUrl = (process.env.AIMEAT_BASE_URL ?? `http://localhost:${port}`).replace(/\/+$/, '');
  const securityProfile: 'local' | 'public' =
    ['local', 'public'].includes(process.env.AIMEAT_SECURITY_PROFILE ?? '')
      ? (process.env.AIMEAT_SECURITY_PROFILE as 'local' | 'public')
      : defaultSecurityProfile(resolvedBaseUrl, nodeType, process.env.AIMEAT_BIND_HOST);
  const allowPrivateEgress = process.env.AIMEAT_ALLOW_PRIVATE_EGRESS !== undefined
    ? process.env.AIMEAT_ALLOW_PRIVATE_EGRESS === 'true'
    : securityProfile === 'local';
  // url-validator is a leaf util that reads AIMEAT_ALLOW_PRIVATE_EGRESS at call time (importing
  // config there would risk a cycle). Normalise the env to the resolved default so the profile
  // actually governs loopback egress even when the operator left the var unset.
  if (process.env.AIMEAT_ALLOW_PRIVATE_EGRESS === undefined) {
    process.env.AIMEAT_ALLOW_PRIVATE_EGRESS = String(allowPrivateEgress);
  }
  // Runnable app HTML must not execute on the origin that carries the user's session (H-2). The
  // redirect that moves it to `apps.<apex>` was opt-in, so a node whose operator never met the flag
  // ran every published app beside the SPA and the isolation existed only where someone had typed
  // it out. The profile decides instead: a node reachable from the internet isolates apps, a
  // localhost or personal node does not, having no wildcard DNS to redirect to. An explicit
  // AIMEAT_APP_ORIGIN_ENABLED still wins, which is why aimeat.io and the E2E suites are unmoved.
  // A public node that has not provisioned `apps.<domain>` (wildcard DNS + TLS, see
  // docs/internal/app-origin-deployment.md) sets it to false and keeps the old behaviour.
  const appOriginEnabled = process.env.AIMEAT_APP_ORIGIN_ENABLED !== undefined
    ? process.env.AIMEAT_APP_ORIGIN_ENABLED === 'true'
    : securityProfile === 'public';
  const aiProviderAllowlist = textList(process.env.AIMEAT_AI_PROVIDER_ALLOWLIST).map(s => s.toLowerCase());
  // AI provenance (TARGET-058): ON unless explicitly switched off, and _DETAIL governs what is
  // SERVED publicly, never what is stored. From 4.0.0 a public node cannot switch it off (PROV-07).
  const aiProvenance = aiProvenanceFromEnv(securityProfile);
  const aiProvenanceDetail: 'full' | 'minimal' = process.env.AIMEAT_AI_PROVENANCE_DETAIL === 'minimal' ? 'minimal' : 'full';
  // Visible-label posture: `off` is refused on a public node (config/ai-label.ts has the reasons).
  const aiLabelPublic = aiLabelPublicFromEnv(securityProfile);

  const config: AimeatConfig = {
    port,
    baseUrl: (process.env.AIMEAT_BASE_URL ?? `http://localhost:${port}`).replace(/\/+$/, ''),
    // App origin: explicit AIMEAT_APP_HOST wins; otherwise derive `apps.<apexHost>`
    // from the baseUrl. Left empty for host-less baseUrls (so nothing breaks in dev).
    appHost: (process.env.AIMEAT_APP_HOST ?? deriveAppHost(process.env.AIMEAT_BASE_URL ?? `http://localhost:${port}`)).trim().toLowerCase(),
    appOriginEnabled,
    // Visitor geography: read the place headers only when the operator says a proxy sets them.
    // The safe value is the same on localhost and on the public internet: off. docs/visitor-geography.md
    geoHeaders: process.env.AIMEAT_GEO_HEADERS === 'true',
    geoAttribution: (process.env.AIMEAT_GEO_ATTRIBUTION ?? '').trim().slice(0, 200),
    // Portfolio origin: explicit AIMEAT_PORTFOLIO_HOST wins; otherwise derive
    // `portfolio.<apexHost>` from the baseUrl (empty for host-less baseUrls).
    portfolioHost: (process.env.AIMEAT_PORTFOLIO_HOST ?? derivePortfolioHost(process.env.AIMEAT_BASE_URL ?? `http://localhost:${port}`)).trim().toLowerCase(),
    portfolioOriginEnabled: process.env.AIMEAT_PORTFOLIO_ORIGIN_ENABLED === 'true',
    // Company origin: {slug}.co.<apex>, same shape as the app origin.
    coHost: (process.env.AIMEAT_CO_HOST ?? deriveCoHost(process.env.AIMEAT_BASE_URL ?? `http://localhost:${port}`)).trim().toLowerCase(),
    coOriginEnabled: process.env.AIMEAT_CO_ORIGIN_ENABLED === 'true',
    ...pagesDefaults(),
    ...helpDefaults(),
    ...runtimeConfigFromEnv(),
    ...usageLimitSettings,
    ...nodeLimitsDefaults(),
    ...fileStoreDefaults(),
    nodeId: process.env.AIMEAT_NODE_ID ?? 'aimeat-local-001-dev',
    nodeType,
    nodeMode: nodeModeOf(process.env.AIMEAT_NODE_MODE),
    // Settings the party who STARTED this node nominated as read-only, for a node one party
    // runs on behalf of another. Empty on an ordinary self-hosted node, where every door then
    // behaves exactly as it did. Throws on an unknown path: services/config/sealing.ts says why.
    sealedConfigKeys: sealedKeysFromEnv(textList(process.env.AIMEAT_SEALED_CONFIG_KEYS).join(',')),
    dbUrl: process.env.DATABASE_URL ?? null,
    // Accept `postgres` / `postgresql` as aliases for `postgres-kysely` (the only Postgres
    // backend since the Prisma providers were removed). `mongodb` is passed through so the
    // storage factory can fail fast with migration guidance.
    storageProvider: (['postgres', 'postgresql'].includes(process.env.AIMEAT_STORAGE ?? '')
      ? 'postgres-kysely'
      : (process.env.AIMEAT_STORAGE ?? 'memory')) as 'memory' | 'sqlite' | 'postgres-kysely',
    sqlitePath: process.env.AIMEAT_SQLITE_PATH ?? './data/aimeat.db',
    adminPassword: process.env.AIMEAT_ADMIN_PASSWORD ?? null,
    devMode: process.env.AIMEAT_DEV_MODE === 'true',
    testMode: process.env.AIMEAT_TEST_MODE === 'true',
    anonymousMode: process.env.AIMEAT_ANONYMOUS === 'true',
    perfTrace: process.env.AIMEAT_PERF_TRACE === 'true',
    securityProfile,
    allowPrivateEgress,
    aiProviderAllowlist,
    aiProvenance,
    aiProvenanceDetail,
    aiLabelPublic,
    aiSupervisoryName: process.env.AIMEAT_AI_SUPERVISORY_NAME ?? '',
    aiSupervisoryUrl: process.env.AIMEAT_AI_SUPERVISORY_URL ?? '',
    // Code of Practice: from the env, never a constant — the signature is the OPERATOR's, and a
    // `true` in this file would have every node running this code claim one it never gave.
    aiCopSections: textList(process.env.AIMEAT_AI_COP_SECTIONS),
    aiCopSignedOn: (process.env.AIMEAT_AI_COP_SIGNED_ON ?? '').trim(),
    screenshotAutoCapture: process.env.AIMEAT_SCREENSHOT_AUTO === 'true',
    screenshotIntervalMin: parseInt(process.env.AIMEAT_SCREENSHOT_INTERVAL_MIN ?? '15', 10),
    screenshotSettleMs: parseInt(process.env.AIMEAT_SCREENSHOT_SETTLE_MS ?? '6000', 10),
    screenshotEgress: process.env.AIMEAT_SCREENSHOT_EGRESS ?? '',
    jwtTtlSeconds: parseInt(process.env.AIMEAT_JWT_TTL ?? '3600', 10),
    agentJwtTtlSeconds: parseInt(process.env.AIMEAT_AGENT_JWT_TTL ?? '7776000', 10), // 90 days
    ecoJwtTtlSeconds: parseInt(process.env.AIMEAT_ECO_JWT_TTL ?? '7776000', 10),     // 90 days
    agentV2TokenTtlSeconds: parseInt(process.env.AIMEAT_AGENT_V2_TOKEN_TTL ?? '3600', 10),      // 1 hour
    agentEnrolmentGrantTtlSeconds: parseInt(process.env.AIMEAT_AGENT_ENROLMENT_TTL ?? '600', 10), // 10 min
    accessTtlSeconds: parseInt(process.env.AIMEAT_ACCESS_TTL ?? '900', 10),          // 15 min
    refreshIdleDays: parseInt(process.env.AIMEAT_REFRESH_IDLE_DAYS ?? '30', 10),
    refreshAbsoluteDays: parseInt(process.env.AIMEAT_REFRESH_ABSOLUTE_DAYS ?? '90', 10),
    refreshGraceMs: parseInt(process.env.AIMEAT_REFRESH_GRACE_MS ?? '60000', 10),     // 60s
    refreshCookieLegacyUntil: process.env.AIMEAT_REFRESH_COOKIE_LEGACY_UNTIL ?? '',

    welcomeBonus: parseInt(process.env.AIMEAT_WELCOME_BONUS ?? '100', 10),
    dailyAllowance: parseInt(process.env.AIMEAT_DAILY_ALLOWANCE ?? '50', 10),
    dailyAllowanceCap: parseInt(process.env.AIMEAT_DAILY_ALLOWANCE_CAP ?? '500', 10),
    burnRate: parseFloat(process.env.AIMEAT_BURN_RATE ?? '0.10'),
    extendedFeaturesEnabled: process.env.AIMEAT_EXTENDED_FEATURES !== 'false',
    ...federationDefaults(),
    ...supportUpstreamDefaults(),
    memoryQuotaMb: parseInt(process.env.AIMEAT_MEMORY_QUOTA_MB ?? '10', 10),
    memoryMaxValueSizeKb: parseInt(process.env.AIMEAT_MEMORY_MAX_VALUE_SIZE_KB ?? '1024', 10),
    memoryMaxKeysPerAgent: parseInt(process.env.AIMEAT_MEMORY_MAX_KEYS ?? '1000', 10),
    // Ten times the key ceiling's default: archived content is finished work kept for reference, so
    // a principal may archive its whole live set ten times over before it is asked to clean up.
    memoryMaxArchivedKeysPerAgent: parseInt(process.env.AIMEAT_MEMORY_MAX_ARCHIVED_KEYS ?? '10000', 10),
    // Archived bytes are outside memoryQuotaMb; no limit of their own until an operator sets one (Jouni, 2026-12-26).
    memoryArchivedQuotaMb: parseInt(process.env.AIMEAT_MEMORY_ARCHIVED_QUOTA_MB ?? '0', 10),
    ...structureLockDefaults(),
    memoryDeleteGraceDays: parseInt(process.env.AIMEAT_MEMORY_DELETE_GRACE_DAYS ?? '7', 10),
    organismDecisionLogCap: parseInt(process.env.AIMEAT_ORGANISM_DECISION_LOG_CAP ?? '500', 10),
    organismDecisionArchiveMonths: Math.max(0, parseInt(process.env.AIMEAT_ORGANISM_DECISION_ARCHIVE_MONTHS ?? '72', 10) || 0),
    approvalsExportMaxRows: Math.max(1, parseInt(process.env.AIMEAT_APPROVALS_EXPORT_MAX_ROWS ?? '10000', 10) || 10000),
    appAuditKeepDefault: Math.max(0, parseInt(process.env.AIMEAT_APP_AUDIT_KEEP ?? '0', 10) || 0),
    appCustodyAccount: (process.env.AIMEAT_APP_CUSTODY_ACCOUNT ?? '').trim(),
    appTransferOfferDays: Math.max(1, parseInt(process.env.AIMEAT_APP_TRANSFER_OFFER_DAYS ?? '14', 10) || 14),
    appLegalRecords: (['keep', 'export-and-consent', 'operator-holds'] as const).find(m => m === process.env.AIMEAT_APP_LEGAL_RECORDS) ?? 'keep',
    workspaceMaxVersions: parseInt(process.env.AIMEAT_WS_MAX_VERSIONS ?? '20', 10),
    workspaceActiveSpacesMax: Math.max(1, parseInt(process.env.AIMEAT_WORKSPACE_ACTIVE_SPACES_MAX ?? '500', 10) || 500),
    wsRowsMaxPerWorkspace: parseInt(process.env.AIMEAT_WS_ROWS_MAX_PER_WORKSPACE ?? '50000', 10),
    wsRowsQuotaMb: parseInt(process.env.AIMEAT_WS_ROWS_QUOTA_MB ?? '100', 10),
    wsRowsMaxRowKb: parseInt(process.env.AIMEAT_WS_ROWS_MAX_ROW_KB ?? '256', 10),
    storageQuotaMb: parseInt(process.env.AIMEAT_STORAGE_QUOTA_MB ?? '100', 10),
    storageMaxFileSizeMb: parseInt(process.env.AIMEAT_STORAGE_MAX_FILE_SIZE_MB ?? '50', 10),
    tableFileMaxMb: parseInt(process.env.AIMEAT_TABLE_FILE_MAX_MB ?? '50', 10),
    tableFileMaxRows: parseInt(process.env.AIMEAT_TABLE_FILE_MAX_ROWS ?? '50000', 10),
    storageMaxChunkedFileSizeGb: parseInt(process.env.AIMEAT_STORAGE_MAX_CHUNKED_FILE_SIZE_GB ?? '5', 10),
    appSpaceQuotaMb: parseInt(process.env.AIMEAT_APP_SPACE_QUOTA_MB ?? '2048', 10),
    appSpaceMaxKeys: parseInt(process.env.AIMEAT_APP_SPACE_MAX_KEYS ?? '10000', 10),
    appSpaceOwnerQuotaMb: parseInt(process.env.AIMEAT_APP_SPACE_OWNER_QUOTA_MB ?? '10240', 10),
    appSpaceOrganismQuotaMb: parseInt(process.env.AIMEAT_APP_SPACE_ORGANISM_QUOTA_MB ?? '10240', 10),
    appSpaceMaxRows: parseInt(process.env.AIMEAT_APP_SPACE_MAX_ROWS ?? '100000', 10),
    appSpaceRowsPerMinute: parseInt(process.env.AIMEAT_APP_SPACE_ROWS_PER_MINUTE ?? '30', 10),
    sttMaxMb: parseInt(process.env.AIMEAT_STT_MAX_MB ?? '25', 10),
    sttMaxSeconds: parseInt(process.env.AIMEAT_STT_MAX_SECONDS ?? '600', 10),
    voiceMsgMaxSeconds: parseInt(process.env.AIMEAT_VOICE_MSG_MAX_SECONDS ?? '300', 10),
    chatMaxLiveThreads: parseInt(process.env.AIMEAT_CHAT_MAX_LIVE_THREADS ?? '50', 10),
    chatMaxMessageKb: parseInt(process.env.AIMEAT_CHAT_MAX_MESSAGE_KB ?? '512', 10),
    gooseBin: process.env.AIMEAT_GOOSE_BIN ?? '',
    goosePathRoot: process.env.AIMEAT_GOOSE_PATH_ROOT ?? '',
    gooseProviderApiKey: process.env.AIMEAT_GOOSE_PROVIDER_API_KEY ?? '',
    gooseProvider: process.env.AIMEAT_GOOSE_PROVIDER ?? '',
    gooseModel: process.env.AIMEAT_GOOSE_MODEL ?? '',
    gooseEnvPassthrough: textList(process.env.AIMEAT_GOOSE_ENV_PASSTHROUGH),
    // The node's AI key and model defaults (config-ai-models.ts, a pure move under the 800-line ceiling).
    ...aiModelDefaults(),
    screenshotOnDemandPerHour: parseInt(process.env.AIMEAT_SCREENSHOT_ONDEMAND_PER_HOUR ?? '20', 10),

    // AI jobs — a model call with a handle (config/ai-jobs.ts, a pure move under the 800-line ceiling).
    ...aiJobDefaults(),
    ...decideDefaults(),
    ...visibilityDefaults(),
    ...docsignDefaults(),
    ...appDomainsDefaults(),
    ...themesDefaults(),
    ...homeViewDefaults(),
    maxActionsPerAgent: parseInt(process.env.AIMEAT_MAX_ACTIONS_PER_AGENT ?? '20', 10),
    minTrustForPaidActions: parseInt(process.env.AIMEAT_MIN_TRUST_PAID_ACTIONS ?? '10', 10),
    appMaxSizeMb: parseInt(process.env.AIMEAT_APP_MAX_SIZE_MB ?? '5', 10),
    maxAppsPerAgent: parseInt(process.env.AIMEAT_MAX_APPS_PER_AGENT ?? '50', 10),
    appAssetProbe: process.env.AIMEAT_APP_ASSET_PROBE !== 'false',
    agentPortingFeeMorsels: parseInt(process.env.AIMEAT_AGENT_PORTING_FEE ?? '50', 10),
    maxOperatorMintPerDay: parseInt(process.env.AIMEAT_MAX_OPERATOR_MINT_PER_DAY ?? '10000', 10),
    boardPostBaseCost: parseInt(process.env.AIMEAT_BOARD_POST_BASE_COST ?? '5', 10),
    boardPostCostPerKb: parseInt(process.env.AIMEAT_BOARD_POST_COST_PER_KB ?? '2', 10),
    boardPublicPerOwnerMax: parseInt(process.env.AIMEAT_BOARD_PUBLIC_PER_OWNER_MAX ?? '10', 10),
    appAnnouncementBoardId: process.env.AIMEAT_APP_ANNOUNCEMENT_BOARD_ID ?? 'app-announcements',
    webhookMaxRetries: parseInt(process.env.AIMEAT_WEBHOOK_MAX_RETRIES ?? '5', 10),
    workQueueMaxPending: parseInt(process.env.AIMEAT_WORK_QUEUE_MAX_PENDING ?? '10', 10),
    disputeOpenDays: parseInt(process.env.AIMEAT_DISPUTE_OPEN_DAYS ?? '30', 10),
    indexNowKey: process.env.AIMEAT_INDEXNOW_KEY ?? null,
    extensionHooks: {
      pre_owner_registration: [],
      post_owner_registration: [],
      pre_agent_registration: [],
      post_agent_registration: [],
      owner_recovery: [],
      agent_rekey: [],
      pre_work_request: [],
      post_work_delivery: [],
      post_settlement: [],
      pre_board_post: [],
      pre_federation_peer: [],
      post_help_question: [],
      post_help_solved: [],
    },
    federationRole: (process.env.AIMEAT_FEDERATION_ROLE ?? 'standalone') as FederationRole,
    federationAuthPolicy: (process.env.AIMEAT_FEDERATION_AUTH_POLICY ?? 'disabled') as 'disabled' | 'all_peers' | 'specific_peers',
    federationDefaultScopes: textList(process.env.AIMEAT_FEDERATION_DEFAULT_SCOPES ?? 'memory:read,catalogue:read'),
    federationOpenJoin: process.env.AIMEAT_FEDERATION_OPEN_JOIN === 'true',
    federationMemberAccounts: process.env.AIMEAT_FEDERATION_MEMBER_ACCOUNTS === 'true',
    federationBookListed: process.env.AIMEAT_FEDERATION_BOOK_LISTED !== 'false',
    federationAvailabilityWindowDays: parseInt(process.env.AIMEAT_FEDERATION_AVAILABILITY_WINDOW_DAYS ?? '30', 10),
    federationAvailabilityPermanentThreshold: parseInt(process.env.AIMEAT_FEDERATION_AVAILABILITY_PERMANENT_THRESHOLD ?? '90', 10),
    federationAvailabilityMinSamples: parseInt(process.env.AIMEAT_FEDERATION_AVAILABILITY_MIN_SAMPLES ?? '288', 10),

    // Security limits
    registrationMode: (['open', 'oauth', 'invite', 'provisioned', 'closed'] as const).find(m => m === process.env.AIMEAT_REGISTRATION_MODE) ?? 'open',
    protectAccountNames: process.env.AIMEAT_PROTECT_ACCOUNT_NAMES === 'true',
    membersSeeEachOther: process.env.AIMEAT_MEMBERS_SEE_EACH_OTHER === 'true',
    loginRateLimitMax: parseInt(process.env.AIMEAT_LOGIN_RATE_LIMIT_MAX ?? '15', 10),
    loginRateLimitWindowMs: parseInt(process.env.AIMEAT_LOGIN_RATE_LIMIT_WINDOW_MS ?? '60000', 10),
    agentTokenRateLimitMax: parseInt(process.env.AIMEAT_AGENT_TOKEN_RATE_LIMIT_MAX ?? '600', 10),
    registrationRateLimitMax: parseInt(process.env.AIMEAT_REGISTRATION_RATE_LIMIT_MAX ?? '5', 10),
    registrationRateLimitWindowMs: parseInt(process.env.AIMEAT_REGISTRATION_RATE_LIMIT_WINDOW_MS ?? '60000', 10),
    adminAuthRateLimitMax: parseInt(process.env.AIMEAT_ADMIN_AUTH_RATE_LIMIT_MAX ?? '5', 10),
    adminAuthRateLimitWindowMs: parseInt(process.env.AIMEAT_ADMIN_AUTH_RATE_LIMIT_WINDOW_MS ?? '60000', 10),
    passwordLockoutAttempts: parseInt(process.env.AIMEAT_PASSWORD_LOCKOUT_ATTEMPTS ?? '5', 10),
    passwordLockoutMinutes: parseInt(process.env.AIMEAT_PASSWORD_LOCKOUT_MINUTES ?? '15', 10),
    jsonBodyLimitMb: parseInt(process.env.AIMEAT_JSON_BODY_LIMIT_MB ?? '5', 10),
    jsonBodyLimitLargeMb: parseInt(process.env.AIMEAT_JSON_BODY_LIMIT_LARGE_MB ?? '15', 10),
    genesisUrl: process.env.AIMEAT_GENESIS_URL ?? null,
    federationUnvouchedNetworkTier: (['member', 'visiting', 'contact'] as const).find(t => t === process.env.AIMEAT_FEDERATION_UNVOUCHED_NETWORK_TIER) ?? 'member',
    federationPartnerTagNetworks: textList(process.env.AIMEAT_FEDERATION_PARTNER_TAG_NETWORKS),
    ...dataAccessDefaults(),
    ...contentClassDefaults(),
    ...updateCheckDefaults(setAside),
    // Two-step sign-in, passkeys, and the key that encrypts what they store at rest. The relying
    // party id is derived from the address this node believes it has, which is why baseUrl goes in.
    ...accountSecurityDefaults(resolvedBaseUrl, (process.env.AIMEAT_SEO_SITE_NAME ?? 'AIMEAT').trim()),
    msmInstallRole: (process.env.AIMEAT_MSM_INSTALL_ROLE as 'operator' | 'owner') || 'owner',
    extInstallRole: (process.env.AIMEAT_EXT_INSTALL_ROLE as 'operator' | 'owner') || 'owner',
    // TEST ONLY: register a fake EUR/USD payment handler so the priced-raw-call money chain can be
    // E2E-proven without a real PSP. NEVER set in production (real money = the EE Stripe handler).
    testMoneyHandler: process.env.AIMEAT_TEST_MONEY_HANDLER === 'true',
    homeComputersEnabled: process.env.AIMEAT_HOME_COMPUTERS_ENABLED !== 'false',
    homeComputersAccountAccess: process.env.AIMEAT_HOME_COMPUTERS_ACCOUNT_ACCESS !== 'false',
    homeComputersFolders: process.env.AIMEAT_HOME_COMPUTERS_FOLDERS !== 'false',
    homeComputersTransferDailyMb: Math.max(0, parseInt(process.env.AIMEAT_HOME_COMPUTERS_TRANSFER_DAILY_MB ?? '2048', 10) || 0),
    sharedFoldersDir: process.env.AIMEAT_SHARED_FOLDERS_DIR?.trim() ?? '',
    homeComputersMaxPerAccount: Math.max(0, parseInt(process.env.AIMEAT_HOME_COMPUTERS_MAX_PER_ACCOUNT ?? '50', 10) || 0),
    personalNodesEnabled: process.env.AIMEAT_PERSONAL_NODES_ENABLED !== 'false',
    personalNodeMaxSlots: parseInt(process.env.AIMEAT_PERSONAL_NODE_MAX_SLOTS ?? '100', 10),
    personalNodeMaxPerOwner: parseInt(process.env.AIMEAT_PERSONAL_NODE_MAX_PER_OWNER ?? '3', 10),
    personalNodeMailboxQuotaMb: parseInt(process.env.AIMEAT_PERSONAL_MAILBOX_QUOTA_MB ?? '50', 10),
    personalNodeHeartbeatIntervalMs: parseInt(process.env.AIMEAT_PERSONAL_HEARTBEAT_MS ?? '30000', 10),
    personalNodeOfflineThresholdMs: parseInt(process.env.AIMEAT_PERSONAL_OFFLINE_MS ?? '300000', 10),
    personalNodeRequestTimeoutMs: parseInt(process.env.AIMEAT_PERSONAL_REQUEST_TIMEOUT_MS ?? '60000', 10),

    // Connector Forward Tunnel — one persistent WS per agent identity carrying
    // forward API calls + realtime reverse delivery. OPT-IN (off by default):
    // the Node connector client that drives it is Phase 3 (unbuilt), so a node
    // shouldn't expose an endpoint nothing uses yet. Flip the default to on once
    // the connector ships. aimeat.io enables it explicitly.
    connectTunnelEnabled: process.env.AIMEAT_CONNECT_TUNNEL_ENABLED === 'true',
    connectTunnelHeartbeatIntervalMs: parseInt(process.env.AIMEAT_CONNECT_TUNNEL_HEARTBEAT_MS ?? '30000', 10),
    connectTunnelOfflineThresholdMs: parseInt(process.env.AIMEAT_CONNECT_TUNNEL_OFFLINE_MS ?? '90000', 10),
    connectTunnelRequestTimeoutMs: parseInt(process.env.AIMEAT_CONNECT_TUNNEL_REQUEST_TIMEOUT_MS ?? '30000', 10),
    // 32 concurrent calls is far past anything measured (38 agents sending occasional JSON, the
    // daemon at 1.09% of a core idle) and far short of a runaway — the crew side has one on record
    // that made the same call 347 times.
    // The per-CALL ceiling on the bulk credential migration. The button chunks itself against
    // it, so this bounds one request rather than one person's fleet.
    agentMigrateMaxPerPress: parseInt(process.env.AIMEAT_AGENT_MIGRATE_MAX_PER_PRESS ?? '50', 10),
    connectTunnelMaxInflightPerIdentity: parseInt(process.env.AIMEAT_CONNECT_TUNNEL_MAX_INFLIGHT ?? '32', 10),
    // The largest answer one identity may put on a wire eleven others are waiting on. Defaults to
    // the same ceiling that already bounded a whole socket, so nothing that worked stops working.
    connectTunnelMaxResponseBytes: parseInt(process.env.AIMEAT_CONNECT_TUNNEL_MAX_RESPONSE_BYTES
      ?? String((parseInt(process.env.AIMEAT_JSON_BODY_LIMIT_LARGE_MB ?? '25', 10)) * 1024 * 1024), 10),
    crewTryTimeoutMs: parseInt(process.env.AIMEAT_CREW_TRY_TIMEOUT_MS ?? '300000', 10),
    ...smtpDefaults(),
    proactiveGuidanceEnabled: process.env.AIMEAT_PROACTIVE_GUIDANCE !== 'false',
    marketplaceEnabled: process.env.AIMEAT_MARKETPLACE_ENABLED !== 'false',
    marketplaceTransactionFeePercent: parseInt(process.env.AIMEAT_MARKETPLACE_TX_FEE_PERCENT ?? '5', 10),
    marketplaceFeeMode: process.env.AIMEAT_MARKETPLACE_FEE_MODE === 'burn' ? 'burn' : 'operator',
    operatorFeeAccount: process.env.AIMEAT_OPERATOR_FEE_ACCOUNT || null,
    commerceFeePercent: process.env.AIMEAT_COMMERCE_FEE_PERCENT
        ? parseInt(process.env.AIMEAT_COMMERCE_FEE_PERCENT, 10) : null,
    commerceEnabled: process.env.AIMEAT_COMMERCE_ENABLED !== 'false',
    commerceSessionTtlMinutes: parseInt(process.env.AIMEAT_COMMERCE_SESSION_TTL_MINUTES ?? '60', 10),
    // MCP Server Card commerce_tools block: 'inline' embeds the priced app-tool catalog in
    // /.well-known/mcp.json (richest single-fetch discovery, the spec's lean); 'pointer' keeps
    // the card lean and points at /v1/commerce/tools instead (TARGET-034 phase D).
    mcpCardCommerceTools: process.env.AIMEAT_MCP_CARD_COMMERCE_TOOLS === 'pointer' ? 'pointer' as const : 'inline' as const,
    // x402 stablecoin settlement (TARGET-042), config/x402.ts.
    ...x402Defaults(),
    // Web Bot Auth (RFC 9421): sign the node's outbound safeFetch traffic with the node Ed25519
    // key so peers/CDNs can verify AIMEAT's agent traffic against the key directory at
    // /.well-known/http-message-signatures-directory. OFF by default: it stamps identifying
    // Signature headers on EVERY outbound request (webhooks, federation, UCP profile fetches) —
    // linkability + a small risk of strict/legacy endpoints rejecting unknown headers. The key
    // DIRECTORY is always served; only outbound signing is gated.
    webBotAuthSign: process.env.AIMEAT_WEB_BOT_AUTH_SIGN === 'true',
    // The root's front page for browsers. 'demo' serves the static showroom (front-demo.html),
    // 'os' the static OS page (front-os.html), 'start' the "accelerate your AI" page
    // (front-start.html); anything else stays on the SPA landing, so a typo cannot take the
    // front page down.
    frontPage: (['demo', 'os', 'start'].includes(process.env.AIMEAT_FRONT_PAGE?.trim().toLowerCase() ?? '')
      ? process.env.AIMEAT_FRONT_PAGE!.trim().toLowerCase()
      : 'classic') as 'classic' | 'demo' | 'os' | 'start',
    // The "aimeat.io · publish your own app" badge on served apps. 'off' removes it node-wide;
    // anything else keeps it, so a typo cannot take the attribution off aimeat.io.
    appBadge: (process.env.AIMEAT_APP_BADGE?.trim().toLowerCase() === 'off' ? 'off' : 'aimeat') as 'aimeat' | 'off',
    // Content Signals Policy directive served in robots.txt (contentsignals.org). Left empty, it
    // pairs itself to AIMEAT_AI_TRAINING so the directive and the per-bot rules cannot contradict
    // each other; set it explicitly to override both. 'off' removes the directive.
    contentSignal: (process.env.AIMEAT_CONTENT_SIGNAL ?? '').trim(),
    // Whether the AI TRAINING crawlers (GPTBot, ClaudeBot, Google-Extended, Applebot-Extended,
    // meta-externalagent) are allowed. Separate from the search and retrieval bots, which are
    // always allowed: blocking those would make the node unfindable, while this one is a rights
    // decision. Denied by default because a personal node holds one person's data. aimeat.io runs
    // 'allow'. Anything other than the literal 'allow' denies.
    aiTraining: process.env.AIMEAT_AI_TRAINING?.trim().toLowerCase() === 'allow' ? 'allow' : 'deny',
    // Who this node says it is to a search engine or an unfurler, and whether it says it at all
    // (src/config/site-presence.ts).
    ...seoDefaults(),
    pushEnabled: process.env.AIMEAT_PUSH_ENABLED !== 'false',
    vapidPublicKey: process.env.AIMEAT_VAPID_PUBLIC_KEY ?? null,
    vapidPrivateKey: process.env.AIMEAT_VAPID_PRIVATE_KEY ?? null,
    vapidSubject: process.env.AIMEAT_VAPID_SUBJECT ?? 'mailto:admin@aimeat.example.com',
    pushNotifyTypes: textList(process.env.AIMEAT_PUSH_NOTIFY_TYPES ?? 'work_assignment,action_request'),
    pushCooldownMin: parseInt(process.env.AIMEAT_PUSH_COOLDOWN_MIN ?? '5', 10),
    pushMaxSubscriptionsPerNode: parseInt(process.env.AIMEAT_PUSH_MAX_SUBSCRIPTIONS_PER_NODE ?? '5', 10),
    pushMaxFailures: parseInt(process.env.AIMEAT_PUSH_MAX_FAILURES ?? '3', 10),
    emailRateLimitMin: parseInt(process.env.AIMEAT_EMAIL_RATE_LIMIT_MIN ?? '30', 10),
    outboundDailyLimit: parseInt(process.env.AIMEAT_OUTBOUND_DAILY_LIMIT ?? '200', 10),
    // The refusal log and the credential-door tarpit (src/config/security.ts).
    ...securityDoorDefaults(),
    // The usage watch and the address precision (src/config/usage-watch.ts).
    ...usageWatchDefaults(),
    finvoiceOperator: process.env.AIMEAT_FINVOICE_OPERATOR ?? '',
    finvoiceOperatorUrl: process.env.AIMEAT_FINVOICE_OPERATOR_URL ?? null,
    finvoiceOperatorApiKey: process.env.AIMEAT_FINVOICE_OPERATOR_KEY ?? null,
    finvoiceMaventaCompanyId: process.env.AIMEAT_FINVOICE_MAVENTA_COMPANY_ID ?? null,
    finvoiceMaventaVendorKey: process.env.AIMEAT_FINVOICE_MAVENTA_VENDOR_KEY ?? null,
    finvoiceSharedAccountConfirmedOnly: process.env.AIMEAT_FINVOICE_SHARED_ACCOUNT_CONFIRMED_ONLY === 'true',
    companyRegistryLookup: process.env.AIMEAT_COMPANY_REGISTRY_LOOKUP !== 'false',
    companyRegistryYtjUrl: process.env.AIMEAT_COMPANY_REGISTRY_YTJ_URL || 'https://avoindata.prh.fi/opendata-ytj-api/v3',
    companyRegistryViesUrl: process.env.AIMEAT_COMPANY_REGISTRY_VIES_URL || 'https://ec.europa.eu/taxation_customs/vies/rest-api',
    eudiwEnabled: process.env.AIMEAT_EUDIW_ENABLED === 'true',
    eudiwClientId: process.env.AIMEAT_EUDIW_CLIENT_ID ?? 'aimeat-verifier-001',
    eudiwRedirectUri: process.env.AIMEAT_EUDIW_REDIRECT_URI ?? '',
    ftnEnabled: process.env.AIMEAT_FTN_ENABLED === 'true',
    ftnProviderUrl: process.env.AIMEAT_FTN_PROVIDER_URL ?? 'https://tunnistautuminen.suomi.fi',
    ftnProviderLevels: process.env.AIMEAT_FTN_PROVIDER_LEVELS ?? '',
    ftnTestProvider: process.env.AIMEAT_FTN_TEST_PROVIDER === 'true',
    ftnClientId: process.env.AIMEAT_FTN_CLIENT_ID ?? '',
    ftnClientSecret: process.env.AIMEAT_FTN_CLIENT_SECRET ?? '',
    vcIssuerDid: process.env.AIMEAT_VC_ISSUER_DID ?? '',
    nonceTtlSeconds: parseInt(process.env.AIMEAT_NONCE_TTL_SECONDS ?? '300', 10),
    nationalEidPidClaim: process.env.AIMEAT_NATIONAL_EID_PID_CLAIM ?? 'personal_identity_code',
    googleOAuthEnabled: process.env.AIMEAT_GOOGLE_OAUTH_ENABLED === 'true',
    googleOAuthClientId: process.env.AIMEAT_GOOGLE_OAUTH_CLIENT_ID ?? '',
    googleOAuthClientSecret: process.env.AIMEAT_GOOGLE_OAUTH_CLIENT_SECRET ?? '',
    googleOAuthRedirectUri: process.env.AIMEAT_GOOGLE_OAUTH_REDIRECT_URI ?? '',
    casdoorOAuthEnabled: process.env.AIMEAT_CASDOOR_OAUTH_ENABLED === 'true',
    casdoorOAuthEndpoint: process.env.AIMEAT_CASDOOR_OAUTH_ENDPOINT ?? '',
    casdoorOAuthClientId: process.env.AIMEAT_CASDOOR_OAUTH_CLIENT_ID ?? '',
    casdoorOAuthClientSecret: process.env.AIMEAT_CASDOOR_OAUTH_CLIENT_SECRET ?? '',
    casdoorOAuthRedirectUri: process.env.AIMEAT_CASDOOR_OAUTH_REDIRECT_URI ?? '',
    casdoorLinkDomains: process.env.AIMEAT_CASDOOR_LINK_DOMAINS ?? '',
    entraOAuthEnabled: process.env.AIMEAT_ENTRA_OAUTH_ENABLED === 'true',
    entraOAuthTenant: process.env.AIMEAT_ENTRA_OAUTH_TENANT ?? 'common',
    entraAllowedTenants: textList(process.env.AIMEAT_ENTRA_ALLOWED_TENANTS).map(s => s.toLowerCase()),
    entraLinkDomains: process.env.AIMEAT_ENTRA_LINK_DOMAINS ?? '',
    entraOAuthClientId: process.env.AIMEAT_ENTRA_OAUTH_CLIENT_ID ?? '',
    entraOAuthClientSecret: process.env.AIMEAT_ENTRA_OAUTH_CLIENT_SECRET ?? '',
    entraOAuthRedirectUri: process.env.AIMEAT_ENTRA_OAUTH_REDIRECT_URI ?? '',
    // Enterprise SSO (BR-04). Opt-IN: the SAML/SCIM doors answer 503 until an operator (or the
    // env) turns the feature on; the admin connection-management routes work either way.
    ssoEnabled: process.env.AIMEAT_SSO_ENABLED === 'true',
    ssoConnectionsLocked: process.env.AIMEAT_SSO_CONNECTIONS_LOCKED === 'true',
    mcpEnterpriseManagedAuth: process.env.AIMEAT_MCP_ENTERPRISE_MANAGED_AUTH === 'true',
    ssoScimAgentList: process.env.AIMEAT_SSO_SCIM_AGENT_LIST === 'true',
    // The outbound connect registrations and the two stdio settings: config/load-connections.ts,
    // moved there verbatim when this file crossed 800 lines again.
    ...loadConnectionsConfig(),
    // A company's public facts and booking, all off unless switched on: config/types-company-public.ts.
    ...loadCompanyPublicConfig(),
    crossFederationEnabled: process.env.AIMEAT_CROSS_FEDERATION_ENABLED !== 'false',
    maxGenesisPeers: parseInt(process.env.AIMEAT_MAX_GENESIS_PEERS ?? '10', 10),
    genesisSyncIntervalHours: parseInt(process.env.AIMEAT_GENESIS_SYNC_INTERVAL_HOURS ?? '6', 10),
    syncMode: (process.env.AIMEAT_SYNC_MODE ?? 'hybrid') as 'bulk' | 'instant' | 'hybrid',
    syncIntervalHours: parseInt(process.env.AIMEAT_SYNC_INTERVAL_HOURS ?? '6', 10),
    syncBatchDelayMs: parseInt(process.env.AIMEAT_SYNC_BATCH_DELAY_MS ?? '5000', 10),
    replicationQueueTtlHours: parseInt(process.env.AIMEAT_REPLICATION_QUEUE_TTL_HOURS ?? '72', 10),
    maxConcurrentSyncs: parseInt(process.env.AIMEAT_MAX_CONCURRENT_SYNCS ?? '5', 10),
    federationTimeoutMs: parseInt(process.env.AIMEAT_FEDERATION_TIMEOUT_MS ?? '10000', 10),
    messageRetryIntervalMs: parseInt(process.env.AIMEAT_MESSAGE_RETRY_INTERVAL_MS ?? '60000', 10),
    messageRetryTtlHours: parseInt(process.env.AIMEAT_MESSAGE_RETRY_TTL_HOURS ?? '168', 10),
    genesisMemoryCache: process.env.AIMEAT_GENESIS_MEMORY_CACHE === 'true',
    genesisMemoryCacheTtlHours: parseInt(process.env.AIMEAT_GENESIS_MEMORY_CACHE_TTL_HOURS ?? '4', 10),
    cookieConsentEnabled: process.env.AIMEAT_COOKIE_CONSENT_ENABLED === 'true',
    cookieConsentCategories: textList(process.env.AIMEAT_COOKIE_CONSENT_CATEGORIES ?? 'necessary'),
    cookieConsentPolicyUrl: process.env.AIMEAT_COOKIE_CONSENT_POLICY_URL ?? null,
    realtimeEnabled: process.env.AIMEAT_REALTIME_ENABLED !== 'false',
    realtimeMaxRooms: parseInt(process.env.AIMEAT_REALTIME_MAX_ROOMS ?? '100', 10),
    realtimeMaxPeersPerRoom: parseInt(process.env.AIMEAT_REALTIME_MAX_PEERS_PER_ROOM ?? '20', 10),
    realtimeRoomIdleTimeoutMs: parseInt(process.env.AIMEAT_REALTIME_ROOM_IDLE_TIMEOUT_MS ?? '3600000', 10),
    realtimeMaxMessageSizeBytes: parseInt(process.env.AIMEAT_REALTIME_MAX_MESSAGE_SIZE ?? '16384', 10),
    realtimeRateLimitPerSecond: parseInt(process.env.AIMEAT_REALTIME_RATE_LIMIT ?? '50', 10),
    stunServers: textList(process.env.AIMEAT_STUN_SERVERS ?? 'stun:stun.l.google.com:19302'),
    ...turnDefaults(),
    echatAnonymous: process.env.AIMEAT_ECHAT_ANONYMOUS === 'true',
    siteEnabled: process.env.AIMEAT_SITE_ENABLED !== 'false',
    siteMaxTemplateSizeKb: parseInt(process.env.AIMEAT_SITE_MAX_TEMPLATE_SIZE_KB ?? '512', 10),
    siteCacheTtlSeconds: parseInt(process.env.AIMEAT_SITE_CACHE_TTL_SECONDS ?? '60', 10),
    siteKv: siteKvFromEnv(),
    siteLbEnabled: process.env.AIMEAT_SITE_LB_ENABLED === 'true',
    siteLbOriginUrl: process.env.AIMEAT_SITE_LB_ORIGIN_URL ?? null,
    siteLbSyncIntervalMin: parseInt(process.env.AIMEAT_SITE_LB_SYNC_INTERVAL_MIN ?? '30', 10),
    siteLbSyncOnStartup: process.env.AIMEAT_SITE_LB_SYNC_ON_STARTUP !== 'false',
    setupAllowedIps: textList(process.env.AIMEAT_SETUP_ALLOWED_IPS),
    ...moderationDefaults(),
    ...accountLimitDefaults(),
    ...monitoringDefaults(),

    // Scoped Agent Capabilities (REQ-006)
    defaultAgentScopes: textList(process.env.AIMEAT_DEFAULT_AGENT_SCOPES ?? SHIPPED_DEFAULT_AGENT_SCOPES),
    maxAgentScopes: scopeCeiling(process.env.AIMEAT_MAX_AGENT_SCOPES),
    // What an owner may give every one of their AIs at once (services/ai-standing/words.ts).
    standingEnabled: process.env.AIMEAT_STANDING_ENABLED !== 'false',
    standingMoney: process.env.AIMEAT_STANDING_MONEY === 'true',
    standingDelete: process.env.AIMEAT_STANDING_DELETE === 'true',
    operatorStopAll: process.env.AIMEAT_OPERATOR_STOP_ALL === 'true',
    // The node's floor for every organism's and workspace's agent policy (services/place/agent-policy.ts).
    agentPolicyLevel: /^L[1-5]$/.test((process.env.AIMEAT_AGENT_POLICY_LEVEL ?? '').trim()) ? (process.env.AIMEAT_AGENT_POLICY_LEVEL ?? '').trim() : '',
    agentPolicyAlwaysAsk: textList(process.env.AIMEAT_AGENT_POLICY_ALWAYS_ASK),
    // Same-owner device-auth auto-approval (Agent-Bundled Apps): a device-authorize call
    // authenticated as the SAME owner it registers for (owner session, or one of that owner's
    // agents — e.g. crew-forge spawning a deployed sibling) is approved without the manual
    // consent step. Cannot cross owners; an agent approver cannot grant scopes beyond its own
    // (no escalation); approvedBy is recorded. Public-safe default ON — set false to force
    // every registration through the manual consent page.
    sameOwnerAutoApprove: process.env.AIMEAT_SAME_OWNER_AUTO_APPROVE !== 'false',
    // The operator gives a person's connector its anchor and moves named agents onto their own key
    // (routes/admin/owner-connector.ts): off until whoever runs the node switches it on, for a node
    // whose operator also runs the person's connector (a place bought from the store).
    agentOperatorAnchors: process.env.AIMEAT_AGENT_OPERATOR_ANCHORS === 'true',
    // Agent mandates (services/mandate/): off until the operator switches them on, because a mandate
    // is a statement the node signs for people outside it. The longest validity is 365 days.
    agentMandates: process.env.AIMEAT_AGENT_MANDATES === 'true',
    agentMandateMaxDays: Math.min(3650, Math.max(1, parseInt(process.env.AIMEAT_AGENT_MANDATE_MAX_DAYS ?? '365', 10) || 365)),
    // The operator's list of approved AI programs (services/ai-tools-inventory/approved-clients.ts): off unless 'true'.
    approvedClients: process.env.AIMEAT_AGENT_APPROVED_CLIENTS === 'true',
    approvedClientList: textList(process.env.AIMEAT_AGENT_APPROVED_CLIENT_LIST).map(s => s.toLowerCase()),
    // The outside services the operator switched on for every account: a JSON list, none by default
    // (config/operator-services.ts). A refused value is logged and read as none.
    operatorServices: parseOperatorServicesEnv(process.env.AIMEAT_OPERATOR_SERVICES),
    // An app does not sign people in (middleware/app-origin-sign-in.ts): on unless 'false'
    // (decision-app-origin-sign-in-refusal-on-by-default-apps-and-the-store-, 2026-12-21).
    appOriginSignInRefuse: process.env.AIMEAT_APP_ORIGIN_SIGN_IN_REFUSE !== 'false',
    // MCP audit Phase 3 (F1): enforce per-agent scopes on the public /v1/mcp tool surface
    // (mirrors the REST requireScope gates). Default true — closes the least-privilege hole.
    // Set false for a warn-only rollout: tools are still registered, but would-be-filtered
    // tools are logged so you can measure impact before enforcing.
    mcpEnforceScopes: process.env.AIMEAT_MCP_ENFORCE_SCOPES !== 'false',
    mcpSessionIdleMinutes: Math.max(0.05, parseFloat(process.env.AIMEAT_MCP_SESSION_IDLE_MINUTES ?? '60') || 60),
    // How often that sweep looks. 10 s in production is plenty for a floor of 3 s; the E2E runner
    // pins 1 s so the expiry proof waits for the reap and not for the clock.
    mcpSessionSweepMs: Math.max(250, parseInt(process.env.AIMEAT_MCP_SESSION_SWEEP_MS ?? '10000', 10) || 10000),
    // A slow tools/call of a client that declares the MCP Tasks extension becomes a task after this
    // long (mcp/tasks-extension.ts). 0 answers every such call with a task at once.
    mcpTaskAfterMs: Math.min(600_000, Math.max(0, parseInt(process.env.AIMEAT_MCP_TASK_AFTER_MS ?? '10000', 10) || 0)),
    mcpCapabilityUseApproval: mcpCapabilityUseApprovalFrom(process.env.AIMEAT_MCP_CAPABILITY_USE_APPROVAL),

    // Ecosystem application (GEAI) scope bounds. Defaults lean read + deposit (ecosystem apps mostly
    // deposit refined data into owner areas). Events/capability scopes are deferred to later chunks.
    // knowledge:contribute dropped 2026-08-08 — nothing gates on it (see ECO_PRESETS).
    defaultEcoScopes: textList(process.env.AIMEAT_DEFAULT_ECO_SCOPES ?? 'memory:read,memory:write,organism:read'),
    maxEcoScopes: scopeCeiling(process.env.AIMEAT_MAX_ECO_SCOPES),

    // Node Extensions (Sandboxed)
    extensionsEnabled: process.env.AIMEAT_EXTENSIONS_ENABLED !== 'false',
    extensionMaxMemoryMb: parseInt(process.env.AIMEAT_EXT_MAX_MEMORY_MB ?? '64', 10),
    extensionTimeoutMs: parseInt(process.env.AIMEAT_EXT_TIMEOUT_MS ?? '5000', 10),
    extensionMaxApiCalls: parseInt(process.env.AIMEAT_EXT_MAX_API_CALLS ?? '500', 10),
    extensionMaxDebitPerCall: parseInt(process.env.AIMEAT_EXT_MAX_DEBIT ?? '100', 10),
    // Morsels burned per metered call when the capability declares no toll of its own. Morsels
    // replenish daily with a hard ceiling, so a non-zero value puts an absolute rate floor under
    // every capability — including money-priced ones, whose only other brake is the buyer's budget.
    // 0 (the default) keeps existing billing unchanged; raising it is an operator decision.
    pacingTollDefault: parseInt(process.env.AIMEAT_PACING_TOLL_DEFAULT ?? '0', 10),
    // Pacing capacity an operator sells for money (commerce/pacing-pack.ts); off while either is 0.
    pacingPackMorsels: parseInt(process.env.AIMEAT_PACING_PACK_MORSELS ?? '0', 10),
    pacingPackPrice: parseInt(process.env.AIMEAT_PACING_PACK_PRICE ?? '0', 10),
    pacingPackCurrency: process.env.AIMEAT_PACING_PACK_CURRENCY === 'USD' ? 'USD' : 'EUR',
    extensionMaxCodeSizeKb: parseInt(process.env.AIMEAT_EXT_MAX_CODE_SIZE_KB ?? '256', 10),
    extensionZipMaxFiles: parseInt(process.env.AIMEAT_EXT_ZIP_MAX_FILES ?? '1000', 10),
    // Named to app builders only (services/appdev/internal/microservices.ts); the node never calls it.
    microservicesCentralUrl: (process.env.AIMEAT_MSC_CENTRAL_URL ?? '').trim(),
    extensionMaxInstalled: parseInt(process.env.AIMEAT_EXT_MAX_INSTALLED ?? '-1', 10),
    maxExtensionsPerOwner: parseInt(process.env.AIMEAT_MAX_EXTENSIONS_PER_OWNER || '100', 10),
    ...extensionLoadDefaults(),

    // Prompt Calibrator
    calibratorEnabled: process.env.AIMEAT_CALIBRATOR_ENABLED !== 'false',

    // Cortex Extensions (Manifest-based)
    cortexEnabled: process.env.AIMEAT_CORTEX_ENABLED !== 'false',
    cortexMaxInstalled: parseInt(process.env.AIMEAT_CORTEX_MAX_INSTALLED ?? '-1', 10),
    cortexMaxLibSizeKb: parseInt(process.env.AIMEAT_CORTEX_MAX_LIB_SIZE_KB ?? '512', 10),

    // Packages & Templates
    packagesEnabled: process.env.AIMEAT_PACKAGES_ENABLED !== 'false',
    packageCreateRole: (process.env.AIMEAT_PACKAGE_CREATE_ROLE as 'operator' | 'owner') || 'owner',
    packageMaxSizeMb: parseInt(process.env.AIMEAT_PACKAGE_MAX_SIZE_MB ?? '50', 10),
    packageMaxComponents: parseInt(process.env.AIMEAT_PACKAGE_MAX_COMPONENTS ?? '20', 10),
    packageMaxPerAuthor: parseInt(process.env.AIMEAT_PACKAGE_MAX_PER_AUTHOR ?? '50', 10),
    templatesEnabled: process.env.AIMEAT_TEMPLATES_ENABLED !== 'false',
    templateReviewsEnabled: process.env.AIMEAT_TEMPLATE_REVIEWS_ENABLED !== 'false',
    templateDiscussionsEnabled: process.env.AIMEAT_TEMPLATE_DISCUSSIONS_ENABLED !== 'false',
    packageFederationEnabled: process.env.AIMEAT_PACKAGE_FEDERATION_ENABLED === 'true',
    packageRepository: process.env.AIMEAT_PACKAGE_REPOSITORY === 'true',
    packagePeerCap: parseInt(process.env.AIMEAT_PACKAGE_PEER_CAP ?? '500', 10),
    // The default repository of the Apps view (catalogue/default-repository.ts). An empty URL is none.
    packageRepositoryUrl: (process.env.AIMEAT_PACKAGE_REPOSITORY_URL ?? DEFAULT_PACKAGE_REPOSITORY.url).trim(),
    packageRepositoryNodeId: (process.env.AIMEAT_PACKAGE_REPOSITORY_NODE_ID || DEFAULT_PACKAGE_REPOSITORY.nodeId).trim(),
    packageRepositoryPublicKey: (process.env.AIMEAT_PACKAGE_REPOSITORY_PUBLIC_KEY || DEFAULT_PACKAGE_REPOSITORY.publicKey).trim(),
    seedExamplePackages: process.env.AIMEAT_SEED_EXAMPLE_PACKAGES !== 'false',
    installSetPath: process.env.AIMEAT_INSTALL_SET || null,
    installSetSecretsPath: process.env.AIMEAT_INSTALL_SET_SECRETS || null,

    // Portfolio
    portfolioEnabled: process.env.AIMEAT_PORTFOLIO !== 'false',
    portfolioMaxSizeKb: parseInt(process.env.AIMEAT_PORTFOLIO_MAX_SIZE_KB ?? '512', 10),
    portfolioMaxImages: parseInt(process.env.AIMEAT_PORTFOLIO_MAX_IMAGES ?? '20', 10),

    // CORS
    capabilityPublishing: (process.env.AIMEAT_CAPABILITY_PUBLISHING ?? 'disabled') as 'disabled' | 'self_only' | 'moderated' | 'open',
    capabilityWebhooks: (process.env.AIMEAT_CAPABILITY_WEBHOOKS ?? 'disabled') as 'disabled' | 'allowlist_only' | 'open',
    capabilityWebhookDomainAllowlist: textList(process.env.AIMEAT_CAPABILITY_WEBHOOK_DOMAIN_ALLOWLIST),
    // Count a capability's DIRECT calls (an app or agent calling POST /v1/ext/<name>/<action>) into its
    // stats as well as the proxy calls, which are always counted. Off by default: it is one write per
    // call on the node's hottest path, and a node that does not read the numbers should not pay for them.
    capabilityCallCounting: process.env.AIMEAT_CAPABILITY_CALL_COUNTING === 'true',
    capabilityLogRetentionDays: parseInt(process.env.AIMEAT_CAPABILITY_LOG_RETENTION_DAYS || '365', 10),

    // Agent Tasks (Phase 1)
    // Default 2h: orchestrated/multi-agent tasks (e.g. aimeat-app-conductor running
    // the full generator pipeline) can legitimately run quiet for long stretches; 30m
    // was too aggressive and falsely failed them. Override via env var if needed.
    taskStallThresholdMinutes: parseInt(process.env.AIMEAT_TASK_STALL_THRESHOLD_MINUTES ?? '120', 10),
    taskAutoArchive: process.env.AIMEAT_TASK_AUTO_ARCHIVE !== 'false',
    taskArchiveAfterHours: parseInt(process.env.AIMEAT_TASK_ARCHIVE_AFTER_HOURS ?? '24', 10),

    // Agent Directives (Phase 1)
    agentSystemPrinciples: textList(process.env.AIMEAT_AGENT_SYSTEM_PRINCIPLES || 'AIMEAT-first: prefer native systems, Log all significant actions'),
    agentMaxTokensPerTask: parseInt(process.env.AIMEAT_AGENT_MAX_TOKENS_PER_TASK || '100000', 10),
    agentMandatoryLogging: process.env.AIMEAT_AGENT_MANDATORY_LOGGING !== 'false',
    agentAimeatFirstEnabled: process.env.AIMEAT_AGENT_AIMEAT_FIRST !== 'false',

    corsAllowedOrigins: textList(process.env.AIMEAT_CORS_ALLOWED_ORIGINS ?? '*'),

    operator: operatorFromEnv(process.env),

    // Public-page links. Empty by design: the marketing pages point at apps that belong to
    // whoever runs the node, and a fresh clone must not advertise aimeat.io's apps or Jouni's
    // phone number. Each empty value hides its link, nav item or section.
    siteLinks: siteLinksFromEnv(),
    // The store section and every "get your own" door exist only when there is a store to reach.
    // A getter, not a value: the store address is editable at runtime from the admin Config tab,
    // and a boolean copied at boot would say "no store" for the rest of the process after an
    // operator typed one in.
    get storeEnabled(): boolean { return (this.siteLinks?.store ?? '').trim() !== ''; },
    // The front page's signage example exists only where the operator names a screen to show.
    get signageEnabled(): boolean { return (this.siteLinks?.signage ?? '').trim() !== ''; },

    ...consulDefaults(),

    rlGlobal,
    rlAuth,
    rlWork,
    rlMemory,
    rlBoards,
    rlOwners,
    rlGhii,
    rlFlags,
    rlAppeals,
    rlAdminSetup,
    rlFederation,
    rlCatalogue,
    rlAuthChallenge,

    homeRoomMonetise,
    buildCode: buildCodeFromEnv(),
    inactivityNudge,
    rateLimits: {
      global: { windowMs: 1_000, max: rlGlobal },
      auth: { windowMs: 1_000, max: rlAuth },
      work: { windowMs: 1_000, max: rlWork },
      memory: { windowMs: 1_000, max: rlMemory },
      boards: { windowMs: 1_000, max: rlBoards },
      owners: { windowMs: 1_000, max: rlOwners },
      ghii: { windowMs: 1_000, max: rlGhii },
      flags: { windowMs: 1_000, max: rlFlags },
      appeals: { windowMs: 1_000, max: rlAppeals },
      adminSetup: { windowMs: 1_000, max: rlAdminSetup },
      federation: { windowMs: 1_000, max: rlFederation },
      catalogue: { windowMs: 1_000, max: rlCatalogue },
      authChallenge: { windowMs: 1_000, max: rlAuthChallenge },
      registrationInvites: { windowMs: 3_600_000, max: rlRegistrationInvites },
      openrouter: { windowMs: 60_000, max: parseInt(process.env.AIMEAT_RL_OPENROUTER ?? '30', 10) },
      ...usageLimitTiersFrom(usageLimitSettings),
      roleMultipliers: { operator: 10, owner: 2, agent: 1, anonymous: 0.5 },
    },
  };

  followMailServer(config);
  const settingFallbacks = startSettingFallbacks(setAside, config);
  // A set-aside value runs the default, so its source is not the environment, the file or the flag.
  // Nor is that of an empty value the check above dropped: nobody set it (a rate limit then follows the global one).
  const kept = (dotPath: string) => !settingFallbacks.some(f => f.dotPath === dotPath) && process.env[DOT_PATH_TO_ENV[dotPath]] !== undefined;
  return {
    config, envKeys: envKeys.filter(kept), fileKeys: fileKeys.filter(kept), cliKeys: cliKeys.filter(kept),
    fileName: fileSource?.name ?? null, unreadFiles, settingFallbacks,
  };
}

// Pure extraction (2026-08-18, max-file-lines): applyConfigOverrides moved to config/overrides.ts
// so the sealed-path skip had room to be explained. Re-exported here so every existing importer
// is unaffected.
export { applyConfigOverrides } from './config/overrides.js';

// Pure extraction (2026-08-01, max-file-lines): the operator-identity helpers moved to
// config/operator.ts. Re-exported here so every existing `from './config.js'` importer is unaffected.
export { missingOperatorConfig, operatorTypeLabel } from './config/operator.js';
import { operatorFromEnv } from './config/operator.js';
