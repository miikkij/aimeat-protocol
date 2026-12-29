/**
 * @file route-plan.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which providers may answer one call, in order, and why each of the others may not
 *   (docs/internal/llmproviderintegrations/11, sections 6 and 7). prepareAiCall (services/
 *   ai/completion.ts) runs this; the gateway tries the candidates (services/ai/internal/route-run.ts).
 *
 *   THE CALL SAYS AT LEAST THE CAPABILITY. The less it says, the more the node chooses:
 *   - a model (`anthropic:claude-opus-5-5` or a bare id): only that model, on the owner's providers of
 *     its type in their default order. A fallback may only be the same model on another provider.
 *   - a provider (an id, or a type): that provider's model for the capability. No fallback: the
 *     caller named the provider.
 *   - a role (services/ai/roles.ts): the role's providers for the capability, in its order, each with
 *     the role's model or its own. Nothing else after them: the owner chose exactly these.
 *   - the capability only: the agent's list, the owner's list, then the owner's providers marked for
 *     the pool (`extendToPool`), and only when the owner has none of those, the node's default.
 *
 *   EVERY CANDIDATE PASSES THE FILTERS BEFORE ANYTHING IS SPENT, in the order of plan 03 section 4:
 *   the capability is on, the requirements hold, the model policy allows the model, a key exists, the
 *   capability is tested (only for a candidate the node chose, and only the owner's providers: the
 *   operator answers for the node's), and a fallback does not take data off this machine when the
 *   first provider was local. A rejected candidate is kept with its reason, so the refusal names what
 *   to fix and an AI can fix it. A FAILING capability waits behind the working ones and is tried when
 *   nothing else is left: skipping is for going round a fault, never for refusing a call.
 *
 *   THE NODE'S DEFAULT IS THE LAST CANDIDATE, AND ONLY WHEN THE OWNER'S LIST IS EMPTY (plan 11,
 *   section 5). An owner whose own provider cannot answer is told why; the node's key does not
 *   quietly step in. That is also exactly what the node did before providers existed: a person with
 *   a key of their own never had the node's key spent for them.
 *
 *   A LIST WITH NO KEY IS AN EMPTY LIST. A provider record stays when the owner removes only its key.
 *   When every provider of the owner's list lacks a key (the owner's and the calling agent's), the
 *   node's default follows it, as for an owner with no provider (RawOrder.whenKeyless). A call that
 *   names the provider or a role is still told that the key is missing, and a list with a provider on
 *   this machine stays on it unless the owner's rules allow leaving it.
 * @structure
 *   ChosenBy · AiCandidate · RejectedCandidate · RoutePlanInput · planRoute · refusalFor
 * @version-history
 *   2026-12-29 — A refusal for a spent allowance names the empty pocket in its details (spentDetails).
 *   2026-12-28 — `mayUse`: the rules of the content read for the call decide each model, the free and the EU model
 *     included (ai-record/models-of-call.ts; security review portion 89).
 *   2026-12-24 — One rule for a list with no key: when the node's own provider refuses too, its refusal is the
 *     answer (security review portion 38).
 *   2026-12-23 — The refusal of a held key carries that key's own words (key-binding.ts; security review
 *     portion 31, D7).
 *   v1.15.2 — 2026-12-23 — The same model for a fallback is asked with its date and `:free`
 *     (catalog/equivalence.ts answersAsSameModel; security review portion 38, F-53615d6e54).
 *   v1.15.1 — 2026-12-22 — A provider whose saved key cannot be used now is not one without a key, and an
 *     embedding follows to the node only with the model the policy lets it have there, compared with the
 *     provider it stands in for (security review portion 31, round 12).
 *   v1.15.0 — 2026-12-22 — A provider of the owner's that takes a key and has none saved does not keep the
 *     call from the node's providers: removing only the key had left the owner's agents and chat without
 *     a model on a node with a key of its own.
 *   v1.14.2 — 2026-12-22 — The owner's key is read for the provider the call is planned with, as an agent's was (key-binding.ts openStoredKey).
 *   v1.14.1 — 2026-12-22 — A candidate says when the model is the account's own choice on a provider of the
 *     node (accountModel), and such a provider is skipped for what failed for this account alone
 *     (ai/internal/health.ts; security review portion 31, F-32b2bf8374).
 *   v1.14.0 — 2026-12-22 — Security review portion 31: speech, transcription, embeddings and unpriced
 *     pictures on the node's key are priced and held (F-6857f5f329); a provider the operator pays by an
 *     environment key asks the account's allowance (F-dcb0509f9a); the EU-only replacement model meets
 *     the policy and the ceiling (F-e9114ed9cf); the rules about moving away from the first provider
 *     read the first provider of the order, passed over or not (F-ae08eb212c); a call refused because
 *     the saved key is held names the changed address instead of a missing key, with the reason
 *     `key-held` of its own (F-e3659c17ab).
 *   v1.14.0 — 2026-12-23 — The node's default follows a list whose every provider has no key: removing
 *     only the key of the owner's provider stopped every agent run and the chat with NO_API_KEY.
 *   v1.13.0 — 2026-11-07 — `modelsLocked`: under the operator's lock a model the owner set on a provider
 *     of their own is set aside, and the policy picks (Jouni, 2026-11-07).
 *   v1.12.0 — 2026-11-01 — `requires.tools`: a call that sends tools does not go to a region whose
 *     endpoint for the model has no tool calling; in eu-only (ai.region_mode) a model the node chose
 *     that the EU does not offer becomes EU_ONLY_TEXT_MODEL before it is priced, and the free model
 *     is off (freeModelOf, freeLastResortOf).
 *   v1.11.0 — 2026-10-31 — An OpenRouter candidate's target is its region's address (eu, us or any;
 *     ai/openrouter-region.ts), decided from the model and the key that pays; a model no allowed
 *     region offers is rejected with reason 'region' (AI_MODEL_NOT_IN_REGION). Jouni, 2026-10-31.
 *   v1.10.0 — 2026-10-29 — The node's key at its own spending limit (nodeKeyStanding 'node-key-spent')
 *     refuses with AI_BALANCE_SPENT, and the free model takes over only when the account itself
 *     turned it on (rules.freeModelLastResort true), never on the node's default: the person chooses
 *     it on the notice (UX review 2026-10-29, A1).
 *   v1.9.1 -- 2026-10-27 -- A node-key call is priced by everything it sends (estimate.inputTokens: tools,
 *     pictures, files), not only its prompt; the owner's own ceiling reads promptTokens as before.
 *     A node-key text call on a model the catalogue does not price is priced by the
 *     settlement's fallback rates (catalog/price.ts uncataloguedTextCost) and holds at most what is left,
 *     so calls side by side no longer run unheld; with nothing left it is a spent allowance (secaudit2026oct26).
 *   v1.9.0 — 2026-10-25 — The free model on the node's key is the last resort only: a degraded candidate
 *     waits behind every other candidate, and the account's rule freeModelLastResort (null: the node's
 *     ai.free_model_last_resort) can switch it off, so the call is refused with 402 and the price
 *     (secaudit2026oct22 follow-up; Jouni, 2026-10-25).
 *   v1.8.0 — 2026-10-25 — A node-key candidate is priced before it runs from the prompt's size and the
 *     answer's length, at most ai.node_key_max_output_tokens, and a call that costs more than is left
 *     for the account (less its calls in flight) is a spent allowance: the free model for a text call
 *     that named none, else 402 with the price. The candidate carries `nodeKey` (estimate and length)
 *     to the call (ai/node-key-hold.ts; secaudit2026oct22, node-key-allowance-precheck-unbounded-call-cost).
 *   v1.7.0 — 2026-10-05 — The node's key asks nodeKeyStanding (ai-allowance.ts): once it may not pay,
 *     a call that names its model is refused like any other, instead of running on the node's key
 *     with no limit but the caller's own budget (secaudit 2026-10, AI-1).
 *   v1.6.0 — 2026-10-02 — A rejected candidate carries the provider's title, so the person's sentence
 *     can name it; the refusal's AI-facing fix is `agentFix`, and `fix` is the person's
 *     (ai-fix-words.ts, added where prepareAiCall refuses).
 *   v1.5.0 — 2026-09-28 — `minContext`: a model the catalogue says reads less than an app's role needs
 *     is passed over (reason 'too-small'), the call side of roles-fit.ts.
 *   v1.4.0 — 2026-09-28 — A role's order (`roleOrder`, chosenBy 'role'): the owner's explicit choice, so
 *     its untested providers are not skipped, as a named provider is not.
 *   v1.3.0 — 2026-09-28 — An extension provider (V6): its target carries the runner of its `ai.<op>`
 *     actions, and the address allowlist does not apply (its manifest's hosts do, in the runner).
 *   v1.2.0 — 2026-09-28 — Capabilities for apps and agents (V5): the app's prefer.* orders the owner's
 *     candidates (byAppPreference, chosenBy 'app-prefer'); an embedding falls back only to the same
 *     model, and speech only when speechVoiceMayChange; files only on a model that reads them, or on
 *     OpenRouter with a PDF engine.
 *   v1.1.0 — 2026-09-28 — With the model catalogue (V4): a named model falls back to the same model at
 *     another type (catalog/equivalence.ts); poolOrder `cheapest` orders the pool by the catalogue's
 *     text price; the owner's maxCostPerCallUsd skips a candidate the catalogue prices above it.
 *   v1.0.0 — 2026-09-28 — Initial (V3 of the System 2 plan).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import { AiCompletionError } from '../../ai-record/errors.js';
import { chooseModel, freeModelAllowed, type LoadedPolicy, type PolicyCallContext } from '../policy-gate.js';
import { parseModelRef, refOf } from '../policy.js';
import {
  TYPE_CAPABILITIES, typeAllowed, providerTarget, NODE_OPENROUTER_ID, type AiProvider,
} from '../providers.js';
import { readAgentProviderKey, readOwnerProviderKey } from '../provider-store.js';
import { AGENT_KEY_PREFIX, heldKeyRefusal, heldKeysOf, keyHostsOf, providerKeyRecords } from '../key-binding.js';
import { healthKey, nodeSkipReason, seedHealth, skipReason, statusOf } from './health.js';
import { nodeDefaultModels } from '../model-defaults.js';
import { defaultsFor, type LoadedRouting, type RoutingRules } from '../routing.js';
import { isFixedType, type AiCapability, type AiOp, type AiTarget } from '../../ai-record/types.js';
import { UNSET_MODEL } from './unset-model.js';
import { catalogModel } from '../../ai-catalog/store.js';
import { textPricePerMtok } from '../../ai-catalog/price.js';
import { estimatedCallPrice, inputPriceUsd, type CallEstimate } from './call-estimate.js';
import { answersAsSameModel, equivalentModels } from '../catalog/equivalence.js';
import { extensionRunner } from './extension-provider.js';
import { nodeKeyOutputCap, nodeKeyRoomUsd, tooCostlyMessage, type NodeKeyHold } from '../node-key-hold.js';
import { decideRegion, euOnlyModelFor, freeLastResortOf, freeModelOf, regionChoiceFor, type OpenRouterRegion } from '../openrouter-region.js';
import { nodeOpenRouterKey } from '../node-openrouter-key.js';

export type ChosenBy = 'call-model' | 'call-provider' | 'role' | 'app-prefer' | 'agent-default' | 'owner-default' | 'pool' | 'node-default';

export interface AiCandidate {
  provider: AiProvider;
  model: string;
  target: AiTarget;
  keyScope: 'agent' | 'own' | 'node';
  chosenBy: ChosenBy;
  policyChoseModel: boolean;
  /** A provider of the node only: the model is the account's choice, not the operator's, so a failure
   *  on it says little about the provider for the other accounts (ai/internal/health.ts). */
  accountModel?: boolean;
  /** Node key only: what is left of the owner's allowance. */
  allowanceRemainingUsd?: number;
  /** The allowance was spent and the free model answers instead of a refusal. */
  degradedToFree?: boolean;
  /** Node key only: the call's estimate, held while it runs, and the answer's length (ai/node-key-hold.ts). */
  nodeKey?: NodeKeyHold;
  /** OpenRouter only: the region the call goes to and the one it was meant for (ai/openrouter-region.ts). */
  region?: { used: OpenRouterRegion; wanted: OpenRouterRegion };
}

