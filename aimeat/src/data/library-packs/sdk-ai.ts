/**
 * @file sdk-ai.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The registry entry of aimeat-ai.js, AI on the user's own AI providers. Its own file
 *   because library-packs/sdk.ts is at the line ceiling; placed where it stood in SDK_PACKS, after
 *   aimeat-organism.
 * @structure AI_PACKS
 * @usage Spread into SDK_PACKS by library-packs/sdk.ts.
 * @version-history
 *   v1.1.0 — 2026-12-12 — aiDoc and promptLine: AIMEAT.ai.fn, a function bound to the app, and the aimeat-functions meta (AI functions phase 3).
 *   v1.0.9 — 2026-11-21 — aiDoc: err.jobHint, caches cleared on sign-in and sign-out, and what
 *     local.<capability>=yes refuses (requiresLocal).
 *   v1.0.8 — 2026-11-21 — aiDoc: an answer the call's own max_tokens cut carries truncated, capped_at and
 *     warning; completeJson()'s usage covers the retry; disclose() takes always: true for a label no law asks for.
 *   v1.0.7 — 2026-10-31 — aiDoc: the generation rules paragraph and AIMEAT.ai.genRules().
 *   v1.0.6 — 2026-10-19 — aiDoc: a text job runs uncapped, and job.get() and waitFor() carry
 *     finish_reason and truncated (wish ai-jobs-run-uncapped-and-report-a-cut-answer).
 *   v1.0.5 — 2026-10-18 — aiDoc: image() takes reference_images and a mask (Comicland v3 A-1, A-2).
 *   v1.0.4 — 2026-10-17 — aiDoc: image() answers src, the address to show; no max_tokens and read
 *     truncated; temperature does not reach a reasoning model; local.<capability>=yes is out of the
 *     example meta line, with what it switches off (pitfall-list round).
 *   v1.0.3 — 2026-10-08 — speak() answers `audio` (mime, sample_rate, channels, sample_format), and an
 *     mp3 the model does not make is PROVIDER_REJECTED with a pcm hint (aiprov plan, A1, A4).
 *   v1.0.2 — 2026-10-02 — A capability that is off and a refused call carry `fix` (the person's
 *     sentence) and `settingsUrl`: show both; never `message` or `agentFix`.
 *   v1.0.1 — 2026-09-28 — The roles paragraph: roles() is the app's own, context passes a model over, a
 *     connection needs every capability.
 *   v1.0.0 — 2026-09-28 — Moved from library-packs/sdk.ts (max-file-lines), with the aiDoc's AI roles
 *     paragraph added in the same change (role on every call, AIMEAT.ai.roles(), AI_ROLE_NOT_BOUND).
 */
import type { LibraryPack } from './types.js';

