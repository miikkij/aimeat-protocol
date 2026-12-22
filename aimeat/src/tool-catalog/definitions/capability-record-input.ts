/**
 * @file capability-record-input.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The capability record fields that aimeat_capabilities_create and
 *   aimeat_capabilities_update both take, because POST /v1/capabilities and PUT /v1/capabilities/:id
 *   both take them on capability:write, the word both tools declare. The limits here only bound what
 *   the MCP schema accepts; createCapability and updateCapability (services/capabilities/record.ts)
 *   normalise each field and apply the source check and the webhook policy for every caller.
 * @structure CAPABILITY_RECORD_INPUT
 * @usage input: { ...ownFields, ...CAPABILITY_RECORD_INPUT }
 * @version-history
 *   2026-12-22 — redactedFields takes at most 50 names, the limit record.ts holds for every caller.
 *   2026-12-13 — `function` sells a function per run: payers buyer and sale (AI functions phase 5).
 *   2026-12-12 — `function` names the body, the lock, the limits and the contract (AI functions phases 2 and 3).
 *   2026-12-12 — `function`: an AI function's definition on create and update (AI functions phase 1).
 *   v1.0.0 — 2026-11-13 — Initial (structure programme 2026-11, unit 3b).
 */
import { z } from 'zod';
import { INPUT_LIMITS } from '../../models/input-limits.js';

const jsonObject = z.record(z.string(), z.unknown());

export const CAPABILITY_RECORD_INPUT = {
    source: { type: 'object', description: "Where the capability runs: { type, ref, version }. Leave it out for a manual capability you describe yourself. An extension ref names an extension and an action ('ext:<name>:<action>'); a kind only the node writes is refused (INVALID_INPUT).", zod: z.object({
        type: z.string().max(INPUT_LIMITS.name),
        ref: z.string().max(INPUT_LIMITS.key),
        version: z.string().max(INPUT_LIMITS.name).optional(),
    }) },
    authRequired: { type: 'string', enum: ['none', 'anonymous', 'registered'], description: 'Who the capability says may call it: anyone (none), an anonymous session (anonymous) or a registered account (registered, the default). Callers read it in the listing.' },
    exports: { type: 'array', description: 'The named functions the capability offers, each { name, description, inputSchema, outputSchema, example }.', zod: z.array(z.object({
        name: z.string().max(INPUT_LIMITS.name),
        description: z.string().max(INPUT_LIMITS.description),
        inputSchema: jsonObject,
        outputSchema: jsonObject,
        example: z.object({ input: jsonObject, output: jsonObject }).nullable().optional(),
    })).max(50) },
    examples: { type: 'array', description: 'Worked examples for callers, each { description, input, output }.', zod: z.array(z.object({
        description: z.string().max(INPUT_LIMITS.description),
        input: jsonObject,
        output: jsonObject,
    })).max(20) },
    dependencies: { type: 'array', description: 'What the capability needs to run, each { type: sdk | capability, id, required, minVersion }.', zod: z.array(z.object({
        type: z.enum(['sdk', 'capability']),
        id: z.string().max(INPUT_LIMITS.id),
        required: z.boolean(),
        minVersion: z.string().max(INPUT_LIMITS.name).nullable().optional(),
    })).max(50) },
    webhookUrl: { type: 'string', description: "The address the node calls when a manual capability is invoked. The node's webhook setting decides whether it is taken: refused when webhooks are off (WEBHOOKS_DISABLED), or when the address is not on the operator's list. An empty string or null clears it.", zod: z.string().max(INPUT_LIMITS.url).nullable() },
    trustRequired: { type: 'number', description: 'The trust score the capability asks of a caller. The node stores it and shows it in the listing; it does not check it at invoke.', zod: z.number().min(0).nullable() },
    redactedFields: { type: 'array', description: 'Input field names the node blanks out in the log of a successful invocation, at most 50.', zod: z.array(z.string().max(INPUT_LIMITS.name)).max(50) },
    function: { type: 'object', description: "An AI function's definition, which makes the capability an AI function (create) or publishes its new version (update): { name (lowercase letters, digits, hyphens), version (MAJOR.MINOR.PATCH, higher than the current one on update), title (the action a person sees), summary, situation?, license?, prompt (the instructions the model follows; the caller's input reaches it as data), input (JSON Schema of an object), output (JSON Schema of the object the run returns), ai?: { role (one of the payer's AI role ids; left out, the payer's default model), maxOutputTokens?, provider?, model? }, cache?: { ttlSeconds (0 = no cache, at most 30 days; the cache is per caller) }, body?: { kind: workflow, workflow, version, output_key } or { kind: extension, extension, action } instead of a prompt, calls?: [{ function, version }] (the functions the body calls, locked), limits?: { maxDepth, timeoutMs, maxCostUsdPerRun }, tags? }. Who it is for: payers?: { allowed: [caller | owner | node | buyer], default } (whose AI pays; node only for the operator; buyer alone for a sold function, with sale), runAs?: { allowed: [caller | owner], default, ownerScopes } (owner runs a workflow or extension body in your account with only those permission words), openness?: { level: open | adjustable | closed, models? (adjustable: what a caller may pick), directCall? (false: usable only through a binding) }, floor?: { recipients, countries, training, retention, personalData } (required when closed; never hidden), visibility?: { grants: [identity or organism:<id>], bindings: [{ app: '<one of your apps by its name>' } or { workflow: { organism, ws, id } }] }, quota?: { perCaller, period: day | month, overflow: refuse | caller-pays } (only when someone other than the caller pays). What it says about its data: dataMap?: { what, usedFor, regions? (where its data may go: FI, US, EU, EEA, local), personalData?, retention? }, aiAct?: { purpose, highRisk? } (a high-risk purpose needs highRisk: true before it is shared), externalContent? (true: it reads mail, web pages or files, and a marked input is held with CONTENT_HELD before any model). A version that breaks its callers needs a new major number (VERSION_BREAKING). To sell it per run: payers { allowed: [buyer] } and sale: { price (one run, major units: 0.02 is two cents), currency: EUR | USD }, at level adjustable or closed, visibility public; it is then an exchange offering a buyer accepts with aimeat_exchange_accept, each run is charged to that contract and refunded when it fails, and a caller with no contract gets NO_CONTRACT.", zod: jsonObject },
} as const;