/** What ai-allowance.ts nodeKeyStanding answers: may the node's key pay one more call, and if not, why. */
export interface NodeKeyAnswer {
  remainingUsd: number;
  mayPay: boolean;
  reason?: string;
  message?: string;
  /** What one more call may cost this account (ai-allowance.ts NodeKeyStanding). */
  headroomUsd?: number;
  nodeHeadroomUsd?: number;
  /** When a monthly amount is full again (allowance.ts NodeKeyStanding). */
  fullAgain?: string;
  /** The node gives no allowance, so none limits this key (`provider` only). */
  unlimited?: boolean;
}

export type RejectReason =
  | 'problem' | 'type-not-allowed' | 'capability-off' | 'requires-local' | 'host-not-allowed' | 'no-model'
  | 'policy' | 'no-key' | 'key-held' | 'node-key-host' | 'allowance-spent' | 'untested' | 'failing' | 'leaves-machine' | 'too-costly'
  | 'too-small' | 'region' | 'content-rule';

export interface RejectedCandidate {
  provider: string;
  /** The provider's name as the owner gave it, for a sentence that names it. */
  title?: string;
  model?: string;
  reason: RejectReason;
  message: string;
  /** The refusal this reason is, when it is one on its own (a policy refusal, a spent allowance). */
  error?: AiCompletionError;
}

