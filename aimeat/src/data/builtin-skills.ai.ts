/**
 * @file builtin-skills.ai.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Built-in node skills about the node's AI: how content made by a model is declared and
 *   read (ai-transparency), and how AI routing and budget are inspected and changed
 *   (configure-routing). Their own file because builtin-skills.ts reached the 800-line ceiling; the
 *   entries are unchanged and keep their place in BUILTIN_SKILLS.
 * @structure AI_TRANSPARENCY_SKILL_ENTRY · CONFIGURE_ROUTING_SKILL_ENTRY · AI_MODEL_POLICY_SKILL_ENTRY · AI_GEN_RULES_SKILL_ENTRY
 * @usage import { AI_TRANSPARENCY_SKILL_ENTRY, CONFIGURE_ROUTING_SKILL_ENTRY } from './builtin-skills.ai.js';
 * @version-history
 *   2026-12-30 -- AI first: the text says when an agent acts without a new question (Jouni, 2026-12-30).
 *   2026-12-30 -- metadata.mcp_list "false": off the MCP list, still in the handbook.
 *   2026-12-23 -- configure-routing: the node's provider also answers an owner whose providers have no key
 *     saved (security review portion 31).
 *   2026-12-23 — configure-routing: aimeat_operator_ai_config also sets which apps may use the owner's AI
 *     (app_allowlist; security review portion 31, decision D3).
 *   2026-12-23 — ai-transparency: an app asks for provenance:write to declare, and what an id attaches
 *     without it. gen-rules: who sees the reason of an exception (security review portion 38).
 *   2026-12-22 — configure-routing: what to do about a held key, aimeat_ai_provider_key_allow (security
 *     review portion 31).
 *   2026-12-22 — aimeat-ai-model-policy: a list for single apps or agents that a change leaves out stays, and
 *     `{}` clears it (security review portion 31).
 *   2026-12-22 — configure-routing: a saved key goes only to the address it was saved for (auth.key_held),
 *     and aimeat_operator_ai_config leaves an account event too. configure-routing, aimeat-ai-model-policy,
 *     aimeat-gen-rules: what CHANGED_SINCE_PROPOSAL means (security review portion 31).
 *   2026-12-21 — gen-rules: the directive counts against the image model's prompt limit.
 *   2026-12-13 — ai-transparency: a refused declaration carries the address where the person allows
 *     provenance:write with one press; hand it over and repeat the call.
 *   2026-11-20 — A gen-rules exception names the app as "<owner>/<app>", without `.html`.
 *   2026-11-20 — configure-routing: a provider's own model, aimeat_ai_provider_model_set (propose-then-confirm).
 *   2026-11-19 — configure-routing, aimeat-ai-model-policy, aimeat-gen-rules: an applied change leaves
 *     an ai_settings_changed account event naming who applied it (services/ai/settings-trail.ts).
 *   2026-11-08 — ai-transparency: what a receiver writes is said as what an incoming webhook writes
 *     (secaudit2026nov08b round 15b).
 *   2026-11-07 — configure-routing: an agent's own text model (the chat's is agent "chat") and the operator's
 *     two model settings; aimeat-ai-model-policy: the operator's allowed models and lock (Jouni, 2026-11-07).
 *   2026-11-07 — ai-transparency: the level `machine`, a program with no model (what a receiver writes).
 *   2026-11-02 — aimeat-gen-rules: an exception may name an ecosystem app, eco:<name>; configure-routing:
 *     an ecosystem app's spend is the owner's, under eco:<name> (secaudit2026nov02d round 13).
 *   2026-11-01 — configure-routing: the node's AI region choice (`openrouter_region.mode`).
 *   2026-10-31 — aimeat-gen-rules: the generation rules for AI pictures and videos; ai-transparency
 *     names `rules_followed`.
 *   2026-10-31 — configure-routing: the OpenRouter region rules (openrouterRegion,
 *     openrouterRegionFallback), `openrouter_region` on the read and `region` on an answer's route.
 *   2026-10-31 — ai-transparency: a file uploaded straight to its store has a record with no hash.
 *   2026-10-25 — configure-routing: the rule freeModelLastResort and `free_model` on the read
 *     (secaudit2026oct22 follow-up, the free model as the last resort).
 *   v1.4.2 — 2026-10-08 — ai-transparency: `media_kind`, `media_type` and `resembles_real` in the
 *     declaration.
 *   v1.4.1 — 2026-10-05 — ai-transparency: a declaration needs provenance:write in the session as well
 *     as the grant (secaudit 2026-10, C3). configure-routing: a provider test counts against the
 *     account's AI call limit (C5).
 *   v1.4.0 — 2026-09-28 — configure-routing names the AI roles, aimeat_ai_roles and aimeat_ai_role_set.
 *   v1.3.0 — 2026-09-28 — configure-routing names the extension provider type (System 2 plan, V6).
 *   v1.2.0 — 2026-09-28 — configure-routing and aimeat-ai-model-policy point to the model catalogue
 *     (GET /v1/ai/models) and say what it decides (System 2 plan, V4).
 *   v1.1.0 — 2026-09-28 — aimeat-ai-model-policy: the owner's model policy for an AI (System 2 plan,
 *     V2); configure-routing points to it.
 *   v1.0.0 — 2026-09-28 — Extracted from builtin-skills.ts (pure extraction; no content change).
 */

