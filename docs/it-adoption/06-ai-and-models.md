# 06 AI and models

> Checked against AIMEAT node 5.0.1 (commit 1b28c44fb) on 2027-01-02. Maintained with the code: see the README for how.

This page is for the architect and the security officer who decide which AI model sources the node may use, and for the administrator who connects them. It answers: which provider types exist and what each can do, who holds the keys, how the node limits where a key and a prompt may go, what data reaches a model and when, how data is kept to a local model, how spend is limited and measured, what the node does for EU AI Act transparency, and what IT prepares for each model source.

A new node has no AI provider. Without one the node stores and serves data and every AI feature answers with a refusal that names the missing setting (`aimeat/src/services/ai/internal/unset-model.ts`).

## Provider types

A provider is a record that says where the model server is, which capabilities it serves with which model, and where the data goes (`aimeat/src/services/ai/providers.ts`). The adapter type decides how the node speaks to it (`aimeat/src/services/ai/internal/adapters/index.ts`).

| Type | Address | Text | Image | Transcribe | Embed | Speech (TTS) | Key | Data leaves the machine |
|---|---|---|---|---|---|---|---|---|
| `openrouter` | fixed: `https://openrouter.ai/api/v1` (or the EU or US host, below) | yes | yes | yes | yes | yes | required | yes |
| `openai` | fixed: `https://api.openai.com/v1` | yes | yes | yes | yes | yes | required | yes |
| `anthropic` | fixed: `https://api.anthropic.com/v1` | yes (also vision, files) | no | no | no | no | required | yes |
| `mistral` | fixed: `https://api.mistral.ai/v1` | yes | no | yes | yes | no | required | yes |
| `xai` | fixed: `https://api.x.ai/v1` | yes | yes | yes | no | no | required | yes |
| `openai-compatible` | any `https` address; `http` only on loopback or an operator-listed origin | yes | yes | yes | yes | yes | optional | yes |
| `local` | loopback, or an origin the operator listed in `AIMEAT_AI_PROVIDER_EGRESS` | yes | yes | yes | yes | yes | optional | no |
| `extension` | an installed extension of the person's own, whose manifest names its hosts | yes | yes | yes | yes | yes | the person's | yes, to the hosts the manifest names |

Sources: `aimeat/src/services/ai-record/types.ts` (`FIXED_BASE_URLS`), `aimeat/src/services/ai/providers.ts` (`TYPE_CAPABILITIES`). A fixed type is reached only at its official address whatever a record says; any other address is `openai-compatible`. Which model at a provider can do what comes from the model catalogue, refreshed from public sources (`AIMEAT_AI_CATALOG_REFRESH`, weekly by default, `off` available).

Every request goes out through the node's own fetch guard, so a provider record cannot reach an address the egress rules refuse (`aimeat/src/services/ai/fetch.ts`, `aimeat/src/services/ai/internal/adapters/sdk.ts`).

### How the node authenticates to a provider

| Type | Header sent | Source |
|---|---|---|
| `openrouter`, `openai`, `xai`, `mistral` | the vendor package's own header (`Authorization: Bearer <key>`) | `aimeat/src/services/ai/internal/adapters/sdk.ts` |
| `anthropic` | the Anthropic package's own header | `aimeat/src/services/ai/internal/adapters/sdk.ts` |
| `openai-compatible`, `local` | `Authorization: Bearer <key>` when a key is set, nothing when none is | `aimeat/src/services/ai/internal/adapters/sdk.ts`, `aimeat/src/services/ai/openrouter.ts` |

A provider record has no field for a custom header, an `api-key` header, a token that refreshes, or request signing (`aimeat/src/services/ai/providers.ts`, `ProviderAuth`). That decides what works for Azure and AWS below.

## Who holds the keys

| Key | Set by | Key location | Source |
|---|---|---|---|
| The node's OpenRouter key (`node-openrouter`) | operator | `AIMEAT_OPENROUTER_INSTANCE_KEY`. It goes only to OpenRouter's own hosts, never to an address a person or app named | `aimeat/src/services/ai/node-openrouter-key.ts`, `aimeat/src/services/ai/allowance.ts` |
| The node's other providers | operator | `AIMEAT_AI_PROVIDERS`: a JSON array of records whose `auth` names an environment variable (`AIMEAT_AI_KEY_<NAME>`, a vendor-style `*_API_KEY`), never the key itself. A record naming any other variable is refused. A call on such a key draws on the person's allowance: once an allowance they were given is spent, `AIMEAT_AI_NODE_KEY_WHEN_SPENT` decides, as on the node's key. A person with no allowance on a node that gives none is not refused | `aimeat/src/services/config/internal/schema-ai.ts`, `aimeat/src/services/ai/provider-common.ts`, `aimeat/src/services/ai/allowance.ts` |
| Built-in local servers | operator | `AIMEAT_AI_BUILTIN_PROVIDERS`: `lmstudio` (1234), `ollama` (11434), `llamacpp` (8080) on loopback, no key | `aimeat/src/services/ai/providers.ts` |
| A person's own providers | the person in person (their session or an owner-level personal access token), or an agent they gave `account:security`; no MCP tool adds a provider or sets a key (`aimeat/src/routes/ai-providers.ts`), and `aimeat_ai_provider_key_allow` (`account:security`) allows a held key at the provider's new address | a memory record `ai.providers.<id>`; the key in a separate encrypted record `ai.apikey.provider.<id>` (AES-256-GCM, `AIMEAT_ENCRYPTION_KEY`). It goes only to the hosts the provider had when the key was saved. When the host changes, the key is held until the person saves it again or allows the new address; a new path on the same host keeps it. A stored key whose provider had no readable address when the node was updated is held in the same way. A key saved while the provider has no address goes to the first address then saved in the provider's settings | `aimeat/src/services/ai/provider-store.ts`, `aimeat/src/services/ai/key-binding.ts` |
| An agent's own key | the person, for one agent | `ai.apikey.agent.<agent>.<id>`, encrypted, held to the provider's hosts in the same way. For a provider of the node (`AIMEAT_AI_PROVIDERS`) it is held when the operator changes the address; the agent's calls run on the node's key until the person allows the new one. Removing the agent removes its keys and its other AI settings | `aimeat/src/services/ai/provider-store.ts`, `aimeat/src/services/agent/internal/forget-ai-settings.ts` |