export const AI_PACKS: LibraryPack[] = [
  {
    id: 'aimeat-ai',
    kind: 'sdk',
    category: 'ai',
    title: 'AI completions',
    description: "AI on the user's own AI providers: text, pictures, speech, transcription and embeddings. Per-user daily budget, per-app quotas and the owner's model policy keep spend safe.",
    url: '/v1/libs/aimeat-ai.js',
    include: ['<script src="{{BASE_URL}}/v1/libs/aimeat-ai.js"></script>'],
    requires: ['aimeat-auth'],
    license: 'MIT',
    apiSurface: 'AIMEAT.ai',
    aiDoc: [
      "AI on the user's own AI providers, reached through the node (AIMEAT.ai: capabilities, complete, completeJson, stream, image, speak, transcribe, embed, models, roles, genRules, usage, job). No key reaches the browser; never bundle your own API key. The server enforces the owner's daily USD budget, per-app quotas and model policy.",
      'CHECK FIRST: const caps = await AIMEAT.ai.capabilities({ app_id }) gives caps.capabilities.text, .vision, .files, .image, .speech, .transcription and .embed, each { on, model, price, leaves } or, when off, { on: false, reason, fix, settingsUrl }. When a capability is off, show the person its `fix` beside the control that needs it (disabled, with that sentence; `fix` is already in the person\'s language and names no tool) and a link or button "Open AI settings" to `settingsUrl`, which opens their AI settings at the provider to fix, with its test chosen when a test is the fix. Never hide the button silently, and never show `message` or `agentFix` to the person: they are for developers and AIs. isAvailable() stays the quick yes or no for text. The atelier blocks aiTask and aiChat do all of this themselves.',
      "ASK FOR THE CAPABILITY, NOT A MODEL: complete({ app_id, prompt }), stream({ app_id, messages or prompt, onText(delta, all) }), image({ app_id, prompt, size }) → { src, url, storage_key } (show the picture with src, a signed address that loads in an <img> for one hour; url needs storage:read; store storage_key, not src), speak({ app_id, input }) → { blob, audio } (mp3; new Audio(URL.createObjectURL(r.blob)).play(); with format: \"pcm\", audio.sample_rate, audio.channels and audio.sample_format say how to play the raw samples, null when the provider did not say; a model that makes no mp3 throws err.code PROVIDER_REJECTED with err.details.hint, so ask for pcm), transcribe({ app_id, storage_key or audio: blob, language }) → { text }, embed({ app_id, input: [texts] }) → { embeddings, model }. The owner's providers and policy choose the model. When the app truly needs particular models, declare them in its meta: <meta name=\"aimeat-ai\" content=\"generates=text,image; discloses=yes; models=<type>:<id>; prefer.image=openrouter\">. models= takes the `ref` of a row from AIMEAT.ai.models({ capability: 'image' }); prefer.<capability>= a provider type or a ref, in order; local.<capability>=yes keeps that capability on the person's machine, and switches it off for every owner who has no local provider for it, so write it only when the app must never use a service. A declaration only narrows what the owner allows.",
      "TELL THE PRICE BEFORE AN EXPENSIVE CALL: pictures, speech and long batches cost money. image({ ..., confirm: true }) and speak({ ..., confirm: true }) show the catalogue price (caps.capabilities.image.price) in the confirm dialog; for anything else pass confirm: { estimate: '~$0.04' }. A cancel rejects with err.code SPEND_CANCELLED. Identical calls in flight collapse into one paid call.",
      'EVERY ANSWER SAYS WHO ANSWERED: route { answeredBy: { provider, model }, fellBack } and, on complete, policy_chose_model. When route.fellBack or policy_chose_model is true, say beside the result that another model answered than the usual one. provider: <id or type> and fallback: false pin a call to one of the owner\'s providers. Errors have err.code from the node (NO_API_KEY, QUOTA_EXHAUSTED, APP_QUOTA_EXHAUSTED, APP_NOT_ALLOWED, AI_CAPABILITY_UNAVAILABLE, AI_MODEL_NOT_ALLOWED, ...) and err.details. A refusal the person can fix has err.fix (their sentence) and err.settingsUrl: show both, the sentence and an Open AI settings link.',
      "complete() details: images: [dataUrlOrHttpsUrl] (at most 8, downscale first) for a question about a picture; files: [storage_key or File or { data_url, filename }] (at most 5, 20 MB in all) for documents the model reads itself (needs files on). Pattern: compose the prompt from app data, call with app_id so spend is attributable, render the result into an editable field. Work that takes minutes goes to AIMEAT.ai.job.start, not complete(); a complete() whose request never came back throws with err.jobHint saying so. The capability caches clear on a sign-in and a sign-out. local.<capability>=yes in the aimeat-ai meta allows only a provider on this machine, so an owner with cloud providers only gets that capability refused (error.details.requiresLocal). Do not pass max_tokens: a cap cuts the answer. When a call's own max_tokens cut it, the answer has truncated: true, capped_at (the cap) and warning (a sentence naming max_tokens, also in the console), and completeJson()'s error says the cap cut the JSON. completeJson() retries once when the answer is not the JSON asked for: its usage is then the sum of both calls, with attempts: 2. Every answer has finish_reason and truncated; when truncated is true, show the answer as unfinished or ask again. A text job runs with no cap, a limit the owner saved included, and the record AIMEAT.ai.job.get() and waitFor() return has the same finish_reason and truncated. temperature and top_p reach only a model that is not a reasoning model: for the OpenAI gpt-5 family and the o-series they are dropped without a warning, so steer those models with reasoning and with the prompt.",
      "image() details: reference_images: [{ storage_key } or { data_url } or File] (at most 16) are pictures the model SEES, so a character, a place or a style stays the same from picture to picture: a character sheet, the setting, the previous page, a style sample. Store each picture once and pass its storage_key; a picture made by image() is already stored, so pass its storage_key back. mask: { storage_key } redraws part of the FIRST reference: a PNG of the same size whose transparent pixels mark what to redraw. The answer's mask_mode is 'native' (the provider's own mask) or 'guided' (OpenRouter and xAI have none: the model follows the mask as a picture and may touch more than the area). The model must take pictures as input, or the call fails with PROVIDER_REJECTED.",
      'EMBEDDINGS rarely, and only when the person decided it: never add them on your own. A collection that fits one prompt (thousands of short items, 200 000 tokens) goes to AIMEAT.ai.complete() whole, and word search (AIMEAT.data.search) comes first. Keep the model with every vector (vectors of different models do not compare) and embed again when it changes. A vector is 6 to 12 kB and one memory value holds 1024 kB: never put a collection of vectors in one value; store a vector with its own record, or in small groups.',
      "AI ROLES: a capability says what a model does, a role what it is for. An app that needs different tuning for different jobs declares each role in its meta (role.summarizer=text; role.summarizer.purpose=...) and passes role: 'summarizer' on every call (complete, stream, image, speak, transcribe, embed, job.start). The role runs only after the owner binds it to one of their roles; until then the call is refused with err.code AI_ROLE_NOT_BOUND (err.details.binding): show that the owner connects it on the AI models page. AIMEAT.ai.roles() lists the app's own roles and whether each is bound (boundTo). A named model or provider wins over the role. role.<name>.context=100000 says how many tokens the role reads: a model the catalogue says reads less is passed over. The owner can connect the role only to a role of theirs with a provider for every capability it needs.",
      "GENERATION RULES: the owner and the node may switch on rules for AI pictures and videos, for example people-artistic (people only in an artistic, non-photorealistic style). image() needs nothing: the node adds each rule's directive to the prompt and the answer says which rules applied. When the app composes a prompt for a model OUTSIDE the node (a prompt the person copies into another tool, a video prompt), read const g = await AIMEAT.ai.genRules() and append g.for_caller.image.directive or g.for_caller.video.directive (empty when no rule is in force) to that prompt. An app cannot switch a rule off.",
      "AI FUNCTIONS: AIMEAT.ai.fn(id, input, { version }) runs one AI function (a named piece of AI work with an input and an output schema, id aifn:<owner>/<name>) and answers { output, version, cached }, output always matching the function's output schema. Use it instead of writing the same prompt into the app: the function's author tests and versions it. The app declares both words it needs, <meta name=\"aimeat-scopes\" content=\"ai:use work:request\">. A function its owner bound to this app (the owner's own app) runs for every person using the app although it is private, and only through the app; when its owner pays, err.code FUNCTION_QUOTA says a person used up the runs the owner pays for this day or month. Declare the functions the app uses in its meta, <meta name=\"aimeat-functions\" content=\"aifn:alice/rate-offer aifn:alice/summarise\">, so the publish says which functions people run through it.",
      'models({ capability, type, allowed }) reads the node catalogue (GET /v1/ai/models, open to an app) instead of the old owner-only OpenRouter list: rows are { ref, type, id, name, caps, limits, price, status } plus context_length and pricing in the old form; default is the text models this caller can use. Pass `ref` as model.',
      'AIMEAT.ai.declare(item, provenance) stores the BARE record under item.aiProvenance (plus aiProvenanceUrl), not the { id, record, recordUrl } wrapper complete() returns, so keep the bare shape on your item from the start. AIMEAT.ai.disclose(provenance, { target }) REPLACES the target\'s content and draws nothing when no label is owed: give it an element of its own. For an answer only the person sees (no label is owed), pass { target, always: true } and it draws the short label anyway.',
    ].join(' '),
    changelog: [],
    interviewTriggers: ['ai', 'llm', 'summary', 'suggestion', 'generate', 'tekoäly'],
    sizeEstimate: '~4KB',
    status: 'stable',
    modelTier: 'needs-doc',
    proofs: [
      { model: 'claude-haiku-4-5', verdict: 'pass', testSet: 'coresdk-smoke', evidence: 'tools/aeb/results/aeb3-baselib-sweep.md', tokens: 59251, date: '2026-07-17' },
    ],
    promptGroup: 'ai',
    promptLine: "- aimeat-ai.js — AI on the USER's own AI providers: text, pictures, speech, transcription, embeddings. Check `AIMEAT.ai.capabilities()` first and show the `fix` of one that is off; then `complete`, `stream`, `image`, `speak`, `transcribe`, `embed`; `fn(id, input)` runs a named AI function. Requires aimeat-auth.",
  },
];