export interface RoutePlanInput {
  storage: Storage;
  config: AimeatConfig;
  gaii: string;
  op: AiOp;
  capability: AiCapability;
  providers: { node: AiProvider[]; owner: AiProvider[] };
  routing: LoadedRouting;
  rules: RoutingRules;
  policy: LoadedPolicy;
  policyCtx: Omit<PolicyCallContext, 'providerType'>;
  /** The model the caller named. */
  requested?: string;
  /** The provider the caller named: an id, or a type. */
  namedProvider?: string;
  /** The caller's own word on fallback; the rules decide when it says nothing. */
  fallback?: boolean;
  /** `tools`: the call sends tools, so a region whose endpoint for the model has no tool calling does not take it. */
  requires?: { local?: boolean; tools?: boolean };
  agent?: string;
  /**
   * The model the owner's legacy setting and the node's defaults give this capability: what a
   * migrated provider and the node's own OpenRouter provider use when a call names none, which is
   * what every call used before providers existed (ai-model-defaults.ts).
   */
  legacyModel: (capability: AiCapability) => string | undefined;
  /** The operator's lock (ai.models_locked, node-model-rules.ts): a model the owner set on one of their
   *  own providers is set aside, and the policy's first allowed model for that provider is used. */
  modelsLocked?: boolean;
  /** Whether the node's key may pay for this owner (ai-allowance.ts nodeKeyStanding), read at most once.
   *  The shape is written out here: importing it would close a cycle through ai/completion.ts.
   *  `openrouter` is the node's own OpenRouter key, `provider` a key the operator named for a provider. */
  nodeAllowance: (key: 'openrouter' | 'provider') => Promise<NodeKeyAnswer>;
  /** What the call will use, for the owner's price ceiling: the prompt's tokens (a quarter of its
   *  length) and the answer's cap. Absent, a text call is estimated at 1024 tokens each way.
   *  `inputTokens` is everything the call sends (ai/call-size.ts): a call on the node's key is priced by it. */
  estimate?: CallEstimate;
  /** The app's order of preference for this capability, from `prefer.<capability>` in its meta:
   *  provider types and model references. It orders the owner's candidates and adds none. */
  appPrefer?: string[];
  /**
   * The call's role's order for this capability (services/ai/roles.ts): the owner's providers, each
   * with the model the role gives it or its own. It replaces the defaults and the pool; nothing else is
   * tried after it, since the owner chose exactly these for the role.
   */
  roleOrder?: Array<{ provider: string; model?: string }>;
  /** The least context an app's role says it needs (`role.<name>.context=`): a model the catalogue
   *  says reads less is passed over. A model the catalogue does not know is not. */
  minContext?: number;
  /** Whether the content read for the call may go to this model (`<type>:<model>`; ai-record/models-of-call.ts).
   *  A model it refuses is passed over. */
  mayUse?: (ref: string) => boolean;
}

/** The capabilities whose price is per token, so the pool can be ordered by it. */
const TOKEN_PRICED: readonly AiCapability[] = ['text', 'vision', 'files'];
const DEFAULT_ESTIMATE_TOKENS = 1024;

/** What one call would cost on this model by the catalogue, or undefined when it has no price. */
function estimateCallUsd(type: string, model: string, capability: AiCapability, est?: RoutePlanInput['estimate']): number | undefined {
  const m = catalogModel(type, model);
  if (!m) return undefined;
  if (capability === 'image') return m.price.perImage;
  if (!TOKEN_PRICED.includes(capability) || (m.price.inPerMtok === undefined && m.price.outPerMtok === undefined)) return undefined;
  const inTok = est?.promptTokens ?? DEFAULT_ESTIMATE_TOKENS;
  const outTok = est?.maxTokens ?? DEFAULT_ESTIMATE_TOKENS;
  return (inTok * (m.price.inPerMtok ?? 0) + outTok * (m.price.outPerMtok ?? 0)) / 1e6;
}

export interface RoutePlan {
  candidates: AiCandidate[];
  rejected: RejectedCandidate[];
  chosenBy: ChosenBy;
  allowFallback: boolean;
  /** True when the owner's own list (defaults and pool) named anything for this capability. */
  ownerListed: boolean;
}

const nodeScope = (p: AiProvider, gaii: string): string => p.source === 'owner' ? gaii : 'node';

function serves(p: AiProvider, cap: AiCapability): boolean {
  return !!p.capabilities[cap]?.enabled && TYPE_CAPABILITIES[p.type].includes(cap);
}

/** In the owner's pool: marked for it, or the migrated provider, which was the owner's only one. */
function inPool(p: AiProvider, cap: AiCapability): boolean {
  return serves(p, cap) && (p.capabilities[cap]!.pool || !!p.legacy);
}

/** The model a provider uses for a capability when the call names none. */
function modelOf(p: AiProvider, cap: AiCapability, input: RoutePlanInput): string | undefined {
  if (p.legacy || p.id === NODE_OPENROUTER_ID) return input.legacyModel(cap) ?? (input.modelsLocked ? undefined : p.capabilities[cap]?.model);
  return input.modelsLocked ? undefined : p.capabilities[cap]?.model;
}

/** Whether this is the model the operator chose for a provider of the node: its own capability's model,
 *  or for the node's OpenRouter key one of the node's defaults or the free router. */
