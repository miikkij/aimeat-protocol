/**
 * @file capabilities.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What this caller can do with AI on this node, per capability, and what to do about
 *   each one that is off (System 2 plan, docs/internal/llmproviderintegrations/07 section 2 and 13
 *   section 2). The answer of GET /v1/ai/capabilities, aimeat_ai_capabilities and
 *   AIMEAT.ai.capabilities(): the first thing an AI reads before it plans an app or an automation.
 *
 *   THE SAME DECISION A CALL WOULD MAKE. Each capability is planned with prepareAiCall, the gate every
 *   call runs, for this caller (owner, agent or app) and nothing is spent: a capability is `on` when
 *   a call would find a candidate now, and its refusal becomes `reason` and `fix`. A second copy of the
 *   routing rules here would drift from the real one the first time either changed.
 *
 *   REASONS. The plan names six (NO_MODEL, NO_PROVIDER_SUPPORTS, NO_KEY, POLICY_EMPTY,
 *   BUDGET_EXHAUSTED, RETIRED_MODEL). Three more situations are real, so they have their own names
 *   rather than a wrong one of the six: UNTESTED (the owner's rules use only tested providers),
 *   APP_NOT_ALLOWED (the owner's app allowlist) and KEY_HELD (a saved key is not sent, because the
 *   provider's address changed; key-binding.ts). Anything else is UNAVAILABLE with the refusal's code
 *   beside it. The reasons and their words live in ai-fix-words.ts, shared with every refusal. A failing provider is never the reason a capability is off: with nothing else to try,
 *   the routing tries it (route-plan.ts), so the capability is on and a call finds out.
 * @structure CAPABILITY_ORDER · CapabilityState · aiCapabilitiesView()
 * @version-history
 *   2026-12-29 — The words of a spent allowance follow the empty pocket, as in the refusal (spentOf).
 *   2026-12-22 — The reason KEY_HELD (security review portion 31, F-e3659c17ab).
 *   2026-12-22 — The roles of an app named in `app_id` are read through the app read gate; the calling
 *     app's own are its own (security review portion 31, F-92d99a101c).
 *   2026-12-21 — The image capability has `promptChars`, the prompt limit of the model a call would use.
 *   v1.5.1 — 2026-11-25 — An unbound role's fix names the AI models page, the page's name since 2026-11-25.
 *   v1.5.0 — 2026-11-07 — `main`, `power` and, for an app that declares AI roles, `needs`: what the
 *     sign-in pill shows (ai-status.ts), from the text state planned here.
 *   v1.0.0 — 2026-09-28 — Initial (V5 of the System 2 plan).
 *   v1.0.1 — 2026-09-28 — The embed howTo says embeddings are rare and the person's decision.
 *   v1.1.0 — 2026-09-28 — `roles`: an app's declared AI roles, each bound or not with the fix; the
 *     owner's roles for the owner and their agents (services/ai/roles.ts).
 *   v1.2.0 — 2026-09-29 — content_classifier: the Content Classifier's state and fix (TARGET-082 V3).
 *   v1.3.0 — 2026-10-02 — `own_key` for the owner and their agents: what the owner's own key pays for
 *     on this node and what it never reaches (services/ai/own-key-coverage.ts).
 *   v1.4.0 — 2026-10-02 — `fix` is the person's sentence in their language; `agentFix` is the fix for
 *     an AI, `settingsUrl` opens the AI settings at the provider to fix, and `testProvider` names the
 *     provider whose test turns an UNTESTED capability on (ai-fix-words.ts, Jouni: the person was not
 *     led to the place where the test is pressed).
 *   v1.1.1 — 2026-09-28 — The settings read in aiCapabilitiesView's Promise.all is wrapped in an async
 *     function: a storage that threw synchronously left the sibling reads' rejections unhandled.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { AiCompletionError, getDailyBudgetUsd, getTodayUsage, prepareAiCall, type AiCallPlan } from './completion.js';
import type { AiCapability, AiOp } from '../ai-record/types.js';
import { TYPE_CAPABILITIES, typeAllowed, type AiProvider } from './providers.js';
import { providersForOwner } from './provider-store.js';
import { catalogMeta, catalogModel } from '../ai-catalog/store.js';
import { imagePromptLimitFor } from './catalog/internal/image-prompt-limits.js';
import { readOwnerAiPolicy, appAiMetaOf } from './policy-store.js';
import type { CallerClass } from './policy.js';
import { readRoles, rolesWithLegacy, bindingKey } from './roles.js';
import { classifierState } from '../classification/classifier-state.js';
import { ownKeyCoverage } from './own-key-coverage.js';
import type { Locale } from '../../i18n.js';
import {
  reasonOf, agentFixFor, personFixFor, personLocale, aiSettingsUrl, spentOf, type Spent, type SpentPocket, type CapabilityReason, type RequestLanguage,
} from './ai-fix-words.js';
import { mainAiOf, powerOf, appNeedsOf } from './internal/ai-status.js';

export const CAPABILITY_ORDER: readonly AiCapability[] = ['text', 'vision', 'files', 'image', 'speech', 'transcription', 'embed'];

const OP_OF: Record<AiCapability, AiOp> = {
  text: 'text', vision: 'text', files: 'text', image: 'image', speech: 'speak', transcription: 'transcribe', embed: 'embed',
};

/** One line per capability: how an app or an agent uses it. */
const HOW_TO: Record<AiCapability, string> = {
  text: 'AIMEAT.ai.complete({ app_id, prompt }) · POST /v1/ai/complete · aimeat_ai_job_start for long work',
  vision: 'AIMEAT.ai.complete({ app_id, prompt, images: [dataUrl] }) · POST /v1/ai/complete with images',
  files: 'AIMEAT.ai.complete({ app_id, prompt, files: [{ storage_key }] }) · POST /v1/ai/complete with files; the model reads the file itself',
  image: 'AIMEAT.ai.image({ app_id, prompt }) · POST /v1/ai/image · aimeat_image_generate; tell the person the price first',
  speech: 'AIMEAT.ai.speak({ app_id, input }) · POST /v1/ai/speak (NDJSON audio)',
  transcription: 'AIMEAT.ai.transcribe({ app_id, storage_key }) · POST /v1/ai/transcribe · aimeat_ai_transcribe',
  embed: 'AIMEAT.ai.embed({ app_id, input: [texts] }) · POST /v1/ai/embed · aimeat_ai_embed; rarely, only when the person decides, for a collection far larger than one prompt (skill aimeat-ai-capabilities)',
};

