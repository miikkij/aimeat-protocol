/**
 * @file src/config-types.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description AimeatConfig and its supporting type/interface declarations
 *   (ExtensionHooks, RateLimits, OperatorConfig).
 *   Extracted from config.ts to satisfy max-file-lines; config.ts re-exports
 *   every symbol so no consumer import changes.
 * @version-history
 *   2026-12-26 — StructureLockConfig mixed in (config/structure-locks.ts): the room of schema locks.
 *   2026-12-26 — memoryArchivedQuotaMb (Jouni, 2026-12-26).
 *   2026-12-25 — extensionMaxPayMorsels is gone: a manifest's payMorsels above 0 is refused, so nothing read it.
 *   2026-12-25 — complianceReportRetentionDays (security review, item 52.3; Jouni, 2026-12-24).
 *   2026-12-24 — ftnProviderLevels and ftnTestProvider (Jouni, 2026-12-24).
 *   2026-12-24 — disputeOpenDays (Jouni, 2026-12-24).
 *   2026-12-24 — finvoiceSharedAccountConfirmedOnly (Jouni, 2026-12-24).
 *   2026-12-23 — microservicesCentralUrl's comment says when the node contacts a Central.
 *   2026-12-23 — kycListMaxAgeDays (security review portion 44).
 *   2026-12-22 — The two storage overage prices in morsels are removed (Jouni, 2026-12-22).
 *   2026-12-17 — UsageWatchConfig mixed in (config/usage-watch.ts).
 *   2026-12-13 — The federation role, sign-in, member account, open join, book, audience and
 *     availability fields moved verbatim to FederationPeeringConfig (config/types-federation.ts; max-file-lines).
 *   2026-12-11 — SupportUpstreamConfig: the node that answers this node's support (config/support-upstream.ts).
 *   2026-12-10 — Thirteen usage limit tiers in RateLimitsConfig and their rl* settings (UsageLimitSettings,
 *     config/usage-limits.ts).
 *   2026-12-08 — appSpaceOrganismQuotaMb: what an organism's apps hold together.
 *   2026-12-08 — AppTransferConfig mixed in (config/app-transfer.ts): moving an app, custody, legal records.
 *   2026-12-08 — appSpaceMaxRows, appSpaceRowsPerMinute: the rows of an app space.
 *   2026-12-08 — appSpaceQuotaMb, appSpaceMaxKeys, appSpaceOwnerQuotaMb: an app's own space.
 *   2026-12-05 — CompanyPublicConfig mixed in (config/types-company-public.ts): a company's public facts and booking.
 *   2026-11-21 — regulatedAiModes (AIMEAT_COMPLIANCE_REGULATED_AI_MODES): an outside model and a regulated domain.
 *   2026-11-19 — extensionHookWhenMissing: per blocking hook, let through or refuse when its action is missing.
 *   2026-11-14 — HelpConfig mixed in (config/help.ts): the settings of Ask someone who knows.
 *   v1.34.0 — 2026-11-14 — balancingTest (AIMEAT_COMPLIANCE_BALANCING_TEST: required | optional | off).
 *   2026-11-08 — memoryMaxArchivedKeysPerAgent (secaudit2026nov08b round 15b, storage/memory-totals:
 *     postgres-archived-rows-count-no-bytes).
 *   v1.33.0 — 2026-11-07 — microservicesCentralUrl.
 *   v1.32.0 — 2026-11-06 — extensionZipMaxFiles.
 *   v1.31.0 — 2026-11-04 — The SMTP fields moved to config-types-smtp.ts (SmtpConfig, mixed in) unchanged
 *     (max-file-lines), with smtpConnectTimeoutMs and smtpSocketTimeoutMs (codebase analysis 2026-11-03, HA stage 1).
 *   v1.30.0 — 2026-11-02 — emailReportsPerSenderDay (secaudit2026nov02d round 13).
 *   2026-11-15 — appPartyMax: the most people one app holds (consent.app_party_max).
 *   v1.29.0 — 2026-11-02 — appPartySignupsPerHour and appPartyPendingHours (secaudit2026nov02d round 13).
 *   v1.28.0 — 2026-11-02 — partyPurchasesPerHour (AIMEAT_PARTY_PURCHASES_PER_HOUR; secaudit2026nov02d round 13).
 *   v1.27.0 — 2026-11-01 — DataspaceConfig mixed in (config-dataspace.ts; plan doc-mvwxcas3dom3, D8).
 *   v1.26.0 — 2026-11-01 — partySelfRegistration (AIMEAT_PARTY_SELF_REGISTRATION; plan doc-mvwxcas3dom3, D4.3).
 *   v1.27.0 — 2026-11-19 — kycSanctionsSources and kycAi (services/kyc/).
 *   v1.26.0 — 2026-11-19 — amlMode (AIMEAT_AML_MODE; services/aml/).
 *   v1.25.0 — 2026-11-01 — dataIntermediation (AIMEAT_DATA_INTERMEDIATION; plan doc-mvwxcas3dom3, D7.1).
 *   v1.24.0 — 2026-11-01 — shareMaxDays and partyReadsPerMinute: the named share's longest life and an
 *     outside party's read rate (plan doc-mvwxcas3dom3, D2.9, D3.1).
 *   v1.23.0 — 2026-10-29 — FileStoreConfig mixed in (config-file-store.ts): where stored files keep their bytes.
 *   v1.22.1 — 2026-10-25 — personalNodeMaxPerOwner (secaudit2026oct22, personal-anchor-no-per-owner-slot-limit).
 *   v1.22.0 — 2026-10-25 — NodeLimitsConfig mixed in (config-node-limits.ts; secaudit2026oct22).
 *   v1.21.1 — 2026-10-25 — refreshCookieLegacyUntil: the last day an https node reads the old refresh cookie name (secaudit2026oct22).
 *   v1.21.0 — 2026-10-25 — ExtensionLoadConfig mixed in (config-extension-load.ts): the operator's limits on extension load (secaudit2026oct22).
 *   v1.20.0 — 2026-10-25 — RuntimeConfig mixed in (config-runtime.ts): the usage meter, write tally, log level, proxy trust and key settings.
 *   v1.19.1 — 2026-10-25 — OperatorConfig and OperatorType moved to config-types-operator.ts unchanged and re-exported (an import cycle through config-sealing.ts).
 *   v1.19.0 — 2026-10-20 — ContentClassConfig mixed in (config-content-class.ts): contentClassMode,
 *     ffprobePath, ffmpegPath.
 *   v1.17.3 — 2026-10-16 — LoadConfigOptions and LoadConfigResult moved to config-load-types.ts (pure extraction, max-file-lines).
 *   v1.18.0 — 2026-10-16 — PagesConfig mixed in (config-pages.ts): pageHost.
 *   v1.17.2 — 2026-10-14 — otkGraceMs removed with the connectivity-key routes (feature-list audit row 202).
 *   v1.17.1 — 2026-10-10 — federationAudienceRequired names the two versions and the per-peer pin (secaudit 2026-10-10 I21, I22).
 *   v1.17.0 — 2026-10-09 — DocsignConfig mixed in (config-docsign.ts); ExtensionHooks and HookName
 *     moved to config-types-hooks.ts unchanged and re-exported here.
 *   v1.16.0 — 2026-10-09 — TurnConfig mixed in (config-turn.ts): the TURN fields moved there unchanged, plus turnSecret and turnTtlSeconds.
 *   v1.15.0 — 2026-10-08 — VisibilityConfig mixed in (config-visibility.ts): one switch per
 *     visibility layer.
 *   v1.14.0 — 2026-10-04 — The agent, MCP-session and ecosystem scope settings moved unchanged to
 *     config-types-agent-access.ts (AgentAccessConfig, mixed in) at the 800-line ceiling.
 *   v1.13.0 — 2026-10-01 — AppAuditConfig mixed in (config-app-audit.ts): the node's default limit
 *     on an app's audit log.
 *   v1.12.0 — 2026-09-30 — UpdateCheckConfig mixed in (config-update-check.ts): the npm version check.
 *   2026-09-29 — signageEnabled, derived from siteLinks.signage like storeEnabled.
 *   v1.11.0 — 2026-09-29 — ClassificationConfig mixed in (config-data-access.ts, TARGET-082).
 *   v1.10.1 — 2026-09-29 — federationRelayClaim: `required` is the default from 3.20.0.
 *   v1.10.0 — 2026-09-28 — The packages and templates fields moved to config-types-packages.ts
 *     unchanged (PackagesConfig mixed in), to stay under the line ceiling.
 *   v1.9.0 — 2026-09-28 — packageRepository: the package repository role.
 *   v1.8.1 — 2026-09-25 — federationRelayClaim names 3.20.0 (default required) and 4.0.0 (optional gone).
 *   v1.8.0 — 2026-09-24 — ThemesConfig mixed in (config-themes.ts); the capability fields moved to
 *     config-types-capabilities.ts unchanged, to stay under the line ceiling.
 *   v1.7.0 — 2026-09-05 — mcpSessionSweepMs: the MCP idle sweep's interval, read at boot.
 *   v1.6.0 — 2026-08-28 — siteLinks.store and siteLinks.incubator, and storeEnabled derived from the
 *     first: the store is its own AIMEAT instance and the one place a price exists, so this node
 *     shows a store section only when told where the store is. The two site-link interfaces moved
 *     verbatim to config-types-site-links.ts (this file had reached 806 lines) and are re-exported.
 *   v1.5.0 — 2026-08-26 — ConnectionsConfig mixed in (config-types-connections.ts): the OUTBOUND
 *     connect credentials moved verbatim when the Microsoft mail registration took this file over
 *     the 800-line ceiling again. It sits beside SocialLoginConfig on purpose and is not the same
 *     thing: those decide who may sign IN here, these decide which application this node presents
 *     when a person connects their own account THERE.
 *   v1.4.0 — 2026-08-22 — proactiveGuidanceEnabled (services/proactive-mode.ts).
 *   v1.3.0 — 2026-08-21 — SocialLoginConfig mixed in (config-types-social-login.ts): the Google,
 *     Casdoor and Entra sign-in blocks moved verbatim when the Entra tenant allowlist took this
 *     file over the 800-line ceiling again.
 *   v1.2.0 — 2026-08-19 — SitePresenceConfig mixed in (config-site-presence.ts): contentSignal,
 *     aiTraining and webBotAuthSign extracted verbatim, frontPage added there — this file had
 *     crossed the 800-line ceiling.
 *   v1.1.0 — 2026-08-18 — SealedConfig mixed in: the settings whoever runs this node set and its
 *     operator cannot change. The field lives with its rule in services/config-sealing.ts.
 *   v1.1.0 — 2026-07-14 — mcpCardCommerceTools: MCP card commerce_tools mode (TARGET-034 phase D)
 *   v1.0.0 — 2026-07-13 — Extracted from config.ts (max-file-lines)
 */