function isNodeModel(config: AimeatConfig, p: AiProvider, cap: AiCapability, model: string): boolean {
  const own = p.id === NODE_OPENROUTER_ID ? [...nodeDefaultModels(config), freeModelOf(config)] : [p.capabilities[cap]?.model];
  return own.some(m => !!m && (m === model || parseModelRef(m).id === model));
}

/** One entry of the raw order: the provider, who chose it, and for a same-model fallback on another
 *  type the model's reference there (`openrouter:anthropic/claude-opus-5.5`). */
type RawEntry = [AiProvider, ChosenBy, string?];

interface RawOrder {
  list: RawEntry[]; chosenBy: ChosenBy; ownerListed: boolean;
  /** The node's providers, tried when every provider of the list takes a key and has none saved: such a
   *  list is the list of an owner who set up nothing. Empty for a named provider and a role. */
  whenKeyless: RawEntry[];
}

/** The ordered list before any filter. */
function rawOrder(input: RoutePlanInput): RawOrder {
  const { providers, capability } = input;
  const all = [...providers.owner, ...providers.node];
  const byId = new Map(all.map(p => [p.id, p]));
  const seen = new Set<string>();
  const out: RawEntry[] = [];
  const push = (p: AiProvider | undefined, by: ChosenBy, ref?: string) => { if (p && !seen.has(p.id)) { seen.add(p.id); out.push(ref ? [p, by, ref] : [p, by]); } };

  if (input.namedProvider) {
    const named = byId.get(input.namedProvider)
      ?? providers.owner.find(p => p.type === input.namedProvider) ?? providers.node.find(p => p.type === input.namedProvider);
    if (!named) {
      throw new AiCompletionError('AI_PROVIDER_NOT_CONFIGURED', 400,
        `No provider '${input.namedProvider}' is set up for you. Providers you can use: ${all.map(p => p.id).join(', ') || 'none yet'}.`,
        { provider: input.namedProvider, next: { description: 'List your AI providers', method: 'GET', url: '/v1/ai/providers' } });
    }
    push(named, 'call-provider');
    return { list: out, chosenBy: 'call-provider', ownerListed: true, whenKeyless: [] };
  }

  if (input.roleOrder && !input.requested) {
    // A role: its providers in its order, each with the role's model for it (carried like a same-model
    // reference, so the policy judges it and a refusal moves to the next place). A provider the owner
    // no longer has is left out; a list with none left refuses in planRoute.
    for (const e of input.roleOrder) {
      const p = byId.get(e.provider);
      if (p) push(p, 'role', e.model);
    }
    return { list: out, chosenBy: 'role', ownerListed: true, whenKeyless: [] };
  }

  const d = defaultsFor(capability, input.routing);
  const ordered: Array<[AiProvider, ChosenBy]> = [];
  for (const id of d.agent) { const p = byId.get(id); if (p) ordered.push([p, 'agent-default']); }
  for (const id of d.owner) { const p = byId.get(id); if (p) ordered.push([p, 'owner-default']); }
  if (input.rules.extendToPool) {
    const pool = providers.owner.filter(p => inPool(p, capability));
    // `cheapest` orders the pool by the catalogue's text price (unpriced last); `priority` and
    // `fastest` keep the owner's order, since the node measures no latency to order by yet.
    if (input.rules.poolOrder === 'cheapest' && TOKEN_PRICED.includes(capability)) {
      const priceOf = (p: AiProvider) => { const m = modelOf(p, capability, input); return m ? textPricePerMtok(p.type, m) ?? Infinity : Infinity; };
      pool.sort((a, b) => priceOf(a) - priceOf(b));
    }
    for (const p of pool) ordered.push([p, 'pool']);
  }
  const ownerListed = ordered.length > 0;

  const typed = input.requested ? parseModelRef(input.requested).type : undefined;
  if (input.requested) {
    // A named model: that model's type, on the owner's providers in their order, then the node's.
    const ofType = (p: AiProvider) => !typed || p.type === typed;
    for (const [p] of ordered) if (ofType(p)) push(p, 'call-model');
    for (const p of providers.owner) if (ofType(p) && serves(p, capability)) push(p, 'call-model');
    const ofNode = providers.node.filter(p => ofType(p) && serves(p, capability));
    if (!out.length || typed) for (const p of ofNode) push(p, 'call-model');
    // Then the same model at another type, as the catalogue matches it (catalog/equivalence.ts): the
    // only fallback a named model has (plan 11, section 6).
    if (out.length && typed) {
      for (const m of equivalentModels(typed, parseModelRef(input.requested).id)) {
        for (const p of all) if (p.type === m.type && serves(p, capability)) push(p, 'call-model', `${m.type}:${m.id}`);
      }
    }
    if (!out.length && typed) {
      throw new AiCompletionError('AI_PROVIDER_NOT_CONFIGURED', 400,
        `The model "${input.requested}" names a provider you have not set up: you have no ${typed} provider. `
        + `Add one, or name a model of a provider you have (${all.map(p => `${p.id} (${p.type})`).join(', ') || 'none yet'}).`,
        { model: input.requested, provider: typed, next: { description: 'List your AI providers', method: 'GET', url: '/v1/ai/providers' } });
    }
    return { list: out, chosenBy: 'call-model', ownerListed: true, whenKeyless: ofNode.filter(p => !seen.has(p.id)).map((p): RawEntry => [p, 'call-model']) };
  }

  for (const [p, by] of ordered) push(p, by);
  const ofNode = providers.node.filter(p => serves(p, capability) && modelOf(p, capability, input));
  if (!ownerListed) for (const p of ofNode) push(p, 'node-default');
  const preferred = (entries: RawEntry[]): RawEntry[] => (input.appPrefer?.length ? byAppPreference(entries, input.appPrefer) : entries);
  const list = preferred(out);
  return {
    list, chosenBy: list[0]?.[1] ?? 'node-default', ownerListed,
    whenKeyless: preferred(ofNode.filter(p => !seen.has(p.id)).map((p): RawEntry => [p, 'node-default'])),
  };
}

/**
 * The owner's candidates in the app's order of preference (plan 11, section 9): each preferred type
 * or model reference in turn takes the candidates of that type, and every other candidate follows in
 * the owner's order. A preferred model reference is the model that candidate uses. Nothing is added
 * and nothing is left out, so a preference the owner cannot meet never refuses a call.
 */