export type { CapabilityReason };

export interface CapabilityState {
  on: boolean;
  /** `<type>:<model id>`, when on. */
  model?: string;
  provider?: string;
  providerType?: string;
  /** Whether the data leaves this machine. */
  leaves?: boolean;
  chosenBy?: string;
  /** Which pocket pays: an agent's own key, the owner's, or the node's allowance. */
  keySource?: 'agent' | 'own' | 'node';
  /** How many providers a call could move on to after the first. */
  fallbacks?: number;
  price?: Record<string, number>;
  /** Image only: the longest prompt, in characters, the model takes (catalog/image-prompt-limits.ts). */
  promptChars?: number;
  reason?: CapabilityReason;
  /** With BUDGET_EXHAUSTED: the pocket of the node's key that is empty; absent for the person's own daily budget. */
  spent?: SpentPocket;
  code?: string;
  message?: string;
  /** The sentence the person reads, in their language, with no tool or field names. */
  fix?: string;
  /** The same fix for an AI that can act on it: tool names and parameters. */
  agentFix?: string;
  /** The AI models page, opened at the provider to fix (and its test, when a test is the fix). */
  settingsUrl?: string;
  /** For UNTESTED: the provider whose test turns the capability on. */
  testProvider?: { id: string; title: string; capability: AiCapability };
  /** For NO_PROVIDER_SUPPORTS: the provider types that serve this capability on this node. */
  providersThatCan?: string[];
  howTo: string;
}

/** The three fix fields of a capability that is off, for a reason found here rather than in a refusal. */
function offWords(config: AimeatConfig, locale: Locale, reason: CapabilityReason, cap: AiCapability, providersThatCan: string[], spent?: Spent) {
  return { fix: personFixFor(locale, reason, cap, undefined, spent), agentFix: agentFixFor(reason, cap, providersThatCan, spent), settingsUrl: aiSettingsUrl(config), ...(spent ? { spent: spent.pocket } : {}) };
}

/** The provider types that serve a capability on this node, for NO_PROVIDER_SUPPORTS. */
function typesThatCan(config: AimeatConfig, cap: AiCapability): string[] {
  return (Object.keys(TYPE_CAPABILITIES) as Array<keyof typeof TYPE_CAPABILITIES>)
    .filter(t => TYPE_CAPABILITIES[t].includes(cap) && typeAllowed(config, t));
}