import type { SecurityDoorConfig } from './config/security.js';
import type { SealedConfig } from './services/config/sealing.js';

import type { ExtensionHooks, HookName, HookWhenMissing } from './config/types-hooks.js';
export type { ExtensionHooks, HookName, HookWhenMissing } from './config/types-hooks.js';

export interface RateLimitTier {
  windowMs: number;
  max: number;
}

export interface RoleMultipliers {
  operator: number;
  owner: number;
  agent: number;
  anonymous: number;
}

// UsageLimitTiers: the usage limits that were numbers in code until 2026-12-10, optional so a fixture
// without them still types (config/usage-limits.ts reads the default in their place).
export interface RateLimitsConfig extends UsageLimitTiers {
  global: RateLimitTier;
  auth: RateLimitTier;
  work: RateLimitTier;
  memory: RateLimitTier;
  boards: RateLimitTier;
  // Per-endpoint overrides (fall back to global when not configured)
  owners: RateLimitTier;
  ghii: RateLimitTier;
  flags: RateLimitTier;
  appeals: RateLimitTier;
  adminSetup: RateLimitTier;
  federation: RateLimitTier;
  catalogue: RateLimitTier;
  authChallenge: RateLimitTier;
  /** The agent door (POST /v1/registration-invites) — open, and it emails strangers. Hour window. */
  registrationInvites: RateLimitTier;
  openrouter: RateLimitTier;
  roleMultipliers: RoleMultipliers;
}

export type NodeType = 'full' | 'relay' | 'mirror' | 'personal';
export type { FederationRole } from './config/types-federation.js';

// The operator identity block lives in config/types-operator.ts since 2026-10-25, so the config
// schema rows can name its keys without importing this file. Re-exported so every importer is unchanged.
import type { OperatorConfig } from './config/types-operator.js';
export type { OperatorConfig, OperatorType } from './config/types-operator.js';

// The site links (the apps, the store and the people the public pages point at) live in
// config/types-site-links.ts since 2026-08-28, when they took this file past 800 lines. Re-exported
// so every importer of SiteContact / SiteLinksConfig from here is unchanged.
import type { SiteLinksConfig } from './config/types-site-links.js';
export type { SiteContact, SiteLinksConfig } from './config/types-site-links.js';

