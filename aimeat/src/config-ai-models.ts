/**
 * @file src/config-ai-models.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which key pays for the node's AI and which model each role gets when nobody chose
 *   one: the node's OpenRouter key, the free allowance, the free fallback model and the per-role
 *   node defaults, read from the environment.
 *
 *   Its own file for the reason config/ai-jobs.ts and config/decide.ts are: config.ts is at the line
 *   ceiling, and everything here answers one question, which models the node itself offers. The
 *   fields are typed in config/types-ai.ts (AiCapabilityConfig), and the spread in loadConfig is
 *   where the compiler checks the two agree.
 * @structure aiModelDefaults() · AI_LEGACY_SETTINGS_ROUTES_REMOVED_IN · aiLegacySettingsRoutesAllowed()
 * @usage
 *   import { aiModelDefaults } from './config-ai-models.js';
 *   const config = { ...aiModelDefaults(), ... };
 * @version-history
 *   2026-12-16 — aiPrivacyDemoNotice (AIMEAT_AI_PRIVACY_DEMO_NOTICE): a demonstration server says so on its privacy page.
 *   2026-11-07 — aiAllowedModels (AIMEAT_AI_ALLOWED_MODELS) and aiModelsLocked (AIMEAT_AI_MODELS_LOCKED):
 *     the operator's model rules for every AI call on the node (Jouni, 2026-11-07).
 *   2026-11-01 — The buyer's AI region choice (AIMEAT_AI_REGION_MODE: eu, eu-only, own; Jouni, 2026-11-01).
 *   2026-10-31 — aiGenRules (AIMEAT_AI_GEN_RULES, default empty: every rule off).
 *   2026-10-31 — The OpenRouter region (AIMEAT_AI_OPENROUTER_REGION, _REGION_FALLBACK, _REGIONS,
 *     _REGION_PERSON_CHOICE; Jouni, 2026-10-31).
 *   2026-10-25 — aiFreeModelLastResort (AIMEAT_AI_FREE_MODEL_LAST_RESORT, default true; secaudit2026oct22
 *     follow-up, the developer's ruling on the free model).
 *   2026-10-25 — aiNodeKeyMaxOutputTokens (AIMEAT_AI_NODE_KEY_MAX_OUTPUT_TOKENS, default 32000, 0 = no
 *     limit; secaudit2026oct22, node-key-allowance-precheck-unbounded-call-cost).
 *   v1.6.1 — 2026-10-12 — /v1/ai/settings is not among the removed routes: it holds the budget.
 *   v1.6.0 — 2026-10-12 — AI_LEGACY_SETTINGS_ROUTES_REMOVED_IN (4.0.0): from it the legacy AI settings
 *     routes are off whatever AIMEAT_AI_LEGACY_SETTINGS_ROUTES says (Core 2026-11 HTTP-08).
 *   v1.5.0 — 2026-10-05 — aiNodeKeyWhenSpent, aiNodeKeyAccountDailyUsd, aiNodeKeyNodeDailyUsd: what the
 *     node's key does once a person's allowance is spent (secaudit 2026-10, AI-1).
 *   v1.4.0 — 2026-09-28 — Capabilities for apps and agents (System 2 plan, V5): modelDefaultTts,
 *     modelDefaultEmbed and ttsVoiceDefault.
 *   v1.3.0 — 2026-09-28 — The model catalogue (System 2 plan, V4): aiCatalogRefresh, aiPriceOverrides,
 *     aiCatalogSources.
 *   v1.2.0 — 2026-09-28 — The operator's AI providers (System 2 plan, V3): aiProviders,
 *     aiBuiltinProviders, aiProviderEgress, aiProviderTypes and aiFixedBaseUrlOverrides; and
 *     aiLegacySettingsRoutes, the flag of the deprecated settings routes.
 *   v1.1.0 — 2026-09-28 — aiRecommendedModels (AIMEAT_AI_RECOMMENDED_MODELS), System 2 plan V2.
 *   v1.0.0 — 2026-09-28 — Extracted from config.ts (pure extraction; no behaviour change), ahead of
 *     the recommended-models setting of the System 2 plan.
 */