type BuiltinSkillEntry = { name: string; skillMd: string; visibility?: 'members' | 'public' };

export const AI_TRANSPARENCY_SKILL_ENTRY: BuiltinSkillEntry = {
    name: 'ai-transparency',
    visibility: 'public',
    skillMd: `---
name: ai-transparency
description: How to declare and read AI provenance on an AIMEAT node — when to declare, what the levels mean, how to state human involvement honestly, and what a publishing surface does with your declaration. Use whenever you write content a person may read, or read content back and need to say how it was made.
license: MIT
metadata:
  audience: agent
  mcp_list: "false"
---

# Saying how content was made

This node records how every piece of content was made. You are part of that record, and
the rules are short.

## The one thing to remember

**Silence is recorded as model-written.** When a non-human principal writes content and
declares nothing, the node stamps it \`ai-generated\` with \`humanInvolvement: none\`, marks
that the stamp was inferred rather than observed, and moves on. That default is deliberate:
the alternative — reading silence as "a person wrote this" — would be a false statement
about authorship, and it is the one mistake that cannot be corrected later.

So the case that needs you to speak up is **relaying a person's words**. If you are
copying, forwarding or transcribing what a human wrote, say so.

## Declaring

Every write tool takes an optional \`ai_provenance\` block:

\`\`\`json
{
  "level": "ai-generated",
  "method": "summarized",
  "human_involvement": "none",
  "model": "anthropic/claude-opus-5",
  "sources": [{ "url": "https://…", "role": "primary" }]
}
\`\`\`

Only \`level\` is required once you send the block. The node fills in who you are, which
node, when, and a hash of the exact bytes — you are never asked to assert those, and
anything you do say about identity is discarded.

**Name your own model in \`model\`**, as your provider names it, whenever a model made any of
the content. Take it from your own configuration; do not ask the person. The node cannot fill
it in for you: it did not watch the generation. Without it the public record says only who
served the model (\`provider\`), and an app publish answers with the \`provenance-without-model\`
hint.

**Say what it is in \`media_kind\`** when it is not text: \`image\`, \`audio\`, \`video\`, \`code\` or
\`data\`, with \`media_type\` (\`audio/mpeg\`) when you know it. The label's words follow it, so a
picture's label says "this image" and not "this text". For image, audio or video that may look
or sound like a real person, place or event, answer \`resembles_real\` (\`yes\`, \`no\` or
\`unknown\`). Public image, audio and video is labelled whatever you answer; the answer decides
only which rule the record cites.

**For an image or a video you made elsewhere, say which generation rules you followed** in
\`rules_followed\` (for example \`["people-artistic"]\`). \`aimeat_ai_gen_rules\` lists the rules in
force and the directive to put into your prompt. A rule in force you do not name is recorded as
\`unknown\`; the skill \`aimeat-gen-rules\` covers the rest.

Declaring needs the \`provenance:write\` scope, because a declaration can assert that a
person wrote or reviewed something. You must hold it in your grant AND in the session you write
with: a session the owner gave fewer permissions does not get it from your grant. If you do not
hold it, the call is refused, and the refusal carries the address where your person allows it with
one press: give them that address in their own words and repeat the call when they have allowed it.
Or omit the block and the node records what it observed instead. Recording is never
gated — only asserting is.

**An app you build asks for it too.** An app that sends \`ai_provenance\` or calls
\`POST /v1/provenance\` names \`provenance:write\` in its \`aimeat-scopes\`; without it the write is
refused. An app that only stores the answer of its own AI call needs nothing: it sends the call's
record id as \`ai_provenance_id\`, also after the text was edited.

A record that says a person reviewed something goes with that text. Attached by
\`ai_provenance_id\` to other text without \`provenance:write\`, it is left out: the write goes in and
the answer says \`recorded: false\`.

## \`level\` — how much of the content a model made

| Value | Means |
|---|---|
| \`original\` | A person wrote it. No model involved. Use this when you relay human text. |
| \`assisted\` | A person wrote it; a model edited, refined or filled in. |
| \`synthesized\` | A model combined real sources into new content, at someone's direction. |
| \`ai-generated\` | A model produced it. |
| \`machine\` | A program produced it with no model and no person writing it: a sensor reading, another system's export. The node stamps it itself on what an incoming webhook writes; declare it only for data a program of yours produced without a model. |

## \`human_involvement\` — whether anyone checked

This is the field that decides whether a visible label is owed, so be strict with it.

| Value | Means |
|---|---|
| \`none\` | Nobody read the substance before it went out. |
| \`light-review\` | Someone glanced: spelling, formatting, a skim. |
| \`editorial-control\` | A person examined the substance and could approve, alter or reject it. |
| \`full-human\` | A person authored or rewrote it. |

**Only a step where a person reads the substance and can reject it counts.** Clicking
publish is not that step. An owner approving a queue of twenty items in one gesture is not
that step. If you are unsure whether review happened, it did not — say \`none\`.

Note that \`level\` and \`human_involvement\` are independent. \`assisted\` + \`none\` is not a
contradiction: it means a person wrote it, a model edited it, and nobody checked what the
model did.

## Reading it back

Read tools return an \`ai_provenance\` block beside the content — \`aimeat_memory_read\`,
\`aimeat_workspace_read\` (when you open records by id), \`aimeat_knowledge_get\`,
\`aimeat_dm_thread\`, \`aimeat_exchange_offering_get\`.

**An absent block means the origin is UNSTATED.** It does not mean a person wrote it. If
you are summarising several items for a person, you can say "two of these were written by
a model" only for the ones that have a record; for the rest, say the origin is not stated.

Each record has a pre-rendered \`disclosure\` with the exact words the node uses, in
every language it ships. Quote those rather than composing your own — they are compliance
text, not description.

## What the publishing surfaces do with it

- A public page renders the EU AI transparency label when the record says one is owed.
- The served HTML contains machine-readable marks and a link to the addressable record at
  \`/v1/provenance/<id>\`, which anyone can resolve without an account once the content is public.
- Markdown versions have the record in frontmatter and one human-readable line in the body.
- The record is joined to the exact bytes by a SHA-256 hash, so a third party holding the
  content can ask this node whether it produced them. One exception: a file uploaded straight to
  its store (\`aimeat_storage_upload { direct: true }\`) never passes through the node, so its
  record names no hash, and an existing record that names one cannot be attached to it.

## What the node records by itself

The node writes an observed record, with no declaration from you, for everything a model makes
through it: a text completion (hash of the text), a picture from \`aimeat_image_generate\` or
\`POST /v1/ai/image\` (hash of the image bytes), a transcript from \`POST /v1/ai/transcribe\`
(hash of the transcript text), and a spoken reply (hash of the audio bytes). The REST answer
has it in \`meta.provenance\`. When you store or publish that output, attach the record you
were given rather than declaring a new one.

## What never goes in a record

Prompt text and anything private or commercially sensitive. The record is published
alongside the content it describes. Keep \`notes\` to what a reader needs in order to
interpret the rest.

## The node's statement

\`GET /v1/ai-transparency\` is this node's machine-readable transparency statement.
`,
};