import type { AiCapabilityConfig } from './config/types-ai.js';
import type { SitePresenceConfig } from './config/site-presence.js';
import type { SocialLoginConfig } from './config/types-social-login.js';
import type { SmtpConfig } from './config/types-smtp.js';
import type { CompanyPublicConfig } from './config/types-company-public.js';
import type { ConnectionsConfig } from './config/types-connections.js';
import type { McpProxyConfig } from './config/types-mcp-proxy.js';
import type { EnterpriseSsoConfig } from './config/types-enterprise-sso.js';
import type { AccountSecurityConfig } from './config/types-account-security.js';
import type { CapabilitiesConfig } from './config/types-capabilities.js';
import type { ThemesConfig } from './config/themes.js';
import type { PackagesConfig } from './config/types-packages.js';
import type { AmlMode, KycAi, BalancingTestMode, ClassificationConfig, DataIntermediationMode, PartySelfRegistration } from './config/data-access.js';
import type { UpdateCheckConfig } from './config/update-check.js';
import type { AppAuditConfig } from './config/app-audit.js';
import type { AppTransferConfig } from './config/app-transfer.js';
import type { AgentAccessConfig } from './config/types-agent-access.js';
import type { VisibilityConfig } from './config/visibility.js';
import type { TurnConfig } from './config/turn.js';
import type { DocsignConfig } from './config/docsign.js';
import type { AppDomainsConfig } from './config/app-domains.js';
import type { PagesConfig } from './config/pages.js';
import type { HelpConfig } from './config/help.js';
import type { ContentClassConfig } from './config/content-class.js';
import type { RuntimeConfig } from './config/runtime.js';
import type { UsageLimitSettings, UsageLimitTiers } from './config/usage-limits.js';
import type { ExtensionLoadConfig } from './config/extension-load.js';
import type { NodeLimitsConfig } from './config/node-limits.js';
import type { FileStoreConfig } from './config/file-store.js';
import type { DataspaceConfig } from './config/dataspace.js';
import type { SupportUpstreamConfig } from './config/support-upstream.js';
import type { FederationPeeringConfig } from './config/types-federation.js';
import type { UsageWatchConfig } from './config/usage-watch.js';
import type { StructureLockConfig } from './config/structure-locks.js';