/** One capability: the call it would be, planned and never run. */
async function stateOf(
  storage: Storage, config: AimeatConfig, gaii: string, cap: AiCapability, ctx: CapabilityCaller, providers: AiProvider[],
  locale: Locale,
): Promise<CapabilityState> {
  const howTo = HOW_TO[cap];
  // No provider of the owner's or the node's serves it at all: the fix is a provider, whatever
  // refusal code the gate would give (an unset model, a missing key).
  if (!providers.some(p => !p.problem && p.capabilities[cap]?.enabled && TYPE_CAPABILITIES[p.type].includes(cap) && typeAllowed(config, p.type))) {
    const providersThatCan = typesThatCan(config, cap);
    return {
      on: false, reason: 'NO_PROVIDER_SUPPORTS', message: `No provider you can use serves ${cap}.`,
      ...offWords(config, locale, 'NO_PROVIDER_SUPPORTS', cap, providersThatCan), providersThatCan, howTo,
    };
  }
  let plan: AiCallPlan;
  try {
    plan = await prepareAiCall(storage, config, gaii, {
      op: OP_OF[cap], capability: cap, ...(cap === 'vision' ? { hasImages: true } : {}),
      caller: ctx.caller, ...(ctx.agent ? { agent: ctx.agent } : {}),
      ...(ctx.verifiedApp ? { verifiedApp: ctx.verifiedApp } : {}), ...(ctx.appId ? { appId: ctx.appId } : {}),
      lang: { chosen: locale },
    });
  } catch (e) {
    if (!(e instanceof AiCompletionError)) throw e;
    const reason = reasonOf(e);
    const providersThatCan = reason === 'NO_PROVIDER_SUPPORTS' ? typesThatCan(config, cap) : [];
    // prepareAiCall put the person's sentence and the link on the refusal (ai-fix-words.ts).
    const d = (e.details ?? {}) as Partial<Pick<CapabilityState, 'fix' | 'settingsUrl' | 'testProvider'>>;
    const words = offWords(config, locale, reason, cap, providersThatCan, spentOf(e));
    return {
      on: false, reason, ...(words.spent ? { spent: words.spent } : {}), code: e.code, message: e.message,
      fix: d.fix ?? words.fix, agentFix: words.agentFix, settingsUrl: d.settingsUrl ?? words.settingsUrl,
      ...(d.testProvider ? { testProvider: d.testProvider } : {}),
      ...(providersThatCan.length ? { providersThatCan } : {}), howTo,
    };
  }
  const m = catalogModel(plan.providerType, plan.model);
  const state: CapabilityState = {
    on: true, model: `${plan.providerType}:${plan.model}`, provider: plan.provider, providerType: plan.providerType,
    leaves: plan.candidates[0]?.provider.leaves ?? true, chosenBy: plan.chosenBy, keySource: plan.keyScope,
    fallbacks: Math.max(0, plan.candidates.length - 1),
    ...(m && Object.keys(m.price).length ? { price: Object.fromEntries(Object.entries(m.price).filter(([, v]) => typeof v === 'number')) as Record<string, number> } : {}),
    // The image model's prompt limit, so an app fits its prompt to the model a call will use.
    ...(cap === 'image' ? { promptChars: imagePromptLimitFor(plan.providerType, plan.model).chars } : {}),
    howTo,
  };
  if (m?.status === 'retired') {
    return { ...state, on: false, reason: 'RETIRED_MODEL', message: `${state.model} is retired: the catalogue's sources no longer list it.`, ...offWords(config, locale, 'RETIRED_MODEL', cap, []) };
  }
  return state;
}

export interface CapabilityCaller {
  caller: CallerClass;
  agent?: string;
  verifiedApp?: string;
  appId?: string;
  /** The request's word on the person's language, for the `fix` sentences. */
  lang?: RequestLanguage;
}

/**
 * The roles this caller can run as (services/ai/roles.ts). An app sees the roles it declares, each
 * bound or not with the fix, so it can show the owner what to connect instead of failing silently;
 * the owner and their agents see the owner's roles.
 */