function byAppPreference(list: RawEntry[], prefer: string[]): RawEntry[] {
  const out: RawEntry[] = [];
  const taken = new Set<string>();
  for (const pref of prefer) {
    const ref = pref.includes(':') ? parseModelRef(pref) : null;
    const type = ref?.type ?? pref;
    for (const [p] of list) {
      if (taken.has(p.id) || p.type !== type) continue;
      taken.add(p.id);
      out.push(ref ? [p, 'app-prefer', pref] : [p, 'app-prefer']);
    }
  }
  for (const entry of list) if (!taken.has(entry[0].id)) out.push(entry);
  return out;
}

/** Which pocket was empty, for the words of the refusal (ai-fix-words.ts spentOf). */
function spentDetails(standing: NodeKeyAnswer, tooCostly: boolean): Record<string, unknown> {
  return { spent: tooCostly ? 'too-costly' : standing.reason ?? 'allowance-spent', ...(!tooCostly && standing.fullAgain ? { fullAgain: standing.fullAgain } : {}) };
}

/**
 * One call on a key the operator pays with, priced against what is left for the account (less what its
 * calls in flight hold). A price the catalogue names refuses the call when it does not fit. A guess
 * (call-estimate.ts: a model or an operation the catalogue does not price) holds at most what is left:
 * one such call runs, calls side by side see each other, and with nothing left it is a spent allowance
 * (secaudit2026oct26, node-key-unpriced-model-zero-hold; for speech, transcription, embeddings and
 * pictures since security review portion 31, F-6857f5f329).
 */
function priceOnNodeKey(
  input: RoutePlanInput, p: AiProvider, model: string, allowance: NodeKeyAnswer,
): { usd: number; room: number; tooCostly: boolean; hold: NodeKeyHold } {
  const { config, gaii, capability } = input;
  // The answer's length is at most the operator's limit. Priced by everything the call sends
  // (inputTokens: tools, pictures, files; ai/call-size.ts, secaudit2026oct26); the owner's own ceiling
  // keeps reading promptTokens.
  const maxTokens = nodeKeyOutputCap(config, input.estimate?.maxTokens);
  const cap = maxTokens ? { maxTokens } : {};
  if (!allowance.mayPay || allowance.unlimited) {
    return { usd: 0, room: 0, tooCostly: false, hold: { estimateUsd: 0, ...cap, room: allowance, ...(allowance.unlimited ? { unlimited: true } : {}) } };
  }
  const size = { maxTokens: DEFAULT_ESTIMATE_TOKENS, ...input.estimate, ...cap };
  const { usd, priced } = estimatedCallPrice(p.type, model, capability, size, { onNodeKey: true });
  const room = nodeKeyRoomUsd(gaii, allowance);
  const estimateUsd = priced ? usd : Math.min(usd, Math.max(0, room));
  return {
    usd, room, tooCostly: priced ? usd > room : !(room > 0),
    hold: {
      estimateUsd, ...cap, room: allowance, ...(priced ? {} : { guessed: true }),
      inputUsd: Math.min(estimateUsd, inputPriceUsd(p.type, model, capability, size, { onNodeKey: true })),
    },
  };
}