Which key pays for a call: the person's (or agent's) own key first, then the node's key while the person has allowance left, then the free fallback model when one is set (the default is `openrouter/free`), then nothing (`aimeat/src/services/ai/allowance.ts`, `aimeat/.env.example`). A person with their own key is not metered against the node's allowance.

## Egress controls

| Setting | Default | Effect | Source |
|---|---|---|---|
| `AIMEAT_AI_PROVIDER_TYPES` | empty: all five fixed types allowed | which fixed vendor types the node allows (`openrouter,openai,anthropic,mistral,xai`). Set it to keep data to named vendors | `aimeat/src/services/config/internal/schema-ai.ts` |
| `AIMEAT_AI_PROVIDER_ALLOWLIST` | empty: any public host | the hosts a non-fixed provider address may point at before a key is sent. It applies to every `openai-compatible` and `local` address, loopback included, so list `127.0.0.1` or the internal host too when it is set. It applies in the same way to a decision provider a person adds (403 `PROVIDER_NOT_ALLOWED` when it is saved and when it is called); the node's own decision providers are the operator's choice and are not checked against it. The start-up posture check warns on a public node while it is empty | `aimeat/src/services/ai/internal/route-plan.ts`, `aimeat/src/services/ai/call-guards.ts`, `aimeat/src/services/decide/providers.ts`, `aimeat/src/config/posture.ts` |
| `AIMEAT_AI_PROVIDER_EGRESS` | empty | exact origins (scheme, host, port) of the operator's own model servers on a private network. Only the node's own providers reach them; a person's provider never does | `aimeat/src/services/ai/providers.ts` |
| `AIMEAT_ALLOW_PRIVATE_EGRESS` | `false` on a public profile | whether server-side fetches may reach loopback at all. RFC 1918, link-local and cloud metadata addresses are refused regardless, except an origin listed in an egress list | `aimeat/.env.example` |
| `AIMEAT_AI_FIXED_BASEURL_OVERRIDES` | empty | tests only; refused on a public node | `aimeat/.env.example` |

## Roles, routing and policy

