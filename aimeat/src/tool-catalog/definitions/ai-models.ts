/**
 * @file ai-models.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Catalog metadata for the System 2 AI tools (docs/internal/llmproviderintegrations/07):
 *   the node MCP (src/mcp/ai-policy.ts), the connector MCP (src/cli/connect/mcp/tools/ai-policy.ts)
 *   and the shell dispatch (src/tool-dispatch/tool-call-defs-ai-models.ts) all read their name,
 *   description and input from here.
 * @version-history
 *   2026-12-30 -- AI first: the text says when an agent acts without a new question (Jouni, 2026-12-30).
 *   2026-12-26 — aimeat_ai_transcribe is `always`: the recording can be one another person sent.
 *   2026-12-25 — Every entry says whether its answer can hold another account's text (othersText).
 *   2026-12-23 — aimeat_ai_models says that a DeepSeek row has no ref (security review portion 38, C5).
 *   2026-12-22 — aimeat_ai_provider_key_allow: the keys saved for a provider's older address are allowed at
 *     the one it has now (security review portion 31).
 *   2026-12-22 — aimeat_ai_policy_set says that `apps` or `agents` left out keeps the stored lists and that
 *     `{}` clears them; aimeat_ai_capabilities names the reason KEY_HELD (security review portion 31).
 *   2026-12-22 — The five confirm tools say what `refused` means (the owner changed the setting after the
 *     proposal); aimeat_ai_provider_model_set says a switched-off capability stays off; aimeat_ai_providers
 *     names auth.key_held (security review portion 31).
 *   2026-12-21 — aimeat_ai_models names an image model's limits.prompt, the prompt limit per model.
 *   2026-11-20 — aimeat_ai_provider_model_set: one capability's model of the owner's own provider,
 *     propose-then-confirm, checked against the operator's lock, the catalogue and the model rules.
 *   2026-11-02 — aimeat_ai_gen_rules_set: an exception may name an ecosystem app, eco:<name> (secaudit2026nov02d round 13).
 *   2026-11-07 — aimeat_ai_routing_set names routing.model, an agent's own text model (the chat's is agent "chat").
 *   2026-10-31 — aimeat_ai_routing_set names rules.openrouterRegion and rules.openrouterRegionFallback, and
 *     aimeat_ai_providers its openrouter_region (Jouni, 2026-10-31).
 *   2026-10-27 — Every string field has a length limit from models/input-limits.ts (wish wish-sy-tteiden-validointi-pituusrajat-ja-roskan-torjunta-palveli).
 *   2026-10-25 — aimeat_ai_routing_set names rules.freeModelLastResort (secaudit2026oct22 follow-up).
 *   2026-10-31 — aimeat_ai_gen_rules (read, ai:use) and aimeat_ai_gen_rules_set (propose-then-confirm,
 *     memory:write-reserved): the generation rules (services/ai-record/gen-rules.ts).
 *   2026-10-06 —aimeat_ai_policy_set and aimeat_ai_routing_set ask ai:use as well, the word the read
 *     they make when given nothing asks (secaudit 2026-10 follow-up, A4).
 *   2026-10-05 — The group is declared `as const satisfies`, its exact field schemas are here, and each
 *     definition carries its annotations, scope and surfaces (secaudit 2026-10, M3).
 *   v1.3.2 — 2026-10-02 — aimeat_ai_capabilities names agentFix, fix and settingsUrl.
 *   v1.3.1 — 2026-09-28 — aimeat_ai_role_set's bindings: null also dismisses the app's request; a role
 *     that lacks a capability the app's role needs is refused.
 *   v1.3.0 — 2026-09-28 — AI roles: aimeat_ai_roles and aimeat_ai_role_set; `role` (AI_ROLE_PARAM) on
 *     aimeat_ai_transcribe and aimeat_ai_embed.
 *   v1.2.1 — 2026-09-28 — aimeat_ai_embed's description: only when the person decided it, for a
 *     collection far larger than one prompt; never proposed by the AI.
 *   v1.2.0 — 2026-09-28 — aimeat_ai_capabilities, aimeat_ai_models, aimeat_ai_transcribe and
 *     aimeat_ai_embed (System 2 plan, V5).
 *   v1.1.0 — 2026-09-28 — aimeat_ai_providers, aimeat_ai_provider_test and aimeat_ai_routing_set
 *     (System 2 plan, V3).
 *   v1.0.0 — 2026-09-28 — aimeat_ai_policy_set (System 2 plan, V2).
 */