/** Plan the call: the candidates in order and every rejection with its reason. */
export async function planRoute(input: RoutePlanInput): Promise<RoutePlan> {
  const { storage, config, gaii, capability, rules } = input;
  const { list, chosenBy, ownerListed, whenKeyless } = rawOrder(input);
  let withoutKey = 0;
  /** The node's providers that stand in for the owner's without a key, and the model of the first of those:
   *  an embedding on the node must be comparable with it. The owner's other providers are not held to it. */
  const standIns = new Set<AiProvider>();
  let keylessModel: string | undefined;
  // Speech moves to another provider only when the owner allows another voice (plan 11, section 7).
  const allowFallback = rules.fallback && input.fallback !== false && chosenBy !== 'call-provider'
    && (capability !== 'speech' || rules.speechVoiceMayChange);
  const wanted = allowFallback ? rules.maxAttempts : 1;
  const candidates: AiCandidate[] = [];
  const rejected: RejectedCandidate[] = [];
  const reject = (p: AiProvider, reason: RejectReason, message: string, extra: Partial<RejectedCandidate> = {}) =>
    rejected.push({ provider: p.id, title: p.title, reason, message, ...extra });
  let allowance: NodeKeyAnswer | null = null;
  let envAllowance: NodeKeyAnswer | null = null;
  const deferred: Array<{ candidate: AiCandidate; message: string }> = [];
  const lastResort: AiCandidate[] = [];
  // The first provider of the order that has a model for this call, whether it may answer now or is
  // passed over (untested, failing, no key). What the rules say about moving away from the first
  // provider is judged against it: judged against the first candidate, a local provider marked failing
  // left the place to an outside one, and prompts the rules keep on this machine went out (security
  // review portion 31, F-ae08eb212c).
  let leading: AiProvider | undefined;
  const leavesMachine = (p: AiProvider): boolean => p.leaves && !rules.fallbackMayLeaveMachine
    && [candidates[0]?.provider, leading].some(first => first && first !== p && !first.leaves);
  /** Why the owner's price ceiling per call refuses this model, or null; an unpriced model passes. */
  const overCeiling = (p: AiProvider, model: string): string | null => {
    if (rules.maxCostPerCallUsd === null) return null;
    const est = estimateCallUsd(p.type, model, capability, input.estimate);
    return est !== undefined && est > rules.maxCostPerCallUsd
      ? `${p.title}'s ${model} would cost about $${est.toFixed(4)} for this call, over your ceiling of $${rules.maxCostPerCallUsd}.` : null;
  };

  /** Passes over a model that the content of the call may not go to, with that as its reason. */
  const keptFromModel = (p: AiProvider, model: string): boolean => {
    if (!input.mayUse || input.mayUse(refOf(p.type, parseModelRef(model).id))) return false;
    const message = `The rules of the content for this call do not let ${p.title}'s ${model} read it. Leave that content out, or use a model the rules allow.`;
    reject(p, 'content-rule', message, { model, error: new AiCompletionError('CLASSIFIED', 403, message, { model, capability }) });
    return true;
  };

  for (const [p, by, sameModelRef] of list) {
    if (candidates.length >= wanted) break;
    // With no fallback the provider that waits behind the working ones is the call's only one: it is
    // tried below, and the next one does not take its place.
    if (!allowFallback && deferred.length) break;
    const requested = sameModelRef ?? input.requested;
    if (p.problem) { reject(p, 'problem', p.problem); continue; }
    if (!typeAllowed(config, p.type)) { reject(p, 'type-not-allowed', `This server does not allow ${p.type} providers.`); continue; }
    if (!serves(p, capability)) { reject(p, 'capability-off', `${p.title} does not serve ${capability}.`); continue; }
    if (input.requires?.local && p.leaves) { reject(p, 'requires-local', `${p.title} is not on this machine.`); continue; }
    // An extension provider has no address: its manifest's hosts meet the allowlist in its runner.
    if (!isFixedType(p.type) && p.type !== 'extension' && config.aiProviderAllowlist.length && !config.aiProviderAllowlist.includes(new URL(p.baseUrl).hostname.toLowerCase())) {
      reject(p, 'host-not-allowed', `AI provider host "${new URL(p.baseUrl).hostname}" is not in this server's allowlist. Ask the operator to allow it.`);
      continue;
    }

    // ── the model, under the owner's policy ──
    const fallbackModel = requested ? undefined : modelOf(p, capability, input);
    // Under the operator's lock with an allowed list, the policy picks the model (chooseModel).
    const policyPicks = !!input.modelsLocked && input.policy.decision.allowed !== 'any';
    if (!requested && !fallbackModel && !policyPicks) {
      reject(p, 'no-model', `${p.title} has no model set for ${capability}.`);
      continue;
    }
    let chosen: { model: string; policyChoseModel: boolean } | null;
    try {
      chosen = chooseModel(input.policy, { ...input.policyCtx, providerType: p.type }, requested, fallbackModel);
    } catch (e) {
      // A model the CALLER named and the policy refuses is the answer to the call, not a reason to
      // try the next provider: the caller asked for that model. The same model under another type's
      // name is only a fallback, so its refusal is a rejection like any other.
      if (input.requested && !sameModelRef && e instanceof AiCompletionError && e.code === 'AI_MODEL_NOT_ALLOWED') throw e;
      if (e instanceof AiCompletionError) { reject(p, 'policy', e.message, { error: e }); continue; }
      throw e;
    }
    if (!chosen) { reject(p, 'no-model', `${p.title} has no model set for ${capability}.`); continue; }
    // A named model falls back only to the same model: every candidate after the first carries it,
    // by the catalogue's key for one model across types (catalog/equivalence.ts). So does an
    // embedding, always: another model's vectors cannot be compared with the first one's (plan 11,
    // section 7).
    const firstModel = (candidates[0] ?? deferred[0]?.candidate)?.model ?? (standIns.has(p) ? keylessModel : undefined);
    if ((input.requested || capability === 'embed') && firstModel && !answersAsSameModel(firstModel, chosen.model)) continue;
    leading ??= p;
    if (keptFromModel(p, chosen.model)) continue;
    // Files: only a model that reads them itself, unless OpenRouter converts the PDF for it with the
    // engine the owner chose (plan 11, section 3b). The node converts nothing. A model the catalogue
    // does not know is given the benefit of the doubt, as the owner turned the capability on.
    if (capability === 'files' && catalogModel(p.type, chosen.model)?.caps.fileIn === false) {
      const parser = p.capabilities.files?.parser;
      if (!(p.type === 'openrouter' && parser && parser !== 'native')) {
        reject(p, 'capability-off', `${p.title}'s ${chosen.model} does not read files itself. Choose a model that does, or for OpenRouter a PDF engine.`);
        continue;
      }
    }

    // ── the context an app's role needs, from the catalogue; a model it does not know passes ──
    if (input.minContext) {
      const context = catalogModel(p.type, chosen.model)?.limits?.context;
      if (context !== undefined && context < input.minContext) {
        reject(p, 'too-small', `${p.title}'s ${chosen.model} reads at most ${context} tokens, and this role needs ${input.minContext}.`);
        continue;
      }
    }

    // ── the price ceiling (the owner's rule), from the catalogue; an unpriced model passes ──
    const over = overCeiling(p, chosen.model);
    if (over) { reject(p, 'too-costly', over); continue; }

    // ── the key that pays ──
    let key: string | undefined;
    let keyScope: AiCandidate['keyScope'] = 'own';
    let allowanceRemainingUsd: number | undefined;
    let degradedToFree = false;
    let nodeKey: NodeKeyHold | undefined;
    let model = chosen.model;
    const agentKey = input.agent ? await readAgentProviderKey(storage, config, gaii, input.agent, p) : null;
    if (agentKey) { key = agentKey; keyScope = 'agent'; }
    else if (p.auth.type === 'node') {
      key = nodeOpenRouterKey(config) || undefined;
      keyScope = 'node';
      // EU only (ai.region_mode eu-only): a model the node chose that the EU does not offer for this
      // call becomes the EU's own default here, before it is priced; a model the caller named is kept,
      // and the region below refuses it.
      if (p.type === 'openrouter') model = await euOnlyModelFor(config, model, capability, { tools: !!input.requires?.tools }, !!input.requested);
      // A model the rules above never saw is checked against them again: the operator's allowed list,
      // the owner's policy and the owner's price ceiling (security review portion 31, F-e9114ed9cf).
      if (model !== chosen.model) {
        // The policy's question for a model the node chose is the free model's, whatever the model.
        if (!freeModelAllowed(input.policy, model, p.type)) {
          const message = `${p.title} answers in the EU only on this server. ${chosen.model} is not offered there, and the model it uses instead, ${model}, is not allowed by your model rules. Allow it, or name a model that is allowed and offered in the EU.`;
          reject(p, 'policy', message, { model, error: new AiCompletionError('AI_MODEL_NOT_ALLOWED', 403, message, { model, capability }) });
          continue;
        }
        const over = overCeiling(p, model);
        if (over) { reject(p, 'too-costly', over); continue; }
        if (keptFromModel(p, model)) continue;
      }
      allowance ??= await input.nodeAllowance('openrouter');
      allowanceRemainingUsd = allowance.remainingUsd;
      // When the node's key may not pay any more (ai-allowance.ts nodeKeyStanding: a spent allowance
      // in 'refuse' mode, or a daily limit reached in 'limits' mode): a text call that named no
      // model gets the free model when the owner's policy allows it, a call that named the free model
      // runs, and every other call is refused, the ones that name their model included. Until
      // 2026-10-05 a text call that named its model ran as named and kept spending the node's key
      // (secaudit 2026-10, AI-1); not re-choosing a model a caller named is kept, by refusing instead.
      // A call that would cost more than is left for this account is the same case: it is priced
      // here from the prompt's size and the answer's length (at most the operator's limit), less what
      // the account's calls in flight hold (ai/node-key-hold.ts; secaudit2026oct22).
      const price = priceOnNodeKey(input, p, model, allowance);
      const { tooCostly, room } = price;
      if (!allowance.mayPay || tooCostly) {
        const free = freeModelOf(config);
        const freeAllowed = input.op === 'text' && !!free && freeModelAllowed(input.policy, free, p.type);
        // The free model is the last resort, and the account's rule (or the node's default) may
        // switch it off (Jouni, 2026-10-25).
        // When the money the owner bought is spent, the free model is the owner's own choice, made on
        // the notice that tells them (Jouni, 2026-10-29): the node's default does not make it for them.
        const keySpent = allowance.reason === 'node-key-spent';
        const lastResortOn = keySpent ? rules.freeModelLastResort === true
          : rules.freeModelLastResort ?? freeLastResortOf(config);
        if (freeAllowed && !input.requested && lastResortOn) {
          if (keptFromModel(p, free)) continue;
          model = free; degradedToFree = true;
        } else if (!(freeAllowed && model === free)) {
          const spent = tooCostly ? tooCostlyMessage(price.usd, room) : allowance.message;
          if (keySpent && !tooCostly) {
            reject(p, 'allowance-spent', spent!, { error: new AiCompletionError('AI_BALANCE_SPENT', 402, spent!) });
            continue;
          }
          const message = input.op === 'text' && free && !input.requested && !freeAllowed
            ? `${spent ?? 'Your allowance on this server is used up.'} Your model policy does not allow the free model either.`
            : input.op === 'text' && free && !input.requested && !lastResortOn
              ? `${spent ?? 'Your allowance on this server is used up. Add more, or set your own key in your AI settings.'} `
                + 'The free model as the last resort is off for you; you can turn it on in your AI routing rules (freeModelLastResort).'
              : (spent ?? 'Your allowance on this server is used up. Add more, or set your own key in your AI settings.');
          reject(p, 'allowance-spent', message, { error: new AiCompletionError('QUOTA_EXHAUSTED', 402, message, spentDetails(allowance, tooCostly)) });
          continue;
        }
      }
      nodeKey = degradedToFree ? { ...price.hold, estimateUsd: 0, inputUsd: 0, guessed: false } : price.hold;
    } else if (p.auth.type === 'env') {
      key = (process.env[p.auth.env ?? ''] ?? '').trim() || undefined;
      if (!key && !p.auth.optional) { reject(p, 'no-key', `The operator named ${p.auth.env} as the key for '${p.id}', and it is not set.`); continue; }
      if (key) {
        keyScope = 'node';
        // The operator pays here too, so the account's allowance is asked, the call priced and held as
        // on the node's own key (security review portion 31, F-dcb0509f9a). On a node that gives no
        // allowance at all, such a provider is the operator's own for everyone, with no limit, as
        // before (allowance.ts nodeKeyStanding). A provider on this machine costs nothing.
        if (p.type !== 'local') {
          const standing = envAllowance ??= await input.nodeAllowance('provider');
          const price = priceOnNodeKey(input, p, model, standing);
          if (!standing.mayPay || price.tooCostly) {
            const message = price.tooCostly ? tooCostlyMessage(price.usd, price.room)
              : standing.message ?? 'Your allowance on this server is used up. Add more, or set your own key in your AI settings.';
            reject(p, 'allowance-spent', message, { error: new AiCompletionError('QUOTA_EXHAUSTED', 402, message, spentDetails(standing, price.tooCostly)) });
            continue;
          }
          if (!standing.unlimited) allowanceRemainingUsd = standing.remainingUsd;
          nodeKey = { ...price.hold, namedLengthOnly: true };
        }
      }
    } else if (p.auth.type === 'key') {
      key = (await readOwnerProviderKey(storage, config, gaii, p)) ?? undefined;
      if (!key) {
        // A key this call could use may be saved and held, because the provider's address changed after
        // it was set (key-binding.ts): that is the reason then, not that no key is set.
        const saved = (await providerKeyRecords(storage, gaii, p.id))
          .filter(r => !r.key.startsWith(AGENT_KEY_PREFIX) || r.key === `${AGENT_KEY_PREFIX}${input.agent}.${p.id}`);
        const held = saved.length ? heldKeysOf(p.id, p.title, saved, await keyHostsOf(storage, gaii, p)) : undefined;
        const nodeHost = p.legacy?.provider === 'openrouter' && p.type !== 'openrouter' && !!nodeOpenRouterKey(config);
        if (held) {
          reject(p, 'key-held', held.message, { error: heldKeyRefusal(p, held.sends_to, held.message) });
        } else if (nodeHost) {
          const message = 'This server\'s shared AI key is sent only to OpenRouter. To use another address, add your own API key in your AI settings.';
          reject(p, 'node-key-host', message, { error: new AiCompletionError('NODE_KEY_HOST', 403, message) });
        } else {
          const message = saved.length
            ? `The saved key of your provider '${p.title}' cannot be used now, so nothing is sent. Look at the provider on the AI models page.`
            : p.type === 'openrouter'
              ? 'No OpenRouter API key configured. Set one in Settings.'
              : `No API key is set for your provider '${p.title}'. Set it on the AI models page.`;
          reject(p, 'no-key', message, { error: new AiCompletionError('NO_API_KEY', 400, message) });
          // The last of a list of providers without a key: the node's own follow (RawOrder.whenKeyless),
          // unless the owner said that only the chosen providers are tried, or that an error is shown
          // instead of another provider. A provider with a saved key is the owner's choice still, whatever
          // keeps the key from use. An embedding needs the same model, as in every fallback (firstModel).
          // The rules above and below judge them as any other, so a prompt kept on this machine stays.
          if (!saved.length) {
            keylessModel ??= chosen.model;
            if (++withoutKey === list.length && allowFallback && rules.extendToPool) {
              list.push(...whenKeyless);
              for (const [q] of whenKeyless) standIns.add(q);
            }
          }
        }
        continue;
      }
    }

    // ── tested and healthy ──
    const hk = healthKey(nodeScope(p, gaii), p.id, capability);
    if (p.source === 'owner') seedHealth(hk, p.health.byCapability[capability]);
    // A role's providers are the owner's own explicit choice, like a named one.
    const nodeChose = by !== 'call-model' && by !== 'call-provider' && by !== 'role';
    const status = statusOf(hk) ?? p.health.byCapability[capability]?.status ?? 'untested';
    if (rules.onlyTested && nodeChose && p.source === 'owner' && status === 'untested') {
      reject(p, 'untested', `${p.title}'s ${capability} has not been tested. Test it on the AI models page, or name it in the call.`);
      continue;
    }
    // ── data does not leave this machine on a fallback from a local provider ──
    if (leavesMachine(p)) {
      reject(p, 'leaves-machine', `${p.title} is outside this machine, and your rules keep a fallback from a local provider on it.`);
      continue;
    }

    // ── where an OpenRouter call is processed: eu, us or any, for this model and this key ──
    let region: { used: OpenRouterRegion; wanted: OpenRouterRegion; baseUrl: string } | undefined;
    if (p.type === 'openrouter') {
      const decided = await decideRegion(config, regionChoiceFor(config, rules, keyScope), model, { tools: !!input.requires?.tools });
      if (!decided.ok) {
        reject(p, 'region', decided.message, { model, error: new AiCompletionError('AI_MODEL_NOT_IN_REGION', 400, decided.message, { region: decided.wanted, offered: decided.offered }) });
        continue;
      }
      region = { used: decided.region, wanted: decided.wanted, baseUrl: decided.baseUrl };
    }
    const target = p.type === 'extension'
      // An extension provider's target carries the runner bound to the owner and the key (V6).
      ? { ...providerTarget(p, config, key), runExtension: extensionRunner(storage, config, gaii, p, key) }
      : providerTarget(p, config, key);
    if (region) target.baseUrl = region.baseUrl;

    const candidate: AiCandidate = {
      provider: p, model, keyScope, chosenBy: by, target,
      ...(region ? { region: { used: region.used, wanted: region.wanted } } : {}),
      policyChoseModel: chosen.policyChoseModel && !degradedToFree,
      ...(allowanceRemainingUsd !== undefined ? { allowanceRemainingUsd } : {}),
      ...(degradedToFree ? { degradedToFree } : {}),
      ...(nodeKey ? { nodeKey } : {}),
      ...(p.source !== 'owner' && !input.modelsLocked && model === chosen.model && !isNodeModel(config, p, capability, model) ? { accountModel: true } : {}),
    };
    // A call that names the provider (the owner's own test among them) reaches it whatever its health:
    // the caller asked for that one, and a test is how a refused key is found fixed. Otherwise a
    // failing capability waits behind the working ones.
    // The free model on the node's key waits behind every candidate that answers with the model the
    // call would have had: it is the last resort (Jouni, 2026-10-25).
    if (degradedToFree) { lastResort.push(candidate); continue; }
    const skip = by === 'call-provider' ? null : p.source === 'owner' ? skipReason(hk) : nodeSkipReason(gaii, p.id, capability);
    if (skip) { deferred.push({ candidate, message: `${p.title}'s ${capability} is skipped: ${skip}.` }); continue; }
    candidates.push(candidate);
  }
  // The node's providers were tried after a list with no key, and the first of them gave a refusal of its
  // own (a spent balance, a policy): that is the answer, as for an owner with no provider, and the missing
  // keys come after it. One that is only passed over (outside this machine) leaves the missing key first.
  if (standIns.size && rejected[withoutKey]?.error) rejected.push(...rejected.splice(0, withoutKey));
  // SKIPPING IS FOR GOING ROUND, never for refusing. The health state exists so that a call moves past
  // a failing provider to one that works; with nothing to move to, skipping would only turn a passing
  // fault into a refusal for five minutes, so the failing one is tried: it is the probe the wait was
  // for. A provider with a refused key fails again and says so, which is the refusal the owner needs.
  if (candidates.length === 0 && deferred.length) candidates.push(...deferred.slice(0, wanted).map(d => d.candidate));
  else for (const d of deferred) reject(d.candidate.provider, 'failing', d.message);
  for (const c of lastResort) {
    if (candidates.length >= wanted) break;
    if (leavesMachine(c.provider)) {
      reject(c.provider, 'leaves-machine', `${c.provider.title} is outside this machine, and your rules keep a fallback from a local provider on it.`);
      continue;
    }
    candidates.push(c);
  }
  return { candidates, rejected, chosenBy: candidates[0]?.chosenBy ?? chosenBy, allowFallback, ownerListed };
}