export interface AimeatConfig extends UsageWatchConfig, StructureLockConfig, SupportUpstreamConfig, FederationPeeringConfig, AiCapabilityConfig, SecurityDoorConfig, SealedConfig, SitePresenceConfig, SocialLoginConfig, ConnectionsConfig, McpProxyConfig, EnterpriseSsoConfig, AccountSecurityConfig, CapabilitiesConfig, ThemesConfig, PackagesConfig, ClassificationConfig, UpdateCheckConfig, AppAuditConfig, AppTransferConfig, AgentAccessConfig, VisibilityConfig, TurnConfig, DocsignConfig, AppDomainsConfig, PagesConfig, HelpConfig, ContentClassConfig, RuntimeConfig, UsageLimitSettings, ExtensionLoadConfig, NodeLimitsConfig, FileStoreConfig, DataspaceConfig, SmtpConfig, CompanyPublicConfig {
  port: number;
  baseUrl: string;
  /**
   * Dedicated origin for serving user-published apps, isolating them from the
   * authenticated apex SPA (closes H-2). Host form, e.g. `apps.aimeat.io`; apps
   * resolve at `<sub>.apps.aimeat.io` or `apps.aimeat.io/<owner>/<file>`. Empty
   * when unset (no usable app origin → apex serving stays as-is).
   */
  appHost: string;
  /**
   * Feature flag gating the app-origin behaviour (apex app HTML → 301 to the app
   * origin; app-origin serve router active). OFF until DNS/TLS/nginx for
   * `*.appHost` are provisioned, so enabling it without infra can't break app serving.
   */
  appOriginEnabled: boolean;
  /**
   * The reverse proxy tells this node where a request came from (`X-Geo-Country` and friends,
   * utils/geo-headers.ts). OFF by default, because on a node with no such proxy the same headers
   * would come straight from the visitor. The node never locates anybody itself.
   */
  geoHeaders: boolean;
  /**
   * The credit line the proxy's address database asks for (DB-IP Lite is CC BY 4.0), shown under
   * the visitor map. The database is the operator's, so the words are too. Empty shows nothing.
   */
  geoAttribution: string;
  /**
   * Dedicated origin family for standalone published portfolios: a portfolio
   * resolves at `<username>.portfolio.<apex>` as a top-level document (same
   * isolation argument as the app origin — host-only cookies mean no visitor
   * session exists there). Host form, e.g. `portfolio.aimeat.io`; empty when unset.
   */
  portfolioHost: string;
  /**
   * Feature flag for the portfolio origin. OFF until DNS/TLS/nginx for
   * `*.portfolioHost` are provisioned; when off, standalone URLs are not
   * advertised and the serve route stays inert.
   */
  portfolioOriginEnabled: boolean;
  /**
   * Company origin host — `{slug}.co.<apex>` serves a registered company's front page,
   * the same way `{app}.apps.<apex>` serves an app. Host form, e.g. `co.aimeat.io`;
   * empty when unset (localhost/IP baseUrls, unless AIMEAT_CO_HOST is set explicitly).
   */
  coHost: string;
  /**
   * Feature flag for the company origin. OFF until DNS/TLS/nginx for `*.coHost` are
   * provisioned; when off the serve route stays inert and the addresses are not advertised.
   */
  coOriginEnabled: boolean;
  /** Home room 3 (monetising). Default OFF — see services/home/rooms.ts for why it is a flag. */
  homeRoomMonetise: boolean;
  /**
   * The store's build code for this place (site.build_code, RK-XXXX-XXXX-XXXX), or ''. The owner and
   * their AI read it to send the place's one build request with their own account
   * (services/builder/with-you.ts). Kept out of siteLinks, which every visitor's page carries.
   */
  buildCode: string;
  /**
   * Send the fortnight-of-silence nudge email. Default OFF: it is UNSOLICITED mail to real
   * people, so switching it on has to be a decision somebody made, not a deploy side effect.
   * See services/inactivity-nudge.ts.
   */
  inactivityNudge: boolean;
  nodeId: string;
  nodeType: NodeType;
  dbUrl: string | null;
  storageProvider: 'memory' | 'sqlite' | 'postgres-kysely';
  sqlitePath: string;
  adminPassword: string | null;
  devMode: boolean;
  testMode: boolean;
  anonymousMode: boolean;
  /** Diagnostics: when true, storage calls are timed+counted per request that opts in with ?trace=1
   *  (env AIMEAT_PERF_TRACE=true). Off by default; safe-off posture flag. See services/perf-trace.ts. */
  perfTrace: boolean;
  /** Security posture: `local` (localhost-flexible) or `public` (hardened). Sets safe DEFAULTS for
   *  the egress + AI-allowlist knobs below; any explicit AIMEAT_* var overrides. Resolved from
   *  AIMEAT_SECURITY_PROFILE, else the baseUrl host / nodeType. See security-development-dna.md. */
  securityProfile: 'local' | 'public';
  /** May a server-side fetch of a principal-influenced URL target loopback (127.0.0.1/::1)?
   *  Default: profile==='local'. Consumed by url-validator via AIMEAT_ALLOW_PRIVATE_EGRESS.
   *  (RFC1918/link-local/cloud-metadata stay blocked server-side regardless.) */
  allowPrivateEgress: boolean;
  /** Host allowlist an AI `baseUrl` may point at before a decrypted key is sent (openrouter.ai,
   *  api.openai.com, …). Empty = any host (local dev / self-hosted). Enforced in ai-completion. */
  aiProviderAllowlist: string[];
  /** Mint + serve AI provenance records for generated content (EU AI Act Art. 50, TARGET-058).
   *  ON by default and safe to leave on: the record costs one row and is what makes "who made this"
   *  answerable later. Turning it off is a dev convenience, never a way to publish unmarked content —
   *  a node that generates and publishes still owes the marking whether or not it kept a record. */
  aiProvenance: boolean;
  /** What a PUBLIC surface SERVES, never what gets stored: `full` (default) serves the whole record,
   *  `minimal` serves only the four required fields plus the disclosure block. Exists because the
   *  Code of Practice pushes both ways — richer metadata is encouraged (Measure 1.3) while
   *  privacy-/business-sensitive detail is discouraged in it (Sub-measure 1.1.1) — so an operator can
   *  publish less without recording less. The owner always sees the full record. */
  aiProvenanceDetail: 'full' | 'minimal';
  /** How eagerly a VISIBLE AI label is shown on a public surface. It governs presentation only —
   *  the record, the HTTP headers and the machine planes are unaffected by it.
   *  - `strict` (default) also labels what the law exempts: a person held editorial control, or the
   *    publisher declared the subject matter is not of public interest. Decision D4 is to over-label
   *    rather than sit on the line, so this is the default and the reason is recorded as `policy`.
   *  - `light` labels exactly what Article 50 requires and nothing more.
   *  - `off` shows no visible label at all. A local-development convenience; it is REFUSED on a node
   *    whose resolved security profile is `public` (coerced back to `strict`, with a startup warning),
   *    because hiding the label on a public node is the violation the whole feature exists to prevent. */
  aiLabelPublic: 'strict' | 'light' | 'off';
  /** The AI ACT MARKET-SURVEILLANCE authority for this node, named in /v1/ai-transparency.
   *  Deliberately NOT `operator.supervisoryName`, which is the DATA-PROTECTION authority: conflating
   *  the two would put a false statement into a compliance artefact. In Finland this is Traficom; a
   *  node established elsewhere has a different one, which is why it is configuration and not a
   *  constant. Empty = the statement says the authority is unstated rather than naming the wrong one. */
  aiSupervisoryName: string;
  /** Homepage of the AI market-surveillance authority above. */
  aiSupervisoryUrl: string;
  /** Which SECTIONS of the EU Code of Practice on Transparency of AI-generated Content this node's
   *  operator has actually signed (`['2']`). Empty is the shipped default and means "not a
   *  signatory", which is what /v1/ai-transparency then reports.
   *
   *  CONFIGURATION AND NOT A CONSTANT, for one reason that decides it: the signature belongs to the
   *  OPERATOR, not to the software. This is MIT code that other people run, so a `true` written into
   *  a source file would have every node in the world publishing somebody else's compliance claim —
   *  in the one artefact a regulator reads first. */
  aiCopSections: string[];
  /** ISO date (`2026-08-01`) the operator signed the Code of Practice, published beside the sections.
   *  A signature without a date is the shape a reader cannot check; empty unless sections are set. */
  aiCopSignedOn: string;
  /** Node auto-generates thumbnails for published apps that have none (needs a headless browser). */
  screenshotAutoCapture: boolean;
  /** Minutes between auto-screenshot scans (default 15). */
  screenshotIntervalMin: number;
  /** Ms to wait after load before the screenshot, so apps that fetch/render late aren't captured blank (default 6000). */
  screenshotSettleMs: number;
  /** Exact origins (scheme, host, port) a page rendered by the node's headless browser may reach
   *  although private (services/headless/network.ts). Empty by default: an app being photographed
   *  reaches public addresses and the node's own origin only. */
  screenshotEgress: string;
  jwtTtlSeconds: number;
  agentJwtTtlSeconds: number;
  ecoJwtTtlSeconds: number; // GEAI (ecosystem app) credential lifetime
  /**
   * How long an Agent v2 credential lives. Deliberately an HOUR against the v1 agent's ninety days:
   * a v2 agent holds an Ed25519 key rather than a bearer, and mints a fresh token from it whenever
   * it needs one, so a short life costs the agent one signature and costs an attacker the whole
   * replay window. The tunnel client already re-reads its token before the server-advertised expiry,
   * which is what makes an hour a working number rather than an hourly outage.
   */
  agentV2TokenTtlSeconds: number;
  /**
   * How long an unspent basic-agents enrolment grant stays usable. Minutes, not hours: the daemon
   * that will spend it is connected at the moment the button is pressed, so the only thing a longer
   * window buys is a longer time in which a stolen grant id is worth something.
   */
  agentEnrolmentGrantTtlSeconds: number;
  // Owner session refresh tokens (plan 2026-06-03-owner-session-refresh-tokens)
  accessTtlSeconds: number;     // owner access-token (JWT) lifetime — short
  refreshIdleDays: number;      // sliding idle window for the refresh cookie
  refreshAbsoluteDays: number;  // hard cap for the refresh cookie, never extended
  refreshGraceMs: number;       // previous token honored this long after rotation (concurrency)
  /** YYYY-MM-DD: the last day an https node reads the old refresh cookie name `aimeat_rt` (UTC).
   *  Empty at first start = set to 30 days later and stored (services/owner/session.ts). */
  refreshCookieLegacyUntil: string;
  welcomeBonus: number;
  dailyAllowance: number;
  dailyAllowanceCap: number;
  burnRate: number;
  extendedFeaturesEnabled: boolean;
  maxRelayHops: number;
  /**
   * An inbound relayed request carries a signed relay claim, and one without is refused, so this node
   * decides which peers may relay to it (src/middleware/relay-gate.ts). Always `required`: 4.0.0
   * removed `optional`, and the gate reads no setting. The field stays for the Config page.
   */
  federationRelayClaim: 'optional' | 'required';
  depeeringGracePeriodHours: number;
  keyCacheRefreshMinutes: number;
  memoryQuotaMb: number;
  memoryMaxValueSizeKb: number;
  memoryMaxKeysPerAgent: number;
  /**
   * The most archived memory keys each owner and each agent may hold (services/memory/ceilings.ts
   * archiveWithinCeiling). Archived rows are outside memoryMaxKeysPerAgent, so archiving frees room
   * among live rows; this is their own ceiling, asked when an archive would add to it. 0 = no limit.
   */
  memoryMaxArchivedKeysPerAgent: number;
  /**
   * The most archived memory, in MB, each owner and each agent may hold (services/memory/ceilings.ts
   * archiveWithinCeiling). Archived bytes are outside memoryQuotaMb. 0 = no limit, the default.
   */
  memoryArchivedQuotaMb: number;
  /**
   * How long a deleted memory record stays takeable-back before the sweeper removes it for good.
   *
   * THE NODE USED TO HAVE NO DELETE AT ALL, on purpose: a value could be emptied but never
   * removed, so nothing could be lost by accident. This is what replaced that principle without
   * abandoning it. Set it to 0 and a delete is immediate and final, which is a decision an
   * operator may legitimately make and should have to make deliberately.
   */
  memoryDeleteGraceDays: number;
  /** Max retained gate-audit (`meta.decisions.*`) entries per organism; oldest pruned on write. 0 = unlimited. */
  organismDecisionLogCap: number;
  /**
   * Months a trimmed decision-log row stays in the organism's archive (services/workspace/operations/decision-archive.ts);
   * an older month is deleted at the next trim. 0 keeps every month. AIMEAT_ORGANISM_DECISION_ARCHIVE_MONTHS, default 72.
   */
  organismDecisionArchiveMonths: number;
  /**
   * The most rows one approvals export holds (services/approvals-export/). An export that would hold
   * more keeps the newest rows and says from which time to ask for the next one.
   * AIMEAT_APPROVALS_EXPORT_MAX_ROWS, default 10000.
   */
  approvalsExportMaxRows: number;
  /** Max retained `.version.N` history snapshots per workspace record; older pruned on publish (a
   *  manifest objectType's `maxVersions` overrides per space; append-only `create_only` spaces are
   *  NEVER pruned). 0 = keep all history. */
  workspaceMaxVersions: number;
  /**
   * Workspace ROW spaces (`backing: 'rows'`), whose whole point is that a group's accumulated rows
   * do not draw on the individual member's memory budget. So these three are charged to the
   * workspace and the organism, never to whoever pressed the button.
   *
   * `wsRowsMaxPerWorkspace` — how many rows one workspace may hold across all its row spaces.
   * `wsRowsQuotaMb` — how many megabytes of row bodies one ORGANISM may hold. Deliberately the same
   *   number as `storageQuotaMb`: both answer "how much bulk may one party keep here", and an
   *   operator who has already decided that number should not have to decide it twice.
   * `wsRowsMaxRowKb` — the biggest single row. A row is a row: the 1024 kB memory value ceiling is
   *   for a record a person opens, and anything approaching it here is a document that wants a
   *   different home.
   */
  wsRowsMaxPerWorkspace: number;
  wsRowsQuotaMb: number;
  wsRowsMaxRowKb: number;
  storageQuotaMb: number;
  storageMaxFileSizeMb: number;
  /**
   * `tableFileMaxMb`, `tableFileMaxRows` — the largest XLSX, CSV or JSON file the node reads as a table,
   * and the most rows of an XLSX sheet. A file past either is refused with its own size, never read in part.
   */
  tableFileMaxMb: number;
  tableFileMaxRows: number;
  storageMaxChunkedFileSizeGb: number;
  /**
   * An app's own space (services/app-space/): the bytes one app's memory and files may hold, both
   * sides together; the keys one app may hold; the bytes every app space of one owner may hold
   * together. A write that adds past a limit is refused.
   */
  appSpaceQuotaMb: number;
  appSpaceMaxKeys: number;
  appSpaceOwnerQuotaMb: number;
  /**
   * The bytes every app space of the apps bound to one organism may hold together
   * (types/app-organism.ts); a bound app counts here, not against its responsible person's quota.
   */
  appSpaceOrganismQuotaMb: number;
  /**
   * The rows of an app space (services/app-space/rows.ts): the most rows one row space holds (a space
   * may declare fewer), and the most rows one person appends to one row space in a minute.
   */
  appSpaceMaxRows: number;
  appSpaceRowsPerMinute: number;
  /** Largest audio file accepted for transcription. 25 is the provider-side multipart ceiling, so a
   *  larger value here only converts a clear local refusal into an opaque upstream one. */
  sttMaxMb: number;
  /** Duration guideline in seconds. Checked AFTER the call (nothing before the response knows the
   *  duration) and logged, never used to withhold a transcription already paid for. 0 = no warning. */
  sttMaxSeconds: number;
  /** Hard cap on a browser voice-message recording, in seconds. Served to the UI so the recorder
   *  stops at the node's own number instead of a hardcoded one. */
  voiceMsgMaxSeconds: number;
  maxActionsPerAgent: number;
  minTrustForPaidActions: number;
  appMaxSizeMb: number;
  maxAppsPerAgent: number;
  /**
   * Ask this node, over loopback, whether the asset URLs a published app loads actually resolve —
   * a 404 refuses the publish (services/app/artifact-lint.ts). On by default: the destination is
   * always 127.0.0.1 on this node's own port, so it reaches nowhere else, and the check is what
   * stops an app whose script tags 404 from going live. Turn it off only where the node cannot
   * reach itself over loopback; the publish then simply says nothing about those URLs.
   */
  appAssetProbe: boolean;
  agentPortingFeeMorsels: number;
  maxOperatorMintPerDay: number;
  boardPostBaseCost: number;
  boardPostCostPerKb: number;
  /** Public boards one account may keep (RFC §27). A system board stays the operator's. */
  boardPublicPerOwnerMax: number;
  appAnnouncementBoardId: string;
  webhookMaxRetries: number;
  workQueueMaxPending: number;
  /** Days from a delivery in which its requester may open a dispute (services/disputes/window.ts). 0: no limit. */
  disputeOpenDays: number;
  indexNowKey: string | null;
  extensionHooks: ExtensionHooks;
  /** Per blocking hook: what happens when its bound action is missing (services/hooks/when-missing.ts). Absent: 'pass'. */
  extensionHookWhenMissing?: Partial<Record<HookName, HookWhenMissing>>;
  rateLimits: RateLimitsConfig;