export const CONFIGURE_ROUTING_SKILL_ENTRY: BuiltinSkillEntry = {
    name: 'configure-routing',
    skillMd: `---
name: configure-routing
description: Operator runbook for inspecting and adjusting how AI calls are routed and budgeted on an AIMEAT node — which provider/models are available, per-user AI budgets, and which agent handles which work. Use when the owner asks about AI providers, model routing, spend, or "which agent should do X".
license: MIT
metadata:
  audience: operator
  mcp_list: "false"
---

# Configure routing & budget

Three separate "routing" layers — identify which one the owner means:

1. **AI providers and routing** (whose key, which provider answers which capability):
   \`aimeat_ai_providers\` (or \`GET /v1/ai/providers\`) lists the owner's providers and the node's,
   what each serves with which model, whether each capability is tested and working, and the
   routing. A provider is added and its key set by the owner on the web page, never through a tool:
   guide, don't do. What you do: test a provider (\`aimeat_ai_provider_test\`; an image test costs
   the price of one picture, and each test counts as one call against the account's limit of AI
   calls a minute) and propose the routing (\`aimeat_ai_routing_set\`, propose-then-
   confirm): the ordered providers per capability, and the rules (fallback on or off, at most how
   many attempts, only tested providers, never away from this machine when the first was local, and
   \`freeModelLastResort\`: whether a call on the node's key that named no model gets the free model
   when the allowance cannot pay, true, false, or null for the operator's default; \`free_model\` on
   the read says what applies now). With \`agent\`, the routing names that agent's own providers and
   may name its own text model: \`{ agent: "<name>", model: "<model id>" }\`, or \`model: null\` to
   follow the owner's again. The built-in chat's model is agent \`chat\`, and the chat page sets it
   the same way; \`routing.agent_model\` on the read says which one is set. While the operator locks
   the models, setting one is refused with 403 \`AI_MODELS_LOCKED\`.
   **A held key.** A saved key goes only to the address it was saved for. After a provider's address
   changes, the read shows \`auth.key_held\` with \`given_for\` and \`sends_to\`, and the calls that
   needed the key are refused or go to the next provider. A key an agent has for one of the node's
   providers is held the same way when the operator changes its address, and that agent's calls run on
   the node's key until then. When the owner's request or your task covers the new address, call
   \`aimeat_ai_provider_key_allow { provider, hosts }\` with the \`sends_to\` you read (needs
   account:security); otherwise tell them both addresses and ask first, or they press the button on the AI models page. When they do not know why the
   address changed, allow nothing: find out who changed it first.
   **A provider's own model** (the model every call on one of the owner's providers gets when it
   names none, per capability) is \`aimeat_ai_provider_model_set { provider, capability, model }\`
   (\`PUT /v1/ai/providers/{id}/model\`), propose-then-confirm like the routing: the proposal shows the
   current and the new model with their prices per million tokens, show both to the owner. The node
   refuses a model that does not serve the capability (\`INVALID_PROVIDER\`), one the model policy and
   the operator's list allow nobody (\`AI_MODEL_NOT_ALLOWED\`, with the allowed ones), and any while
   the operator locks the models (\`AI_MODELS_LOCKED\`); a model some callers may not use is saved
   with a warning. Pick from \`aimeat_ai_models { capability, type, allowed: true }\`, and test the
   new model with \`aimeat_ai_provider_test\` afterwards. Asked why the AI costs so much, read the
   spend per model (\`aimeat_usage_report\`) and compare the provider's model with cheaper ones there.
   **Where OpenRouter processes a call** is the owner's to choose when the operator allows it:
   \`openrouterRegion\` eu (eu.openrouter.ai: servers in the EU or the EEA, the UK or Switzerland), us
   (us.openrouter.ai) or any (openrouter.ai, any country), and \`openrouterRegionFallback\`: what
   happens to a model the region does not offer (off refuses it with AI_MODEL_NOT_IN_REGION and names
   the region's models, us sends it to the US, any tries the US and then any country). Null keeps
   the node's choice. \`openrouter_region\` on the read says what the node allows, whether the owner
   may choose, and what applies now on the node's key and on the owner's own OpenRouter key (whose
   default is any, because an own key may not be on the plan the regional addresses need). Its
   \`mode\`, when set, is the choice made when the node was bought, and the node's region follows it:
   eu (the EU first, the rest elsewhere), eu-only (the EU alone, with speech, image generation,
   embeddings and the free models off; \`mode.limits\` says so) or own (no shared key: the owner adds
   their own OpenRouter key). When an owner asks where their data goes, read it and say it in their words.
   Every answer has \`route\`: who chose, who answered, each attempt; an OpenRouter answer's
   \`answeredBy.region\` says where it was processed, and \`regionWanted\` the region it was meant for
   when it fell back. Spend history is
   \`GET /v1/ai/usage/history\`, where each failed attempt before a fallback is a line of its own.
   The operator's side: \`AIMEAT_AI_PROVIDERS\`, \`AIMEAT_AI_BUILTIN_PROVIDERS\`,
   \`AIMEAT_AI_PROVIDER_EGRESS\` and \`AIMEAT_AI_PROVIDER_TYPES\` on the Config tab; the node's own
   key is the provider \`node-openrouter\` and answers only an owner whose list is empty, or whose
   providers in it all need a key and have none saved. A service the
   node has no type for is a provider of type \`extension\`: an extension of the owner's own whose
   manifest declares \`provides.ai_provider\` and \`ai.<op>\` actions; the node adds the key to its
   requests, only for the hosts the manifest lists. A saved key goes only to the address it was saved
   for: after the provider's address changes, \`auth.key_held\` on the read says the key is not sent,
   and the owner sets it again or allows the new address on the AI models page.
   **Which models exist**, what each serves and what it costs: \`GET /v1/ai/models\` (the model
   catalogue; \`?capability=image&allowed=true\` gives what this caller can use). A retiring or
   retired model shows on its provider in \`aimeat_ai_providers\`: propose another. The operator
   refreshes the catalogue with \`POST /v1/admin/ai/catalog/refresh\`; \`AIMEAT_AI_CATALOG_REFRESH\`
   sets the cadence and \`GET /v1/ai/catalog/meta\` says when it last ran.
   **AI roles** say what a model is used for: \`aimeat_ai_roles\` lists the owner's roles (for each
   capability, the providers and models in order) and the roles apps declare, each connected to one
   of the owner's or waiting (\`requestedAt\`: the app already asked). \`aimeat_ai_role_set\` proposes a
   role or a connection, propose-then-confirm; an app's role runs only once the owner connects it, so
   show the owner what the app needs before you propose it. A call running as a role says
   \`chosenBy: role\` in its \`route\`.
2. **Work routing** (which agent does what): driven by agent capabilities, tags, and offers.
   Inspect with \`aimeat_agents_list\` + \`aimeat_agent_profile\`; adjust tags/mode via
   \`aimeat_operator_agent_configure\` (propose-then-confirm) and teach specialization by
   linking skills (\`aimeat_skill_link\`).
3. **Morsel balance** (the pacer, not money): \`aimeat_wallet_balance\` / \`aimeat_wallet_transactions\` for
   the owner's balance; escrow holds show as in_escrow.

**Which models are allowed at all** is a fourth thing, the owner's model policy: \`GET /v1/ai/policy\`
or \`aimeat_ai_policy_set\` with no policy. The skill \`aimeat-ai-model-policy\` covers it. The
node's recommended models are the operator's setting \`AIMEAT_AI_RECOMMENDED_MODELS\` (Config tab,
AI group); \`GET /v1/ai/recommended\` shows them. Two operator settings bind everybody on the node:
\`ai.allowed_models\` (the only models any call may use) and \`ai.models_locked\` (the operator
chooses the model and nobody else does); \`operator\` on \`GET /v1/ai/policy\` shows both.

## Principles
- Model routing, the daily budget and the list of apps that may use the owner's AI
  (\`app_allowlist\`) go through \`aimeat_operator_ai_config\`: call it without
  \`confirm_token\` to get current/proposed/diff, show the owner the diff, then call again with
  the token. The API key can never be read or changed through it. The model policy works the same
  way through \`aimeat_ai_policy_set\`. When a confirmed change answers \`refused\`
  (\`CHANGED_SINCE_PROPOSAL\`), the owner changed that setting after your proposal and nothing was
  applied: show them the new proposal in the same answer. A change you apply to the models, the
  budget, the model policy, the routing or a role leaves a line on the person's account events
  (\`ai_settings_changed\`, \`GET /v1/account/events\`) that names the setting and your agent.
- When spend looks wrong, correlate \`/v1/ai/usage/history\` with schedules (\`aimeat_schedule_list\`)
  before blaming a model. An ecosystem app the owner approved with ai:use spends from the owner's
  budget and shows there under \`eco:<name>\`.
`,
};

