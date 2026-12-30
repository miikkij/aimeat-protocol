/**
 * @file src/services/capabilities/record.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Writing a capability, once, for whichever door is doing the writing.
 *
 *   WHY THIS FILE EXISTS. `POST/PUT/DELETE /v1/capabilities`, the vouch and invoke routes, and the
 *   `aimeat_capabilities_*` tools are the same operations, and each door had written them out for
 *   itself. Step 3 of the August 2026 audit moved the record SHAPE here: thirty fields, written
 *   twice, agreeing on twenty-nine, with nobody in a position to notice the thirtieth drifting.
 *   Step 8 moved the rest of the write, because the rest is where the differences were:
 *
 *     - The operator was exempt from the node's publishing policy on the HTTP door and nowhere
 *       else. `capabilityPublishing` defaults to 'disabled', so on an ordinary node the operator's
 *       own agent was refused a capability the operator could create by hand a minute later.
 *     - Publishing a PUBLIC capability on a MODERATED node waits for review at create, on both
 *       doors. At UPDATE only the tool applied it, so `PUT /v1/capabilities/:id { status:'active' }`
 *       walked straight past the review the tool respected.
 *     - An operator could act on another owner's capability over HTTP and not over MCP.
 *     - Every invocation through the HTTP door wrote a call-log entry, with the owner's redaction
 *       rules applied to the input. The same invocation through the tool surface wrote none, so the
 *       log a capability owner reads to see who called them had a hole exactly the shape of the
 *       agent traffic, which is most of it.
 *
 *   WHAT IS STILL PER-DOOR, deliberately. The caller's identity: an HTTP session resolves it with
 *   `resolveIdentity()`, a tool session builds it from the agent's GAII. Both arrive here as
 *   `CapabilityCaller.gaii` and this file compares whatever it is given, so the day that decision is
 *   settled it is settled in the doors rather than in the write.
 * @structure
 *   - CapabilityCaller / CapabilityResult — who is asking, and the refusal each door renders itself
 *   - moderatedStatus() / buildCapabilityRecord() — the status rule, and the thirty-field record
 *   - createCapability() / updateCapability() / deleteCapability() / vouchCapability()
 *   - recordCapabilityInvocation() — stats and the redacted call log, after an invoke
 * @usage
 *   const out = await createCapability({ storage, config }, caller, input);
 *   if (!out.ok) return renderRefusal(out);   // each door renders its own answer
 * @version-history
 *   2026-12-30 — A create and an update refuse a field of another type with its name, 400 INVALID_INPUT
 *     (internal/field-types.ts; security review portion 98).
 *   2026-12-28 — Node 5.0.0: the 3.x name cost.morsels is refused (400 MORSEL_PRICE_REMOVED).
 *   2026-12-25 — A capability is stored only while the account of its owner stands, 410 ACCOUNT_GONE; a call
 *     whose caller's account was erased while it ran leaves no line in the call log, and its answer stays
 *     (services/account/late-write.ts; security review portion 60).
 *   v1.9.0 — 2026-12-24 — The owner's agents holding capability:write change and delete every capability of
 *     the account. A change, a delete, a vouch and an unvouch on a capability the caller may not read answer
 *     404 as a missing id does (F-d22a50e729). A failed input is logged through the owner's redaction rules
 *     as a successful one is (F-b158fa16bf; security review portion 33).
 *   v1.8.0 — 2026-12-22 — Security review portion 33: redaction rules are checked and walked in
 *     redaction.ts; an id the scan writes itself is refused at create, and the source of an entry the scan
 *     made cannot be changed.
 *   2026-12-23 — A person may change and delete a capability their own agent registered (mayManageCapability).
 *   2026-12-16 — The publishing policy holds a capability for a network or a tag as it holds a public one: moderated waits for review, self_only refuses (federation phase C.2).
 *   v1.0.0 — 2026-08-11 — Extracted after the copied-logic check found the pair.
 *   v1.1.0 — 2026-08-11 — The whole write moves here (August 2026 audit step 8): create, update,
 *     delete, vouch and the post-invoke record, with the four differences above collapsed onto the
 *     HTTP door's behaviour, apart from the update-time moderation gate where the tool was right.
 *   v1.2.0 — 2026-08-14 — The webhook policy gate reads the NORMALISED source (audit NEW-1). It read
 *     the caller's own `source`, so a body with a webhookUrl and no `source` skipped WEBHOOKS_DISABLED
 *     and the domain allowlist and was stored as the manual webhook capability the gate would have
 *     refused. Both doors were affected: the gate lives here, and the tools reach the same function.
 *   v1.3.0 — 2026-10-13 — create and update store the pacing amount as cost.toll_morsels; the 3.x name
 *     cost.morsels is accepted with the Deprecation headers and counted (capability_cost_morsels), a
 *     mismatch of the two is 400 TOLL_MORSELS_MISMATCH, and MORSEL_PRICE_NAMES_REMOVED_IN refuses the
 *     old name (decision-4-0-0-sharing-morsel-price-ja-cost-morsels-saavat-nimen-toll).
 *   v1.4.0 — 2026-10-20 — CAPABILITY_SOURCE_TYPES says why `mcp` stays acceptable here now that
 *     `invokeCapability` refuses another owner's `mcp` capability outside a shared server
 *     (secaudit 2026-10). Comment only; the registration rules are unchanged.
 *   v1.5.0 — 2026-10-24 — An `extension` source ref must follow ext:<name>[@<version>][:<action>]
 *     (services/capability-extension-ref.ts), and updateCapability normalises and checks a patched
 *     source as createCapability does; both answer 400 INVALID_INPUT otherwise (secaudit2026oct22).
 *   2026-10-25 — updateCapability applies the publishing policy to a change of visibility to public:
 *     self_only refuses it for a non-operator, moderated sends an active capability to review (secaudit2026oct22).
 *   2026-10-26 — createCapability and updateCapability store only a visibility word the node knows
 *     (private, owner, public); any other is 400 INVALID_INPUT with a sentence that lists them. A PUT of
 *     the stored word unchanged passes (secaudit2026oct22; services/capability-reach.ts).
 *   v1.6.0 — 2026-11-13 — updateCapability picks the fields an update may carry
 *     (PATCHABLE_CAPABILITY_FIELDS) and drops every other key, so both storage backends receive the
 *     same keys. The webhook policy of an update moves here from the PUT route and reads the
 *     normalised source and webhook; create and update share webhookPolicyRefusal(). A webhookUrl is
 *     a string or null: '' is stored as null, any other type is 400 INVALID_INPUT.
 *   v1.7.0 — 2026-12-12 — An AI function: a create with `function` and an update or delete of a row
 *     whose source is `ai-function` go to services/ai-functions/ops.ts, which keeps the record and its
 *     row together. The publishing policy holds for a function once it is visible to others; a private
 *     function is allowed under every policy word (AI functions phase 1). An id that starts with
 *     `aifn:` is refused on a create without `function`. A request for 'deprecated' on a row never
 *     published (waiting for review, or rejected) meets the moderation rule as 'active' does, on every
 *     row: 'deprecated' is reachable and runs, so it published past the review (security diff review
 *     of the AI functions change, 2026-12-12).
 *   2026-12-23 — A node with publishing disabled refuses a change to public too, as self_only does
 *     (security review portion 33, coherence remark 2).
 */