/**
 * The refusal when no candidate is left. The first rejected candidate is the one the owner meant,
 * so its reason is the answer; the refusals the node gave before providers existed keep their code
 * and wording, so no caller and no test sees a change for the same situation.
 */
export function refusalFor(plan: RoutePlan, op: AiOp, capability: AiCapability, legacyModel: string | undefined): AiCompletionError {
  const first = plan.rejected[0];
  if (!first) {
    // Nothing set up at all: the node has no provider for this and the owner has none either.
    if (UNSET_MODEL[op] && !legacyModel) return new AiCompletionError(UNSET_MODEL[op]!.code, 400, UNSET_MODEL[op]!.message);
    return new AiCompletionError('NO_API_KEY', 400, 'No OpenRouter API key configured. Set one in Settings.');
  }
  if (first.reason === 'no-model' && UNSET_MODEL[op]) return new AiCompletionError(UNSET_MODEL[op]!.code, 400, UNSET_MODEL[op]!.message);
  if (first.error) return first.error;
  if (first.reason === 'host-not-allowed') return new AiCompletionError('PROVIDER_NOT_ALLOWED', 403, first.message);
  if (first.reason === 'type-not-allowed') return new AiCompletionError('AI_PROVIDER_TYPE_NOT_ALLOWED', 403, first.message);
  return new AiCompletionError('AI_CAPABILITY_UNAVAILABLE', 400,
    `No provider can answer this ${capability} call now. ${plan.rejected.map(r => r.message).join(' ')}`,
    {
      capability,
      rejected: plan.rejected.map(r => ({ provider: r.provider, ...(r.title ? { title: r.title } : {}), reason: r.reason, message: r.message })),
      agentFix: 'Set up or test a provider for this capability, or name a provider or model in the call.',
      next: { description: 'List your AI providers', method: 'GET', url: '/v1/ai/providers' },
    });
}