  // Per-endpoint rate limits (individual keys for config-schema compatibility)
  rlGlobal: number;
  rlAuth: number;
  rlWork: number;
  rlMemory: number;
  rlBoards: number;
  rlOwners: number;
  rlGhii: number;
  rlFlags: number;
  rlAppeals: number;
  rlAdminSetup: number;
  rlFederation: number;
  rlCatalogue: number;
  rlAuthChallenge: number;

  // Security limits (configurable per security audit)
  /**
   * Who may get a NEW account on this node. 'open' (default) keeps every registration door
   * working; 'oauth' refuses the password doors while a first sign-in through a configured
   * identity provider still creates the account (the organisation-node shape: the IdP's own
   * allowlist decides who exists, and nobody arrives with a password they chose themselves);
   * 'invite' refuses the direct doors (API/web registration, OAuth first sign-in, the
   * self-service invite request) while member-minted invitations still create accounts; 'closed'
   * refuses account creation everywhere. Existing accounts always sign in. Enforced at the doors
   * AND inside provisionOwner, so a door added later cannot forget it.
   */
  registrationMode: 'open' | 'oauth' | 'invite' | 'closed';
  /**
   * The organisation-node setting (AIMEAT_MEMBERS_SEE_EACH_OTHER, default false): every person of this
   * node is in every other's address book, the member directory lists everyone without the opt-in, and
   * a first message or group invitation between two people of the node needs no approval. Agents and
   * apps still ask first, and a block still wins. services/colleagues.ts reads it.
   */
  membersSeeEachOther: boolean;
  loginRateLimitMax: number;
  loginRateLimitWindowMs: number;
  /**
   * Agent credentials minted per minute per IP (POST /v1/agents/v2/token). Every agent a connector
   * serves mints on its start, from that computer's one address: on 2026-10-31 a restart of 74 agents
   * met the 60 this was, two were refused and stayed off the tunnel. A mint is one signature check.
   */
  agentTokenRateLimitMax: number;
  registrationRateLimitMax: number;
  registrationRateLimitWindowMs: number;
  adminAuthRateLimitMax: number;
  adminAuthRateLimitWindowMs: number;
  passwordLockoutAttempts: number;
  passwordLockoutMinutes: number;
  jsonBodyLimitMb: number;
  jsonBodyLimitLargeMb: number;