import { randomUUID, createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { AimeatConfig } from '../../config.js';
import type { Storage, CapabilityRecord } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import { AccountGoneError, accountsNow, type AccountsNow } from '../account/late-write.js';
import { checkCapabilityCost } from '../morsel/toll-morsels-names.js';
import { extensionRefRefusal } from './extension-ref.js';
import { capabilityVisibilityRefusal, isCapabilityOwnersSide } from '../capabilities-record/reach.js';
import { capabilityUnknownTo } from './capability-for.js';
import { redactInput, redactedFieldsRefusal } from './internal/redaction.js';
import { capabilityFieldProblem } from './internal/field-types.js';
import { createFunctionCapability, deleteFunctionCapability, updateFunctionCapability } from '../ai-functions/ops.js';
import { isNetworkVisibility } from '../federation/network/visibility-reach.js';

/** The fields a caller may set. Everything absent takes the shape's own default. */
export interface CapabilityInput {
    id?: string;
    name?: string;
    summary?: string;
    visibility?: CapabilityRecord['visibility'];
    authRequired?: CapabilityRecord['authRequired'];
    callable?: boolean;
    inputSchema?: unknown;
    outputSchema?: unknown;
    exports?: unknown;
    usage?: string;
    whenToUse?: string;
    whenNotToUse?: string;
    examples?: unknown[];
    dependencies?: unknown[];
    webhookUrl?: string | null;
    cost?: unknown;
    trustRequired?: unknown;
    redactedFields?: string[];
    tags?: string[];
    source?: CapabilityRecord['source'];
}

/** What a door hands the create path: the input above, plus the two fields it validates itself. */
export interface CapabilityCreateInput extends Omit<CapabilityInput, 'source'> {
    /** The caller's source descriptor, in whatever shape it arrived. Normalised below. */
    source?: unknown;
    /** 'draft' (the default) or 'active'. A public capability on a moderated node still waits. */
    status?: CapabilityRecord['status'];
    /** An AI function's definition (services/ai-functions-record/definition.ts); the record becomes its row. */
    function?: unknown;
}

export interface CapabilityDeps {
    storage: Storage;
    config: AimeatConfig;
}

/** Who is asking. Each door resolves this from its own session and hands over the result. */
export interface CapabilityCaller {
    /** The identity a new capability is stored under, and the one ownership is compared against. */
    gaii: string;
    /** Exempt from the publishing policy, and allowed to act on another owner's capability. */
    isOperator: boolean;
    /** The caller may make model calls (the owner in person, or ai:use): an AI function's update plan runs its tests as it. */
    aiAllowed?: boolean;
    /** requireScope's answer for one word (CallerContext.has): an AI function that runs in its owner's name takes only words its writer holds. */
    holds?: (word: string) => boolean;
}

export type CapabilityResult<T> =
    | { ok: true; value: T }
    | { ok: false; status: number; code: string; message: string };

type CapabilityRefusal = Extract<CapabilityResult<never>, { ok: false }>;

function refuse(status: number, code: string, message: string): CapabilityRefusal {
    return { ok: false, status, code, message };
}

/**
 * The source kinds a PERSON may name when they register one.
 *
 * Shorter than the type on the record, and deliberately: `app-tool` and `offering` are written by
 * the node when a published app or an offer creates them, and letting a caller claim one would let
 * them publish something that looks like it came from a place it did not.
 *
 * `mcp` is here because a remote tool IS somebody's own to publish: they attached the server.
 *
 * THIS COMMENT USED TO SAY that accepting it is safe because the ref resolves through the CALLER's
 * reach at invoke time, so naming somebody else's server buys the registrant nothing. That covers
 * one direction only: the registrant's own server is not exposed to the world by publishing a
 * capability over it. In the other direction the slug resolved to a server only the CALLER had
 * attached, so the registrant chose the tool, and through an app-tool manifest's lockedInput the
 * arguments, of a call made with the caller's credential (secaudit 2026-10). The registration stays
 * open and the refusal is at the last decision point: `invokeCapability` case 'mcp' refuses another
 * owner's capability unless the registrant reaches the same server row under that slug.
 */
const CAPABILITY_SOURCE_TYPES: CapabilityRecord['source']['type'][] = ['extension', 'action', 'cortex', 'app', 'manual', 'ecosystem', 'mcp'];

/**
 * True for a visibility that offers the capability beyond this node's own accounts: public, or a
 * network and its tags (federation phase C.2), which reach the people of other nodes. The publishing
 * policy holds them alike.
 */
export function reachesBeyondNode(visibility: unknown): boolean {
    return visibility === 'public' || isNetworkVisibility(visibility);
}

/**
 * A PUBLIC capability on a moderated node waits for review, whoever registered it and whichever door
 * they came through. An operator is exempt — moderating your own node is not a queue you join.
 */
export function moderatedStatus(
    config: AimeatConfig,
    visibility: string | undefined,
    isOperator: boolean,
    requested: CapabilityRecord['status'],
): CapabilityRecord['status'] {
    if (!isOperator && config.capabilityPublishing === 'moderated' && reachesBeyondNode(visibility)) return 'pending_review';
    return requested;
}

/**
 * Build the record. `status` is already decided by the caller, because the moderation rule needs to
 * know whether the caller is an operator and that is a per-door fact.
 */
export function buildCapabilityRecord(
    ctx: { ownerGhii: string; schemaHash: string; status: CapabilityRecord['status']; now: string },
    input: CapabilityInput,
): CapabilityRecord {
    return {
        id: input.id || randomUUID(),
        name: input.name || '',
        summary: input.summary || '',
        ownerGhii: ctx.ownerGhii,
        visibility: input.visibility || 'private',
        scope: 'local',
        status: ctx.status,
        rejectionReason: null,
        deprecationMessage: null,
        replacedBy: null,
        source: input.source ?? { type: 'manual', ref: 'manual', version: '1.0.0' },
        authRequired: input.authRequired || 'registered',
        callable: input.callable ?? false,
        inputSchema: (input.inputSchema ?? null) as CapabilityRecord['inputSchema'],
        outputSchema: (input.outputSchema ?? null) as CapabilityRecord['outputSchema'],
        exports: (input.exports ?? null) as CapabilityRecord['exports'],
        usage: input.usage || '',
        whenToUse: input.whenToUse || '',
        whenNotToUse: input.whenNotToUse || '',
        examples: (input.examples || []) as CapabilityRecord['examples'],
        dependencies: (input.dependencies || []) as CapabilityRecord['dependencies'],
        schemaHash: ctx.schemaHash,
        webhookUrl: input.webhookUrl ?? null,
        cost: (input.cost ?? null) as CapabilityRecord['cost'],
        trustRequired: (input.trustRequired ?? null) as CapabilityRecord['trustRequired'],
        trust: { operatorReviewed: false, reviewedAt: null, vouchCount: 0, publisherTrustScore: 0, codeAudited: false, auditNotes: null },
        redactedFields: input.redactedFields || [],
        operatorOverride: null,
        stats: { totalInvocations: 0, successCount: 0, errorCount: 0, lastInvokedAt: null, avgResponseMs: 0, lastError: null },
        tags: input.tags || [],
        createdAt: ctx.now,
        updatedAt: ctx.now,
    };
}

/**
 * `source` is required in full by CapabilityRecord (type + ref + version), and sourceRef is NOT NULL
 * on both backends. Defaulting only when source was ABSENT let a partial object — the natural
 * `{type:'manual'}` — reach the insert with ref undefined and crash it into a 500. Normalise per
 * field, and refuse the cases where a placeholder ref would produce an unresolvable record.
 *
 * This is also what the webhook policy gate reads, so the defaults here are a security decision as
 * well as a storage one: whatever type this returns is the type the record is built with, and the
 * gate must see the same one. Move the call after the gate and the gap it closed reopens.
 */
function normaliseSource(raw: unknown): CapabilityResult<CapabilityRecord['source']> {
    const obj = (raw && typeof raw === 'object') ? raw as Record<string, unknown> : {};
    const type = (obj.type ?? 'manual') as CapabilityRecord['source']['type'];
    if (!CAPABILITY_SOURCE_TYPES.includes(type)) {
        return refuse(400, 'INVALID_INPUT', `source.type must be one of: ${CAPABILITY_SOURCE_TYPES.join(', ')}`);
    }
    const ref = typeof obj.ref === 'string' && obj.ref ? obj.ref : (type === 'manual' ? 'manual' : '');
    if (!ref) return refuse(400, 'INVALID_INPUT', `source.ref is required for source.type '${type}'`);
    // An extension ref becomes the path of a loopback request made with the caller's token
    // (services/capabilities/invoke.ts), so it must name an extension and an action and nothing else
    // (secaudit2026oct22, services/capabilities/extension-ref.ts).
    if (type === 'extension') {
        const refusal = extensionRefRefusal(ref);
        if (refusal) return refuse(400, 'INVALID_INPUT', refusal);
    }
    const version = typeof obj.version === 'string' && obj.version ? obj.version : '1.0.0';
    return { ok: true, value: { type, ref, version } };
}

/**
 * A webhook is a string or absent. null, undefined and the empty string all mean "no webhook" and
 * are stored as null on both backends. Any other type is refused: the webhook policy reads this
 * value and the record stores it, so both must hold one value (invariant 13 in
 * docs/coding-guidelines/security-development-dna.md).
 */
function normaliseWebhookUrl(raw: unknown): CapabilityResult<string | null> {
    if (raw === null || raw === undefined || raw === '') return { ok: true, value: null };
    if (typeof raw !== 'string') return refuse(400, 'INVALID_INPUT', 'webhookUrl must be a string or null');
    return { ok: true, value: raw };
}

/**
 * The node's webhook policy for one URL. createCapability and updateCapability both answer with
 * this function, so a caller gets the same three codes from POST and from PUT for the same URL:
 * WEBHOOKS_DISABLED, INVALID_WEBHOOK_URL and WEBHOOK_DOMAIN_NOT_ALLOWED.
 */
function webhookPolicyRefusal(config: AimeatConfig, url: string): CapabilityRefusal | null {
    if (config.capabilityWebhooks === 'disabled') {
        return refuse(403, 'WEBHOOKS_DISABLED', 'Webhook capabilities are disabled on this node');
    }
    if (config.capabilityWebhooks !== 'allowlist_only') return null;
    let domain: string;
    try {
        domain = new URL(url).hostname;
    } catch {
        return refuse(400, 'INVALID_WEBHOOK_URL', 'Invalid webhook URL');
    }
    if (config.capabilityWebhookDomainAllowlist.includes(domain)) return null;
    return refuse(403, 'WEBHOOK_DOMAIN_NOT_ALLOWED', `Domain '${domain}' is not on the webhook allowlist`);
}

/**
 * The fields an update may carry. Every other key of a patch is dropped here, whichever caller sent
 * it, so both storage backends receive the same keys. A dropped key is not refused: the answer
 * carries the stored record, so a client sees that its value did not take, and a client that sends
 * a whole stored record back keeps working.
 *
 * Absent on purpose, because the node writes them about the record:
 *   trust            the operator's review and the vouch count (written by the vouch counters)
 *   stats            invocation counters (storage.incrementCapabilityStats)
 *   operatorOverride the operator's disable switch (PUT /v1/admin/capabilities/:id/override)
 *   rejectionReason  the reviewer's words
 *   schemaHash       computed at create
 *   scope            always 'local' on this node
 *   id, ownerGhii, createdAt   identity and birth date
 *   updatedAt        stamped by updateCapability on every patch
 * Also absent: sourceType, sourceRef and sourceVersion, the storage column names of a source. A
 * source changes through `source` only, which updateCapability normalises and checks.
 */
const PATCHABLE_CAPABILITY_FIELDS = [
    'name', 'summary', 'visibility', 'status', 'deprecationMessage', 'replacedBy', 'source',
    'authRequired', 'callable', 'inputSchema', 'outputSchema', 'exports', 'usage', 'whenToUse',
    'whenNotToUse', 'examples', 'dependencies', 'webhookUrl', 'cost', 'trustRequired',
    'redactedFields', 'tags',
] as const;

/** True when a patched source names the stored type, ref and version exactly. */
function sameSource(raw: unknown, stored: CapabilityRecord['source']): boolean {
    if (!raw || typeof raw !== 'object') return false;
    const obj = raw as Record<string, unknown>;
    return obj.type === stored.type && obj.ref === stored.ref && (obj.version === undefined || obj.version === stored.version);
}

/** What the ids of the entries the scan makes start with, one per source type it reads (aggregator.ts). */
const NODE_MADE_PREFIXES = ['ext:', 'action:', 'cortex:', 'app-tool:', 'offering:'] as const;

/** The prefix that makes `id` one the scan writes itself, or null. */
const nodeMadePrefix = (id: unknown): string | null =>
    (typeof id === 'string' ? NODE_MADE_PREFIXES.find(p => id.startsWith(p)) ?? null : null);

/** The statuses others reach a row at (reach.ts), and the two of them a request may move a row to that run. */
const PUBLISHED_STATUSES: ReadonlySet<string> = new Set(['active', 'deprecated', 'disabled']);
const PUBLISHING_STATUSES: ReadonlySet<string> = new Set(['active', 'deprecated']);

/** Register one capability. Policy first, then the shape, then the insert. */
export async function createCapability(
    deps: CapabilityDeps,
    caller: CapabilityCaller,
    input: CapabilityCreateInput,
): Promise<CapabilityResult<CapabilityRecord>> {
    const { storage, config } = deps;
    const accounts = await accountsNow(storage, caller.gaii);

    // The visibility word first: a word the node does not know was stored as given, and the read
    // and the list then read it two ways (services/capabilities-record/reach.ts; secaudit2026oct22). Absent
    // means the default, private.
    if (input.visibility !== undefined && input.visibility !== null) {
        const refusal = capabilityVisibilityRefusal(input.visibility);
        if (refusal) return refuse(400, 'INVALID_INPUT', refusal);
    }
    const mistyped = capabilityFieldProblem(input);
    if (mistyped) return refuse(400, 'INVALID_INPUT', mistyped);

    // An id that starts with aifn: names an AI function of the account in it; only the function
    // service makes one, so another account cannot take an owner's function name for a webhook.
    if (input.function === undefined && typeof input.id === 'string' && input.id.startsWith('aifn:')) {
        return refuse(400, 'INVALID_INPUT', 'An id that starts with aifn: belongs to an AI function. Create one with `function`, or choose another id.');
    }

    // An id the scan writes itself (aggregator.ts: the row's id is its source ref). Taken by a person
    // first, it would stand in for another owner's extension action, app tool or offer.
    const nodeId = nodeMadePrefix(input.id);
    if (nodeId) {
        return refuse(400, 'INVALID_INPUT', `An id that starts with ${nodeId} belongs to the entry this node makes from that source. Choose another id, or leave it out.`);
    }

    // An AI function (services/ai-functions/) is written by its own service. The publishing policy
    // governs who may OFFER work to others, so for a function it holds the moment the function is
    // visible to anyone else: 'disabled' refuses owner and public, 'self_only' refuses public. A
    // private function is the person's own tool and is not an offer, so no policy word refuses it.
    if (input.function !== undefined) {
        const visibility = input.visibility ?? 'private';
        if (!caller.isOperator && visibility !== 'private') {
            if (config.capabilityPublishing === 'disabled') {
                return refuse(403, 'PUBLISHING_DISABLED', 'Only the operator can offer capabilities to others on this node. A private function is allowed: use visibility: private');
            }
            if (config.capabilityPublishing === 'self_only' && reachesBeyondNode(visibility)) {
                return refuse(403, 'PUBLIC_DISABLED', 'Public and network capabilities require operator approval. Use visibility: private');
            }
        }
        return createFunctionCapability(deps, caller, { ...input, function: input.function }, moderatedStatus(config, visibility, caller.isOperator, input.status || 'active'));
    }

    // Who may offer work to others is the operator's decision, not a per-surface accident. The
    // operator is exempt: this was the HTTP door's rule and nowhere else, which on a default node
    // ('disabled') meant the operator's own agent could not create what the operator could.
    if (!caller.isOperator) {
        if (config.capabilityPublishing === 'disabled') {
            return refuse(403, 'PUBLISHING_DISABLED', 'Only the operator can create capabilities on this node');
        }
        if (config.capabilityPublishing === 'self_only' && reachesBeyondNode(input.visibility)) {
            return refuse(403, 'PUBLIC_DISABLED', 'Public and network capabilities require operator approval. Use visibility: private');
        }
    }

    const redaction = redactedFieldsRefusal(input.redactedFields);
    if (redaction) return refuse(400, 'INVALID_INPUT', redaction);

    // Normalise BEFORE the webhook gate, and gate on the normalised value. This ordering is the
    // fix, not a tidy-up: the gate used to read `input.source.type` while the record was built from
    // a source that defaults a missing type to 'manual', so a body carrying a webhookUrl and no
    // `source` at all skipped both WEBHOOKS_DISABLED and the domain allowlist and was then stored
    // as exactly the manual webhook capability the gate would have refused. The gate and the record
    // disagreed about what the request was, and on a node running 'disabled' or 'allowlist_only'
    // the operator's setting was one omitted field away from meaning nothing. Invariant 13 in
    // docs/coding-guidelines/security-development-dna.md. Nothing may be read from `input.source`
    // below this line.
    const source = normaliseSource(input.source);
    if (!source.ok) return source;

    // The pacing amount is cost.toll_morsels; the 3.x name cost.morsels is refused with the new name
    // (decision-4-0-0-sharing-morsel-price-ja-cost-morsels-saavat-nimen-toll).
    const costRefused = checkCapabilityCost(input.cost);
    if (costRefused) return costRefused;

    // Webhook policy, on the source and the webhook the record will actually carry. Nothing may be
    // read from `input.webhookUrl` below this line.
    const webhookUrl = normaliseWebhookUrl(input.webhookUrl);
    if (!webhookUrl.ok) return webhookUrl;
    if (webhookUrl.value && source.value.type === 'manual') {
        const refusal = webhookPolicyRefusal(config, webhookUrl.value);
        if (refusal) return refusal;
    }

    const schemaHash = createHash('sha256')
        .update(JSON.stringify(input.inputSchema ?? {}) + JSON.stringify(input.outputSchema ?? {}))
        .digest('hex').slice(0, 16);

    const now = new Date().toISOString();
    const record = buildCapabilityRecord(
        {
            ownerGhii: caller.gaii,
            schemaHash,
            now,
            // Default 'draft': nothing reaches the catalogue that the owner did not mean to put
            // there. The moderation rule can still override an 'active' request.
            status: moderatedStatus(config, input.visibility, caller.isOperator, input.status || 'draft'),
        },
        { ...input, source: source.value, webhookUrl: webhookUrl.value },
    );

    try {
        return { ok: true, value: await accounts.write(() => storage.createCapability(record)) };
    } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (message.includes('UNIQUE') || message.includes('duplicate')) {
            return refuse(409, 'CAPABILITY_EXISTS', `Capability '${record.id}' already exists`);
        }
        throw err;
    }
}