import type { AiCapabilityConfig } from './config/types-ai.js';
import { getSoftwareVersion, versionAtLeast } from './utils/version.js';

/**
 * The release in which the AI settings routes from before providers (/v1/openrouter/settings,
 * /models, /test) are gone: from it they answer 410 whatever AIMEAT_AI_LEGACY_SETTINGS_ROUTES says
 * (routes/openrouter.ts legacyAiSettingsRoute). GET and POST /v1/ai/settings stay: the daily budget,
 * the per-app caps and the app allowlist have no successor under /v1/ai/providers.
 */
export const AI_LEGACY_SETTINGS_ROUTES_REMOVED_IN = '4.0.0';

/** Whether the legacy AI settings routes still answer: the setting, and only before the removal. */
export function aiLegacySettingsRoutesAllowed(
  config: Pick<AiCapabilityConfig, 'aiLegacySettingsRoutes'>, version: string = getSoftwareVersion(),
): boolean {
  return config.aiLegacySettingsRoutes && !versionAtLeast(version, AI_LEGACY_SETTINGS_ROUTES_REMOVED_IN);
}

type AiModelSettings = Pick<AiCapabilityConfig,
  'openrouterInstanceKey' | 'chatFreeAllowanceUsd' | 'modelFreeFallback' | 'aiFreeModelLastResort'
  | 'aiOpenrouterRegion' | 'aiOpenrouterRegionFallback' | 'aiOpenrouterRegions' | 'aiOpenrouterRegionPersonChoice' | 'aiPrivacyDemoNotice'
  | 'aiRegionMode' | 'aiNodeKeyWhenSpent' | 'aiNodeKeyAccountDailyUsd' | 'aiNodeKeyNodeDailyUsd' | 'aiNodeKeyMaxOutputTokens'
  | 'modelDefaultChat' | 'modelDefaultReasoning' | 'modelDefaultExecution'
  | 'modelDefaultVision' | 'modelDefaultStt' | 'modelDefaultImage' | 'sttLanguageDefault'
  | 'modelDefaultTts' | 'modelDefaultEmbed' | 'ttsVoiceDefault'
  | 'aiRecommendedModels' | 'aiAllowedModels' | 'aiModelsLocked' | 'aiGenRules' | 'aiProviders' | 'aiBuiltinProviders' | 'aiProviderEgress'
  | 'aiProviderTypes' | 'aiFixedBaseUrlOverrides' | 'aiLegacySettingsRoutes'
  | 'aiCatalogRefresh' | 'aiPriceOverrides' | 'aiCatalogSources'>;