import { z } from 'zod';
import { INPUT_LIMITS } from '../../models/input-limits.js';
import { type AimeatToolDefinition, agentEverywhere } from './types.js';

/** The `role` parameter of every tool that makes an AI call, in one wording (services/ai/roles.ts). */
export const AI_ROLE_PARAM = 'The AI role to run as: one of your roles (aimeat_ai_roles), or for an app a role it declares and you bound. A named model or provider wins over it.';

/** What every propose-then-confirm tool for an AI setting answers when the owner changed it meanwhile
 *  (services/ai/settings-proposal.ts). */
const CHANGED_MEANWHILE = 'If the owner changed the setting after the proposal, nothing is applied: the answer has refused '
  + '(CHANGED_SINCE_PROPOSAL) and a new proposal to show them. ';

export const aiModelTools = [
  {
    name: 'aimeat_ai_policy_set',
    caller: 'agent', othersText: 'none',
    visibility: agentEverywhere,
        annotations: { title: 'Set the AI Model Policy (Propose-then-Confirm)', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        // Which models every AI call of the owner may use: a rule the owner set over their own apps and agents.
        // Given nothing, the tool reads the policy, which GET /v1/ai/policy gates on ai:use; both
        // words, so it is offered only to an agent both of its calls admit (secaudit 2026-10 follow-up, A4).
        scope: ['memory:write-reserved', 'ai:use'],
        surfaces: ['agent', 'admin'],
    description: 'Read or change which AI models the owner\'s calls may use, with PROPOSE-THEN-CONFIRM. '
      + 'With no policy: returns the current policy and the node\'s recommended models. With a policy and no confirm_token: '
      + 'changes NOTHING and returns the current and proposed policy with a single-use token (10 min) bound to exactly that '
      + 'policy; show the change to the owner. With the token: applies it. ' + CHANGED_MEANWHILE + 'Modes: open (no limit), recommended (the node\'s '
      + 'list per capability, following its updates), custom (allow: your own list). Every reference is <type>:<model id>, '
      + 'e.g. openrouter:anthropic/claude-opus-5.5. appliesTo switches say whose calls it covers (owner, chat, agents, apps); '
      + 'apps and agents tighten it for one app (owner/file.html) or one agent; leave apps or agents out to keep the '
      + 'lists as they are, {} clears all of them, and {allow: []} clears one. Every layer only tightens. '
      + 'Suggest mode recommended when the owner has a provider and no policy.',
    input: {
      policy: { type: 'object', description: '{ mode: open|recommended|custom, allow?: [refs], appliesTo?: {owner, chat, agents, apps}, apps?: {"owner/file.html": {allow}}, agents?: {name: {allow}} }. Omit to read.' },
      confirm_token: { type: 'string', description: 'Token from the propose step; omit to propose.' },
    },
  },
  {
    name: 'aimeat_ai_gen_rules',
    caller: 'agent', othersText: 'none',
    visibility: agentEverywhere,
        annotations: { title: 'Read the Generation Rules', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        // Read by every agent that makes or brings in a picture or a video: the same word as GET /v1/ai/gen-rules.
        scope: 'ai:use',
        surfaces: ['appdev', 'agent'],
    description: 'Read the generation rules that apply to the owner\'s AI images and videos, for example people-artistic '
      + '(people only in an artistic, non-photorealistic style, never like a photograph of a real person). Returns every rule '
      + 'with its level (node: off | on | required; owner: true | false | null), the owner\'s exceptions, and for_caller: per '
      + 'medium (image, video) the rules in force for YOU and the directive text. The node puts the directive into its own '
      + 'image generation itself. Before you generate a picture or a video ANYWHERE ELSE (another model, another service) '
      + 'for this owner, put for_caller.<medium>.directive into your prompt, and when you store the result declare '
      + 'ai_provenance.rules_followed with the rule ids you followed; content without it is recorded as unknown.',
    input: {},
  },
  {
    name: 'aimeat_ai_gen_rules_set',
    caller: 'agent', othersText: 'none',
    visibility: agentEverywhere,
        annotations: { title: 'Set the Generation Rules (Propose-then-Confirm)', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        // The owner's rule over their own apps and agents, as the model policy is.
        scope: ['memory:write-reserved', 'ai:use'],
        surfaces: ['agent', 'admin'],
    description: 'Change which generation rules apply to the owner\'s AI images and videos, with PROPOSE-THEN-CONFIRM. '
      + 'With gen_rules and no confirm_token: changes NOTHING and returns the current and proposed rules with a single-use '
      + 'token (10 min) bound to exactly that change; show it to the owner. With the same gen_rules plus the token: applies it. '
      + CHANGED_MEANWHILE + 'gen_rules: { rules?: { "<rule id>": true | false | null }, exceptions?: [{ rule, app: "<owner>/<file>.html" or an ecosystem app\'s "eco:<name>" | agent: '
      + '"<name>", reason }] }. rules is merged (null: follow the node again); exceptions, when given, replaces the list. A rule '
      + 'the node requires cannot be switched off or exempted. Read the rules first (aimeat_ai_gen_rules).',
    input: {
      gen_rules: { type: 'object', required: true, description: '{ rules?: { "<rule id>": true | false | null }, exceptions?: [{ rule, app | agent, reason }] }.' },
      confirm_token: { type: 'string', description: 'Token from the propose step; omit to propose.' },
    },
  },
  {
    name: 'aimeat_ai_providers',
    caller: 'agent', othersText: 'none',
    visibility: agentEverywhere,
        annotations: { title: 'List AI Providers', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        // Reading the providers shows no key; a test spends like a call.
        scope: 'ai:use',
        surfaces: ['appdev', 'agent'],
    description: 'List the AI providers the owner\'s calls can use: the owner\'s own (OpenAI, Anthropic, Mistral, xAI, '
      + 'OpenRouter, a local server, any OpenAI-compatible address, or an installed extension of theirs), and the node\'s. For each: its type, which '
      + 'capabilities it serves (text, vision, files, image, speech, transcription, embed) with which model, whether the '
      + 'node may pick it by capability alone (pool), whether it is tested and working (health), where the data goes, and '
      + 'whether a key is set (never the key). auth.key_held says a saved key is not sent, because the provider\'s '
      + 'address changed after the key was saved: the owner sets it again or allows the new address on the AI models page, '
      + 'or an agent with account:security allows it with aimeat_ai_provider_key_allow. Also the owner\'s routing: the ordered providers per capability and the '
      + 'rules, and openrouter_region: where OpenRouter calls are processed (EU, US or any country), what the operator '
      + 'allows and what applies to the owner now. Read this before naming a provider or model in a call, and to explain a refusal. A key is set only by the '
      + 'owner on the AI models page, never through a tool.',
    input: {},
  },
  {
    name: 'aimeat_ai_provider_key_allow',
    caller: 'agent', othersText: 'none',
    visibility: agentEverywhere,
        annotations: { title: 'Allow Saved AI Keys at a New Address', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        // Where a saved key is sent is a matter of the account: the word PUT /v1/ai/providers/:id/key asks.
        scope: 'account:security',
        surfaces: ['agent', 'admin'],
    description: 'Let the keys already saved for an AI provider go to the address it has now. A key goes only to the '
      + 'address it was saved for, so after a change of address it is held: aimeat_ai_providers shows auth.key_held with '
      + 'given_for (where the key was allowed), sends_to (where it would go now), and whether the owner\'s own key or '
      + 'their agents\' keys are held. Call this when the owner\'s request or your task covers the new address; otherwise tell them both addresses and ask first. hosts is '
      + 'auth.key_held.sends_to exactly as you read it: when the provider sends to other hosts by now, the answer is '
      + 'KEY_HOSTS_CHANGED and nothing is allowed. Works for the owner\'s own providers and, for the keys of the '
      + 'owner\'s agents, for the node\'s providers. It never sees or sets a key. Answers { confirmed }: false when no '
      + 'key was held. Needs account:security, which your owner gives you on its own.',
    input: {
      provider: { type: 'string', description: 'The provider id, from aimeat_ai_providers.', required: true },
      hosts: { type: 'array', description: 'The hosts to allow: auth.key_held.sends_to of that provider.', required: true, zod: z.array(z.string().min(1).max(255)).min(1).max(20) },
    },
  },
  {
    name: 'aimeat_ai_provider_test',
    caller: 'agent', othersText: 'none',
    visibility: agentEverywhere,
        annotations: { title: 'Test an AI Provider', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
        scope: 'ai:use',
        surfaces: ['appdev', 'agent'],
    description: 'Test that one of the owner\'s providers serves one capability, with the smallest real call through the '
      + 'same gate every call uses (billed and budgeted like one). A pass marks it tested and working, which the node '
      + 'needs before it picks the provider by capability alone. capability: text (default), vision, files, '
      + 'transcription, speech (one spoken word), embed (one vector), or image (costs one small picture, so '
      + 'accept_cost: true is required; tell the owner first). '
      + 'Answers the model, the latency and the cost, never a key.',
    input: {
      provider: { type: 'string', description: 'The provider id, from aimeat_ai_providers.', required: true },
      capability: { type: 'string', description: 'text | vision | files | transcription | speech | embed | image. Default text.' },
      accept_cost: { type: 'boolean', description: 'Required true for an image test, which the provider charges for.' },
    },
  },
  {
    name: 'aimeat_ai_routing_set',
    caller: 'agent', othersText: 'none',
    visibility: agentEverywhere,
        annotations: { title: 'Set the AI Routing (Propose-then-Confirm)', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        // Which provider answers first and whether a fallback may leave this machine: the owner's rule.
        // Given nothing, the tool reads the routing, which GET /v1/ai/routing gates on ai:use; both
        // words, so it is offered only to an agent both of its calls admit (secaudit 2026-10 follow-up, A4).
        scope: ['memory:write-reserved', 'ai:use'],
        surfaces: ['agent', 'admin'],
    description: 'Read or change which provider answers each AI capability and the rules for moving to the next, with '
      + 'PROPOSE-THEN-CONFIRM. With no routing: returns the current routing and the providers. With a routing and no '
      + 'confirm_token: changes NOTHING and returns the current and proposed routing with a single-use token (10 min) '
      + 'bound to exactly that change; show it to the owner. With the token: applies it. ' + CHANGED_MEANWHILE + 'routing: { defaults?: '
      + '{ "<capability>": ["<provider id>", ...] } (first is the default, the rest are fallbacks), rules?: { fallback, '
      + 'maxAttempts (1-5), onlyTested, extendToPool, fallbackOn: [timeout, rate_limit, server_error, unavailable, auth], '
      + 'fallbackMayLeaveMachine, speechVoiceMayChange, maxCostPerCallUsd, freeModelLastResort (true, false, or null for '
      + 'the node\'s default: whether a call on the node\'s key that named no model gets the free model when the allowance '
      + 'cannot pay for the normal model), openrouterRegion (eu, us, any, or null for the node\'s choice: where '
      + 'OpenRouter calls are processed: eu.openrouter.ai, us.openrouter.ai or openrouter.ai in any country), '
      + 'openrouterRegionFallback (off, us, any, or null for the node\'s default: what happens to a model the region '
      + 'does not offer; off refuses it) }; the read\'s openrouter_region says what the node allows and what applies '
      + 'now, agent?: "<agent name>" to set that agent\'s '
      + 'own defaults instead (an agent\'s record has no rules), model?: with agent only, that agent\'s own text model '
      + '(e.g. mistralai/mistral-small-2603) or null to follow the owner\'s again; the built-in chat\'s model is agent "chat". '
      + 'A model is refused (AI_MODELS_LOCKED) when the operator locks the models. A named capability\'s list replaces the old one.',
    input: {
      routing: { type: 'object', description: '{ defaults?: {capability: [provider ids]}, rules?: {...}, agent?: name, model?: model id or null (with agent) }. Omit to read.' },
      confirm_token: { type: 'string', description: 'Token from the propose step; omit to propose.' },
    },
  },
  {
    name: 'aimeat_ai_provider_model_set',
    caller: 'agent', othersText: 'none',
    visibility: agentEverywhere,
        annotations: { title: 'Set an AI Provider\'s Model (Propose-then-Confirm)', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        // The model a provider's capability uses is the owner's setting, and the owner's money: the same
        // words as the routing, which decides the same kind of thing.
        scope: ['memory:write-reserved', 'ai:use'],
        surfaces: ['agent', 'admin'],
    description: 'Change the model one capability of the owner\'s OWN provider uses (the model every call on that '
      + 'provider gets when it names none), with PROPOSE-THEN-CONFIRM. Without confirm_token: changes NOTHING and '
      + 'returns the current and the proposed model with their prices per million tokens, any warnings, and a '
      + 'single-use token (10 min) bound to exactly that change; show it to the owner. With the token: applies it. '
      + CHANGED_MEANWHILE + 'A capability the owner switched off gets the model and stays off; capability_state says so. '
      + 'Refused when the operator locks the models (AI_MODELS_LOCKED), when the catalogue says the model does not '
      + 'serve the capability (INVALID_PROVIDER), and when the model rules (the operator\'s list and the owner\'s '
      + 'policy) allow it for nobody (AI_MODEL_NOT_ALLOWED, with the allowed models). A model some callers may not use '
      + 'is saved with a warning naming them. Find the models with aimeat_ai_models { capability, type, allowed: true }. '
      + 'The provider\'s key stays on the AI models page; this tool never sees it. Test the new model with '
      + 'aimeat_ai_provider_test.',
    input: {
      provider: { type: 'string', description: 'The id of one of the owner\'s own providers, from aimeat_ai_providers.', required: true },
      capability: { type: 'string', description: 'text (default) | vision | files | image | speech | transcription | embed.' },
      model: { type: 'string', description: 'The model id, e.g. deepseek/deepseek-v4.1-flash, or a ref from aimeat_ai_models (openrouter:deepseek/deepseek-v4.1-flash).', required: true },
      confirm_token: { type: 'string', description: 'Token from the propose step; omit to propose.' },
    },
  },
  {
    name: 'aimeat_ai_capabilities',
    caller: 'agent', othersText: 'none',
    visibility: agentEverywhere,
        annotations: { title: 'What AI Can Do Here', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        // What the caller can do, the catalogue, and two calls that spend like any other.
        scope: 'ai:use',
        surfaces: ['appdev', 'agent'],
    description: 'CALL THIS FIRST before you plan anything that uses AI: an app, an automation or your own work. Answers, '
      + 'per capability (text, vision, files, image, speech, transcription, embed), whether it is on for you right now, '
      + 'the model and provider a call would use, its price from the model catalogue, and a one-line howTo. For a '
      + 'capability that is off: the reason (NO_MODEL, NO_PROVIDER_SUPPORTS, NO_KEY, KEY_HELD, POLICY_EMPTY, BUDGET_EXHAUSTED, '
      + 'RETIRED_MODEL, UNTESTED, APP_NOT_ALLOWED), agentFix (what you can do), fix (the sentence to tell the owner, in their language) '
      + 'and settingsUrl (the link that opens their AI settings where it is fixed). Also the '
      + 'owner\'s model policy, today\'s budget, and the guide skill (aimeat-ai-capabilities). Spends nothing.',
    input: {
      app_id: { type: 'string', description: 'The app you act for, when you do: its own model list and preferences count.' },
    },
  },
  {
    name: 'aimeat_ai_models',
    caller: 'agent', othersText: 'none',
    visibility: agentEverywhere,
        annotations: { title: 'List AI Models', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        scope: 'ai:use',
        surfaces: ['appdev', 'agent'],
    description: 'The model catalogue: which models of OpenRouter, OpenAI, Anthropic, xAI, Mistral and DeepSeek the node '
      + 'knows, what each takes and gives (caps), its limits, its price and its status (active, retiring, retired). '
      + 'allowed: true keeps only the models you can use now (a provider of that type serves the capability, and the '
      + 'owner\'s policy allows the model). Use the `ref` it lists (<type>:<model id>) in a call, a policy or an app\'s '
      + 'aimeat-ai meta; a DeepSeek row has no ref and says reached_as, the provider type that reaches it. '
      + 'A model on the owner\'s own machine is not in the catalogue. An image model\'s limits.prompt '
      + '{ chars, basis, source, url, checked_at } is the longest prompt in characters it takes (documented, or the '
      + 'default 4000): fit an image prompt to it, because a longer one is refused PROMPT_TOO_LONG.',
    input: {
      capability: { type: 'string', description: 'text | vision | files | image | speech | transcription | embed.' },
      type: { type: 'string', description: 'openrouter | openai | anthropic | xai | mistral | deepseek.' },
      status: { type: 'string', description: 'Comma-separated: active, retiring, retired; or all. Default active,retiring.' },
      allowed: { type: 'boolean', description: 'true: only the models you can use now.' },
    },
  },
  {
    name: 'aimeat_ai_transcribe',
    // A voice message another person sent is copied into the receiver's storage when it arrives
    // (services/message-attachments/duplication.ts), and the answer does not say whose recording it was.
    caller: 'agent', othersText: 'always',
    visibility: agentEverywhere,
        annotations: { title: 'Transcribe Audio', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
        scope: 'ai:use',
        surfaces: ['appdev', 'agent'],
    description: 'Transcribe an audio file in your storage to text, on the owner\'s providers and budget (the '
      + 'transcription capability). Store the file first (aimeat_storage_upload) and pass its storage_key. Answers the '
      + 'text, the model, the language, the seconds and what it cost. Refusals name what to set (NO_STT_MODEL, '
      + 'AI_CAPABILITY_UNAVAILABLE with a fix).',
    input: {
      storage_key: { type: 'string', description: 'The audio file\'s key in your storage.', required: true },
      filename: { type: 'string', description: 'The file name the provider sees; its extension names the format. Defaults to the key\'s last part.' },
      language: { type: 'string', description: 'ISO-639-1 hint (fi, en). Omit to let the model detect it.' },
      model: { type: 'string', description: 'A model reference; omit to let the owner\'s providers choose.' },
      provider: { type: 'string', description: 'A provider id or type to use, with no fallback.' },
      app_id: { type: 'string', description: 'The app this is for, so its spend is attributed.' },
      role: { type: 'string', description: AI_ROLE_PARAM, zod: z.string().min(1).max(300) },
    },
  },
  {
    name: 'aimeat_ai_embed',
    caller: 'agent', othersText: 'none',
    visibility: agentEverywhere,
        annotations: { title: 'Make Embeddings', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
        scope: 'ai:use',
        surfaces: ['appdev', 'agent'],
    description: 'Turn texts into embedding vectors (the embed capability), on the owner\'s providers and budget. Use it '
      + 'only when the person decided it: never propose it yourself. It is for a collection far larger than one prompt '
      + '(hundreds of thousands of tokens) that people search by meaning; a collection that fits one prompt goes to a '
      + 'text model whole, and word search comes first (skill aimeat-ai-capabilities, section 4). Store '
      + 'the answered `model` beside the vectors: vectors of different models cannot be compared, so a fallback only '
      + 'ever uses the same model. At most 256 texts and 500 000 characters per call.',
    input: {
      input: { type: 'array', description: 'The texts, one vector each.', required: true, zod: z.array(z.string().max(INPUT_LIMITS.text)).min(1) },
      model: { type: 'string', description: 'A model reference; omit to let the owner\'s providers choose.' },
      provider: { type: 'string', description: 'A provider id or type to use, with no fallback.' },
      app_id: { type: 'string', description: 'The app this is for, so its spend is attributed.' },
      role: { type: 'string', description: AI_ROLE_PARAM, zod: z.string().min(1).max(300) },
    },
  },
  {
    name: 'aimeat_ai_roles',
    caller: 'agent', othersText: 'none',
    visibility: agentEverywhere,
        annotations: { title: 'List AI Roles', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        // The roles show no key; changing one or binding an app's role is the owner's rule, as the routing is.
        scope: 'ai:use',
        surfaces: ['appdev', 'agent'],
    description: 'List the owner\'s AI roles and the AI roles apps ask for. A capability says what a model does (text, '
      + 'vision, files, image, speech, transcription, embed); a role says what it is used for: the built-in reasoning '
      + 'and execution, or one the owner made (for example summarizer). For each capability it needs, a role has its own '
      + 'ordered providers and models, and it may keep to this machine (local) or set a price ceiling per call. Pass a '
      + 'role id as `role` in an AI call to run as it. An app declares the roles it needs in its aimeat-ai meta, and an '
      + 'app\'s role runs only after the owner binds it to one of their roles. For each app the answer lists its roles '
      + 'with the binding (boundTo, null while unbound) and, for an unbound role the app already asked for, requestedAt: '
      + 'show the owner which app roles wait for a binding, and propose one with aimeat_ai_role_set.',
    input: {},
  },
  {
    name: 'aimeat_ai_role_set',
    caller: 'agent', othersText: 'none',
    visibility: agentEverywhere,
        annotations: { title: 'Set the AI Roles (Propose-then-Confirm)', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        scope: 'memory:write-reserved',
        surfaces: ['agent', 'admin'],
    description: 'Change the owner\'s AI roles, or bind an app\'s AI role to one of them, with PROPOSE-THEN-CONFIRM. With '
      + 'roles, bindings or both and no confirm_token: changes NOTHING and returns the current and proposed change with a '
      + 'single-use token (10 min) bound to exactly that change; show it to the owner. With the same change plus the '
      + 'token: applies it. ' + CHANGED_MEANWHILE + 'roles: { "<role id>": { title, purpose?, capabilities: { "<capability>": [{ provider, '
      + 'model? }, ...] }, local?, maxCostPerCallUsd? } or null to remove } (an id is lower-case letters, digits and '
      + '"-"; the first provider is tried first, at most 5; the built-in reasoning and execution cannot be removed). '
      + 'bindings: { "<owner>/<file>.html#<role name>": "<your role id>" or null to unbind }. Binding an app\'s role is '
      + 'the owner\'s approval of what that app may run. Read the roles and the providers first (aimeat_ai_roles, '
      + 'aimeat_ai_providers).',
    input: {
      roles: { type: 'object', description: '{ "<role id>": { title, purpose?, capabilities: {capability: [{provider, model?}]}, local?, maxCostPerCallUsd? } or null }.' },
      bindings: { type: 'object', description: '{ "<owner>/<file>.html#<role name>": "<your role id>" or null }. Null unbinds and dismisses the app\'s request; a role that lacks a capability the app\'s role needs is refused.' },
      confirm_token: { type: 'string', description: 'Token from the propose step; omit to propose.' },
    },
  },
] as const satisfies readonly AimeatToolDefinition[];