/**
 * Apply one patch. An MCP tool publishes a parameter list and an HTTP route takes a body, so a
 * caller may send a narrower patch than PATCHABLE_CAPABILITY_FIELDS, never a wider one: the fields
 * are picked here. Every check below reads the picked and normalised value, and storage receives
 * only what was checked.
 */
export async function updateCapability(
    deps: CapabilityDeps,
    caller: CapabilityCaller,
    id: string,
    patch: Record<string, unknown>,
): Promise<CapabilityResult<CapabilityRecord>> {
    const { storage, config } = deps;

    const cap = await storage.getCapability(id);
    if (!cap || await unknownTo(deps, cap, caller)) return refuse(404, 'NOT_FOUND', 'Capability not found');
    // An AI function's row follows its record, and its owner is the account, so the owner's side
    // (the owner and the owner's agents) changes it; the same visibility words and publishing
    // policy as below, read on the patch before anything is written.
    if (cap.source.type === 'ai-function') {
        if (patch.visibility !== undefined && patch.visibility !== cap.visibility) {
            const refusal = capabilityVisibilityRefusal(patch.visibility);
            if (refusal) return refuse(400, 'INVALID_INPUT', refusal);
        }
        const nextVisibility = (patch.visibility as string | undefined) ?? cap.visibility;
        if (!caller.isOperator && nextVisibility !== 'private' && nextVisibility !== cap.visibility) {
            if (config.capabilityPublishing === 'disabled') {
                return refuse(403, 'PUBLISHING_DISABLED', 'Only the operator can offer capabilities to others on this node. A private function is allowed: use visibility: private');
            }
            if (config.capabilityPublishing === 'self_only' && reachesBeyondNode(nextVisibility)) {
                return refuse(403, 'PUBLIC_DISABLED', 'Public and network capabilities require operator approval. Use visibility: private');
            }
        }
        const becomesPublic = reachesBeyondNode(nextVisibility) && nextVisibility !== cap.visibility;
        // A status that publishes (active, deprecated) on a row that was not published, or on a row
        // becoming public, meets the review as going active does; retiring a published row never waits.
        return updateFunctionCapability(deps, caller, cap, patch, (visibility, requested) => {
            if (PUBLISHING_STATUSES.has(requested) && (becomesPublic || !PUBLISHED_STATUSES.has(cap.status))) {
                return moderatedStatus(config, visibility, caller.isOperator, requested);
            }
            return requested;
        });
    }
    if (!mayManageCapability(cap, caller)) {
        return refuse(403, 'FORBIDDEN', 'Not the owner');
    }

    // Only the fields an update may carry. Identity, the birth date, the fields the node writes and
    // every key that is no field of a capability stay out (PATCHABLE_CAPABILITY_FIELDS says why).
    const updates: Record<string, unknown> = {};
    for (const field of PATCHABLE_CAPABILITY_FIELDS) {
        if (Object.hasOwn(patch, field) && patch[field] !== undefined) updates[field] = patch[field];
    }
    const mistyped = capabilityFieldProblem(updates, cap);
    if (mistyped) return refuse(400, 'INVALID_INPUT', mistyped);
    updates.updatedAt = new Date().toISOString();

    // A CHANGED visibility must be a word the node knows, as at create. The stored word sent back
    // unchanged passes, so a client that PUTs the whole record back keeps working on a record that
    // carries an older unknown word (set to private at start, and its owner told,
    // services/capabilities/visibility-words.ts).
    if ('visibility' in updates && updates.visibility !== cap.visibility) {
        const refusal = capabilityVisibilityRefusal(updates.visibility);
        if (refusal) return refuse(400, 'INVALID_INPUT', refusal);
    }

    // A CHANGED list of redaction rules is checked as at create; the stored value sent back passes.
    if ('redactedFields' in updates && !isDeepStrictEqual(updates.redactedFields, cap.redactedFields)) {
        const refusal = redactedFieldsRefusal(updates.redactedFields);
        if (refusal) return refuse(400, 'INVALID_INPUT', refusal);
        updates.redactedFields = updates.redactedFields ?? [];
    }

    // A CHANGED source is normalised and checked as at create. It was stored as given, so a PUT put
    // an extension ref on a record that create would have refused (secaudit2026oct22). A source
    // equal to the stored one changes nothing and is left out of the write: a client that PUTs the
    // whole record back carries the node-written kinds (app-tool, offering) that a person may not
    // name. `source` in any other shape, null and a string included, is normalised like a missing
    // source at create, so `nextSource` is the source the record will carry.
    if ('source' in updates) {
        // The entry the scan makes stands for its source: another source on it would publish, under the
        // node's own entry, what the publishing policy asks about at create. A version is the scan's to
        // write, so a record read before the last scan and sent back whole passes.
        const nodeMade = cap.id === cap.source.ref && nodeMadePrefix(cap.id) !== null;
        if (sameSource(nodeMade ? { ...(updates.source as object | null), version: undefined } : updates.source, cap.source)) {
            delete updates.source;
        } else {
            if (nodeMade) {
                return refuse(400, 'SOURCE_FIXED', 'This entry is made from its source by this node, so its source cannot be changed. Register another capability with the source you want.');
            }
            const source = normaliseSource(updates.source);
            if (!source.ok) return source;
            updates.source = source.value;
        }
    }
    const nextSource = (updates.source as CapabilityRecord['source'] | undefined) ?? cap.source;

    // The webhook policy, on the normalised source and webhook (invariant 13 in
    // docs/coding-guidelines/security-development-dna.md). Until 2026-11-13 this check was in the
    // PUT route and read the request body: a `source` that was no object read there as "no source
    // change" and here as 'manual', and the PostgreSQL provider wrote the body keys sourceType,
    // sourceRef and sourceVersion to their columns, which neither place read.
    //
    // THE CHECK FIRES ON A CHANGE, NOT ON PRESENCE. A UI PUTs the whole record back, so an unchanged
    // webhookUrl arrives with every unrelated patch, and refusing that would refuse a rename on a
    // node running 'disabled'. The pair compared is (url, is the source manual), because invoke
    // calls webhookUrl for a manual source only:
    //   - a url appearing where there was none, or one url becoming another  -> policy
    //   - the same url on a record that was already a manual webhook         -> passes
    //   - clearing it                                                       -> passes, always
    //   - a source becoming 'manual' while a webhook is on the record        -> policy
    if ('webhookUrl' in updates) {
        const webhookUrl = normaliseWebhookUrl(updates.webhookUrl);
        if (!webhookUrl.ok) return webhookUrl;
        updates.webhookUrl = webhookUrl.value;
    }
    const storedWebhook = cap.webhookUrl || null;
    const nextWebhook = 'webhookUrl' in updates ? updates.webhookUrl as string | null : storedWebhook;
    const sameManualWebhook = nextWebhook === storedWebhook && cap.source.type === 'manual';
    if (nextWebhook && nextSource.type === 'manual' && !sameManualWebhook) {
        const refusal = webhookPolicyRefusal(config, nextWebhook);
        if (refusal) return refusal;
    }

    // The same check as at create: a patched cost names its amount toll_morsels.
    const costRefused = checkCapabilityCost(updates.cost);
    if (costRefused) return costRefused;

    // Making a capability PUBLIC is the same decision as creating a public one (secaudit2026oct22).
    // The policy was read at create and on a request to go active, so a private active capability
    // patched to { visibility: 'public' } was listed node-wide without the review, and self_only
    // never refused it. Only the change to public is asked: a capability already public keeps its
    // status when another field changes, and unpublishing never waits for anyone.
    const becomesPublic = reachesBeyondNode(updates.visibility) && updates.visibility !== cap.visibility;
    if (becomesPublic && !caller.isOperator && config.capabilityPublishing === 'disabled') {
        return refuse(403, 'PUBLISHING_DISABLED', 'Only the operator can offer capabilities to others on this node. Use visibility: private');
    }
    if (becomesPublic && !caller.isOperator && config.capabilityPublishing === 'self_only') {
        return refuse(403, 'PUBLIC_DISABLED', 'Public and network capabilities require operator approval. Use visibility: private');
    }
    if (becomesPublic && updates.status === undefined && cap.status === 'active') {
        updates.status = moderatedStatus(config, 'public', caller.isOperator, 'active');
    }

    // Going ACTIVE with a public capability on a moderated node is the same decision as at create,
    // and it was enforced on the tool door only: the HTTP door published past the review. A request
    // to go active is redirected, and so is 'deprecated' on a row that was never published (waiting
    // for review, or rejected), because 'deprecated' is reachable and runs (reach.ts). Retiring a
    // published row, and unpublishing, never wait for anyone.
    const requested = updates.status as CapabilityRecord['status'] | undefined;
    if (requested === 'active' || (requested === 'deprecated' && !PUBLISHED_STATUSES.has(cap.status))) {
        updates.status = moderatedStatus(
            config,
            (updates.visibility as string | undefined) ?? cap.visibility,
            caller.isOperator,
            requested,
        );
    }

    const updated = await storage.updateCapability(id, updates as Partial<CapabilityRecord>);
    if (!updated) return refuse(404, 'NOT_FOUND', 'Capability not found');
    return { ok: true, value: updated };
}