export const AI_MODEL_POLICY_SKILL_ENTRY: BuiltinSkillEntry = {
    name: 'aimeat-ai-model-policy',
    visibility: 'public',
    skillMd: `---
name: aimeat-ai-model-policy
description: Which AI models the owner's calls may use on an AIMEAT node, and what to do when a call is refused because of it. Covers the owner's model policy (open, recommended, custom), the node's recommended models, an app's own models= list, the refusals AI_MODEL_NOT_ALLOWED and AI_MODEL_POLICY_EMPTY, policy_chose_model, and proposing a change with aimeat_ai_policy_set. Use when an AI call is refused over its model, when the owner wants quality without trying models, or when building an app that needs a particular model.
license: MIT
metadata:
  audience: agent
  mcp_list: "false"
---

# The owner's model policy

A weak model gives poor answers and wastes the person's time. The model policy lets the owner say
which models their AI calls may use, and it can only tighten, never loosen, what another rule says.

## What decides

Four lists, and a call may use only a model that every list with something in it allows:

0. **The operator's allowed models** (\`ai.allowed_models\`; \`operator.allowed\` on
   \`GET /v1/ai/policy\`): the only models any call on this node may use, whoever pays and whoever
   calls, the chat and every agent and app included. Nobody but the operator changes it, so a
   refusal it causes is the operator's to lift: say so, and offer to write to \`support@operators\`.
   When \`operator.locked\` is true the operator also chooses the model: the owner's own choices (their
   roles, an agent's or the chat's model) and a model a call names are set aside, and the node uses
   the first allowed model its provider reaches, or its default model for the role. Setting an
   agent's or the chat's model is then refused with 403 \`AI_MODELS_LOCKED\`.
1. **The owner's policy** (\`GET /v1/ai/policy\`): \`open\` (no list), \`recommended\` (the node's
   recommended models per capability, which follow the operator's updates), or \`custom\` (the
   owner's own list). Four switches say whose calls it covers: the owner's own, the node's chat,
   the owner's agents, apps. The owner can also tighten it for one app or one agent.
2. **The node's recommended models** (\`GET /v1/ai/recommended\`), set by the operator. They
   restrict nobody until the owner chooses \`recommended\`.
3. **The app's own list**: \`models=\` in its \`<meta name="aimeat-ai">\`. It binds that app only.

A model is written \`<type>:<model id>\`, for example \`openrouter:anthropic/claude-opus-5.5\`. The
type picks the owner's providers of that type (\`aimeat_ai_providers\` lists them); a bare id goes to
the provider that answers the call. Naming a type the owner has no provider for is 400
\`AI_PROVIDER_NOT_CONFIGURED\`. To find a model for a list, read the model catalogue:
\`GET /v1/ai/models?capability=<capability>&allowed=true\` lists the models this caller can use,
each with its \`ref\`. When the node picks from a custom list, it uses the catalogue to know which
model serves the capability; a model the catalogue does not know counts as a text model.

## When a call is refused

- **403 \`AI_MODEL_NOT_ALLOWED\`**: the call named a model the rules leave out. \`error.details\`
  names the layer that refused and lists \`allowed\`. Call again with an allowed model, or with no
  model at all and let the node choose. Do not look for a way around the rule.
- **403 \`AI_MODEL_POLICY_EMPTY\`**: two lists have no model in common (an app's own list and the
  owner's policy, most often). A person has to widen one. Tell the owner which two lists, in one line.
- **402 \`QUOTA_EXHAUSTED\` saying the policy does not allow the free model**: the node's allowance
  is spent and the owner ruled the free model out. The answer is the owner's own key or more
  allowance, never a weaker model.
- **\`policy_chose_model: true\`** on an answer: the model the owner or the app would have used is
  not allowed, so the node took the first allowed one. Say so when it matters to the person.

## Proposing a change

\`aimeat_ai_policy_set\` without a policy reads the current one and the recommended list. With a
policy it changes nothing: it returns the proposal and a token. Show the owner what changes, in
their words ("only the recommended models, for your apps and agents too"), then call again with
the same policy and \`confirm_token\` (valid ten minutes, one use). The lists for single apps and agents
(\`apps\`, \`agents\`) stay as they are when you leave the field out; a field you send replaces all of its
lists, so send every one you want kept, and \`{}\` clears them. When the answer has \`refused\`
(\`CHANGED_SINCE_PROPOSAL\`), the owner changed the policy after your proposal and nothing was applied:
show them the new proposal in the same answer. The owner in person changes it
at once (\`PUT /v1/ai/policy\` in their own session). Each applied change leaves a line on the
owner's account events (\`ai_settings_changed\`) that names who applied it.

When the owner has an AI provider and no policy, and the node recommends models, suggest
\`{ mode: "recommended" }\` once: it gives quality at once, without trying models.

## Building an app

Ask for a capability, not a model. Name a model only when the app truly needs that one, and then
declare it in the meta (\`models=openrouter:anthropic/claude-opus-5.5\`) so the app states its own
rule. Handle \`AI_MODEL_NOT_ALLOWED\` visibly: show the person the message, never an empty result.
`,
};