/** A non-negative amount from the environment, or `fallback` when it is missing or not a number. */
function nonNegative(raw: string | undefined, fallback: number): number {
  const n = raw === undefined || raw.trim() === '' ? NaN : Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

/** The node's AI key and model defaults, from the environment. */
export function aiModelDefaults(): AiModelSettings {
  return {
    openrouterInstanceKey: process.env.AIMEAT_OPENROUTER_INSTANCE_KEY ?? '',
    chatFreeAllowanceUsd: parseFloat(process.env.AIMEAT_CHAT_FREE_ALLOWANCE_USD ?? '0') || 0,
    modelFreeFallback: process.env.AIMEAT_MODEL_FREE_FALLBACK ?? 'openrouter/free',
    aiFreeModelLastResort: process.env.AIMEAT_AI_FREE_MODEL_LAST_RESORT !== 'false',
    aiOpenrouterRegion: process.env.AIMEAT_AI_OPENROUTER_REGION === 'eu' || process.env.AIMEAT_AI_OPENROUTER_REGION === 'us'
      ? process.env.AIMEAT_AI_OPENROUTER_REGION : 'any',
    aiOpenrouterRegionFallback: process.env.AIMEAT_AI_OPENROUTER_REGION_FALLBACK === 'off' || process.env.AIMEAT_AI_OPENROUTER_REGION_FALLBACK === 'any'
      ? process.env.AIMEAT_AI_OPENROUTER_REGION_FALLBACK : 'us',
    aiOpenrouterRegions: process.env.AIMEAT_AI_OPENROUTER_REGIONS ?? 'eu,us,any',
    aiOpenrouterRegionPersonChoice: process.env.AIMEAT_AI_OPENROUTER_REGION_PERSON_CHOICE !== 'false',
    aiPrivacyDemoNotice: process.env.AIMEAT_AI_PRIVACY_DEMO_NOTICE === 'true',
    aiRegionMode: ['eu', 'eu-only', 'own'].includes(process.env.AIMEAT_AI_REGION_MODE ?? '') ? process.env.AIMEAT_AI_REGION_MODE! : '',
    aiNodeKeyWhenSpent: process.env.AIMEAT_AI_NODE_KEY_WHEN_SPENT === 'limits' ? 'limits' : 'refuse',
    aiNodeKeyAccountDailyUsd: nonNegative(process.env.AIMEAT_AI_NODE_KEY_ACCOUNT_DAILY_USD, 1),
    aiNodeKeyNodeDailyUsd: nonNegative(process.env.AIMEAT_AI_NODE_KEY_NODE_DAILY_USD, 10),
    aiNodeKeyMaxOutputTokens: Math.floor(nonNegative(process.env.AIMEAT_AI_NODE_KEY_MAX_OUTPUT_TOKENS, 32000)),
    modelDefaultChat: process.env.AIMEAT_MODEL_DEFAULT_CHAT ?? '',
    modelDefaultReasoning: process.env.AIMEAT_MODEL_DEFAULT_REASONING ?? '',
    modelDefaultExecution: process.env.AIMEAT_MODEL_DEFAULT_EXECUTION ?? '',
    modelDefaultVision: process.env.AIMEAT_MODEL_DEFAULT_VISION ?? '',
    modelDefaultStt: process.env.AIMEAT_MODEL_DEFAULT_STT ?? '',
    modelDefaultImage: process.env.AIMEAT_MODEL_DEFAULT_IMAGE ?? '',
    sttLanguageDefault: process.env.AIMEAT_STT_LANGUAGE_DEFAULT ?? '',
    modelDefaultTts: process.env.AIMEAT_MODEL_DEFAULT_TTS ?? '',
    modelDefaultEmbed: process.env.AIMEAT_MODEL_DEFAULT_EMBED ?? '',
    ttsVoiceDefault: process.env.AIMEAT_TTS_VOICE_DEFAULT ?? '',
    aiRecommendedModels: process.env.AIMEAT_AI_RECOMMENDED_MODELS ?? '',
    aiAllowedModels: process.env.AIMEAT_AI_ALLOWED_MODELS ?? '',
    aiModelsLocked: process.env.AIMEAT_AI_MODELS_LOCKED === 'true',
    aiGenRules: process.env.AIMEAT_AI_GEN_RULES ?? '',
    aiProviders: process.env.AIMEAT_AI_PROVIDERS ?? '',
    aiBuiltinProviders: process.env.AIMEAT_AI_BUILTIN_PROVIDERS ?? '',
    aiProviderEgress: process.env.AIMEAT_AI_PROVIDER_EGRESS ?? '',
    aiProviderTypes: process.env.AIMEAT_AI_PROVIDER_TYPES ?? '',
    aiFixedBaseUrlOverrides: process.env.AIMEAT_AI_FIXED_BASEURL_OVERRIDES ?? '',
    aiLegacySettingsRoutes: process.env.AIMEAT_AI_LEGACY_SETTINGS_ROUTES !== 'false'
      && !versionAtLeast(getSoftwareVersion(), AI_LEGACY_SETTINGS_ROUTES_REMOVED_IN),
    aiCatalogRefresh: process.env.AIMEAT_AI_CATALOG_REFRESH === 'daily' || process.env.AIMEAT_AI_CATALOG_REFRESH === 'off'
      ? process.env.AIMEAT_AI_CATALOG_REFRESH : 'weekly',
    aiPriceOverrides: process.env.AIMEAT_AI_PRICE_OVERRIDES ?? '',
    aiCatalogSources: process.env.AIMEAT_AI_CATALOG_SOURCES ?? '',
  };
}