/** Remove one capability. Only a manual one: the rest belong to whatever produced them. */
export async function deleteCapability(
    deps: CapabilityDeps,
    caller: CapabilityCaller,
    id: string,
): Promise<CapabilityResult<{ id: string }>> {
    const { storage } = deps;

    const cap = await storage.getCapability(id);
    if (!cap || await unknownTo(deps, cap, caller)) return refuse(404, 'NOT_FOUND', 'Capability not found');
    // An AI function is removed with its record, by the owner's side or the operator.
    if (cap.source.type === 'ai-function') {
        const removed = await deleteFunctionCapability(deps, caller, cap);
        return removed.ok ? { ok: true, value: { id } } : removed;
    }
    if (!mayManageCapability(cap, caller)) {
        return refuse(403, 'FORBIDDEN', 'Not the owner');
    }
    if (cap.source.type !== 'manual') {
        return refuse(400, 'CANNOT_DELETE', 'Only manual capabilities can be deleted. Auto-aggregated capabilities are removed when their source is removed.');
    }

    await storage.deleteCapability(id);
    return { ok: true, value: { id } };
}

/**
 * Who may change or delete a capability: everyone on its owner's side (the person, and each agent the
 * person gave capability:write, which the route and the MCP tool ask first), whichever of them
 * registered it, and the operator. An AI function has the same rule (ai-functions/ops.ts mayChange).
 */