  // Consent Layer (Phase 0.3)
  consentEnabled: boolean;
  consentAuditRetentionDays: number;
  /** The longest a named share to an outside party may last, in days (services/parties/shares.ts). */
  shareMaxDays: number;
  /** Reads one outside party may make a minute before 429 (services/parties/read-gate.ts). */
  partyReadsPerMinute: number;
  /** Purchases one address may open an hour without a party key (routes/exchange-party-buy.ts); 0 is no limit. */
  partyPurchasesPerHour: number;
  /** Whether this node runs a data intermediation service and who provides it (services/data-intermediation/). */
  dataIntermediation: DataIntermediationMode;
  /** Whether the node asks for the balancing test of an app on legitimate interests (services/compliance/internal/lia-need.ts). */
  balancingTest: BalancingTestMode;
  /** The operator's mode per regulated domain for an outside AI model, as `domain=mode` entries (services/compliance/regulated-ai.ts). */
  regulatedAiModes: string[];
  /** Days a stored compliance report is kept, from its own date; 0 = no end (services/compliance/stored-reports.ts). */
  complianceReportRetentionDays: number;
  /** Whether this node or its owners do anti-money-laundering obliged work, and who (services/aml/). */
  amlMode: AmlMode;
  /** Where the KYC sanctions lists come from: empty = the EU and UN lists, `none`, or `eu-fsf=<url>,un=<url>` (services/kyc/). */
  kycSanctionsSources: string;
  /** Days after the last good fetch when a sanctions list no longer clears a customer (services/kyc/screening/store.ts). */
  kycListMaxAgeDays: number;
  /** Which AI models may read customer due diligence data (services/kyc/ai.ts). */
  kycAi: KycAi;
  /** Whether an app's users may register as outside parties of its owner (services/app-parties/). */
  partySelfRegistration: PartySelfRegistration;
  /** Signups to apps one network address may make in an hour (routes/app-parties.ts); 0 = no limit. */
  appPartySignupsPerHour: number;
  /** Hours an unconfirmed app signup keeps its place after its last link; 0 = it keeps it. */
  appPartyPendingHours: number;
  /** The most people one app holds (services/app-parties/); 10 000 by default. */
  appPartyMax: number;
  /**
   * How many events stay in an account's "what has happened" window before the oldest move to the
   * archive. A COUNT rather than a number of days: recency is relative to how much happens to
   * someone, so a quiet account keeps a year and a busy one keeps a week — which is what the word
   * means to the person reading it. Nothing is lost either way; the overflow is archived, not
   * deleted. Operator-settable because a personal node and a busy multi-tenant one want different
   * answers, and the cost is a row count per owner that an operator can see.
   */
  accountEventWindow: number;
  executionLogRetentionDays: number;

  // Two-step sign-in, passkeys and the key that encrypts what they store: AccountSecurityConfig,
  // in config/types-account-security.ts.

  // MSM installation role restriction
  msmInstallRole: 'operator' | 'owner';

  // Extension installation role restriction
  extInstallRole: 'operator' | 'owner';
  /** TEST ONLY: register a fake EUR/USD payment handler (env AIMEAT_TEST_MONEY_HANDLER). Never in prod. */
  testMoneyHandler: boolean;

  // x402 stablecoin settlement (TARGET-042): a NON-CUSTODIAL USDC PaymentHandler that settles a
  // money (USD) session via the x402 `exact` scheme + a Coinbase-style facilitator. USDC is a
  // payment METHOD for a USD price (model 2), never a currency of its own. Network + facilitator
  // are parameters so another chain/facilitator drops in without a core change.
  x402Enabled: boolean;
  /** x402 network id advertised in the accepts[] exact scheme (e.g. 'base-sepolia' | 'base'). */
  x402Network: string;
  /** Facilitator base URL whose /verify + /settle endpoints check + settle the onchain payment. */
  x402FacilitatorUrl: string;
  /**
   * OPTIONAL read-only JSON-RPC endpoint used to check that a seller's payout address is an ACCOUNT
   * and not a contract before it is saved. Empty (the default) skips the check: configuring a payout
   * address must not depend on a third party being reachable.
   */
  x402RpcUrl: string;
  /** TEST ONLY: swap the real facilitator for an off-chain double so the x402 chain is E2E-provable. */
  x402TestFacilitator: boolean;