export const AI_GEN_RULES_SKILL_ENTRY: BuiltinSkillEntry = {
    name: 'aimeat-gen-rules',
    visibility: 'public',
    skillMd: `---
name: aimeat-gen-rules
description: The generation rules an AIMEAT node and its owners switch on for AI pictures and videos, such as people-artistic (people only in an artistic, non-photorealistic style). Covers reading the rules (aimeat_ai_gen_rules), putting the directive into a prompt for a model outside the node, declaring rules_followed, the owner's exceptions, proposing a change (aimeat_ai_gen_rules_set), and the refusal GEN_RULE_BYPASS_REFUSED. Use before you make or bring in a picture or a video for an owner, and when the owner asks to switch such a rule on or off.
license: MIT
metadata:
  audience: agent
  mcp_list: "false"
---

# Rules for AI pictures and videos

A generation rule is an instruction the node gives to every AI picture or video made for an owner.
The first one is **people-artistic**: people only in an artistic, non-photorealistic style, so that
nothing made here can pass for a photograph or footage of a real person. A picture that cannot pass
for real is not a deep fake under the EU AI Act (Article 50(4)), and that is why owners switch it on.

A rule is a directive, not a check: the node tells the model, it does not inspect the result.

## Who decides

- **The node** sets each rule \`off\` (each owner may switch it on), \`on\` (on for everyone, an owner
  may switch it off) or \`required\` (nobody switches it off or skips it).
- **The owner** switches a rule on or off within that, and may exempt one app or one agent with a
  reason.
- **One picture** may skip a rule only when the owner makes the call in person, with a reason. You
  cannot skip a rule, and neither can an app: ask the owner for an exception.

## Before you make a picture or a video

- **On this node** (\`aimeat_image_generate\`, \`AIMEAT.ai.image()\`, an AI job): nothing to do. The
  node adds the directive and the answer's \`gen_rules\` says which rules applied. The directive
  counts against the model's prompt limit, so a prompt at the very limit is refused
  \`PROMPT_TOO_LONG\`, and \`error.details.prompt_limit\` says how long the prompt may be.
- **Anywhere else** (another model, another service, a video tool): call \`aimeat_ai_gen_rules\` and
  put \`for_caller.image.directive\` or \`for_caller.video.directive\` into your prompt. It is empty
  when no rule is in force for you.

## When you bring it in

Store or send the result with \`ai_provenance\` and \`rules_followed\`, for example
\`{ level: "ai-generated", media_kind: "video", model: "<your model>", rules_followed: ["people-artistic"] }\`.
The record lists every rule in force: \`declared\` for those you named, \`unknown\` for the rest. The
content is never refused for it; an app decides how to label \`unknown\`. Name only rules whose
directive you put into the prompt.

## Changing the rules

\`aimeat_ai_gen_rules_set { gen_rules }\` changes nothing at first: it returns the proposal and a
token. Tell the owner what changes in their words ("people in pictures only as drawings, for all
your apps"), then call again with the same \`gen_rules\` and \`confirm_token\` (ten minutes, one use).
\`refused\` in the answer (\`CHANGED_SINCE_PROPOSAL\`) means the owner changed the rules after your
proposal: nothing was applied, and the answer has a new proposal to show them.
The applied change leaves a line on the owner's account events (\`ai_settings_changed\`) that names
who applied it.
\`gen_rules\` is \`{ rules?: { "people-artistic": true | false | null }, exceptions?: [{ rule, app:
"<owner>/<app>" (or an ecosystem app's "eco:<name>") | agent: "<name>", reason }] }\`; \`null\` gives the choice back to the node,
and a given \`exceptions\` replaces the list. The reason of an exception stays in the owner's own view:
a public record shows that the rule was lifted, never why. The owner also switches them on the AI
models page.

## Refusals

- **403 \`GEN_RULE_BYPASS_REFUSED\`**: a call asked to skip a rule and was not the owner in person,
  or the node requires the rule. Nothing was spent. Make the call without the bypass.
- **400 \`GEN_RULES_INVALID\`**: the change names a rule that does not exist, or tries to switch off
  or exempt a rule the node requires. \`error.details.problems\` lists every problem.
`,
};