function mayManageCapability(cap: Pick<CapabilityRecord, 'ownerGhii'>, caller: CapabilityCaller): boolean {
    return caller.isOperator || isCapabilityOwnersSide(cap, caller.gaii);
}

/** True when the caller may not read the capability, so the answer is the one of an id that does not exist. */
async function unknownTo(deps: CapabilityDeps, cap: CapabilityRecord, caller: CapabilityCaller): Promise<boolean> {
    return !caller.isOperator && await capabilityUnknownTo(deps.storage, deps.config, cap, caller.gaii);
}

/** The human behind a principal: an agent's vouch is its owner's vouch — one person, one vote. */
function voucherGhiiOf(gaii: string): string {
    const hash = gaii.indexOf('#');
    return hash >= 0 ? gaii.slice(hash + 1) : gaii;
}

/**
 * Vouch for someone else's capability. Your own does not count, which is the whole point — and
 * "your own" is decided on the OWNER, so an owner cannot vouch for themselves through an agent.
 * A vouch is a ROW keyed per voucher: a second vouch by the same person is a no-op that says so,
 * the comment lands beside it, and the count is derived from the rows — never incremented.
 */
export async function vouchCapability(
    deps: CapabilityDeps,
    caller: CapabilityCaller,
    id: string,
    comment?: string,
): Promise<CapabilityResult<{ vouchCount: number; already: boolean }>> {
    const { storage } = deps;

    const cap = await storage.getCapability(id);
    if (!cap || await unknownTo(deps, cap, caller)) return refuse(404, 'NOT_FOUND', 'Capability not found');
    const voucher = voucherGhiiOf(caller.gaii);
    if (voucherGhiiOf(cap.ownerGhii) === voucher) {
        return refuse(400, 'CANNOT_VOUCH_OWN', 'Cannot vouch for your own capability');
    }

    const added = await storage.addCapabilityVouch(id, voucher, comment);
    const count = await storage.countCapabilityVouches(id);
    return { ok: true, value: { vouchCount: count, already: !added } };
}