  // Personal Node support (operator-side)
  personalNodesEnabled: boolean;
  personalNodeMaxSlots: number;
  /** Personal nodes one owner may anchor here (AIMEAT_PERSONAL_NODE_MAX_PER_OWNER, default 3); 0 = no limit. */
  personalNodeMaxPerOwner: number;
  personalNodeMailboxQuotaMb: number;
  personalNodeHeartbeatIntervalMs: number;
  personalNodeOfflineThresholdMs: number;
  personalNodeRequestTimeoutMs: number;

  // Connector Forward Tunnel (agent ⇄ server single persistent WS)
  connectTunnelEnabled: boolean;
  connectTunnelHeartbeatIntervalMs: number;
  connectTunnelOfflineThresholdMs: number;
  connectTunnelRequestTimeoutMs: number;
  /**
   * FAIRNESS ON A SHARED WIRE. One socket now carries every agent a connector serves, so the
   * isolation a private socket per agent gave away for free has to be a rule instead. Both caps are
   * per IDENTITY: the noisy agent is the one refused, and its neighbours never notice.
   */
  /**
   * How many agents ONE call to POST /v1/agents/v2/migrate may move.
   *
   * A ceiling for an API caller, where more than this in one request is a mistake rather than a
   * fleet. It is NOT a ceiling on what a person may fix: the button chunks itself, pressing this
   * many at a time until the fleet is done, so an account with 51 stuck agents is one press and not
   * fifty-one. It was a hard 50 in the route until 2026-09-03, and an owner with 51 got TOO_MANY
   * and nothing else.
   */
  agentMigrateMaxPerPress: number;
  connectTunnelMaxInflightPerIdentity: number;
  connectTunnelMaxResponseBytes: number;
  /** How long the Crew tab's "Try" waits for a running crew to finish one trial run (invoke over the tunnel). */
  crewTryTimeoutMs: number;

  // Email / SMTP (Phase 1.1): SmtpConfig, config/types-smtp.ts

  // Match Notifications (Phase 1.6)

  // AI Matching (Phase 2.1)

  /** Connected AIs are equipped to offer what this node makes possible; off overrides every owner. */
  proactiveGuidanceEnabled: boolean;

  // Marketplace (Phase 2.6)
  marketplaceEnabled: boolean;
  marketplaceTransactionFeePercent: number;

  // Commerce core + fee policy (TARGET-033)
  /** Where marketplace fees go: credited to the operator's GHII, or burned out of supply. */
  marketplaceFeeMode: 'operator' | 'burn';
  /** Owner name whose GHII receives operator-mode fees; null → first owner with the operator role. */
  operatorFeeAccount: string | null;
  /** Checkout-session fee percent; null inherits marketplaceTransactionFeePercent. */
  commerceFeePercent: number | null;
  commerceEnabled: boolean;
  commerceSessionTtlMinutes: number;
  /** MCP Server Card commerce_tools block: embed the priced app-tool catalog or point at /v1/commerce/tools. */
  mcpCardCommerceTools: 'inline' | 'pointer';
  // contentSignal, aiTraining, webBotAuthSign and frontPage live in SitePresenceConfig
  // (config/site-presence.ts), extracted when this file crossed the 800-line ceiling.

  // Push Notifications / PWA (Phase 3.1)
  pushEnabled: boolean;
  vapidPublicKey: string | null;
  vapidPrivateKey: string | null;
  vapidSubject: string;
  pushNotifyTypes: string[];
  pushCooldownMin: number;
  pushMaxSubscriptionsPerNode: number;
  pushMaxFailures: number;
  emailRateLimitMin: number;
  /** Outbound door: max sent messages per owner per rolling 24 h (AIMEAT_OUTBOUND_DAILY_LIMIT, default 200). */
  outboundDailyLimit: number;
  /** E-invoice operator adapter: '' = disabled (safe default), 'mock' = test double, 'rest' = generic gateway, 'maventa' = Maventa. */
  finvoiceOperator: string;
  /** rest: the gateway's address. maventa: the API address when it is not production (the test environment). */
  finvoiceOperatorUrl: string | null;
  /** rest: the gateway's bearer key. maventa: the user API key of the node's Maventa account. */
  finvoiceOperatorApiKey: string | null;
  /** maventa: the company UUID of the node's Maventa account (AIMEAT_FINVOICE_MAVENTA_COMPANY_ID). */
  finvoiceMaventaCompanyId: string | null;
  /** maventa: the vendor API key Maventa issued to the software partner (AIMEAT_FINVOICE_MAVENTA_VENDOR_KEY). */
  finvoiceMaventaVendorKey: string | null;
  /**
   * The node's own e-invoice account carries only an invoice whose seller a public register confirms and
   * whose sender is a confirmed signatory of it (AIMEAT_FINVOICE_SHARED_ACCOUNT_CONFIRMED_ONLY, default false).
   */
  finvoiceSharedAccountConfirmedOnly: boolean;
  /**
   * A company's business id and VAT number are checked against the public registers (YTJ of the
   * Finnish Patent and Registration Office, VIES of the EU) when its owner asks. On by default: both
   * are free public interfaces and the node sends only the identifier. Off: a check answers "not
   * checked" and no request leaves the node (AIMEAT_COMPANY_REGISTRY_LOOKUP).
   */
  companyRegistryLookup: boolean;
  /** The YTJ open data interface (AIMEAT_COMPANY_REGISTRY_YTJ_URL); the default is PRH's own address. */
  companyRegistryYtjUrl: string;
  /** The VIES REST interface (AIMEAT_COMPANY_REGISTRY_VIES_URL); the default is the Commission's own address. */
  companyRegistryViesUrl: string;

  // EUDIW / Identity Verification (Phase 3.3)
  eudiwEnabled: boolean;
  eudiwClientId: string;
  eudiwRedirectUri: string;
  ftnEnabled: boolean;
  ftnProviderUrl: string;
  /** "address=level" pairs: the level of assurance of a provider that states none (config/ftn-provider-levels.ts). */
  ftnProviderLevels: string;
  /** Whether a level of a provider's test service (loatest2, loatest3) verifies a person here. Off: it is refused. */
  ftnTestProvider: boolean;
  ftnClientId: string;
  ftnClientSecret: string;
  vcIssuerDid: string;
  nonceTtlSeconds: number;
  nationalEidPidClaim: string;

  // Social login (Google, Casdoor, Entra ID) → SocialLoginConfig in config/types-social-login.ts