async function rolesOf(
  storage: Storage, gaii: string, ctx: CapabilityCaller, prefs: Record<string, unknown>,
  providers: { node: AiProvider[]; owner: AiProvider[] },
): Promise<unknown[] | undefined> {
  const record = await readRoles(storage, gaii);
  const appRef = ctx.verifiedApp ?? ctx.appId;
  const app = appRef ? await appAiMetaOf(storage, gaii, appRef, { verified: !!ctx.verifiedApp }) : undefined;
  if (app?.roles?.length && (ctx.verifiedApp || ctx.caller === 'app' || ctx.appId)) {
    return app.roles.map((r) => {
      const bound = record.bindings[bindingKey(app.address ?? appRef!, r.name)];
      return {
        name: r.name, capabilities: r.capabilities, ...(r.purpose ? { purpose: r.purpose } : {}), bound: !!bound,
        ...(bound ? {} : { fix: `The owner connects the role '${r.name}' to one of their AI roles on the AI models page, or you propose it with aimeat_ai_role_set and the owner confirms. Until then a call with role '${r.name}' is refused.` }),
      };
    });
  }
  if (ctx.caller === 'app') return undefined;
  return Object.values(rolesWithLegacy(record, prefs, providers)).map((r) => ({
    id: r.id, title: r.title, ...(r.purpose ? { purpose: r.purpose } : {}),
    capabilities: Object.keys(r.capabilities).filter((c) => r.capabilities[c as AiCapability]?.length),
  }));
}

/** The whole answer for one caller. `gaii` is the payer: the owner, also for an agent's call. */
export async function aiCapabilitiesView(
  storage: Storage, config: AimeatConfig, gaii: string, ctx: CapabilityCaller,
): Promise<Record<string, unknown>> {
  const [{ node, owner }, locale] = await Promise.all([
    providersForOwner(storage, config, gaii), personLocale(storage, gaii, ctx.lang),
  ]);
  const providers = [...owner, ...node];
  // The storage read inside an async function, so a storage that throws before returning a promise
  // rejects this call rather than leaving a sibling's rejection unhandled (as provider-store.ts does).
  const [states, policy, usage, prefsRecord, ownKey] = await Promise.all([
    Promise.all(CAPABILITY_ORDER.map(cap => stateOf(storage, config, gaii, cap, ctx, providers, locale))),
    readOwnerAiPolicy(storage, gaii),
    getTodayUsage(storage, gaii),
    (async () => storage.getMemory(gaii, 'openrouter.settings'))(),
    // What the owner's own key reaches on this node. Not for an app: whose key pays is the owner's
    // business, and `budget.keySource` already tells an app whether a call would run.
    ctx.caller === 'app' ? Promise.resolve(null) : ownKeyCoverage(storage, config, gaii),
  ]);
  const prefs = (prefsRecord?.value as Record<string, unknown> | undefined) ?? {};
  const switchOf: Record<CallerClass, keyof typeof policy.appliesTo> = { owner: 'owner', chat: 'chat', agent: 'agents', app: 'apps' };
  const meta = catalogMeta();
  const textState = states[0];
  const roles = await rolesOf(storage, gaii, ctx, prefs, { node, owner });
  const capabilities = Object.fromEntries(CAPABILITY_ORDER.map((cap, i) => [cap, states[i]])) as Record<AiCapability, CapabilityState>;
  const dailyBudgetUsd = getDailyBudgetUsd(prefs);
  const forApp = ctx.caller === 'app';
  // TARGET-082 V3: the Content Classifier runs on the decision model or on `text`, so its state is theirs.
  // The sign-in pill's two answers (ai-status.ts) read the same planned text state.
  const [contentClassifier, main, power] = await Promise.all([
    classifierState(storage, config, gaii, textState),
    mainAiOf(storage, gaii, textState.on, forApp),
    powerOf(storage, config, gaii, textState, { dailyBudgetUsd, spentTodayUsd: usage.total_cost_usd }, locale),
  ]);
  // rolesOf answers an app's declared roles (each with `bound`) or the owner's roles (without it).
  const declared = roles as Array<{ capabilities?: unknown; bound?: unknown }> | undefined;
  const needs = appNeedsOf(declared?.some(r => 'bound' in r) ? declared : undefined, capabilities, aiSettingsUrl(config));
  return {
    capabilities,
    content_classifier: contentClassifier,
    ...(roles ? { roles } : {}),
    main,
    power,
    ...(needs.length ? { needs } : {}),
    policy: { mode: policy.mode, appliesToCaller: policy.mode !== 'open' && !!policy.appliesTo[switchOf[ctx.caller]] },
    budget: {
      dailyBudgetUsd, spentTodayUsd: usage.total_cost_usd,
      ...(textState.keySource ? { keySource: textState.keySource } : {}),
    },
    ...(ownKey ? { own_key: ownKey } : {}),
    catalog: { refreshedAt: meta?.refreshedAt ?? null, snapshot: meta?.snapshot ?? null },
    guide: 'node:aimeat-ai-capabilities',
  };
}