/**
 * Take YOUR vouch back — and only yours: whose vouch is removed is decided by who is asking. A vouch
 * given while the capability was published comes back after it was hidden; a caller with no vouch on a
 * capability they may not read gets the answer of a missing id.
 */
export async function unvouchCapability(
    deps: CapabilityDeps,
    caller: CapabilityCaller,
    id: string,
): Promise<CapabilityResult<{ vouchCount: number; removed: boolean }>> {
    const { storage } = deps;

    const cap = await storage.getCapability(id);
    if (!cap) return refuse(404, 'NOT_FOUND', 'Capability not found');

    const removed = await storage.removeCapabilityVouch(id, voucherGhiiOf(caller.gaii));
    if (!removed && await unknownTo(deps, cap, caller)) return refuse(404, 'NOT_FOUND', 'Capability not found');
    const count = await storage.countCapabilityVouches(id);
    return { ok: true, value: { vouchCount: count, removed } };
}

/**
 * Count a DIRECT call (an app or agent calling the extension action itself, not the proxy) into the
 * capability's stats, when the node has switched counting on (config.capabilityCallCounting). No
 * call log: the log is the proxy's, with the owner's redaction rules; this is one counter per call.
 * Never throws and never awaited on the hot path.
 */
export async function countCapabilityCall(
    storage: Storage, sourceRef: string, ok: boolean, durationMs: number,
): Promise<void> {
    try {
        const cap = await storage.getCapabilityBySourceRef(sourceRef);
        if (!cap) return;
        await storage.incrementCapabilityStats(cap.id, ok
            ? { success: 1, error: 0, totalMs: durationMs }
            : { success: 0, error: 1, totalMs: 0 });
    } catch (err) {
        logger.warn('capability direct call not counted', { sourceRef, error: String(err) });
    }
}