  // OUTBOUND connections (the applications this node registers AS, so a person can connect
  // their own account elsewhere) → ConnectionsConfig in config/types-connections.ts

  // Cross-Federation (Phase 3.4)
  crossFederationEnabled: boolean;
  maxGenesisPeers: number;
  genesisSyncIntervalHours: number;

  // Federation Data Sync
  syncMode: 'bulk' | 'instant' | 'hybrid';
  syncIntervalHours: number;
  syncBatchDelayMs: number;
  replicationQueueTtlHours: number;
  maxConcurrentSyncs: number;
  federationTimeoutMs: number;
  // Direct-message federation delivery retry (DECISION #6): retry queued cross-node messages
  // ~every interval, giving up (→ undeliverable) after the TTL. Only reachable peers are attempted.
  messageRetryIntervalMs: number;
  messageRetryTtlHours: number;
  genesisMemoryCache: boolean;
  genesisMemoryCacheTtlHours: number;

  // Cookie Consent (optional, for service builders)
  cookieConsentEnabled: boolean;
  cookieConsentCategories: string[];
  cookieConsentPolicyUrl: string | null;

  // Realtime P2P
  realtimeEnabled: boolean;
  realtimeMaxRooms: number;
  realtimeMaxPeersPerRoom: number;
  realtimeRoomIdleTimeoutMs: number;
  realtimeMaxMessageSizeBytes: number;
  realtimeRateLimitPerSecond: number;
  stunServers: string[];
  // TURN relay settings: TurnConfig (config/turn.ts), mixed in above.

  // Encrypted Chat (extension)
  echatAnonymous: boolean;

  // Node Portal (Site)
  siteEnabled: boolean;
  siteMaxTemplateSizeKb: number;
  siteCacheTtlSeconds: number;
  siteKv: Record<string, string>;
  siteLbEnabled: boolean;
  siteLbOriginUrl: string | null;
  siteLbSyncIntervalMin: number;
  siteLbSyncOnStartup: boolean;

  // Setup Wizard (Phase 1.2)
  setupAllowedIps: string[];

  // Content Moderation
  autoHideThreshold: number;

  // Statistics
  statsEnabled: boolean;
  statsAccess: 'public' | 'authenticated' | 'operator';

  // Scoped agent capabilities, MCP sessions and ecosystem scope bounds: AgentAccessConfig
  // (config/types-agent-access.ts).

  // Prometheus Metrics
  metricsEnabled: boolean;
  metricsAccess: 'public' | 'authenticated' | 'operator';

  // Node Extensions (Sandboxed)
  extensionsEnabled: boolean;
  extensionMaxMemoryMb: number;
  extensionTimeoutMs: number;
  extensionMaxApiCalls: number;
  extensionMaxDebitPerCall: number;
  /**
   * Morsels burned per METERED call when the capability declares no toll of its own — the node-wide
   * pacing floor. Applies on every metered path (app tools, exchange runs, agent work, raw extension
   * invokes) and in every unit, so a money-priced capability is rate-bounded too. 0 disables it.
   */
  pacingTollDefault: number;
  /** Morsels in one pacing pack sold for money (0 = not sold). AIMEAT_PACING_PACK_MORSELS. */
  pacingPackMorsels: number;
  /** Money price of one pacing pack in micro-units (0 = not sold). AIMEAT_PACING_PACK_PRICE. */
  pacingPackPrice: number;
  /** Currency of the pacing pack price. AIMEAT_PACING_PACK_CURRENCY, default EUR. */
  pacingPackCurrency: string;
  extensionMaxCodeSizeKb: number;
  /** Files one extension or cortex ZIP may hold, manifest included. AIMEAT_EXT_ZIP_MAX_FILES, default 1000. */
  extensionZipMaxFiles: number;
  /**
   * A Microservices Central this node offers its people, named to app builders when server-side work
   * outgrows an extension (services/appdev/internal/microservices.ts); '' for none. The node contacts a Central
   * only for an app: its extension's calls and a service's roles. AIMEAT_MSC_CENTRAL_URL.
   */
  microservicesCentralUrl: string;
  extensionMaxInstalled: number; // -1: grows with the accounts (services/install/quotas.ts)
  maxExtensionsPerOwner: number;


  // Prompt Calibrator
  calibratorEnabled: boolean;

  // Cortex Extensions (Manifest-based)
  cortexEnabled: boolean;
  cortexMaxInstalled: number; // -1: grows with the accounts (services/install/quotas.ts)
  cortexMaxLibSizeKb: number;

  /**
   * Whether this node has a store to send people to: true exactly when `siteLinks.store` is set.
   * A boolean of its own because the front page's store block gates on a boolean config field
   * (BlockPresence 'config'), and a block that gated on a string would silently never appear.
   */
  storeEnabled: boolean;
  /** Whether the front page shows the signage example: true exactly when `siteLinks.signage` is set. */
  signageEnabled: boolean;

  // Portfolio
  portfolioEnabled: boolean;
  portfolioMaxSizeKb: number;
  portfolioMaxImages: number;

  // Capabilities → CapabilitiesConfig in config/types-capabilities.ts; themes → ThemesConfig in config/themes.ts

  // Agent Tasks (Phase 1)
  taskStallThresholdMinutes: number;
  // Tasks-tab triage: when on, un-triaged terminal (done/failed) tasks fall to
  // the Archive bucket once older than taskArchiveAfterHours. Off = they stay in
  // Recent until the owner archives them manually.
  taskAutoArchive: boolean;
  taskArchiveAfterHours: number;

  // Agent Directives (Phase 1)
  agentSystemPrinciples: string[];
  agentMaxTokensPerTask: number;
  agentMandatoryLogging: boolean;
  agentAimeatFirstEnabled: boolean;

  // Operator info (rendered into the public privacy policy page).
  // Required by GDPR for any node serving EU users. If a required
  // field is missing, the privacy page returns 503 "Privacy not
  // configured" so the operator is forced to fill it in before going
  // public. See `requireOperatorConfig()` for the validation rule.
  operator: OperatorConfig;

  // Links the public marketing pages point at. Every field is optional; an empty value
  // hides the link, the nav item or the whole section rather than breaking the page.
  siteLinks: SiteLinksConfig;

  // CORS
  corsAllowedOrigins: string[];

  // Consul (fleet management)
  consulEnabled: boolean;
  consulUrl: string;
  consulPrefix: string;
  consulToken: string;
  consulWatchIntervalSeconds: number;
  consulDatacenter: string;
}

// LoadConfigOptions and LoadConfigResult moved to config/load-types.ts (pure extraction, 2026-10-16).