| Concept | Description | Set by | Tool |
|---|---|---|---|
| Capability | what a model does: text, vision, files, image, speech, transcription, embed | fixed vocabulary | `aimeat_ai_capabilities` |
| Role | what a model is used for, with an ordered list of providers and models per capability; an app declares the roles it needs and the person binds them to one of theirs. Built-in roles `reasoning` and `execution` | the person | `aimeat_ai_roles`, `aimeat_ai_role_set` |
| Routing rules | order of providers, fallback, OpenRouter region choice; an agent's own record may name that agent's text model (`model`, the built-in chat's is agent `chat`) | the person | `aimeat_ai_routing_set`, `aimeat_ai_providers` |
| Model policy | which models a call may use: `open`, `recommended` (the node's list, `AIMEAT_AI_RECOMMENDED_MODELS`) or `custom`, applied to the person's own calls, the node's chat, their agents and apps. Every layer can only tighten | the person; the operator supplies the recommended list | `aimeat_ai_policy_set` |
| Operator's allowed models | `AIMEAT_AI_ALLOWED_MODELS` (`ai.allowed_models`), default empty: the only models any call on the node may use, as `<type>:<model id>` references, whoever pays and whoever calls (people, agents, apps, the chat). The first layer of the model policy; no person's setting loosens it. A call naming another model is refused with `AI_MODEL_NOT_ALLOWED`. An entry in the environment that is not a model reference is left out and the others apply; with no valid entry the node starts on the default, every model allowed. Both are named in the start log, on the Security page and by `aimeat validate` (`aimeat/src/config/start-check.ts`) | operator | `aimeat_admin_config_set` |
| Operator's model lock | `AIMEAT_AI_MODELS_LOCKED` (`ai.models_locked`), default `false`. On: a person's own model choices (roles, an agent's or the chat's model, a model on their own provider) and a model a call names are set aside; the node uses the first allowed model the provider reaches, or the node default model for the role. Setting an agent's or the chat's model is refused with `AI_MODELS_LOCKED` | operator | `aimeat_admin_config_set` |
| Node default models | the model per role when the person set none: `AIMEAT_MODEL_DEFAULT_CHAT`, `_REASONING`, `_EXECUTION`, `_VISION`, `_STT`, `_IMAGE`, `_TTS`, `_EMBED` | operator | `aimeat_admin_config_set` |
| Daily budget and model settings | the person's daily spend limit in USD, legacy model choices and the list of apps that may use their AI, by propose-then-confirm; the per-app caps on the AI models page and `/v1/ai/settings` | the person | `aimeat_operator_ai_config` |

Sources: `aimeat/src/services/ai/roles.ts`, `aimeat/src/services/ai/policy.ts`, `aimeat/src/services/ai/routing.ts`, `aimeat/src/services/ai/model-defaults.ts`, `aimeat/src/services/ai/node-model-rules.ts`. The node picks providers per call from these records (`aimeat/src/services/ai/internal/route-plan.ts`).

### Which model roles a node needs

| Role | Used by | When it is missing | Source |
|---|---|---|---|
| Text (chat, reasoning, execution) | the chat, apps (`AIMEAT.ai.complete`), agents through `/v1/llm`, classification judgement, refinery extraction | on the node's key, a call that named no model and cannot be paid for gets the free fallback model (`AIMEAT_MODEL_FREE_FALLBACK`, default `openrouter/free`), and the answer says so; set it empty, or `AIMEAT_AI_FREE_MODEL_LAST_RESORT=false`, to refuse instead | `aimeat/src/services/ai/internal/unset-model.ts`, `aimeat/.env.example` |
| Vision | reading images in a call | the node default `AIMEAT_MODEL_DEFAULT_VISION` applies when the person set none. With neither, a call through OpenRouter goes to the person's text model with the images in it: the node does not refuse, and does not check that the model reads images, so the answer depends on that model. Any other provider with no vision model in its record is skipped, and when none is left the call is refused with `AI_CAPABILITY_UNAVAILABLE`. Set the node default, so that no call depends on the text model | `aimeat/src/services/ai/completion.ts`, `aimeat/src/services/ai/internal/route-plan.ts`, `aimeat/src/services/ai/model-defaults.ts` |
| Transcription (STT) | the microphone, `aimeat_ai_transcribe` | refused with `NO_STT_MODEL`; a new person cannot use the microphone until a model is set | `aimeat/src/services/ai/internal/unset-model.ts` |
| Image | `aimeat_image_generate` | refused with `NO_IMAGE_MODEL` | `aimeat/src/services/ai/internal/unset-model.ts` |
| Speech (TTS) | voice answers | refused with `NO_TTS_MODEL` | `aimeat/src/services/ai/internal/unset-model.ts` |
| Embedding | `aimeat_ai_embed`, for apps and agents that store vectors | refused with `NO_EMBED_MODEL`. The node's own memory search does not use embeddings, so search keeps working. Changing the embedding model makes stored vectors incomparable | `aimeat/src/services/ai/embed.ts`, `aimeat/src/services/config/internal/schema-ai.ts` |
| Decision model (System 1) | typed decisions (`aimeat_decide`), mail classification in the refinery | refused when no decision provider is usable: no hosted key (node or person) and no local decision provider | `aimeat/src/services/decide/service.ts` |

## Decision provider (System 1) and ordinary model calls (System 2)

| | System 1: decision provider | System 2: ordinary model calls |
|---|---|---|
| Output | typed answers with probabilities, no free text | text, images, transcription, speech, embeddings |
| Provider records | `aimeat/src/services/decide/providers.ts` | `aimeat/src/services/ai/providers.ts` |
| Default address | `AIMEAT_DECIDE_BASE_URL`, a hosted service in the United States by default; on by default (`AIMEAT_DECIDE_ENABLED`), but sends nothing until a key is set (`AIMEAT_TYPESAFE_INSTANCE_KEY` or a person's own) | none |
| Personal data | known identifier patterns (e-mail, phone, identity codes, IBAN, street address, name-type fields, the owner's contacts' names) are replaced before sending; other personal data in the content is sent, and the default provider may keep its input | sent as the caller put it in the call; no scrubbing on this path |
| Local option | `AIMEAT_DECIDE_BUILTIN_PROVIDERS` and `AIMEAT_DECIDE_PROVIDER_EGRESS` | `local` providers |
| Key of a provider a person added | an encrypted record `decide.apikey.provider.<id>`, sent only to the host it was saved for; after a change of host it is held until the person allows the new host or saves a key again | the same rule, `ai.apikey.provider.<id>` |
| Key a person or their agent has for the node's configured decision service | an encrypted record `decide.apikey` (an agent's `decide.apikey.agent.<name>`), sent only to the host it was saved for; after the operator points `AIMEAT_DECIDE_BASE_URL` at another host it is held until it is saved again | a key saved as `openrouter.apikey` follows the same rule |
| Retention | `AIMEAT_DECIDE_RETENTION_DAYS` (365), for decisions and decision runs | usage records ([05 Data protection](05-data-protection.md)) |

Sources: `aimeat/src/services/decide/scrub.ts`, `aimeat/src/config/decide.ts`.

## What data reaches a model, and when

The node sends what the caller put in the call. The caller is a person's AI chat, an app running in the person's browser, an agent, or a node job; what they put in can include memory records, workspace content, mail and files they read with the person's permissions.

| Call | Data sent | Started by | Runs unattended | Source |
|---|---|---|---|---|
| Chat turn | the conversation and what the chat agent's tools read | the person | no | `aimeat/.env.example` (chat agent section) |
| App call | the app's prompt and the files it names from the caller's own storage (`data:` URLs or storage keys; `https` URLs are refused) | the person using the app | no | `aimeat/src/services/ai-inputs/call-files.ts` |
| Agent call through `/v1/llm` | the agent's prompt | the agent | yes, when the agent runs on its own | `aimeat/src/services/ai/completion.ts` |
| Scheduled job (agent task, workflow, extension, refinery batch) | the job's prompt and what it reads | a schedule the person, an agent or an app set up | yes | `aimeat/src/services/scheduler.ts`, `aimeat/src/services/refinery/scheduled-job.ts` |
| Refinery (mail sorting) | mail text and attachment text of the connected mailbox; decisions go to System 1 | a person, a schedule or an agent | yes, when scheduled | `aimeat/src/services/refinery/pipeline.ts` |
| Classification judgement | content the policy names, with personal data removed first, to the node's decision model or the person's own text model | a write, or the hourly queue `core:classification-queue` | yes | [Data classification](../data-classification.md) |
| AI job (`aimeat_ai_job_start`) | the job's prompt, on the person's own key | a person or agent | runs in the background | `aimeat/.env.example` (AI jobs section) |
| Visibility answer test | the questions a customer asks about the owner's company, made from the company's public facts only, to AI answer services that search the web (Perplexity, an OpenAI model and a Claude model), then one comparison call on the owner's own default model; paid from the owner's AI balance through their own AI settings. Off twice by default: the operator's `AIMEAT_VISIBILITY_ANSWER_TEST` (under `AIMEAT_AI_VISIBILITY`) and each owner's own switch | the owner, on request and once a month | yes, the monthly run once the owner switched it on | `aimeat/src/services/visibility/answer-test.ts`, `aimeat/src/services/config/internal/schema-visibility.ts` |
| A company's trade register extract | the extract a company's owner added, so that a model proposes who may sign for the company; only when the file's classification label lets a model read it. A person confirms the list; nothing a model wrote counts before that | the company's owner | no | `aimeat/src/services/company-verification/signatories.ts` |

Each provider has a sentence that says where its data goes ("The prompt goes to api.openai.com, outside this machine"), shown on the settings page and in data maps (`aimeat/src/services/ai/providers.ts`). An OpenRouter answer names the region that processed it (`route.answeredBy.region`, [OpenRouter region](../operations/openrouter-region.md)).

## Data kept to a local model

When classification is on, content at a level with `externalAi: refused` (every TL, EU and NATO class) goes only into a call whose model reference is `local:<model id>`. Any other model is refused with `CLASSIFIED` (`aimeat/src/services/classification/external-ai.ts`). The server finds out which models a call may use before it reads the content, fallback providers included, and uses only those the content's rules allow; when none is left, the call is refused (`aimeat/src/services/ai/call-models.ts`). The built-in chat follows the same rule: when it reads an attached file whose rules let only some models read it, every later model call of that person's chat process is kept to those models until the process closes (`aimeat/src/services/chat/model-holds.ts`), and when the chat's models may not read the file, the chat says so and goes on without it. A role can also require a local provider (`requires-local` in `aimeat/src/services/ai/internal/route-plan.ts`). Detail: [Data classification](../data-classification.md), [05 Data protection](05-data-protection.md).

Content of a regulated data domain (a register of processing names the domain and the organism (a shared group space), workspace or app the content is in) follows the operator's setting `AIMEAT_COMPLIANCE_REGULATED_AI_MODES`, whether classification is on or off. Entries are `domain=mode`, such as `health=local,export-controlled=block`. The default is empty, and that changes nothing for the AI: every domain is `notify`, so the content goes to an outside model as before, and each send writes a `regulated` row to the classification audit.

| Mode | Outside model access |
|---|---|
| `notify` (default) | the content; each send is marked in the audit |
| `protect` | the content with names in name fields, Finnish personal identity codes, phone numbers, e-mail and street addresses and IBANs replaced by stand-ins (an HMAC under a key the server keeps, never sent); a detail in a field's name is replaced too. A record read and the rows of a data package are protected. An AI call path that cannot replace them first is refused, and a path that passes the content as it is holds the item back with a reason that names the Data Wallet exception: an export, share, data-product build or call to an outside service an AI makes, and a stored file's bytes. Names inside free text are not found |
| `drop` | the content with the same details removed: a detail in a text becomes `[removed phone]`, and a name field is left out of its record. Nothing links two records to one person, and no key is used. A record read and the rows of a data package go with the details removed; an AI call path that cannot remove them first is refused, and a path that passes the content as it is (as for `protect`) holds the item back. Names inside free text are not found |
| `local` | nothing: only a `local:` model, or an agent whose runtime report says its model is local (the agent's claim, not checked), reads it |
| `block` | nothing; a local model neither. A person still reads it on screen |

A register's own `aiMode` can only make its data stricter. A Data Wallet exception opens `protect`, `drop` and `local` for one item to the person's own AI, and each use is marked; it never opens `block`, an attempt is marked as exceptional, and it never opens anything to an anonymous reader (`aimeat/src/services/classification/regulated-gate.ts`, `aimeat/src/services/datapackage-record/source-labels.ts`). The operator changes the setting, or an operator's agent holding `operator:admin`. Section 14 of the compliance report (`regulated_ai`) shows the modes, suggests `local` for health, biometric and genetic, defence-classified and export-controlled data while their mode is more open, and counts what was sent, held back and exceptional (`aimeat/src/services/compliance/regulated-ai.ts`, `aimeat/src/services/compliance-report/internal/regulated-ai-report.ts`).

`local` is checked: a provider record of type `local` is accepted only at a loopback address (`localhost`, `::1`, a literal `127.x.x.x`), or, for the operator's own record, at an origin in `AIMEAT_AI_PROVIDER_EGRESS`. A host name that only starts with "127." is not loopback. A person's provider at another host is `openai-compatible` and counts as outside (`aimeat/src/services/ai-record/types.ts` `adapterTypeOf`, `aimeat/src/services/ai/providers.ts` `parseAiProvider`).

## Budgets and usage metering

| Control | Setting or tool | Default | Source |
|---|---|---|---|
| Free starting allowance per person on the node's key | `AIMEAT_CHAT_FREE_ALLOWANCE_USD` | 0 | `aimeat/src/services/ai/allowance.ts` |
| Monthly amount per account on the node's key, for each calendar month (UTC). It is used before the allowance and what is left does not move to the next month. The operator can give one account another amount (`ai_monthly_usd` in `PUT /v1/admin/owners/{name}/limits`) | `AIMEAT_AI_NODE_KEY_ACCOUNT_MONTHLY_USD` | 0, no monthly amount | `aimeat/src/services/ai/allowance.ts` |
| Spent allowance | `AIMEAT_AI_NODE_KEY_WHEN_SPENT` (`refuse` or `limits`) | `refuse` | `aimeat/.env.example` |
| Daily limits on the node's key, per account and for the node | `AIMEAT_AI_NODE_KEY_ACCOUNT_DAILY_USD`, `AIMEAT_AI_NODE_KEY_NODE_DAILY_USD` | 1, 10 | `aimeat/.env.example` |
| Longest answer on the node's key; price held before the call | `AIMEAT_AI_NODE_KEY_MAX_OUTPUT_TOKENS` | 32000 | `aimeat/.env.example` |
| Person's daily budget and per-app caps, counting the calls still running at their estimated price. The last call can pass the limit by its own price. A workflow's check, a schedule started by hand and the other work of the node that cannot wait do not count the ordinary calls still running, so the two together can pass the limit | `/v1/ai/settings`, `aimeat_operator_ai_config` | the person's | `aimeat/src/services/ai/completion.ts`, `aimeat/src/services/ai/budget-hold.ts` |
| Price corrections | `AIMEAT_AI_PRICE_OVERRIDES` | none | `aimeat/.env.example` |
| Person's usage report | `aimeat_usage_report` | | `aimeat/src/tool-catalog/definitions/agent-messaging.ts` |
| Operator's cost report, split by whose key paid | `aimeat_admin_usage` | | `aimeat/src/tool-catalog/definitions/discovery-work-boards.ts` |

Direct providers report no cost in their answer; the node prices them from the model catalogue. A call whose price is unknown is recorded at the node's own estimate and flagged as inexact; only a call to a server that needs no key is recorded as zero (`aimeat/src/services/ai-catalog/price.ts`, `settledCost`). A refresh of the catalogue holds back a price that falls to zero or by more than 90 per cent until a second refresh, at least 20 hours later, says the same; the operator's own correction (`AIMEAT_AI_PRICE_OVERRIDES`) applies at once (`aimeat/src/services/ai/catalog/internal/price-guard.ts`). A call on a key the operator pays that was sent and then cancelled, or that ran out of time, is recorded at the node's own estimate, and its usage row's source ends in `-estimated`; a request the provider answered with an error status gets no estimate (`aimeat/src/services/ai/call-run.ts`). A call answered after its account was erased stores nothing under that account; its cost stays in the node's own total of the day (`aimeat/src/services/ai/account-watch.ts`).

From 2026-12-05 each call's usage record also holds where the call was processed and the highest classification of the stored content the node gave the model. The region is `eu`, `us` or `any` for an OpenRouter address, `local` for a provider on the node's machine, and empty for every other provider, whose address names no region, and for every call made before that day (`aimeat/src/services/ai/internal/call-plan.ts`). Text typed into a call has no label and is not counted. The privacy proof reads these records: a person sees on their Data wallet page, or asks with `aimeat_privacy_proof`, where their data is kept (the hosting as the operator's processor list names it, and the node's file stores) and which model services processed it in a period, as totals with no content, key or model id, and may have the node sign it as a public statement in a name they choose, which the node has not checked. The operator's Compliance page shows the same totals for the whole node with no account named (`aimeat/src/services/privacy-proof/facts.ts`, `aimeat/src/services/privacy-proof/proof.ts`). `eu` is OpenRouter's EU address, which processes in the EU or the EEA, the United Kingdom or Switzerland; the proof says so and never "inside the EU".

## Transparency and the EU AI Act

| Item | Behaviour | Setting | Source |
|---|---|---|---|
| Provenance records (Article 50) | every piece of content generated through the node gets a record: model, provider, principal, time, SHA-256 of the bytes, human involvement; served on JSON, headers, HTML and MCP; public detection by hash | `AIMEAT_AI_PROVENANCE` (on; a public node records whatever it says), `AIMEAT_AI_PROVENANCE_DETAIL`, `AIMEAT_AI_LABEL_PUBLIC` (`strict`) | [AI transparency](../ai-transparency.md) |
| Public transparency statement | `GET /v1/ai-transparency` | | `aimeat/src/routes/ai-transparency.ts` |
| Market surveillance authority | named in the statement; empty reports it as unstated | `AIMEAT_AI_SUPERVISORY_NAME`, `AIMEAT_AI_SUPERVISORY_URL` | `aimeat/.env.example` |
| Code of Practice signature | which sections the organisation signed; empty reports not a signatory | `AIMEAT_AI_COP_SECTIONS`, `AIMEAT_AI_COP_SIGNED_ON` | `aimeat/.env.example` |
| Register of AI uses | use cases with their systems, models, purpose and data subjects, each with a risk class from a questionnaire: prohibited, high, limited (transparency duty), minimal; unanswered reads `unclassified`, never minimal. The question set is a record the operator edits | `aimeat_compliance_register_read`, `aimeat_compliance_register_write`, the admin Compliance page | `aimeat/src/services/compliance-record/register.ts`, `aimeat/src/data/compliance-questionnaire.ts` |
| Compliance report | joins the register to what the node logged about AI use and names the gaps, such as a model in use that no use case names, or an app whose own statements say it uses AI; a monthly job stores it | `aimeat_compliance_report`, `aimeat_compliance_snapshot` | `aimeat/src/services/compliance-report/report.ts`, `aimeat/src/services/compliance-report/monthly-job.ts` |
| AI Act status | one table of obligation, evidence and gap for the node (Art. 4, Art. 26(2), Art. 26(6), Art. 50, the risk class of each use, the apps' own statements), and one per company for its owner; the operator's table holds counts only | `aimeat_compliance_report` with `section: "ai_act"`, the admin Compliance page | `aimeat/src/services/compliance/ai-act-status.ts` |
| AI onboarding record (evidence for Art. 4) | that a person went through an AI onboarding with their own AI: who, which version of the guide, when. Only the person records their own | `aimeat_team_onboarding_done` | `aimeat/src/services/team/onboarding.ts`, `aimeat/src/services/ai-literacy/personal.ts` |

The questionnaire is an engineering aid and serves a not-legal-advice note with every result. Mapping to the articles: [14 Compliance mapping](14-compliance-mapping.md).

## What IT prepares for each model source

The project has not tested AIMEAT against any of the services in this section: no test or document in the repository shows a run against Azure, AWS Bedrock, vLLM, TGI, Ollama or LM Studio. The tables say what the code accepts and what the vendor documents.

How an operator adds a provider in all cases below: a record in `AIMEAT_AI_PROVIDERS` with `type`, `baseUrl`, `auth: { "type": "env", "env": "AIMEAT_AI_KEY_<NAME>" }` and `capabilities` with a model per capability, the key in that variable, and the host in `AIMEAT_AI_PROVIDER_ALLOWLIST` when the allowlist is set. Test it with `aimeat_ai_provider_test`. A person may add the same kind of provider for themselves on their AI models page, with an `https` address only.

### 1. Azure OpenAI or Azure AI Foundry

No native adapter. It connects as `openai-compatible` against Azure's v1 endpoint, `https://<resource>.openai.azure.com/openai/v1/` (or `https://<resource>.services.ai.azure.com/openai/v1/`), which needs no `api-version` parameter ([Microsoft: Azure OpenAI v1 API](https://learn.microsoft.com/en-us/azure/ai-foundry/openai/api-version-lifecycle)).

**Authentication.** AIMEAT sends `Authorization: Bearer <key>`. Microsoft documents two headers for a key on the v1 endpoint, `api-key` and `authorization`, and either is accepted ([v1 REST reference](https://learn.microsoft.com/en-us/azure/ai-foundry/openai/latest), read 2027-01-02); the page does not show the value with the word `Bearer` in front. Its own examples also give an Azure key to the standard OpenAI client ([supported languages](https://learn.microsoft.com/en-us/azure/ai-foundry/openai/supported-languages)), and that client sends the same header as AIMEAT. The v1 endpoint serves chat completions and [embeddings](https://learn.microsoft.com/en-us/azure/foundry/openai/how-to/embeddings) with a key; the pages read do not name audio transcription. AIMEAT cannot send `api-key`, and it cannot use Entra ID: it stores a static key and has no token refresh, while an Entra ID token expires. So the only path is an Azure API key that the resource accepts as a bearer value. Whether a given resource accepts it is to be verified by IT with one test call; the project has not tested it.

| IT input | AIMEAT setting | Check |
|---|---|---|
| The resource endpoint with `/openai/v1` | `baseUrl` of a record in `AIMEAT_AI_PROVIDERS`, type `openai-compatible` | `curl -H "Authorization: Bearer $KEY" <endpoint>/chat/completions` with a deployment name answers 200 |
| An API key of the resource (key-based authentication left enabled on it) | `AIMEAT_AI_KEY_<NAME>`, named in the record's `auth` | key rotation plan: change the variable and restart |
| Deployment names per capability (chat, embeddings, transcription) | the `model` of each capability in the record; AIMEAT sends it as `model`, and Azure reads the deployment name there | AIMEAT uses chat completions, not the Responses API Microsoft recommends; check the deployment serves chat completions |
| The host name | `AIMEAT_AI_PROVIDER_ALLOWLIST` | the posture check no longer warns |
| Region and data zone of the deployment (Standard, Data Zone or Global deployment type) | the processor entry in the records of processing (`aimeat_compliance_register_write`) | the deployment type matches the transfer basis you record |
| Tokens-per-minute quota per deployment | nothing in AIMEAT; the node has no rate limit per provider | quota covers peak concurrency; a 429 from Azure reaches the person as a provider refusal |

### 2. AWS Bedrock

No native adapter. AWS documents an OpenAI Chat Completions endpoint on `bedrock-runtime`, `https://bedrock-runtime.<region>.amazonaws.com/openai/v1`, and a compatibility endpoint `bedrock-mantle`, `https://bedrock-mantle.<region>.api.aws/v1`, both taking a Bedrock API key as `Authorization: Bearer` or SigV4 ([AWS: Chat Completions API](https://docs.aws.amazon.com/bedrock/latest/userguide/inference-chat-completions-mantle.html)). The Chat Completions shape is what `openai-compatible` sends, so this is the only path.

| Supported with `openai-compatible` | Not supported |
|---|---|
| A **long-term** Bedrock API key as a bearer value | SigV4 signing: AIMEAT signs nothing |
| Chat completions for the models whose model card lists Chat Completions on that endpoint | **short-term** Bedrock API keys, which last at most 12 hours: AIMEAT holds a static key and does not refresh it ([AWS: API keys](https://docs.aws.amazon.com/bedrock/latest/userguide/api-keys.html)) |
| | the model list on `bedrock-runtime` (`GET /models` is not implemented there), so pick model ids from the AWS model cards |
| | images and transcription: not documented on these endpoints |

AWS recommends short-term keys for production and calls long-term keys "for exploration only" ([AWS: API keys](https://docs.aws.amazon.com/bedrock/latest/userguide/api-keys.html)). An organisation whose policy follows that cannot connect AIMEAT to Bedrock directly today. The open-source Bedrock Access Gateway that put an OpenAI-compatible proxy in front of Bedrock is deprecated and archived by AWS ([aws-samples/bedrock-access-gateway](https://github.com/aws-samples/bedrock-access-gateway)); a proxy of the organisation's own that holds IAM credentials and accepts a static bearer key from AIMEAT is the other option, and is not provided by the project.

| IT input | AIMEAT setting | Check |
|---|---|---|
| The endpoint for the region | `baseUrl`, type `openai-compatible` | one chat completion with a model id from the model card answers 200 |
| A long-term API key, scoped to an IAM user with the least Bedrock permissions, with an expiry the policy allows | `AIMEAT_AI_KEY_<NAME>` | the policy exception for a long-term key is approved; rotation date recorded |
| Model ids per capability | `capabilities.<cap>.model` | the model is enabled in the account and region |
| The host name | `AIMEAT_AI_PROVIDER_ALLOWLIST` | |
| Region and cross-region inference profile choice | records of processing | the region matches the transfer basis |

### 3. OpenRouter

Native type `openrouter`, either as the node's own key (`AIMEAT_OPENROUTER_INSTANCE_KEY`, everyone metered by the allowance) or as each person's own key. Region pinning: `AIMEAT_AI_OPENROUTER_REGION` `eu` (eu.openrouter.ai) or `us` (us.openrouter.ai) needs OpenRouter's Business plan on the key; `any` is the default. OpenRouter keeps account, billing and security records in the United States whatever is chosen. Detail and the recommended setting for an EU organisation: [OpenRouter region](../operations/openrouter-region.md). `AIMEAT_AI_REGION_MODE` (`eu`, `eu-only`, `own`) sets the four region settings at once.

| IT input | AIMEAT setting | Check |
|---|---|---|
| An OpenRouter account and key, on the Business plan for `eu` or `us` | `AIMEAT_OPENROUTER_INSTANCE_KEY` | the key's credit limit at OpenRouter |
| The region decision and the fallback | `AIMEAT_AI_OPENROUTER_REGION`, `AIMEAT_AI_OPENROUTER_REGION_FALLBACK`, `AIMEAT_AI_OPENROUTER_REGIONS`, `AIMEAT_AI_OPENROUTER_REGION_PERSON_CHOICE` | the default models exist in the region (the EU host offers fewer models and none for images or embeddings) |
| The allowance policy | `AIMEAT_CHAT_FREE_ALLOWANCE_USD`, `AIMEAT_AI_NODE_KEY_WHEN_SPENT` and the daily limits | `aimeat_admin_usage` after a week |
| OpenRouter's data processing agreement and the transfer basis | the processors entries the node creates per region | |
| A zero data retention requirement, if the organisation has one | none. The node sends no OpenRouter field for data collection, zero data retention or provider choice, an operator cannot require one, and `/v1/llm` drops such a field when a caller sends it (`aimeat/src/services/ai/gateway.ts`, `aimeat/src/routes/llm-proxy.ts`) | set the requirement at OpenRouter, on the account the key belongs to, and check there that it holds; the node cannot show it. A person's own key follows that person's own OpenRouter account, so decide whether people may use one. When the requirement has to be enforced on your side, use a provider of your own (section 4) or a vendor you have a contract with |

### 4. Own GPU servers (vLLM, TGI, Ollama, LM Studio, llama.cpp)

These servers expose an OpenAI-compatible API. Two cases:

| Case | Type | Configuration | Local for classification |
|---|---|---|---|
| Model server on the node's own machine | `local` | `AIMEAT_AI_BUILTIN_PROVIDERS` (`lmstudio`, `ollama`, `llamacpp`) or an `AIMEAT_AI_PROVIDERS` record at `http://127.0.0.1:<port>/v1` | yes; the data never leaves the machine |
| Model server on another internal host (an H100 box with vLLM, say) | `local`, operator record only | an `AIMEAT_AI_PROVIDERS` record of type `local` with the server's exact origin also in `AIMEAT_AI_PROVIDER_EGRESS`; `http` is accepted for a listed origin | yes, because the operator listed it; the data leaves the node's machine for that host, so the network path is the organisation's to protect |
| The same host added by a person | `openai-compatible` | refused: a person's provider must be a public `https` address and never reaches a private one | no |

Sources: `aimeat/src/services/ai-record/types.ts`, `aimeat/src/services/ai/providers.ts`. On a public node a person's provider can never be on the node's own machine.

| IT input | AIMEAT setting | Check |
|---|---|---|
| The server's exact origin (scheme, host, port) and its `/v1` root | `baseUrl`; the origin in `AIMEAT_AI_PROVIDER_EGRESS`; the host in `AIMEAT_AI_PROVIDER_ALLOWLIST` if set | the record is accepted at start (a refused record is logged by `[ai] an operator AI provider was refused`) |
| The served model names | `capabilities.<cap>.model`; model references then read `local:<model>` | the classification check needs the `local:` reference |
| A key if the server is started with one | `AIMEAT_AI_KEY_<NAME>`; `auth: none` otherwise | network access to the server is limited to the node |
| Capacity answers: concurrent requests the GPU serves, context length per model, the embedding model and its dimension, a transcription model if speech is wanted | the model per capability; nothing else in AIMEAT limits concurrency per provider | peak users times calls per turn fits the server's concurrency; the context length covers the longest documents people send |
| TLS on the internal hop, if policy requires it | an `https` origin | |

### 5. OpenAI, Anthropic, Mistral, xAI directly

Native fixed types, reached only at the vendor's official address ([provider types](#provider-types)). Narrow the allowed vendors with `AIMEAT_AI_PROVIDER_TYPES`.

| IT input | AIMEAT setting | Check |
|---|---|---|
| An organisation account and API key per vendor | `AIMEAT_AI_PROVIDERS` record of the vendor's type with `auth` naming the variable (for example `ANTHROPIC_API_KEY`), or each person's own key on their settings page | the vendor's own spend limit on the key |
| The vendor's data processing terms and region options | records of processing | |
| Model ids per capability | `capabilities.<cap>.model` | Anthropic serves text, vision and files only; Mistral has no image; xAI has no embeddings |
| The list of allowed vendors | `AIMEAT_AI_PROVIDER_TYPES` | a vendor left out refuses its records with a sentence the person sees |

## Limits

- No provider record can send an `api-key` header, a custom header, a refreshing token or a SigV4 signature; every OpenAI-compatible call sends `Authorization: Bearer <key>` or nothing.
- Azure OpenAI with Microsoft Entra ID authentication is not supported; only an Azure API key sent as `Authorization: Bearer <key>` can work. Microsoft documents a key in that header, and the project has not tested it: make one chat completion and one embeddings call before you choose it, and do not count on transcription there.
- AWS Bedrock works only with a long-term Bedrock API key on the Chat Completions endpoint; short-term keys and SigV4 are not supported, and AWS recommends against long-term keys in production.
- AIMEAT calls Chat Completions, not the Responses API.
- The project has not tested any model source in this page against the real service: Azure, Bedrock, vLLM, TGI, Ollama, LM Studio and llama.cpp are untested by the project.
- The project has no load figure for a model server on another host (vLLM or TGI with streaming, tool calls and embeddings at the same time). The model server sets that limit, not the node: measure your own server with your own model before you promise a number of users, and set its concurrency limit there, because AIMEAT has none per provider.
- An operator-listed internal host counts as `local` for classification although the data crosses the network to it.
- An agent's claim that its model is local is recorded and cannot be checked.
- Ordinary model calls (System 2) send the caller's prompt as given. The decision provider and the classification judgement replace known identifier patterns first, and other personal data in the content still goes to the provider.
- AI calls happen without a button press: schedules, agents, the refinery, the classification queue and AI jobs.
- The decision provider is on by default and points at a hosted service in the United States; it sends nothing until a key is set.
- No per-provider rate limit or concurrency limit exists in AIMEAT; a provider's own quota answers with a refusal.
- A missing transcription, image, speech or embedding model refuses the feature. Text has a free fallback model, only on the node's key. A missing vision model on OpenRouter refuses nothing: the images go to the text model, which may not read them.
- The node sends OpenRouter no field for data collection or zero data retention, and neither the operator nor a caller can require it through the node. It is a setting of the OpenRouter account.
- Costs of direct providers are the catalogue's estimate, and a call with an unknown price is recorded at the node's own estimate, not at the provider's charge.
- A call's region is recorded only for an OpenRouter address and a provider on the node's machine; for any other provider, and for every call before 2026-12-05, the privacy proof cannot say where the call was processed. It counts only the calls still in the live usage table (90 days by default).
- With `AIMEAT_GOOSE_PROVIDER_API_KEY` set, every chat runs on that one shared key: the node does not meter the chats, and nobody's daily budget or model rules apply to them. Leave it empty, which is the default. Then each person's chat goes through `/v1/llm` on that person's own key or allowance, and it is metered like any other call (`aimeat/src/services/ai-record/chat-shared-key.ts`, `aimeat/src/routes/admin/usage.ts`, `aimeat/.env.example`).

## Open questions

- OPEN: Is support for an `api-key` header, for refreshing credentials (Entra ID tokens, short-term Bedrock keys) or for SigV4 planned? The maintainer can answer.