/**
 * What an invocation leaves behind: the counters, and one line in the capability's call log. The
 * tool surface wrote the counters and no log at all, so the log was missing the agent traffic.
 *
 * The input is logged through the owner's redaction rules (redaction.ts), whether the call succeeded or
 * failed: the owner marked those fields as not to be kept. The rest of a failed input and its error text
 * are what a failure is read from. The log is read through the operator's route only
 * (routes/admin/capabilities.ts) and goes with the caller's account.
 *
 * `accounts` is the caller's account, read before the call ran. When it is gone, the line is not written:
 * the next holder of the name would have it.
 *
 * Never throws: the call already happened and its answer is owed to the caller either way.
 */
export async function recordCapabilityInvocation(
    deps: { storage: Storage },
    cap: CapabilityRecord,
    callerGhii: string,
    input: Record<string, unknown>,
    outcome: { ok: true; durationMs: number } | { ok: false; message: string },
    accounts?: AccountsNow,
): Promise<void> {
    const { storage } = deps;

    try {
        await storage.incrementCapabilityStats(cap.id, outcome.ok
            ? { success: 1, error: 0, totalMs: outcome.durationMs }
            : { success: 0, error: 1, totalMs: 0, lastError: outcome.message });
    } catch (err) {
        logger.warn('capability stats not recorded', { capabilityId: cap.id, error: String(err) });
    }

    try {
        const line = () => storage.addCapabilityLog({
            id: randomUUID(),
            capabilityId: cap.id,
            callerGhii,
            input: redactInput(input, cap.redactedFields),
            status: outcome.ok ? 'success' : 'error',
            durationMs: outcome.ok ? outcome.durationMs : 0,
            error: outcome.ok ? null : outcome.message,
            timestamp: new Date().toISOString(),
        });
        await (accounts ? accounts.write(line) : line());
    } catch (err) {
        if (err instanceof AccountGoneError) return;
        logger.warn('capability call log not written', { capabilityId: cap.id, error: String(err) });
    }
}
